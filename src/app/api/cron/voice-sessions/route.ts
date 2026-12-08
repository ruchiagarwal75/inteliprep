import { timingSafeEqual } from "node:crypto";
import { cleanupVoiceSessions } from "@/lib/voice/cleanup";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32)
    return Response.json(
      { error: "Voice cleanup is not configured." },
      { status: 503 },
    );
  const actual = Buffer.from(request.headers.get("authorization") ?? ""),
    expected = Buffer.from(`Bearer ${secret}`);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const result = await cleanupVoiceSessions();
    return Response.json(result, {
      status: result.failed ? 503 : 200,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return Response.json(
      { error: "Voice cleanup will be retried." },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
