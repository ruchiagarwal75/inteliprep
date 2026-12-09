import type { InterviewLevel } from "@/lib/interview-selection";

const standardInterview = {
  durationMinutes: 30,
  stages: [
    { target: 240, min: 240, max: 300 },
    { target: 360, min: 240, max: 480 },
    { target: 560, min: 420, max: 700 },
    { target: 400, min: 300, max: 500 },
    { target: 240, min: 240, max: Infinity },
  ],
} as const;

export const INTERVIEW_LEVEL_CONFIG = {
  mid: standardInterview,
  senior: standardInterview,
  staff: standardInterview,
} satisfies Record<InterviewLevel, unknown>;

export const LEGACY_UNTIMED_INTERVIEW_MINUTES = 45;
