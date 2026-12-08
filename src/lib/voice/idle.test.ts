import { expect, it } from "vitest";
import { VoiceIdleClock } from "./idle";
it("allows five muted minutes without extending the deadline for repeated heartbeats", () => {
  const clock = new VoiceIdleClock(0);
  clock.mute(true, 1000);
  expect(clock.remaining(1000)).toBe(300);
  expect(clock.expired(121000)).toBe(false);
  clock.mute(true, 240000);
  expect(clock.mutedUntil).toBe(301000);
  expect(clock.remaining(300000)).toBe(1);
  expect(clock.expired(301000)).toBe(true);
});
it("restores the ordinary two-minute idle window on unmute, and audio resets it", () => {
  const clock = new VoiceIdleClock(0);
  expect(clock.expired(120000)).toBe(true);
  clock.mute(true, 120000);
  clock.mute(false, 300000);
  expect(clock.expired(419999)).toBe(false);
  expect(clock.expired(420000)).toBe(true);
  clock.audio(420000);
  expect(clock.expired(539999)).toBe(false);
});
