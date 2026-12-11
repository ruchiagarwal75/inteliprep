import { z } from "zod";
import { ApiRequestError, readJsonBody } from "@/lib/api-request";
import { voiceApi, voiceUserId } from "@/lib/voice/api";
import { reviewVoiceAnswer } from "@/lib/voice/review";
import { voiceReviewInput } from "@/lib/voice/review-protocol";

export const runtime = "nodejs";
export const maxDuration = 25;
export const POST = voiceApi(
  "voiceReview",
  "/api/voice/session/review",
  async (request) => {
    const id = z
      .uuid()
      .safeParse(new URL(request.url).pathname.split("/").at(-2));
    const input = voiceReviewInput.safeParse(
      await readJsonBody(request, 12000),
    );
    if (!id.success || !input.success)
      throw new ApiRequestError("Invalid design review request.", 400);
    return Response.json(
      await reviewVoiceAnswer(
        voiceUserId(),
        id.data,
        input.data,
        request.signal,
      ),
    );
  },
);
