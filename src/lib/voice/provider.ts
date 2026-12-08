import "server-only";
import { z } from "zod";
import { ApiRequestError } from "@/lib/api-request";
export function voiceProviderSettings() {
  const key = process.env.OPENAI_VOICE_API_KEY;
  if (!key?.trim() || (process.env.CRON_SECRET?.length ?? 0) < 32)
    throw new ApiRequestError(
      "Voice is not configured. Please contact the app owner.",
      503,
    );
  const model = z
    .string()
    .regex(/^[a-z0-9._-]{1,100}$/u)
    .parse(process.env.VOICE_REALTIME_MODEL || "gpt-realtime-2.1");
  const voice = z
    .enum([
      "alloy",
      "ash",
      "ballad",
      "coral",
      "echo",
      "sage",
      "shimmer",
      "verse",
      "marin",
      "cedar",
    ])
    .parse(process.env.VOICE_REALTIME_VOICE || "marin");
  return { key, model, voice };
}
export function voiceSessionConfiguration() {
  const { model, voice } = voiceProviderSettings();
  return {
    type: "realtime",
    model,
    output_modalities: ["audio"],
    max_output_tokens: 800,
    tracing: null,
    tools: [],
    instructions:
      "You are a senior engineer conducting an English system design interview. Ask one short question at a time. Never reveal a score or an answer. Wait for the candidate.\n\nProblem: enterprise RAG assistant. Level: Mid. Interview length: 30 minutes.",
    audio: {
      input: {
        transcription: {
          model: "gpt-4o-mini-transcribe",
          language: "en",
          prompt:
            "Technical vocabulary: RAG, embeddings, vector DB, reranker, chunking, BM25, Kafka, Redis, QPS, p99, sharding, idempotency.",
        },
        turn_detection: {
          type: "semantic_vad",
          eagerness: "low",
          create_response: true,
          interrupt_response: true,
        },
      },
      output: { voice },
    },
  };
}
/** Only the SDP answer reaches the browser. Credentials and provider call IDs stay server-side. */
export async function createVoiceCall(sdp: string) {
  const { key } = voiceProviderSettings();
  const form = new FormData();
  form.set("sdp", sdp);
  form.set("session", JSON.stringify(voiceSessionConfiguration()));
  const response = await fetch("https://api.openai.com/v1/realtime/calls", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  });
  if (!response.ok)
    throw new ApiRequestError(
      "Voice connection could not start. Your credit will be returned.",
      502,
    );
  const location = response.headers.get("Location") ?? "";
  const url = new URL(location, "https://api.openai.com");
  const match = /^\/v1\/realtime\/calls\/(rtc_[A-Za-z0-9_-]+)$/u.exec(
    url.pathname,
  );
  if (url.origin !== "https://api.openai.com" || !match)
    throw new ApiRequestError(
      "Voice connection could not be confirmed. Your credit will be returned.",
      502,
    );
  const answer = await response.text();
  if (!answer.startsWith("v=0") || answer.length > 65536) {
    await hangupVoiceCall(match[1]);
    throw new ApiRequestError(
      "Voice connection returned an invalid answer.",
      502,
    );
  }
  return { answer, callId: match[1] };
}
export async function hangupVoiceCall(callId: string) {
  if (
    !/^rtc_[A-Za-z0-9_-]+$/u.test(callId) ||
    !process.env.OPENAI_VOICE_API_KEY
  )
    throw new ApiRequestError("Voice shutdown is unavailable.", 503);
  const response = await fetch(
    `https://api.openai.com/v1/realtime/calls/${callId}/hangup`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_VOICE_API_KEY}` },
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    },
  );
  if (!response.ok && response.status !== 404 && response.status !== 410)
    throw new ApiRequestError("Voice shutdown will be retried.", 503);
}
