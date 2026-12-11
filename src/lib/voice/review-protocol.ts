import { z } from "zod";
import { VOICE_BOARD_LIMIT } from "./board-summary";

export const VOICE_REVIEW_LIMIT = 60;
export const VOICE_REVIEW_TIMEOUT_MS = 18000;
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

export function shouldReviewAnswer(text: string) {
  return (
    (text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0) >= 8
  );
}
