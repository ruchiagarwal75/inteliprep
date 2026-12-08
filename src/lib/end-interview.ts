import "server-only";
import { AiBudgetError } from "@/lib/ai-budget-config";
import { releaseMockBudget } from "@/lib/mock-budget";
import { deferReporting } from "@/lib/reporting-write";
import type { GradingProgressListener } from "@/lib/grading-progress";
import { APIError } from "openai";
import type { InterviewEndRequest } from "@/lib/interview-end";
import { getProblem } from "@/lib/problems";
import {
  acquireInterviewEnd,
  InterviewSessionError,
} from "@/lib/interview-sessions";
import { gradeInterview } from "@/lib/interview-grading";
import { withDiagramConsistency } from "@/lib/scorecard-diagram";
import { withSessionContext } from "@/lib/scorecard-calibration";
import { BetaUnavailableError } from "@/lib/beta-config";
import { logServerEvent } from "@/lib/server-events";
import { gradingFailureKind } from "@/lib/grading-failure";

export class InterviewGradingError extends Error {
  constructor(
    detail = "The grading service couldn't produce valid feedback. Retry scorecard; your answers and drawing are saved.",
  ) {
    super(`Your interview has ended. ${detail}`);
  }
}

export async function endInterview(
  request: InterviewEndRequest,
  signal?: AbortSignal,
  onFrozen?: () => Promise<void>,
  onProgress?: GradingProgressListener,
) {
  const problem = getProblem(request.problemId);
  if (!problem)
    throw new InterviewSessionError("Unknown interview problem", 404);
  signal?.throwIfAborted();
  const lease = acquireInterviewEnd(
    request.sessionId,
    request,
    {
      messages: request.messages,
      scene: request.scene,
      diagramImage: request.diagramImage,
    },
    request.resumeToken,
  );
  const startedAt = Date.now();
  try {
    await onFrozen?.();
    if (lease.scorecard) return lease.scorecard;
    if (!lease.snapshot) throw new Error("Missing ended interview evidence");
    const scorecard = withSessionContext(
      withDiagramConsistency(
        await gradeInterview(
          problem,
          request.level,
          lease.snapshot,
          lease.endedAt,
          signal,
          {
            timing: lease.timing,
            answeredStageCount: lease.answeredStageCount,
            onProgress,
            voiceOrigin: lease.voiceOrigin,
          },
        ),
        lease.snapshot,
        problem.track,
      ),
      lease.timing,
      lease.answeredStageCount,
      lease.voiceOrigin,
    );
    signal?.throwIfAborted();
    lease.complete(scorecard);
    deferReporting(() => releaseMockBudget(request.sessionId));
    logServerEvent({
      event: "grading_complete",
      route: "/api/interview/end",
      durationMs: Date.now() - startedAt,
    });
    return scorecard;
  } catch (cause) {
    // Log a diagnostic code, never provider headers, credentials, or evidence.
    logServerEvent(
      {
        event: "grading_failure",
        route: "/api/interview/end",
        kind: gradingFailureKind(cause),
        durationMs: Date.now() - startedAt,
      },
      cause,
    );
    if (cause instanceof BetaUnavailableError) throw cause;
    const detail =
      cause instanceof AiBudgetError
        ? cause.message
        : cause instanceof APIError &&
            (cause.status === 401 || cause.status === 403)
          ? "The grading service needs its server credentials checked. Your saved evidence is intact; retry after the server configuration is corrected."
          : cause instanceof APIError && cause.status === 429
            ? "The grading service is busy or has reached its usage limit. Your evidence is saved; retry later."
            : undefined;
    throw new InterviewGradingError(detail);
  } finally {
    lease.release();
  }
}
