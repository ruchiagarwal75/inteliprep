import { z } from "zod";
import { LEGACY_UNTIMED_INTERVIEW_MINUTES } from "@/lib/interview-duration";
import { boundedChatDraft } from "@/lib/chat-draft";
import { voiceTurnSchema } from "./voice/protocol";
import {
  interviewStartSchema,
  type InterviewStart,
} from "@/lib/interview-selection";
import { interviewPhaseSchema } from "@/lib/interview-phase";
import { chatMessageSchema } from "@/lib/chat";
import { sceneSchema } from "@/lib/scene";
import { scorecardSchema, type Scorecard } from "@/lib/scorecard";
import {
  interviewEndRequestSchema,
  voiceInterviewEndRequestSchema,
} from "@/lib/interview-end";
import { VOICE_TURN_CAP } from "./voice/limits";
import { serverClockOffset } from "@/lib/interview-timer";
import { pendingChatReplySchema } from "@/lib/pending-chat-reply";
import { interviewRecoveryFailureSchema } from "@/lib/interview-recovery";
import {
  captureWhiteboard,
  type WhiteboardScene,
} from "@/lib/whiteboard-snapshot";

const nativeSceneShape = z.object({
  elements: z.array(
    z
      .object({
        id: z.string().min(1),
        type: z.enum([
          "rectangle",
          "diamond",
          "ellipse",
          "arrow",
          "line",
          "freedraw",
          "text",
          "image",
          "frame",
          "magicframe",
          "embeddable",
          "iframe",
          "selection",
        ]),
        x: z.number().finite(),
        y: z.number().finite(),
        width: z.number().finite(),
        height: z.number().finite(),
      })
      .passthrough(),
  ),
  appState: z.object({
    viewBackgroundColor: z.string(),
    scrollX: z.number().finite().optional(),
    scrollY: z.number().finite().optional(),
    zoom: z.object({ value: z.number().finite().positive() }).optional(),
  }),
  files: z.record(
    z.string(),
    z
      .object({
        id: z.string(),
        dataURL: z.string().startsWith("data:image/"),
        mimeType: z.string(),
        created: z.number(),
      })
      .passthrough(),
  ),
});
// Keep native properties (points, bindings, styles, file contents) rather than the lossy LLM scene.
const nativeSceneSchema = z.custom<WhiteboardScene>(
  (value) => nativeSceneShape.safeParse(value).success,
);
export const savedInterviewSchema = z
  .object({
    version: z.literal(1),
    voice: z
      .object({
        source: z.literal("client_reported"),
        turns: z.array(voiceTurnSchema).max(VOICE_TURN_CAP),
      })
      .optional(),
    id: z.uuid(),
    revision: z.uuid(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    clockOffsetMs: z.number().finite().default(0),
    interview: interviewStartSchema,
    phase: interviewPhaseSchema,
    messages: z.array(chatMessageSchema).min(1).max(VOICE_TURN_CAP),
    pendingReply: pendingChatReplySchema.optional(),
    recoveredMessages: z
      .array(z.string().max(8_000))
      .max(VOICE_TURN_CAP)
      .optional(),
    transcriptConflict: z.boolean().optional(),
    recoveryFailure: interviewRecoveryFailureSchema.optional(),
    closedWithoutScoring: z.boolean().optional(),
    whiteboard: nativeSceneSchema,
    previousScene: sceneSchema.optional(),
    previousImageFingerprint: z.string().optional(),
    pacingCapture: z
      .object({ scene: sceneSchema, fingerprint: z.string().optional() })
      .optional(),
    hasEnded: z.boolean(),
    draftText: z.string().transform(boundedChatDraft).default(""),
    endedAt: z.iso.datetime().optional(),
    gradingError: z.string().max(1_000).optional(),
    endRequest: z
      .union([interviewEndRequestSchema, voiceInterviewEndRequestSchema])
      .optional(),
    scorecard: scorecardSchema.optional(),
  })
  .refine(
    (saved) =>
      saved.id === saved.interview.sessionId &&
      ((saved.messages.length <= 102 &&
        (saved.endRequest?.messages.length ?? 0) <= 102) ||
        saved.voice ||
        saved.interview.mode === "voice" ||
        // Older voice fallbacks carried a 30-minute clock but no mode.
        (saved.interview.mode === undefined &&
          saved.interview.timing?.durationMinutes === 30)) &&
      (!saved.scorecard || saved.hasEnded) &&
      (!saved.closedWithoutScoring ||
        (saved.hasEnded && !saved.scorecard && !saved.endRequest)) &&
      (!saved.pendingReply ||
        saved.messages[saved.pendingReply.messageIndex]?.role === "user"),
    { message: "Invalid saved interview state" },
  );
export type SavedInterview = z.infer<typeof savedInterviewSchema>;
export type InterviewSaveUpdate = Partial<
  Pick<
    SavedInterview,
    | "phase"
    | "messages"
    | "pendingReply"
    | "recoveredMessages"
    | "transcriptConflict"
    | "recoveryFailure"
    | "closedWithoutScoring"
    | "previousScene"
    | "previousImageFingerprint"
    | "pacingCapture"
    | "hasEnded"
    | "endRequest"
    | "scorecard"
    | "draftText"
    | "endedAt"
    | "gradingError"
    | "voice"
  >
> & { resumeToken?: string };
export type SavedInterviewSummary = Pick<
  SavedInterview,
  "id" | "createdAt" | "updatedAt" | "hasEnded" | "closedWithoutScoring"
> & {
  problemId: string;
  level: InterviewStart["level"];
  hasScorecard: boolean;
  signal?: Scorecard["signal"];
  averageScore?: number;
  elapsedSeconds: number;
  timing?: InterviewStart["timing"];
  clockOffsetMs?: number;
  gradingError?: string;
};

export function newSavedInterview(
  interview: InterviewStart,
  scene: WhiteboardScene,
): SavedInterview {
  const now = new Date().toISOString();
  return {
    version: 1,
    id: interview.sessionId,
    revision: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    clockOffsetMs: serverClockOffset(interview.serverTime),
    interview,
    phase: interview.phase,
    messages: [interview.openingMessage],
    whiteboard: captureWhiteboard(scene),
    hasEnded: false,
    draftText: "",
  };
}

export function updateSavedInterview(
  saved: SavedInterview,
  update: InterviewSaveUpdate,
  scene: WhiteboardScene,
): SavedInterview {
  const { resumeToken, ...changes } = update;
  return {
    ...saved,
    ...changes,
    draftText: boundedChatDraft(changes.draftText ?? saved.draftText),
    revision: crypto.randomUUID(),
    updatedAt: new Date().toISOString(),
    interview: resumeToken
      ? { ...saved.interview, resumeToken }
      : saved.interview,
    whiteboard: captureWhiteboard(scene),
  };
}

export function savedInterviewSummary(
  saved: SavedInterview,
): SavedInterviewSummary {
  return {
    id: saved.id,
    createdAt: saved.createdAt,
    updatedAt: saved.updatedAt,
    hasEnded: saved.hasEnded,
    closedWithoutScoring: saved.closedWithoutScoring,
    timing: saved.interview.timing,
    clockOffsetMs: saved.clockOffsetMs,
    problemId: saved.interview.problemId,
    level: saved.interview.level,
    hasScorecard: Boolean(saved.scorecard),
    signal: saved.scorecard?.signal,
    averageScore: saved.scorecard?.areas.some((area) => area.score !== null)
      ? saved.scorecard.areas.reduce(
          (total, area) => total + (area.score ?? 0),
          0,
        ) / saved.scorecard.areas.filter((area) => area.score !== null).length
      : undefined,
    elapsedSeconds: Math.min(
      saved.scorecard?.session?.allowedSeconds ??
        (saved.interview.timing?.durationMinutes ??
          LEGACY_UNTIMED_INTERVIEW_MINUTES) * 60,
      saved.scorecard?.session?.elapsedSeconds ??
        Math.max(
          0,
          Math.round(
            (Date.parse(
              saved.scorecard?.endedAt ?? saved.endedAt ?? saved.updatedAt,
            ) -
              Date.parse(saved.interview.timing?.startedAt ?? saved.createdAt) +
              (saved.interview.timing && !saved.scorecard
                ? saved.clockOffsetMs
                : 0)) /
              1000,
          ),
        ),
    ),
    gradingError: saved.gradingError,
  };
}
