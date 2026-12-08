import { z } from "zod";
import { voiceApi, voiceUserId } from "@/lib/voice/api";
import { ApiRequestError, readJsonBody } from "@/lib/api-request";
import { voiceEndInput } from "@/lib/voice/protocol";
import { voiceTextFallback } from "@/lib/voice/text-fallback";
import {
  connectVoiceSession,
  getVoiceSession,
  recordVoiceActivity,
  saveVoiceTurn,
  saveVoiceUsage,
  saveVoiceTranscriptionUsage,
  stopVoiceSession,
} from "@/lib/voice/store";
export const runtime = "nodejs";
function target(request: Request) {
  const parts = new URL(request.url).pathname.split("/");
  const id = z.uuid().safeParse(parts.at(-2));
  if (!id.success)
    throw new ApiRequestError("Invalid voice interview ID.", 400);
  return { id: id.data, action: parts.at(-1) };
}
export const GET = voiceApi(
  "voiceEvent",
  "/api/voice/session/state",
  async (request) => {
    const { id, action } = target(request);
    if (action !== "state") throw new ApiRequestError("Not found.", 404);
    return Response.json(await getVoiceSession(voiceUserId(), id));
  },
);
export const POST = voiceApi(
  "voiceEvent",
  "/api/voice/session/event",
  async (request) => {
    try {
      const { id, action } = target(request),
        user = voiceUserId();
      const body = await readJsonBody(request, 40000);
      switch (action) {
        case "fallback":
          z.strictObject({}).parse(body);
          return Response.json(await voiceTextFallback(user, id));
        case "connected":
          z.strictObject({}).parse(body);
          return Response.json(await connectVoiceSession(user, id));
        case "end":
          return Response.json(
            await stopVoiceSession(user, id, voiceEndInput.parse(body).reason),
          );
        case "turns":
          return Response.json(await saveVoiceTurn(user, id, body));
        case "usage":
          return Response.json(await saveVoiceUsage(user, id, body));
        case "transcription-usage":
          return Response.json(
            await saveVoiceTranscriptionUsage(user, id, body),
          );
        case "activity":
          z.strictObject({ audio: z.literal(true) }).parse(body);
          return Response.json(await recordVoiceActivity(user, id));
        default:
          throw new ApiRequestError("Not found.", 404);
      }
    } catch (cause) {
      if (cause instanceof z.ZodError)
        throw new ApiRequestError("Invalid voice event.", 400);
      throw cause;
    }
  },
);
