import "server-only";
import { requireVoiceEnabled } from "./config";
import { ApiRequestError, withApiRequest } from "@/lib/api-request";
import { currentCandidateId } from "@/lib/candidate-context";
export function voiceUserId() {
  const id = currentCandidateId();
  if (!id) throw new ApiRequestError("Sign in to continue.", 401);
  return id;
}
export function voiceApi(
  kind: "voiceStart" | "voiceEvent" | "voiceReview" | "end",
  route: string,
  handler: (request: Request) => Promise<Response>,
) {
  const run = withApiRequest(kind, route, handler);
  return async (request: Request) => {
    try {
      requireVoiceEnabled();
      return await run(request);
    } catch (cause) {
      if (cause instanceof ApiRequestError)
        return Response.json(
          { error: cause.message },
          {
            status: cause.status,
            headers: { "Cache-Control": "private, no-store" },
          },
        );
      throw cause;
    }
  };
}
