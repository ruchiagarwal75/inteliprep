import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { GET, POST } from "@/app/api/cron/voice-sessions/route";
const cleanup = vi.hoisted(() => vi.fn());
vi.mock("@/lib/voice/cleanup", () => ({ cleanupVoiceSessions: cleanup }));
const secret = "synthetic-scheduler-secret-with-more-than-32-characters";
beforeEach(() => {
  vi.stubEnv("CRON_SECRET", secret);
  cleanup.mockReset().mockResolvedValue({ closed: 1, failed: 0 });
});
afterEach(() => vi.unstubAllEnvs());
it.each(["preview", "production"])(
  "accepts a QStash POST with forwarded bearer auth in %s",
  async (environment) => {
    vi.stubEnv("VERCEL_ENV", environment);
    const response = await POST(
      new Request("https://example.com/api/cron/voice-sessions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          "upstash-signature": "not-used-with-bearer-auth",
          "x-vercel-protection-bypass": "synthetic-bypass",
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ closed: 1, failed: 0 });
    expect(cleanup).toHaveBeenCalledOnce();
  },
);
it("rejects missing or wrong bearer auth, including signature and bypass headers alone", async () => {
  const attempts: HeadersInit[] = [
    {},
    { authorization: "Bearer wrong" },
    {
      "upstash-signature": "synthetic-signature",
      "x-vercel-protection-bypass": "synthetic-bypass",
    },
  ];
  for (const headers of attempts) {
    expect(
      (
        await POST(
          new Request("https://example.com/api/cron/voice-sessions", {
            method: "POST",
            headers,
          }),
        )
      ).status,
    ).toBe(401);
  }
  expect(cleanup).not.toHaveBeenCalled();
});
it("rejects missing configuration and keeps authenticated GET support", async () => {
  vi.stubEnv("CRON_SECRET", "");
  expect(
    (
      await POST(
        new Request("https://example.com/api/cron/voice-sessions", {
          method: "POST",
        }),
      )
    ).status,
  ).toBe(503);
  vi.stubEnv("CRON_SECRET", secret);
  expect(
    (
      await GET(
        new Request("https://example.com/api/cron/voice-sessions", {
          headers: { authorization: `Bearer ${secret}` },
        }),
      )
    ).status,
  ).toBe(200);
});
it("returns retryable failures so QStash can retry cleanup", async () => {
  cleanup
    .mockResolvedValueOnce({ closed: 0, failed: 1 })
    .mockRejectedValueOnce(Error("database unavailable"));
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await POST(
      new Request("https://example.com/api/cron/voice-sessions", {
        method: "POST",
        headers: { authorization: `Bearer ${secret}` },
      }),
    );
    expect(response.status).toBe(503);
  }
});
it("keeps the daily visitor cron but has no Vercel minute cron", async () => {
  const config = JSON.parse(await readFile("vercel.json", "utf8"));
  expect(config.crons).toEqual([
    { path: "/api/cron/visitor-ip-retention", schedule: "17 9 * * *" },
  ]);
});
