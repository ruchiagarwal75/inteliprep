import { expect, it } from "vitest";
import { VOICE_LEVEL_CONFIG, nextVoicePhase } from "./pacing";
import { voiceInstructions, VOICE_INTERVIEWER_PREFIX } from "./instructions";
import { getProblem } from "@/lib/problems";
import { voiceSessionConfiguration } from "./provider";
import { vi, afterEach } from "vitest";
afterEach(() => vi.unstubAllEnvs());
it("keeps the approved targets at thirty minutes and every minimum at four minutes or more", () => {
  const stages = VOICE_LEVEL_CONFIG.mid.stages;
  expect(stages.map((s) => s.target)).toEqual([240, 360, 560, 400, 240]);
  expect(stages.reduce((sum, s) => sum + s.target, 0)).toBe(1800);
  expect(stages.every((s) => s.min >= 240)).toBe(true);
});
it("advances at natural turn boundaries, respects the minimum and reserves the last four minutes for wrap-up", () => {
  const stage = { phaseIndex: 0, enteredAt: 0, startedAt: 0 };
  expect(nextVoicePhase(stage, true, 239000)).toBe(0);
  expect(nextVoicePhase(stage, true, 240000)).toBe(1);
  expect(
    nextVoicePhase(
      { ...stage, phaseIndex: 2, enteredAt: 600000 },
      false,
      1160000,
    ),
  ).toBe(2);
  expect(
    nextVoicePhase(
      { ...stage, phaseIndex: 2, enteredAt: 600000 },
      false,
      1300000,
    ),
  ).toBe(3);
  expect(nextVoicePhase(stage, false, 1560000)).toBe(4);
});
it("keeps voice instructions stable and lean, derives facts without including rubric or reference answers", () => {
  const prompt = voiceInstructions(),
    problem = getProblem("enterprise-rag-assistant");
  expect(prompt).toBe(voiceInstructions());
  expect(prompt.startsWith(VOICE_INTERVIEWER_PREFIX)).toBe(true);
  expect(Buffer.byteLength(prompt)).toBeLessThan(6500);
  expect(prompt).not.toMatch(
    /—|private_rubric|estimateAnchors|redFlags|expectedDesign/u,
  );
  for (const fact of problem?.genai?.facts ?? [])
    expect(prompt).toContain(JSON.stringify(fact.answers.mid));
  const original = problem?.levels.mid.openingMessage;
  voiceInstructions();
  expect(
    getProblem("enterprise-rag-assistant")?.levels.mid.openingMessage,
  ).toBe(original);
});
it("uses the new prompt without enabling Phase B tools or varying the stable session configuration", () => {
  vi.stubEnv("OPENAI_VOICE_API_KEY", "synthetic");
  vi.stubEnv("CRON_SECRET", "synthetic-cron-secret-for-voice-tests");
  const first = voiceSessionConfiguration(),
    second = voiceSessionConfiguration();
  expect(first).toEqual(second);
  expect(first.instructions).toBe(voiceInstructions());
  expect(first.tools).toEqual([]);
});
