"use client";

import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import type { InterviewDuration } from "@/lib/interview-timer";

export function InterviewDurationPicker({
  value,
  regularMinutes = INTERVIEW_LEVEL_CONFIG.mid.durationMinutes,
  disabled,
  onChange,
}: {
  value: InterviewDuration;
  regularMinutes?: number;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const testModeAvailable =
    process.env.NODE_ENV === "development" &&
    process.env.NEXT_PUBLIC_ENABLE_TEST_INTERVIEWS === "1";
  if (!testModeAvailable)
    return (
      <div className="flex flex-col gap-1 text-sm">
        <span>Duration</span>
        <output aria-label="Duration">{regularMinutes} minutes</output>
      </div>
    );
  return (
    <label htmlFor="interview-duration" className="flex flex-col gap-1 text-sm">
      Duration
      <select
        id="interview-duration"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="bg-background border-border rounded-md border px-3 py-2 disabled:opacity-70"
      >
        <option value={regularMinutes}>{regularMinutes} minutes</option>
        <option value={1}>1 minute (test)</option>
      </select>
    </label>
  );
}
