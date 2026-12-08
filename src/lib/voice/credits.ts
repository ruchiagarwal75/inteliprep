import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withPlayer, type PlayTransaction } from "@/lib/play/database";
import { reportingEnvironment } from "@/lib/admin-config";
import { requireAdminIdentity } from "@/lib/admin-auth";
import { ApiRequestError } from "@/lib/api-request";
import { requireVoiceEnabled } from "./config";

export async function creditBalance(sql: PlayTransaction, userId: string) {
  const [row] = await sql<
    { balance: number }[]
  >`select coalesce(sum(delta),0)::int as balance from interview_admin.voice_credit_ledger where user_id=${userId} and environment=${reportingEnvironment()}`;
  return row.balance;
}
export function voiceBalance(userId: string) {
  return withPlayer(userId, (sql) => creditBalance(sql, userId));
}
/** Caller holds the per-user transaction lock used by every credit writer. */
export async function takeVoiceCredit(
  sql: PlayTransaction,
  userId: string,
  mockId: string,
) {
  const [previous] =
    await sql`select id from interview_admin.voice_credit_ledger where user_id=${userId} and environment=${reportingEnvironment()} and mock_id=${mockId} and reason='mock_start'`;
  if (previous) return;
  if ((await creditBalance(sql, userId)) < 1)
    throw new ApiRequestError("You need one voice credit.", 402);
  await sql`insert into interview_admin.voice_credit_ledger(id,user_id,environment,delta,reason,mock_id,operation_id) values(${randomUUID()},${userId},${reportingEnvironment()},-1,'mock_start',${mockId},${mockId})`;
}
export async function refundVoiceCredit(
  sql: PlayTransaction,
  userId: string,
  mockId: string,
  reason: "refund_early_error" | "refund_midcall",
) {
  await sql`insert into interview_admin.voice_credit_ledger(id,user_id,environment,delta,reason,mock_id,operation_id) select ${randomUUID()},${userId},${reportingEnvironment()},1,${reason},${mockId},${mockId} where exists(select 1 from interview_admin.voice_credit_ledger where user_id=${userId} and environment=${reportingEnvironment()} and mock_id=${mockId} and reason='mock_start') on conflict do nothing`;
}
/** The caller holds the same per-user lock across environments and credit writers. */
export async function recentEarlyVoiceRefunds(
  sql: PlayTransaction,
  userId: string,
) {
  const [row] = await sql<
    { count: number }[]
  >`select count(*)::int as count from interview_admin.voice_credit_ledger where user_id=${userId} and reason='refund_early_error' and created_at>now()-interval '30 days'`;
  return row.count;
}
export const creditCommand = z.strictObject({
  operationId: z.uuid(),
  delta: z
    .number()
    .int()
    .min(-1000)
    .max(1000)
    .refine((n) => n !== 0),
  note: z.string().trim().min(1).max(500),
});
export async function adminVoiceCredits(userId: string) {
  requireVoiceEnabled();
  await requireAdminIdentity();
  z.uuid().parse(userId);
  return withPlayer(userId, async (sql) => {
    const balance = await creditBalance(sql, userId);
    const history =
      await sql`select id,delta,reason,mock_id,actor_id,note,created_at from interview_admin.voice_credit_ledger where user_id=${userId} and environment=${reportingEnvironment()} order by created_at desc,id desc limit 100`;
    const earlyRefunds = await recentEarlyVoiceRefunds(sql, userId);
    const reviewCases = await sql<
      {
        mock_id: string;
        environment: string;
        end_reason: string;
        voice_ended_at: Date;
        total_voice_seconds: number;
      }[]
    >`select mock_id,environment,end_reason,voice_ended_at,total_voice_seconds from interview_admin.voice_sessions where user_id=${userId} and refund_review_required order by voice_ended_at desc limit 100`;
    return {
      balance,
      history,
      earlyRefunds,
      flagged: earlyRefunds >= 2 || reviewCases.length > 0,
      reviewCases,
    };
  });
}
export async function changeVoiceCredits(userId: string, input: unknown) {
  requireVoiceEnabled();
  const actor = await requireAdminIdentity();
  z.uuid().parse(userId);
  const command = creditCommand.parse(input);
  await withPlayer(userId, async (sql) => {
    const [previous] =
      await sql`select delta,note from interview_admin.voice_credit_ledger where user_id=${userId} and environment=${reportingEnvironment()} and operation_id=${command.operationId} and reason in ('admin_grant','admin_revoke')`;
    if (previous) {
      if (previous.delta !== command.delta || previous.note !== command.note)
        throw new ApiRequestError(
          "This request was already used for another credit change.",
          409,
        );
      return;
    }
    if ((await creditBalance(sql, userId)) + command.delta < 0)
      throw new ApiRequestError(
        "A revocation cannot exceed the available balance.",
        409,
      );
    await sql`insert into interview_admin.voice_credit_ledger(id,user_id,environment,delta,reason,actor_id,note,operation_id) values(${randomUUID()},${userId},${reportingEnvironment()},${command.delta},${command.delta > 0 ? "admin_grant" : "admin_revoke"},${actor},${command.note},${command.operationId})`;
  });
  return adminVoiceCredits(userId);
}
