import "server-only";
import { z } from "zod";
import { withPlayer } from "@/lib/play/database";
import { ApiRequestError } from "@/lib/api-request";
import { ownedVoiceSession, stopVoiceSession, voiceMessages } from "./store";
import { sceneSchema } from "@/lib/scene";
import { diagramImageSchema } from "@/lib/diagram-image";
import { chatMessageSchema } from "@/lib/chat";
import { getProblem } from "@/lib/problems";
import { gradeInterview } from "@/lib/interview-grading";
import { withSessionContext } from "@/lib/scorecard-calibration";
import { withDiagramConsistency } from "@/lib/scorecard-diagram";
import { scorecardSchema } from "@/lib/scorecard";
import { createInterviewTiming } from "@/lib/interview-timer";
import { isCandidateEvidence } from "@/lib/candidate-evidence";
import { VOICE_TURN_CAP } from "./limits";
export const voiceBoardInput = z
  .strictObject({
    scene: sceneSchema.optional(),
    diagramImage: diagramImageSchema.optional(),
  })
  .refine(
    (value) =>
      !value.diagramImage ||
      value.scene?.elements.some((element) => !element.isDeleted),
    { message: "Whiteboard images require a current scene" },
  );
const frozenSchema = voiceBoardInput.safeExtend({
  messages: z.array(chatMessageSchema).min(1).max(VOICE_TURN_CAP),
  endedAt: z.iso.datetime(),
  stageCount: z.number().int().nonnegative(),
});
/** Server receipts determine timing and stage evidence. Browser turns remain labelled as such. */
export async function voiceAnsweredStages(
  sql: Parameters<typeof ownedVoiceSession>[0],
  id: string,
) {
  return (await voiceAnsweredStageIndexes(sql, id)).length;
}
export async function voiceAnsweredStageIndexes(
  sql: Parameters<typeof ownedVoiceSession>[0],
  id: string,
) {
  const rows =
    await sql`select payload from interview_admin.voice_session_events where mock_id=${id} and kind='turn' and payload->>'role'='user'`;
  return [
    ...new Set(
      rows
        .filter((row) =>
          isCandidateEvidence(chatMessageSchema.parse(row.payload)),
        )
        .map(
          (row) =>
            z
              .object({ serverStage: z.number().int().min(0).max(4) })
              .parse(row.payload).serverStage,
        ),
    ),
  ];
}
export async function gradeVoiceInterview(
  userId: string,
  id: string,
  body: unknown,
  signal?: AbortSignal,
) {
  const board = voiceBoardInput.parse(body),
    problem = getProblem("enterprise-rag-assistant");
  if (!problem)
    throw new ApiRequestError("Interview configuration unavailable.", 503);
  await stopVoiceSession(userId, id, "user_end");
  const frozen = await withPlayer(userId, async (sql) => {
    const row = await ownedVoiceSession(sql, userId, id);
    if (row.text_interview)
      throw new ApiRequestError(
        "End this interview from the text workspace.",
        409,
      );
    if (row.scorecard)
      return {
        kind: "cached" as const,
        card: voiceScorecard(row.scorecard),
      };
    const [busy] =
      await sql`select 1 from interview_admin.voice_sessions where mock_id=${id} and grading_claimed_at>now()-interval '4 minutes'`;
    if (busy)
      throw new ApiRequestError(
        "The scorecard is already being prepared. Please retry shortly.",
        409,
      );
    const messages = await voiceMessages(sql, userId, id);
    const snapshot = row.frozen_evidence
      ? frozenSchema.parse(row.frozen_evidence)
      : frozenSchema.parse({
          ...board,
          messages: messages.length
            ? messages
            : [
                {
                  role: "assistant",
                  content: problem.levels.mid.openingMessage,
                },
              ],
          endedAt: new Date(
            Math.min(
              row.ended_at?.getTime() ?? Date.now(),
              row.setup_at.getTime() + row.duration_minutes * 60000,
            ),
          ).toISOString(),
          stageCount: await voiceAnsweredStages(sql, id),
        });
    const [claim] = await sql<
      { claim: string }[]
    >`update interview_admin.voice_sessions set frozen_evidence=${sql.json(snapshot)},ended_at=${snapshot.endedAt},state='ending',grading_claimed_at=clock_timestamp() where mock_id=${id} returning grading_claimed_at::text as claim`;
    return {
      kind: "claimed" as const,
      snapshot,
      claim: claim.claim,
      timing: createInterviewTiming(
        row.duration_minutes,
        row.setup_at.getTime(),
      ),
    };
  });
  if (frozen.kind === "cached") return frozen.card;
  try {
    const card = withSessionContext(
      withDiagramConsistency(
        await gradeInterview(
          problem,
          "mid",
          frozen.snapshot,
          frozen.snapshot.endedAt,
          signal,
          {
            timing: frozen.timing,
            answeredStageCount: frozen.snapshot.stageCount,
            mode: "voice",
          },
        ),
        frozen.snapshot,
        problem.track,
      ),
      frozen.timing,
      frozen.snapshot.stageCount,
      "voice",
    );
    await withPlayer(userId, async (sql) => {
      const rows =
        await sql`update interview_admin.voice_sessions set scorecard=${sql.json(card)},state='ended',grading_claimed_at=null where mock_id=${id} and grading_claimed_at=${frozen.claim}::timestamptz returning mock_id`;
      if (!rows.length)
        throw new ApiRequestError(
          "A newer grading attempt owns this scorecard. Please reload.",
          409,
        );
    });
    return card;
  } catch (cause) {
    await withPlayer(
      userId,
      (sql) =>
        sql`update interview_admin.voice_sessions set grading_claimed_at=null where mock_id=${id} and grading_claimed_at=${frozen.claim}::timestamptz`,
    );
    throw cause;
  }
}
function voiceScorecard(value: unknown) {
  const card = scorecardSchema.parse(value);
  return {
    ...card,
    session: card.session
      ? { ...card.session, mode: "voice" as const }
      : undefined,
  };
}
