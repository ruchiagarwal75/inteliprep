import { expect, it } from "vitest";
import {
  scoringEligibility,
  scoringElapsedSeconds,
} from "@/lib/scoring-eligibility";
import { createInterviewTiming } from "@/lib/interview-timer";
it("requires 15 minutes and evidence in two stages", () => {
  expect(scoringEligibility(899, 2)).toMatchObject({
    minimumSeconds: 900,
    eligible: false,
  });
  expect(scoringEligibility(900, 2).eligible).toBe(true);
  expect(scoringEligibility(900, 1)).toMatchObject({
    timeReady: true,
    stagesReady: false,
    eligible: false,
  });
});
it("bounds elapsed time to the fixed start and deadline", () => {
  const timing = createInterviewTiming(45, 0);
  expect(scoringElapsedSeconds(timing, new Date(899_999).toISOString())).toBe(
    899,
  );
  expect(scoringElapsedSeconds(timing, new Date(300000).toISOString())).toBe(
    300,
  );
  expect(scoringElapsedSeconds(timing, new Date(-1000).toISOString())).toBe(0);
  expect(scoringElapsedSeconds(timing, new Date(9999999).toISOString())).toBe(
    2700,
  );
});
