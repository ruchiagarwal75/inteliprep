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
it("restricts Clarify to direct answers and the allowed neutral lines", () => {
  const prompt = voiceInstructions();
  for (const rule of [
    "During clarification, only answer the candidate’s direct questions.",
    "Never ask your own questions, introduce a topic or push for more detail on anything, including permissions, scale, latency, storage, request flow or components.",
    "Give no examples, options or lists.",
    '"Okay."',
    '"Sounds good. Anything else?"',
    '"Up to you. What would you like to know?"',
    '"Sounds good. Go ahead and sketch your high-level design on the whiteboard and walk me through it."',
    'Candidate: "The user comes with a query, it goes to the server, the server fetches the data and sends the response." Bad: "Where do you enforce permissions?" Good: "Okay."',
    'Candidate: "So I have a user here, and I send the request to a server." Bad: "How does that server determine who the user is?" Good: "Go on."',
  ])
    expect(prompt).toContain(rule);
});

it("waits for a complete explanation and delegates design follow-ups to the review tool", () => {
  const prompt = voiceInstructions();
  for (const rule of [
    'while the candidate is explaining or drawing, reply only "Okay." or "Go on."',
    "Never ask your own probing questions.",
    "A pause or the end of a sentence does not finish a walkthrough.",
    "Call review_design only after Clarify",
    "Also call it if they ask what is next after Clarify.",
    'When calling review_design, say nothing or say only "Let me look at that."',
    "If the tool returns a question, ask it verbatim as exactly one question.",
    "Add no options, examples, or second question.",
    "say only the exact handoff and never call review_design on that turn, even if the stage just advanced.",
    "If it returns empty before the candidate has walked through any design, say only the exact high-level design handoff.",
    'If it returns empty after a walkthrough, ask "What would you like to go deeper on next?"',
    "Only the candidate’s own words raise a topic.",
    "Problem-statement requirements such as permissions, citations, documents or scale do not count.",
  ])
    expect(prompt).toContain(rule);
});
it("keeps interview internals out of spoken replies and restricts filler lines", () => {
  const prompt = voiceInstructions();
  for (const rule of [
    'Never mention internal reviews, tools, steps, waiting, notes, or how you are running the interview. The only spoken fillers are "Let me look at that." and these holding lines when requested. "Give me a moment." "Let me think about that." "One second, looking at your design."',
    `Bad: "I'm waiting on the review step that's already in progress, so I won't move ahead until that finishes." Good: "Let me look at that."`,
    `Bad: "I can't move to the next topic yet because that review step is still running." Good: "Okay."`,
    'Bad: "Let me think about how to keep the discussion moving in a clean, neutral way." Good: "Okay."',
  ])
    expect(prompt).toContain(rule);
});

it("starts with stable session configuration and no callable tools during Clarify", () => {
  vi.stubEnv("OPENAI_VOICE_API_KEY", "synthetic");
  vi.stubEnv("CRON_SECRET", "synthetic-cron-secret-for-voice-tests");
  const first = voiceSessionConfiguration(),
    second = voiceSessionConfiguration();
  expect(first).toEqual(second);
  expect(first.instructions).toBe(voiceInstructions());
  expect(first.tool_choice).toBe("none");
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
            create_response: false,
            interrupt_response: false,
          },
        },
      },
    });
  } finally {
    transport.mockRestore();
  }
});
