import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import {
  startPlayPostgres,
  PLAY_TEST_USER as user,
} from "./fixtures/play-postgres";
import { gradeVoiceInterview, voiceAnsweredStages } from "@/lib/voice/grading";
import { voiceTextFallback } from "@/lib/voice/text-fallback";
import { withCandidateIdentity } from "@/lib/candidate-context";
import { withPlayer } from "@/lib/play/database";
import { getProblem } from "@/lib/problems";
import { emptyInterviewScorecard } from "@/lib/scorecard-validation";
import { PNG_FIXTURE, rectangleFixture } from "@/lib/fixtures/whiteboard-test";
import { POST as resume } from "@/app/api/interview/resume/route";
import { POST as end } from "@/app/api/interview/end/route";
import { interviewStartRequestSchema } from "@/lib/interview-selection";
const mocks = vi.hoisted(() => ({ grade: vi.fn(), reward: vi.fn() }));
vi.mock("@/lib/interview-grading", () => ({ gradeInterview: mocks.grade }));
vi.mock("@/lib/play/mock-hooks", () => ({
  observeMockCompletion: mocks.reward,
}));
let db: Awaited<ReturnType<typeof startPlayPostgres>>;
vi.mock("@/lib/reporting-db", () => ({
  reportingDb: () => db.runtime,
  reportingConfigured: () => false,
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
  vi.stubEnv("VERCEL_ENV", "test");
  vi.stubEnv("VOICE_MOCK_ENABLED", "true");
  await db.operator`truncate interview_admin.voice_credit_ledger,interview_admin.voice_session_events,interview_admin.voice_sessions cascade`;
  mocks.reward.mockReset();
  mocks.grade
    .mockReset()
    .mockImplementation(async (problem, level, snapshot, endedAt) => {
      void snapshot;
      return emptyInterviewScorecard(problem, level, endedAt);
    });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db?.close();
});
async function session() {
  const id = crypto.randomUUID();
  await db.operator`insert into interview_admin.voice_sessions(mock_id,user_id,environment,state,setup_at,connected_at,phase_index) values(${id},${user},'test','active',now()-interval '16 minutes',now()-interval '16 minutes',2)`;
  for (const [position, stage, content] of [
    [0, 0, "I need to clarify the permission and freshness requirements."],
    [
      1,
      2,
      "I would filter retrieved documents with the current employee permissions.",
    ],
  ] as const)
    await db.operator`insert into interview_admin.voice_session_events(id,mock_id,user_id,environment,event_key,kind,payload) values(${crypto.randomUUID()},${id},${user},'test',${`turn-${position}`},'turn',${db.operator.json({ itemId: `turn-${position}`, position, role: "user", content, serverStage: stage, interrupted: false, typed: false })})`;
  return id;
}
const request = (path: string, body: unknown) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { origin: "http://localhost", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
it("freezes transcript and final board, passes voice duration and stage evidence, and caches the scorecard", async () => {
  const id = await session();
  const scene = { elements: [rectangleFixture()] };
  const first = await gradeVoiceInterview(user, id, {
    scene,
    diagramImage: PNG_FIXTURE,
  });
  expect(first.session).toMatchObject({
    allowedSeconds: 1800,
    minimumSeconds: 900,
    limited: false,
  });
  expect(mocks.grade).toHaveBeenCalledTimes(1);
  const args = mocks.grade.mock.calls[0];
  expect(args[2].messages).toHaveLength(2);
  expect(args[2].diagramImage).toBe(PNG_FIXTURE);
  expect(args[5]).toMatchObject({
    voiceOrigin: true,
    answeredStageCount: 2,
    timing: { durationMinutes: 30 },
  });
  expect(
    await gradeVoiceInterview(user, id, { scene: { elements: [] } }),
  ).toEqual(first);
  expect(mocks.grade).toHaveBeenCalledTimes(1);
  expect(mocks.reward).not.toHaveBeenCalled();
});
it("does not count greetings and pacing-only messages as a second stage of evidence", async () => {
  const id = await session();
  await db.operator`update interview_admin.voice_session_events set payload=jsonb_set(payload,'{content}','"Hello"') where mock_id=${id} and event_key='turn-1'`;
  expect(await withPlayer(user, (sql) => voiceAnsweredStages(sql, id))).toBe(1);
});
it("continues through existing resume and end routes with the same mock, clock and transcript, without game rewards", async () => {
  const id = await session();
  const result = await withCandidateIdentity(user, () =>
    voiceTextFallback(user, id),
  );
  expect(result.interview.sessionId).toBe(id);
  expect(result.interview.timing?.durationMinutes).toBe(30);
  expect(result.messages).toHaveLength(2);
  const opened = await resume(
    request("/api/interview/resume", result.interview),
  );
  expect(opened.status).toBe(200);
  const checkpoint = await opened.json();
  expect(checkpoint.messages).toEqual(result.messages);
  const response = await end(
    request("/api/interview/end", {
      ...result.interview,
      resumeToken: checkpoint.resumeToken,
      messages: result.messages,
      scene: { elements: [] },
    }),
  );
  expect(response.status).toBe(200);
  expect(mocks.reward).not.toHaveBeenCalled();
  const [game] =
    await db.operator`select (select count(*)::int from practice_game.boss_attempts) as bosses,(select count(*)::int from practice_game.points_ledger) as rewards,(select count(*)::int from practice_game.level_progress) as lessons,(select count(*)::int from practice_game.mock_access) as access`;
  expect(game).toEqual({ bosses: 0, rewards: 0, lessons: 0, access: 0 });
});
it("keeps thirty minutes out of the existing text start request", () => {
  expect(
    interviewStartRequestSchema.safeParse({
      problemId: "enterprise-rag-assistant",
      level: "mid",
      durationMinutes: 30,
    }).success,
  ).toBe(false);
  expect(
    interviewStartRequestSchema.safeParse({
      problemId: "enterprise-rag-assistant",
      level: "mid",
      durationMinutes: 45,
    }).success,
  ).toBe(true);
  expect(
    getProblem("enterprise-rag-assistant")?.levels.mid.openingMessage,
  ).toBeTruthy();
});
it("resumes and grades a voice-origin fallback with more than 102 turns", async () => {
  const id = await session();
  for (let position = 2; position < 150; position++)
    await db.operator`insert into interview_admin.voice_session_events(id,mock_id,user_id,environment,event_key,kind,payload) values(${crypto.randomUUID()},${id},${user},'test',${`turn-${position}`},'turn',${db.operator.json({ itemId: `turn-${position}`, position, role: position % 2 ? "user" : "assistant", content: "I would check permission changes.", serverStage: 2, interrupted: false, typed: false })})`;
  const result = await withCandidateIdentity(user, () =>
    voiceTextFallback(user, id),
  );
  const opened = await resume(
    request("/api/interview/resume", result.interview),
  );
  expect(opened.status).toBe(200);
  const checkpoint = await opened.json();
  expect(checkpoint.messages).toHaveLength(150);
  const response = await end(
    request("/api/interview/end", {
      ...result.interview,
      resumeToken: checkpoint.resumeToken,
      messages: checkpoint.messages,
      scene: { elements: [] },
    }),
  );
  expect(response.status).toBe(200);
  expect(mocks.grade.mock.calls[0][2].messages).toHaveLength(150);
  expect(mocks.reward).not.toHaveBeenCalled();
});
it("ends an early refunded drop without opening a free text interview", async () => {
  const id = await session();
  await db.operator`update interview_admin.voice_sessions set setup_at=now()-interval '1 minute',connected_at=now()-interval '50 seconds' where mock_id=${id}`;
  await expect(voiceTextFallback(user, id)).rejects.toMatchObject({
    status: 410,
  });
  const [row] =
    await db.operator`select state,refund_status,text_interview,ended_at from interview_admin.voice_sessions where mock_id=${id}`;
  expect(row).toMatchObject({
    state: "ending",
    refund_status: "early",
    text_interview: null,
  });
  expect(row.ended_at).toBeTruthy();
  expect(mocks.reward).not.toHaveBeenCalled();
});
