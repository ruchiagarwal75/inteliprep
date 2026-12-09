import {
  interviewWrapUpSeconds,
  type InterviewTiming,
} from "@/lib/interview-timer";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import type { InterviewLevel } from "@/lib/interview-selection";
export type StageClock = {
  timing: InterviewTiming;
  level?: InterviewLevel;
  enteredAt: string;
  now?: number;
};
const LEGACY_STAGE_TIMES = [
  { min: 3, max: 8 },
  { min: 0, max: Infinity },
  { min: 8, max: 15 },
  { min: 6, max: 12 },
  { min: 0, max: Infinity },
] as const;
export function stageTimeGate(
  index: number,
  complete: boolean,
  clock?: StageClock,
) {
  if (!clock || clock.timing.durationMinutes === 1)
    return { advance: complete, wrap: false };
  const now = clock.now ?? Date.now();
  const { durationMinutes } = clock.timing;
  const remaining = Date.parse(clock.timing.deadlineAt) - now;
  if (remaining <= interviewWrapUpSeconds(durationMinutes, clock.level) * 1000)
    return { advance: false, wrap: true };
  if (durationMinutes !== 45 && durationMinutes !== 60) {
    const limits = INTERVIEW_LEVEL_CONFIG[clock.level ?? "mid"].stages[index];
    if (!limits || index >= 4) return { advance: false, wrap: false };
    const elapsed = (now - Date.parse(clock.enteredAt)) / 1000;
    return {
      advance: elapsed >= limits.min && (complete || elapsed >= limits.max),
      wrap: false,
    };
  }
  if (index >= 3) return { advance: false, wrap: false };
  if (index === 1) return { advance: complete, wrap: false };
  const scale = durationMinutes / 45;
  const elapsed = Math.max(0, now - Date.parse(clock.enteredAt));
  const limits = LEGACY_STAGE_TIMES[index];
  return {
    advance:
      elapsed >= limits.min * 60_000 * scale &&
      (complete || elapsed >= limits.max * 60_000 * scale),
    wrap: false,
  };
}
