import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import {
  startPlayPostgres,
  PLAY_TEST_USER as user,
  PLAY_OTHER_USER as admin,
} from "./fixtures/play-postgres";
import { withPlayer } from "@/lib/play/database";
import {
  voiceBalance,
  changeVoiceCredits,
  takeVoiceCredit,
  refundVoiceCredit,
} from "@/lib/voice/credits";
let db: Awaited<ReturnType<typeof startPlayPostgres>>;
vi.mock("@/lib/reporting-db", () => ({ reportingDb: () => db.runtime }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdminIdentity: async () => admin,
}));
beforeAll(async () => {
  db = await startPlayPostgres();
  await db.operator.unsafe(
    await readFile(
      "supabase/migrations/20261208045037_voice_credit_ledger.sql",
      "utf8",
    ),
  );
}, 30000);
beforeEach(async () => {
  vi.stubEnv("VOICE_MOCK_ENABLED", "true");
  await db.operator`truncate interview_admin.voice_credit_ledger,interview_admin.voice_session_events,interview_admin.voice_sessions cascade`;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db?.close();
});
const grant = (delta: number, operationId = crypto.randomUUID()) =>
  changeVoiceCredits(user, { delta, note: "Synthetic QA grant", operationId });
async function mock(id: string) {
  await db.operator`insert into interview_admin.voice_sessions(mock_id,user_id,environment,state) values(${id},${user},'test','ended')`;
}
it("sums signed deltas, rejects overdrafts and deduplicates admin retries", async () => {
  const op = crypto.randomUUID();
  await grant(3, op);
  await grant(3, op);
  await grant(-1);
  expect(await voiceBalance(user)).toBe(2);
  await expect(grant(-3)).rejects.toThrow("revocation");
  await expect(
    changeVoiceCredits(user, { delta: 2, note: "Changed", operationId: op }),
  ).rejects.toThrow("already used");
  expect(await voiceBalance(user)).toBe(2);
});
it("serializes two tabs competing for the final credit and refunds once", async () => {
  await grant(1);
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  for (const id of ids) await mock(id);
  const results = await Promise.allSettled(
    ids.map((id) => withPlayer(user, (sql) => takeVoiceCredit(sql, user, id))),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(await voiceBalance(user)).toBe(0);
  const [charge] =
    await db.operator`select mock_id from interview_admin.voice_credit_ledger where reason='mock_start'`;
  await withPlayer(user, (sql) =>
    refundVoiceCredit(sql, user, charge.mock_id, "refund_early_error"),
  );
  await withPlayer(user, (sql) =>
    refundVoiceCredit(sql, user, charge.mock_id, "refund_midcall"),
  );
  expect(await voiceBalance(user)).toBe(1);
});
it("denies browser reads/writes and runtime ledger mutation, and isolates owners", async () => {
  await grant(2);
  expect(await voiceBalance(admin)).toBe(0);
  const [rights] =
    await db.operator`select has_table_privilege('authenticated','interview_admin.voice_credit_ledger','INSERT') as insert,has_table_privilege('authenticated','interview_admin.voice_credit_ledger','SELECT') as select,has_table_privilege('mockmeai_reporting','interview_admin.voice_credit_ledger','UPDATE') as update,has_table_privilege('mockmeai_reporting','interview_admin.voice_credit_ledger','DELETE') as delete`;
  expect(rights).toEqual({
    insert: false,
    select: false,
    update: false,
    delete: false,
  });
  await expect(
    db.operator.begin(async (sql) => {
      await sql`set local role authenticated`;
      await sql`insert into interview_admin.voice_credit_ledger(id) values(${crypto.randomUUID()})`;
    }),
  ).rejects.toThrow(/permission denied/);
});
it("does nothing when the server flag is off", async () => {
  vi.stubEnv("VOICE_MOCK_ENABLED", "false");
  await expect(grant(1)).rejects.toThrow("Not found");
  expect(await voiceBalance(user)).toBe(0);
});
