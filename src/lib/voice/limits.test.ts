import { expect, it } from "vitest";
import { voiceTurnSchema } from "./protocol";
import { savedInterviewSchema } from "../saved-interview";
import { savedFixture } from "../fixtures/saved-interview-test";
import { createInterviewTiming } from "../interview-timer";
import { sealSession } from "../session-token";
import { parseInterviewEnd, parseInterviewTurn } from "./interview-input";
it("saves and reopens 200 voice turns and final grading evidence", () => {
  const saved = savedFixture();
  saved.interview.timing = createInterviewTiming(30);
  const turns = Array.from({ length: 200 }, (_, position) =>
    voiceTurnSchema.parse({
      itemId: `turn-${position}`,
      position,
      role: position % 2 ? "user" : "assistant",
      content: "Design evidence.",
    }),
  );
  saved.voice = { source: "client_reported", turns };
  saved.messages = turns.map(({ role, content }) => ({ role, content }));
  saved.endRequest = {
    sessionId: saved.id,
    problemId: saved.interview.problemId,
    level: "mid",
    messages: saved.messages,
  };
  expect(savedInterviewSchema.parse(saved).voice?.turns).toHaveLength(200);
  expect(
    voiceTurnSchema.safeParse({ ...turns[0], position: 200 }).success,
  ).toBe(false);
  expect(
    savedInterviewSchema.safeParse({
      ...saved,
      voice: { ...saved.voice, turns: [...turns, turns[0]] },
    }).success,
  ).toBe(false);
});
it("requires a signed voice checkpoint for larger end and chat counts while preserving text validation", () => {
  const id = crypto.randomUUID();
  const selection = {
    problemId: "enterprise-rag-assistant",
    level: "mid" as const,
  };
  const checkpoint = { ...selection, id, phaseIndex: 0, coveredCriteria: [] };
  const messages = Array.from({ length: 200 }, () => ({
    role: "user",
    content: "Evidence",
  }));
  const end = {
    ...selection,
    sessionId: id,
    messages,
    resumeToken: sealSession({ ...checkpoint, voiceOrigin: true }),
  };
  expect(parseInterviewEnd(end).success).toBe(true);
  expect(
    parseInterviewEnd({ ...end, resumeToken: sealSession(checkpoint) }).success,
  ).toBe(false);
  expect(parseInterviewEnd({ ...end, resumeToken: "invalid" }).success).toBe(
    false,
  );
  const turn = {
    ...selection,
    sessionId: id,
    resumeToken: end.resumeToken,
    turnId: crypto.randomUUID(),
    afterMessageCount: 180,
    message: { role: "user", content: "The next answer" },
  };
  expect(parseInterviewTurn(turn).success).toBe(true);
  expect(
    parseInterviewTurn({ ...turn, resumeToken: sealSession(checkpoint) })
      .success,
  ).toBe(false);
});
