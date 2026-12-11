import { afterEach, expect, it, vi } from "vitest";
import { logVoiceDebug } from "./debug";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("logs OpenAI turn detection without other session fields", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T21:39:25.500"));
  const turnDetection = {
    type: "semantic_vad",
    eagerness: "medium",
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
    [
      `[voice-debug] 21:39:25.500 session.created turn_detection=${JSON.stringify(turnDetection)}`,
    ],
    ["[voice-debug] 21:39:25.500 session.updated turn_detection=null"],
  ]);
});

it("logs turn timing, buffer IDs and the response reason without transcripts or error content", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T21:39:26.561"));
  logVoiceDebug({ type: "input_audio_buffer.speech_started" }, true);
  vi.advanceTimersByTime(100);
  logVoiceDebug({ type: "input_audio_buffer.speech_stopped" }, false);
  vi.advanceTimersByTime(100);
  logVoiceDebug(
    { type: "response.created", response: { id: "resp_1" } },
    false,
  );
  logVoiceDebug(
    { type: "output_audio_buffer.started", response_id: "resp_1" },
    false,
  );
  logVoiceDebug(
    { type: "output_audio_buffer.cleared", response_id: "resp_1" },
    true,
  );
  vi.advanceTimersByTime(100);
  logVoiceDebug(
    { type: "output_audio_buffer.stopped", response_id: "resp_2" },
    true,
  );
  logVoiceDebug(
    {
      type: "response.done",
      response: {
        status: "incomplete",
        status_details: {
          reason: "max_output_tokens",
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
      "[voice-debug] 21:39:26.561 input_audio_buffer.speech_started interviewerPlaying=true",
    ],
    [
      "[voice-debug] 21:39:26.661 input_audio_buffer.speech_stopped interviewerPlaying=false",
    ],
    ["[voice-debug] 21:39:26.761 response.created response_id=resp_1"],
    [
      "[voice-debug] 21:39:26.761 output_audio_buffer.started response_id=resp_1",
    ],
    [
      "[voice-debug] 21:39:26.761 output_audio_buffer.cleared response_id=resp_1",
    ],
    [
      "[voice-debug] 21:39:26.861 output_audio_buffer.stopped response_id=resp_2",
    ],
    [
      "[voice-debug] 21:39:26.861 response.done status=incomplete reason=max_output_tokens",
    ],
  ]);
});
