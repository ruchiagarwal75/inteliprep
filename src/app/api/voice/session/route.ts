import { voiceApi, voiceUserId } from "@/lib/voice/api";
import { readJsonBody, ApiRequestError } from "@/lib/api-request";
import { voiceStartInput } from "@/lib/voice/protocol";
import { startVoiceSession } from "@/lib/voice/store";
export const runtime = "nodejs";
export const maxDuration = 45;
export const POST = voiceApi(
  "voiceStart",
  "/api/voice/session",
  async (request) => {
    const parsed = voiceStartInput.safeParse(
      await readJsonBody(request, 100000),
    );
    if (!parsed.success)
      throw new ApiRequestError(
        "Only the 30 minute RAG Mid voice mock is available. A valid SDP offer is required.",
        400,
      );
    return Response.json(
      await startVoiceSession(
        voiceUserId(),
        parsed.data.mockId,
        parsed.data.sdp,
      ),
    );
  },
);
