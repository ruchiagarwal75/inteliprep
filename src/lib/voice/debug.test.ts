import { afterEach, expect, it, vi } from "vitest";
import { logVoiceDebug } from "./debug";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("logs OpenAI turn detection without other session fields", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const turnDetection = {
    type: "semantic_vad",
    eagerness: "low",
    create_response: true,
    interrupt_response: false,
  };
  logVoiceDebug(
    {
      type: "session.created",
      session: {
        client_secret: { value: "fixture-secret" },
        instructions: "Private instructions",
        audio: { input: { turn_detection: turnDetection } },
      },
    },
    false,
  );
  logVoiceDebug(
    {
      type: "session.updated",
      session: { audio: { input: { turn_detection: null } } },
    },
    false,
  );
  expect(log.mock.calls).toEqual([
    ["[voice-debug] session.created", { turn_detection: turnDetection }],
    ["[voice-debug] session.updated", { turn_detection: null }],
  ]);
});

it("logs turn timing, buffer IDs and the response reason without transcripts or error content", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  logVoiceDebug({ type: "input_audio_buffer.speech_started" }, true);
  vi.advanceTimersByTime(300);
  logVoiceDebug({ type: "input_audio_buffer.speech_stopped" }, false);
  logVoiceDebug(
    { type: "output_audio_buffer.cleared", response_id: "resp_1" },
    true,
  );
  logVoiceDebug(
    { type: "output_audio_buffer.stopped", response_id: "resp_2" },
    true,
  );
  logVoiceDebug(
    {
      type: "response.done",
      response: {
        status: "cancelled",
        status_details: {
          reason: "turn_detected",
          error: { message: "Private details" },
        },
        output: [{ transcript: "Private transcript" }],
      },
    },
    false,
  );
  logVoiceDebug(
    {
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "Private transcript",
    },
    false,
  );
  expect(log.mock.calls).toEqual([
    [
      "[voice-debug] input_audio_buffer.speech_started",
      { timestamp: "2026-12-10T12:00:00.000Z", interviewerPlaying: true },
    ],
    [
      "[voice-debug] input_audio_buffer.speech_stopped",
      { timestamp: "2026-12-10T12:00:00.300Z", interviewerPlaying: false },
    ],
    ["[voice-debug] output_audio_buffer.cleared", { response_id: "resp_1" }],
    ["[voice-debug] output_audio_buffer.stopped", { response_id: "resp_2" }],
    [
      "[voice-debug] response.done",
      { status: "cancelled", status_details: { reason: "turn_detected" } },
    ],
  ]);
});
