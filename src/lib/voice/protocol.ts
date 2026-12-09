import { z } from "zod";
import { chatMessageSchema } from "@/lib/chat";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import { VOICE_TURN_CAP } from "./limits";
export const VOICE_PROBLEM = "enterprise-rag-assistant";
export const voiceStartInput = z.strictObject({
  mockId: z.uuid(),
  sdp: z.string().startsWith("v=0").max(65536),
  problemId: z.literal(VOICE_PROBLEM).default(VOICE_PROBLEM),
  level: z.literal("mid").default("mid"),
  durationMinutes: z
    .literal(INTERVIEW_LEVEL_CONFIG.mid.durationMinutes)
    .default(INTERVIEW_LEVEL_CONFIG.mid.durationMinutes),
});
export const voicePublicSchema = z.object({
  mode: z.literal("voice").default("voice"),
  mockId: z.uuid(),
  state: z.enum(["setting_up", "active", "text", "ending", "ended"]),
  startedAt: z.iso.datetime(),
  serverTime: z.iso.datetime(),
  deadlineAt: z.iso.datetime(),
  phaseIndex: z.number().int().min(0).max(4),
  voiceSeconds: z.number().int().nonnegative(),
  refundStatus: z.enum(["none", "early", "midcall"]),
  refundReviewRequired: z.boolean().optional(),
  mutedUntil: z.iso.datetime().nullable().optional(),
  transcript: z
    .object({
      count: z.number().int().nonnegative(),
      near: z.boolean(),
      full: z.boolean(),
    })
    .optional(),
});
export type VoicePublic = z.infer<typeof voicePublicSchema>;
export const voiceStartResult = voicePublicSchema.extend({
  answer: z.string().startsWith("v=0").max(65536),
});
export const voiceTurnSchema = chatMessageSchema
  .safeExtend({
    itemId: z.string().min(1).max(180),
    position: z
      .number()
      .int()
      .min(0)
      .max(VOICE_TURN_CAP - 1),
    revision: z.number().int().min(0).max(2000).default(0),
    segmentId: z.string().min(1).max(180).optional(),
    interrupted: z.boolean().default(false),
    typed: z.boolean().default(false),
  })
  .refine((turn) => !turn.interrupted || turn.role === "assistant", {
    message: "Only interviewer replies can be interrupted",
  });
export type VoiceTurn = z.infer<typeof voiceTurnSchema>;
const tokens = z.number().int().min(0).max(100_000_000);
export const voiceUsageSchema = z
  .strictObject({
    responseId: z.string().min(1).max(180),
    audioIn: tokens,
    cachedAudioIn: tokens,
    audioOut: tokens,
    textIn: tokens,
    cachedTextIn: tokens.default(0),
    textOut: tokens,
  })
  .refine(
    (value) =>
      value.cachedAudioIn <= value.audioIn &&
      value.cachedTextIn <= value.textIn,
  );
export const voiceEndInput = z.strictObject({
  reason: z.enum([
    "user_end",
    "idle",
    "deadline",
    "transcript_limit",
    "client_error",
    "dropped",
  ]),
});
export type VoiceEndReason = z.infer<typeof voiceEndInput>["reason"];
export const voiceActivityInput = z.strictObject({
  audio: z.boolean().default(false),
  muted: z.boolean().default(false),
});
export const voiceTranscriptionUsageSchema = z.strictObject({
  eventId: z.string().min(1).max(180),
  seconds: z.number().min(0).max(2100).optional(),
  inputTokens: tokens.default(0),
  outputTokens: tokens.default(0),
});
