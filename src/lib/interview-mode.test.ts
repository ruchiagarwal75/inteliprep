import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { InterviewScorecard } from "@/components/interview-scorecard";
import { scorecardFixture } from "./fixtures/scorecard-test";
import { withSessionContext } from "./scorecard-calibration";
import { createInterviewTiming } from "./interview-timer";
import { scorecardSchema } from "./scorecard";
import {
  sessionCheckpointSchema,
  sealSession,
  unsealSession,
} from "./session-token";
it("uses explicit scorecard mode even when minimumSeconds would imply something else", () => {
  const base = withSessionContext(
    { ...scorecardFixture(), notScoredReason: "too_short" },
    createInterviewTiming(30, Date.parse(scorecardFixture().endedAt) - 300000),
    1,
    "voice",
  );
  if (!base.session) throw Error("Session context missing");
  const voice = {
    ...base,
    session: { ...base.session, mode: "voice" as const, minimumSeconds: 600 },
  };
  const text = {
    ...base,
    session: { ...base.session, mode: "text" as const, minimumSeconds: 900 },
  };
  const voiceHtml = renderToStaticMarkup(
    createElement(InterviewScorecard, { scorecard: voice }),
  );
  const textHtml = renderToStaticMarkup(
    createElement(InterviewScorecard, { scorecard: text }),
  );
  expect(voiceHtml).toContain("Voice interview");
  expect(voiceHtml).toContain('href="/mock"');
  expect(textHtml).not.toContain("Voice interview");
  expect(textHtml).toContain("Start a new interview");
});
it("carries voice and text mode through server grading context and sealed checkpoints", () => {
  const checkpoint = {
    id: crypto.randomUUID(),
    problemId: "enterprise-rag-assistant",
    level: "mid" as const,
    phaseIndex: 0,
    coveredCriteria: [],
  };
  for (const mode of ["voice", "text"] as const) {
    expect(unsealSession(sealSession({ ...checkpoint, mode })).mode).toBe(mode);
    const card = withSessionContext(
      scorecardFixture(),
      createInterviewTiming(
        30,
        Date.parse(scorecardFixture().endedAt) - 1000000,
      ),
      2,
      mode,
    );
    expect(card.session?.mode).toBe(mode);
  }
  expect(sessionCheckpointSchema.parse(checkpoint).mode).toBe("text");
  expect(
    sessionCheckpointSchema.parse({ ...checkpoint, voiceOrigin: true }).mode,
  ).toBe("voice");
});
it("defaults old text scorecards to text without inferring mode from scoring thresholds", () => {
  const card = withSessionContext(
    scorecardFixture(),
    createInterviewTiming(45, Date.parse(scorecardFixture().endedAt) - 1000000),
    2,
  );
  if (!card.session) throw Error("Session context missing");
  const { mode, ...session } = card.session;
  expect(mode).toBe("text");
  expect(
    scorecardSchema.parse({
      ...card,
      session: { ...session, minimumSeconds: 900 },
    }).session?.mode,
  ).toBe("text");
});
it("shows the explicit mode on a scored result as well as an unscored one", () => {
  const card = withSessionContext(
    scorecardFixture(),
    createInterviewTiming(30, Date.parse(scorecardFixture().endedAt) - 1000000),
    2,
    "voice",
  );
  const html = renderToStaticMarkup(
    createElement(InterviewScorecard, { scorecard: card }),
  );
  expect(html).toContain("Interview scorecard");
  expect(html).toContain("Voice interview");
  expect(html).toContain("Choose another mock");
});
