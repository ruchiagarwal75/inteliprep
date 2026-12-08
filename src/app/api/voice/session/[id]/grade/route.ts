import { z } from "zod";
import { voiceApi, voiceUserId } from "@/lib/voice/api";
import { ApiRequestError, readJsonBody } from "@/lib/api-request";
import { gradeVoiceInterview } from "@/lib/voice/grading";
export const runtime = "nodejs";
export const maxDuration = 210;
export const POST = voiceApi(
  "end",
  "/api/voice/session/grade",
  async (request) => {
    try {
      const id = z
        .uuid()
        .parse(new URL(request.url).pathname.split("/").at(-2));
      return Response.json({
        scorecard: await gradeVoiceInterview(
          voiceUserId(),
          id,
          await readJsonBody(request, 4000000),
          request.signal,
        ),
      });
    } catch (cause) {
      if (cause instanceof z.ZodError)
        throw new ApiRequestError("Invalid final board.", 400);
      throw cause;
    }
  },
);
