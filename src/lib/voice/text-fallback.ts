import "server-only";
import { withPlayer } from "@/lib/play/database";
import { ownedVoiceSession, stopVoiceSession, voiceMessages } from "./store";
import { getProblem } from "@/lib/problems";
import { interviewStartSchema } from "@/lib/interview-selection";
import { insertSession } from "@/lib/interview-session-store";
import { interviewSessionCheckpoint } from "@/lib/interview-sessions";
import { createInterviewTiming } from "@/lib/interview-timer";
import {
  publishNewSession,
  openSharedSession,
} from "@/lib/shared-interview-session";
import { questionAtEnd } from "@/lib/open-question";
import { ApiRequestError } from "@/lib/api-request";
import { withInterviewSessionContext } from "@/lib/interview-session-context";
import { voiceAnsweredStageIndexes } from "./grading";
/** One mock, original clock and no new credit. Existing text APIs keep their wire contract. */
export async function voiceTextFallback(userId: string, id: string) {
  await stopVoiceSession(userId, id, "dropped");
  return withInterviewSessionContext(() =>
    withPlayer(userId, async (sql) => {
      const row = await ownedVoiceSession(sql, userId, id),
        problem = getProblem("enterprise-rag-assistant");
      if (!problem)
        throw new ApiRequestError("Interview configuration unavailable.", 503);
      if (row.refund_review_required)
        throw new ApiRequestError(
          "This call ended early. Automatic client-error refunds pause after two early refunds in 30 days. Your drawing and transcript are saved, and the app owner can review the credit. End this interview for an unscored result.",
          410,
        );
      if (row.refund_status === "early" || !row.connected_at)
        throw new ApiRequestError(
          "This early call ended and its credit was returned. Your drawing and transcript are saved. End this interview for an unscored result, or start another voice mock from Mock.",
          410,
        );
      if (row.frozen_evidence)
        throw new ApiRequestError(
          "This interview has ended. Retry its scorecard.",
          409,
        );
      const stored = await voiceMessages(sql, userId, id),
        messages = stored.length
          ? stored
          : [
              {
                role: "assistant" as const,
                content: problem.levels.mid.openingMessage,
              },
            ];
      if (row.text_interview)
        return {
          interview: interviewStartSchema.parse(row.text_interview),
          messages,
        };
      const stages = await voiceAnsweredStageIndexes(sql, id);
      insertSession({
        id,
        ownerUserId: userId,
        mode: "voice",
        problemId: problem.id,
        level: "mid",
        phaseIndex: row.phase_index,
        coveredCriteria: [],
        answeredStages: stages,
        timing: createInterviewTiming(
          row.duration_minutes,
          row.setup_at.getTime(),
        ),
        phaseEnteredAt: row.phase_entered_at.toISOString(),
        busy: false,
        updatedAt: Date.now(),
        transcript: { messages },
        openQuestion: questionAtEnd(
          messages.findLast((message) => message.role === "assistant")
            ?.content ?? "",
        ),
      });
      const checkpoint = interviewSessionCheckpoint(id, {
        problemId: problem.id,
        level: "mid",
      });
      const interview = interviewStartSchema.parse({
        mode: "voice",
        sessionId: id,
        problemId: problem.id,
        level: "mid",
        timing: checkpoint.timing,
        resumeToken: checkpoint.resumeToken,
        serverTime: checkpoint.serverTime,
        track: problem.track,
        stageNames: problem.phases.map((phase) => phase.title),
        phase: {
          id: problem.phases[checkpoint.phaseIndex].id,
          title: problem.phases[checkpoint.phaseIndex].title,
          position: checkpoint.phaseIndex + 1,
          total: 5,
        },
        openingMessage: {
          role: "assistant",
          content: problem.levels.mid.openingMessage,
        },
      });
      try {
        await publishNewSession(id);
      } catch {
        // Recover an already-published session if a prior response or SQL commit was lost.
        const existing = await openSharedSession(
          id,
          { problemId: problem.id, level: "mid" },
          checkpoint.resumeToken,
        );
        await existing.release();
      }
      await sql`update interview_admin.voice_sessions set state='text',text_interview=${sql.json(interview)} where mock_id=${id}`;
      return { interview, messages };
    }),
  );
}
