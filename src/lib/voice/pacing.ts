import { INTERVIEW_STAGE_NAMES } from "@/lib/interview-stage-names";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import {
  createInterviewTiming,
  type InterviewDuration,
} from "@/lib/interview-timer";
import { stageTimeGate } from "@/lib/stage-clock";

export function voicePhaseTitle(index: number) {
  return INTERVIEW_STAGE_NAMES[index] ?? "Interview";
}
/** Soft gates run between finished candidate turns. The overall deadline stays fixed. */
export function nextVoicePhase(
  state: {
    phaseIndex: number;
    enteredAt: number;
    startedAt: number;
    durationMinutes?: InterviewDuration;
  },
  ready: boolean,
  now = Date.now(),
) {
  const gate = stageTimeGate(state.phaseIndex, ready, {
    timing: createInterviewTiming(
      state.durationMinutes ?? INTERVIEW_LEVEL_CONFIG.mid.durationMinutes,
      state.startedAt,
    ),
    enteredAt: new Date(state.enteredAt).toISOString(),
    level: "mid",
    now,
  });
  return gate.wrap ? 4 : state.phaseIndex + Number(gate.advance);
}
