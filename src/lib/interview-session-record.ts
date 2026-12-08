import "server-only";
import { normalizeQuestionKeys } from "@/lib/normalize-question-keys";
import {
  getCachedSession,
  insertSession,
  type Session,
} from "@/lib/interview-session-store";
import type { SharedSessionRecord } from "@/lib/shared-session-record";

/** Snapshot progress without attempting a second local lock. */
export function exportSessionRecord(id: string): SharedSessionRecord {
  const session = getCachedSession(id);
  if (!session) throw new Error("Missing interview session");
  const {
    ownerUserId,
    problemId,
    level,
    phaseIndex,
    coveredCriteria,
    timing,
    ending,
  } = session;
  return structuredClone({
    checkpoint: {
      id,
      ownerUserId,
      ...(session.voiceOrigin ? { voiceOrigin: session.voiceOrigin } : {}),
      problemId,
      level,
      phaseIndex,
      coveredCriteria,
      timing,
      phaseEnteredAt: session.phaseEnteredAt,
      openQuestion: session.openQuestion,
      openQuestions: session.openQuestions,
      pendingDiagramComponents: session.pendingDiagramComponents,
      topicTurnCounts: session.topicTurnCounts,
      answeredStages: session.answeredStages,
      coveredTopics: session.coveredTopics,
      ending: ending
        ? { endedAt: ending.endedAt, snapshotHash: ending.snapshotHash }
        : undefined,
    },
    scorecard: ending?.scorecard,
    transcript: session.transcript,
  });
}

/** Called only with a shared lease. It may replace a crashed instance's stale busy flag. */
export function importSessionRecord(
  id: string,
  record: SharedSessionRecord,
  rollbackOwner?: Session,
): void {
  const { checkpoint, scorecard, transcript } = structuredClone(record);
  if (checkpoint.id !== id) throw new Error("Shared session mismatch");
  const existing = getCachedSession(id);
  if (rollbackOwner && existing !== rollbackOwner) return;
  const restored: Session = {
    ...checkpoint,
    ...normalizeQuestionKeys(checkpoint),
    updatedAt: Date.now(),
    busy: rollbackOwner?.busy ?? false,
    transcript,
    ending: checkpoint.ending ? { ...checkpoint.ending, scorecard } : undefined,
  };
  if (rollbackOwner) Object.assign(rollbackOwner, restored);
  else insertSession(restored);
}
