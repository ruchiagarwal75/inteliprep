import { describe, expect, it } from "vitest";
import {
  savedInterviewSchema,
  savedInterviewSummary,
  updateSavedInterview,
} from "@/lib/saved-interview";
import { savedFixture } from "@/lib/fixtures/saved-interview-test";
import { createInterviewTiming } from "@/lib/interview-timer";
import {
  rectangleFixture,
  whiteboardFixture,
} from "@/lib/fixtures/whiteboard-test";
import type {
  ExcalidrawFreeDrawElement,
  ExcalidrawImageElement,
} from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import { PNG_FIXTURE } from "@/lib/fixtures/whiteboard-test";
import { captureScene } from "@/lib/scene-snapshot";
import { scorecardFixture } from "@/lib/fixtures/scorecard-test";
import type { NormalizedZoomValue } from "@excalidraw/excalidraw/types";

describe("browser session snapshots", () => {
  it("caps older untimed history at the default duration and preserves shorter attempts", () => {
    const saved = savedFixture();
    saved.createdAt = "2026-10-12T10:00:00.000Z";
    saved.interview.timing = undefined;
    saved.hasEnded = true;
    saved.scorecard = {
      ...scorecardFixture(),
      session: undefined,
      endedAt: "2026-10-12T15:12:15.000Z",
    };
    saved.updatedAt = "2026-10-13T18:00:00.000Z";
    expect(savedInterviewSummary(saved).elapsedSeconds).toBe(2700);
    saved.scorecard.endedAt = "2026-10-12T10:04:00.000Z";
    expect(savedInterviewSummary(saved).elapsedSeconds).toBe(240);
  });
  it.each([1, 30, 45, 60] as const)(
    "round-trips a %i-minute save and caps its duration at the original deadline",
    (minutes) => {
      const saved = savedFixture();
      const start = "2026-10-12T10:00:00.000Z";
      saved.interview.timing = createInterviewTiming(
        minutes,
        Date.parse(start),
      );
      expect(
        savedInterviewSchema.parse(JSON.parse(JSON.stringify(saved))).interview
          .timing,
      ).toEqual(saved.interview.timing);
      saved.updatedAt = "2026-10-12T15:12:15.000Z";
      expect(savedInterviewSummary(saved).elapsedSeconds).toBe(minutes * 60);
      saved.hasEnded = true;
      saved.endedAt = "2026-10-12T10:00:30.000Z";
      expect(savedInterviewSummary(saved).elapsedSeconds).toBe(30);
    },
  );
  it("preserves the larger transcript for voice fallbacks without expanding new text saves", () => {
    const saved = savedFixture();
    saved.messages = Array.from(
      { length: 103 },
      () => saved.interview.openingMessage,
    );
    expect(savedInterviewSchema.safeParse(saved).success).toBe(false);
    saved.interview.mode = "voice";
    expect(savedInterviewSchema.safeParse(saved).success).toBe(true);
    // Older voice fallbacks have a 30-minute clock and predate mode metadata.
    delete saved.interview.mode;
    expect(savedInterviewSchema.safeParse(saved).success).toBe(true);
  });
  it("aligns browser fallback timestamps with the server clock instead of counting clock drift as time used", () => {
    const saved = savedFixture();
    saved.interview.timing = {
      startedAt: "2026-10-12T10:00:00.000Z",
      deadlineAt: "2026-10-12T10:45:00.000Z",
      durationMinutes: 45,
    };
    saved.clockOffsetMs = -5 * 60_000;
    saved.updatedAt = "2026-10-12T10:05:30.000Z";
    expect(savedInterviewSummary(saved).elapsedSeconds).toBe(30);
  });
  it("preserves drafts, grading failures and viewport, including across older-save defaults", () => {
    const saved = savedFixture();
    const updated = updateSavedInterview(
      saved,
      {
        draftText: "I would retry identifier collisions.",
        gradingError: "Temporary grading failure",
      },
      {
        ...saved.whiteboard,
        appState: {
          ...saved.whiteboard.appState,
          scrollX: 110,
          scrollY: -90,
          zoom: { value: 1.2 as NormalizedZoomValue },
        },
      },
    );
    expect(savedInterviewSchema.parse(updated).draftText).toBe(
      "I would retry identifier collisions.",
    );
    expect(
      savedInterviewSchema.parse(updated).whiteboard.appState.zoom?.value,
    ).toBe(1.2);
    expect(savedInterviewSummary(updated).gradingError).toBe(
      "Temporary grading failure",
    );
    expect(
      savedInterviewSchema.parse({ ...saved, draftText: undefined }).draftText,
    ).toBe("");
  });
  it("summarizes completed scorecards using actual scores and a bounded elapsed duration", () => {
    const saved = savedFixture();
    const scorecard = scorecardFixture();
    saved.hasEnded = true;
    saved.scorecard = scorecard;
    scorecard.session = {
      mode: "text" as const,
      startedAt: saved.createdAt,
      elapsedSeconds: 240,
      allowedSeconds: 2700,
      limited: true,
      note: "Brief attempt",
    };
    expect(savedInterviewSummary(saved)).toMatchObject({
      signal: "yes",
      averageScore: 3,
      elapsedSeconds: 240,
      hasScorecard: true,
    });
    scorecard.areas[0].score = null;
    expect(savedInterviewSummary(saved).averageScore).toBe(3);
  });
  it("captures a started interview with its opening and opaque checkpoint", () => {
    const saved = savedFixture();
    expect(savedInterviewSchema.parse(saved)).toEqual(saved);
    expect(saved.id).toBe(saved.interview.sessionId);
    expect(saved.messages).toEqual([saved.interview.openingMessage]);
    expect(saved.interview.resumeToken).toBeTruthy();
  });
  it("isolates the board and preserves freehand strokes and image bytes", () => {
    const base = rectangleFixture();
    const stroke = {
      ...base,
      id: "stroke",
      type: "freedraw",
      points: [
        [0, 0],
        [20, 30],
      ],
      pressures: [0.2, 0.8],
      simulatePressure: false,
      lastCommittedPoint: null,
    } as ExcalidrawFreeDrawElement;
    const fileId = "file" as BinaryFileData["id"];
    const image = {
      ...base,
      id: "image",
      type: "image",
      fileId,
      status: "saved",
      scale: [1, 1],
      crop: null,
    } as ExcalidrawImageElement;
    const scene = whiteboardFixture([stroke, image]);
    scene.files = {
      [fileId]: {
        id: fileId,
        dataURL: PNG_FIXTURE as BinaryFileData["dataURL"],
        mimeType: "image/png",
        created: 1,
      },
    };
    const saved = updateSavedInterview(savedFixture(), {}, scene);
    expect(savedInterviewSchema.parse(saved).whiteboard).toEqual(scene);
    stroke.points[0][0] = 99;
    expect(saved.whiteboard.elements[0]).toMatchObject({
      points: [
        [0, 0],
        [20, 30],
      ],
    });
    expect(saved.whiteboard.files.file.dataURL).toBe(PNG_FIXTURE);
  });
  it("keeps turn baselines and pacing while an autosave captures newer drawing edits", () => {
    const saved = savedFixture();
    const previousScene = captureScene([
      { ...rectangleFixture(), id: "old", width: 1, height: 1 },
    ]);
    const afterTurn = updateSavedInterview(
      saved,
      {
        previousScene,
        previousImageFingerprint: "old-image",
        pacingCapture: { scene: previousScene, fingerprint: "old-image" },
      },
      saved.whiteboard,
    );
    const afterDrawing = updateSavedInterview(
      afterTurn,
      {},
      whiteboardFixture([{ ...rectangleFixture(), x: 30 }]),
    );
    expect(afterDrawing.previousScene).toEqual(previousScene);
    expect(afterDrawing.previousImageFingerprint).toBe("old-image");
    expect(afterDrawing.pacingCapture).toEqual(afterTurn.pacingCapture);
    expect(afterDrawing.whiteboard.elements[0].x).toBe(30);
    expect(afterDrawing.revision).not.toBe(afterTurn.revision);
  });
  it("replaces only the checkpoint when progress is saved", () => {
    const saved = savedFixture();
    const updated = updateSavedInterview(
      saved,
      { resumeToken: "new-checkpoint" },
      saved.whiteboard,
    );
    expect(updated.interview).toEqual({
      ...saved.interview,
      resumeToken: "new-checkpoint",
    });
    expect(savedInterviewSummary(updated)).toMatchObject({
      hasEnded: false,
      hasScorecard: false,
      level: "mid",
    });
  });
  it("rejects mismatched session IDs, malformed native data, and future versions", () => {
    const saved = savedFixture();
    for (const change of [
      { id: crypto.randomUUID() },
      { version: 2 },
      { whiteboard: { elements: [] } },
    ])
      expect(
        savedInterviewSchema.safeParse({ ...saved, ...change }).success,
      ).toBe(false);
  });
});
