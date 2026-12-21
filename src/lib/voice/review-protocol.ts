import { z } from "zod";
import { VOICE_BOARD_LIMIT } from "./board-summary";

export const VOICE_REVIEW_LIMIT = 60;
export const VOICE_REVIEW_TIMEOUT_MS = 18000;
export const VOICE_DESIGN_HANDOFF =
  "Sounds good. Go ahead and sketch your high-level design on the whiteboard and walk me through it.";
export const VOICE_HOLDING_LINES = [
  "Give me a moment.",
  "Let me think about that.",
  "One second, looking at your design.",
] as const;
export const VOICE_REVIEW_TOOL = {
  type: "function",
  name: "review_design",
  description:
    'Call after Clarify, when the candidate finishes a complete design explanation or asks what to cover next. Never call on the turn the candidate finishes clarifying. Say nothing or say only "Let me look at that." Returns one follow-up question or empty text.',
  parameters: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
} as const;
export const voiceReviewQuestion = z
  .string()
  .trim()
  .max(240)
  .regex(/^[^?\r\n—]+\?$/u);
export const voiceReviewInput = z.strictObject({
  turnId: z.string().min(1).max(180),
  boardSummary: z.string().max(VOICE_BOARD_LIMIT),
});
export const voiceReviewResult = z.object({
  question: voiceReviewQuestion.nullable(),
});

const completedResponse = z.object({
  status: z.literal("completed"),
  output: z.array(z.unknown()),
});
const reviewCall = z.object({
  type: z.literal("function_call"),
  name: z.literal(VOICE_REVIEW_TOOL.name),
  call_id: z.string().min(1).max(180),
});

export function completedReviewCalls(input: unknown) {
  const response = completedResponse.safeParse(input);
  if (!response.success) return [];
  return response.data.output.flatMap((item) => {
    const parsed = reviewCall.safeParse(item);
    return parsed.success ? [parsed.data.call_id] : [];
  });
}
