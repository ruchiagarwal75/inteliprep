import "server-only";
import { z } from "zod";
import { unsealSession } from "../session-token";
import {
  chatTurnRequestSchema,
  voiceChatTurnRequestSchema,
} from "../chat-turn";
import {
  interviewEndRequestSchema,
  voiceInterviewEndRequestSchema,
} from "../interview-end";
function voiceCheckpoint(body: unknown) {
  const input = z.object({ resumeToken: z.string().max(8000) }).safeParse(body);
  if (!input.success) return false;
  try {
    return unsealSession(input.data.resumeToken).voiceOrigin === true;
  } catch {
    return false;
  }
}
// The wire shape and ordinary text validation stay unchanged. Only an
// authenticated server checkpoint permits the larger voice-origin history.
export function parseInterviewTurn(body: unknown) {
  return (
    voiceCheckpoint(body) ? voiceChatTurnRequestSchema : chatTurnRequestSchema
  ).safeParse(body);
}
export function parseInterviewEnd(body: unknown) {
  return (
    voiceCheckpoint(body)
      ? voiceInterviewEndRequestSchema
      : interviewEndRequestSchema
  ).safeParse(body);
}
