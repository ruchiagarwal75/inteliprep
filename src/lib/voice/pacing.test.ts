import { expect, it } from "vitest";
import { nextVoicePhase } from "./pacing";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import { voiceInstructions, VOICE_INTERVIEWER_PREFIX } from "./instructions";
import { getProblem } from "@/lib/problems";
import { createVoiceCall, voiceSessionConfiguration } from "./provider";
import { vi, afterEach } from "vitest";
afterEach(() => vi.unstubAllEnvs());
it("keeps the approved targets at thirty minutes and every minimum at four minutes or more", () => {
  for (const config of Object.values(INTERVIEW_LEVEL_CONFIG))
    expect(config.durationMinutes).toBe(30);
  const stages = INTERVIEW_LEVEL_CONFIG.mid.stages;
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
it("lets the voice candidate lead clarification and grounds later probes in their own design", () => {
  const prompt = voiceInstructions();
  for (const rule of [
    "The candidate drives clarification.",
    "During clarification, answer only what they ask, briefly, using configured facts.",
    "If a detail is unspecified, say so and let them make an assumption.",
    "never suggest what to ask about",
    "unless the candidate raised them first",
    'wait or say "Take your time."',
    '"Up to you. What would you like to know?"',
    "If they start designing without clarifying, let them proceed.",
    "Missing clarification is graded later.",
    "ask about choices the candidate has already described",
    "only as a private checklist for topics they already raised",
    "Never announce the checklist or introduce an unmentioned topic or component.",
  ])
    expect(prompt).toContain(rule);
  expect(prompt).not.toMatch(
    /Clarify the problem first|Explore their end-to-end path/u,
  );
  expect(prompt.match(/^.* Bad\. ".*" Good\. ".*"$/gmu)).toHaveLength(3);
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

it("asks Realtime to cap spoken replies and preserve turn-taking", async () => {
  vi.stubEnv("OPENAI_VOICE_API_KEY", "synthetic");
  vi.stubEnv("CRON_SECRET", "synthetic-cron-secret-for-voice-tests");
  const transport = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response("v=0\r\nmock-answer", {
      status: 201,
      headers: { Location: "/v1/realtime/calls/rtc_fixture" },
    }),
  );
  try {
    await expect(createVoiceCall("v=0\r\nmock-offer")).resolves.toMatchObject({
      callId: "rtc_fixture",
    });
    expect(transport).toHaveBeenCalledTimes(1);
    const form = transport.mock.calls[0][1]?.body;
    if (!(form instanceof FormData)) throw Error("Expected call setup form");
    expect(JSON.parse(String(form.get("session")))).toMatchObject({
      max_output_tokens: 1000,
      audio: {
        input: {
          turn_detection: {
            type: "semantic_vad",
            eagerness: "medium",
            create_response: true,
            interrupt_response: false,
          },
        },
      },
    });
  } finally {
    transport.mockRestore();
  }
});
