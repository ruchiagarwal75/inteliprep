import type { InterviewTiming } from "@/lib/interview-timer";
export const MIN_SCORED_STAGES = 2;
export const MIN_SCORED_SECONDS = 15 * 60;

export function scoringEligibility(
  elapsedSeconds: number,
  answeredStages?: number,
) {
  const timeReady = elapsedSeconds >= MIN_SCORED_SECONDS;
  const stagesReady =
    answeredStages === undefined || answeredStages >= MIN_SCORED_STAGES;
  return {
    minimumSeconds: MIN_SCORED_SECONDS,
    timeReady,
    stagesReady,
    eligible: timeReady && stagesReady,
  };
}
export function scoringElapsedSeconds(
  timing: InterviewTiming,
  endedAt: string,
) {
  return Math.max(
    0,
    Math.min(
      timing.durationMinutes * 60,
      Math.floor((Date.parse(endedAt) - Date.parse(timing.startedAt)) / 1000),
    ),
  );
}
