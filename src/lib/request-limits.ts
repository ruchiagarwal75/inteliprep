import "server-only";
import { createHmac } from "node:crypto";
import { anonymousIpNetwork } from "@/lib/ip-address";
import { currentCandidateId } from "@/lib/candidate-context";
import {
  usesSharedStore,
  redisNamespace,
  BetaUnavailableError,
} from "@/lib/beta-config";
import { redisCommand } from "@/lib/redis-rest";

export const REQUEST_LIMITS = {
  chat: [10, 120, 200],
  start: [3, 10, 10],
  end: [5, 20, 40],
  resume: [60, 1_000, 3_000],
  clientError: [30, 300, 1_000],
  viewer: [20, 50, 50],
  feedback: [5, 30, 60],
  mockInterest: [20, 100, 200],
  play: [120, 1200, 10000],
  guestStart: [3, 15, 30],
  guestSession: [2, 5, 10],
  guestPlay: [60, 600, 3000],
  guestPlayIp: [180, 1800, 6000],
  voiceStart: [3, 10, 20],
  voiceEvent: [180, 3000, 10000],
  voiceReview: [8, 120, 240],
} as const;
export type RequestKind = keyof typeof REQUEST_LIMITS;
type Counter = { count: number; expiresAt: number };
const state = globalThis as typeof globalThis & {
  inteliprepRequestCounters?: Map<string, Counter>;
};
const counters = (state.inteliprepRequestCounters ??= new Map());

/** Vercel sets this header; forwarded headers from local clients are untrusted. */
export function requestIdentity(request: Request, forceIp = false): string {
  const candidate = !forceIp && currentCandidateId();
  if (candidate) {
    const secret = process.env.INTERVIEW_RESUME_SECRET;
    if (usesSharedStore() && !secret) throw new BetaUnavailableError();
    return createHmac("sha256", secret ?? "local-development")
      .update(`candidate:${candidate}`)
      .digest("hex");
  }
  if (process.env.VERCEL !== "1") return "local";
  const ip = request.headers.get("x-vercel-forwarded-for")?.trim();
  const network = ip && anonymousIpNetwork(ip);
  if (!network) throw new BetaUnavailableError();
  const secret = process.env.INTERVIEW_RESUME_SECRET;
  if (!secret) throw new BetaUnavailableError();
  return createHmac("sha256", secret).update(network).digest("hex");
}

// Check all windows before incrementing, atomically across server instances.
const LIMIT_SCRIPT = `
local retry = 0
for i, key in ipairs(KEYS) do
  if tonumber(redis.call('GET', key) or '0') >= tonumber(ARGV[i * 2 - 1]) then
    retry = math.max(retry, redis.call('PTTL', key))
  end
end
if retry > 0 then return retry end
for i, key in ipairs(KEYS) do
  local count = redis.call('INCR', key)
  if count == 1 then redis.call('PEXPIRE', key, ARGV[i * 2]) end
end
return 0`;

export function requestLimitWindows(
  request: Request,
  kind: RequestKind,
  forceIp = false,
) {
  const identity = requestIdentity(request, forceIp);
  const prefix = `${redisNamespace()}:limit:${kind}:${identity}`;
  const windows: { key: string; limit: number; ms: number }[] = [
    { key: `${prefix}:minute`, limit: REQUEST_LIMITS[kind][0], ms: 60_000 },
    { key: `${prefix}:hour`, limit: REQUEST_LIMITS[kind][1], ms: 3_600_000 },
    { key: `${prefix}:day`, limit: REQUEST_LIMITS[kind][2], ms: 86_400_000 },
  ];
  // Shared cost ceiling is deliberately independent of client IP or interview IDs.
  if (kind === "chat" || kind === "end")
    windows.push({
      key: `${redisNamespace()}:limit:model:hour`,
      limit: 500,
      ms: 3_600_000,
    });
  if (kind === "chat" || kind === "end")
    windows.push({
      key: `${redisNamespace()}:limit:model:day`,
      limit: 2_000,
      ms: 86_400_000,
    });
  return windows;
}

export async function checkRequestLimit(
  request: Request,
  kind: RequestKind,
  forceIp = false,
): Promise<number> {
  // Local start quotas can be enabled explicitly for UI testing. Model-call limits remain active.
  if (
    kind === "start" &&
    process.env.NODE_ENV === "development" &&
    process.env.VERCEL !== "1" &&
    !usesSharedStore() &&
    process.env.INTELIPREP_DEV_START_LIMITS !== "on"
  )
    return 0;
  const windows = requestLimitWindows(request, kind, forceIp);
  if (usesSharedStore()) {
    const result = await redisCommand([
      "EVAL",
      LIMIT_SCRIPT,
      windows.length,
      ...windows.map((window) => window.key),
      ...windows.flatMap((window) => [window.limit, window.ms]),
    ]);
    if (typeof result !== "number" || result < 0 || !Number.isFinite(result))
      throw new BetaUnavailableError();
    return Math.ceil(result / 1_000);
  }
  const now = Date.now();
  for (const [key, counter] of counters)
    if (counter.expiresAt <= now) counters.delete(key);
  const retry = Math.max(
    0,
    ...windows.map(({ key, limit }) => {
      const counter = counters.get(key);
      return counter && counter.count >= limit ? counter.expiresAt - now : 0;
    }),
  );
  if (retry) return Math.ceil(retry / 1_000);
  if (counters.size > 10_000) throw new BetaUnavailableError();
  for (const { key, ms } of windows) {
    const counter = counters.get(key) ?? { count: 0, expiresAt: now + ms };
    counter.count++;
    counters.set(key, counter);
  }
  return 0;
}

/** A local creation failure must not consume a real-session quota. */
export function refundLocalStartLimit(request: Request) {
  for (const { key } of requestLimitWindows(request, "start")) {
    const counter = counters.get(key);
    if (counter) counter.count = Math.max(0, counter.count - 1);
  }
}
