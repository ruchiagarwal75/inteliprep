import "server-only";
import { ApiRequestError } from "@/lib/api-request";

export function voiceEnabled() {
  return process.env.VOICE_MOCK_ENABLED === "true";
}
export function requireVoiceEnabled() {
  if (!voiceEnabled()) throw new ApiRequestError("Not found.", 404);
}
