import { expect, it } from "vitest";
import { VoiceTranscript } from "./transcript";
it("waits for playback, excludes unheard words on interruption and ignores the later generated transcript", () => {
  const transcript = new VoiceTranscript();
  transcript.accept({
    type: "conversation.item.created",
    item: { id: "assistant", role: "assistant" },
  });
  expect(
    transcript.accept({
      type: "response.output_audio_transcript.done",
      item_id: "assistant",
      response_id: "response-1",
      transcript: "Heard words followed by unheard secret words.",
    }).turns,
  ).toEqual([]);
  const interrupted = transcript.accept({
    type: "input_audio_buffer.speech_started",
  }).turns;
  expect(interrupted).toHaveLength(1);
  expect(interrupted[0]).toMatchObject({
    interrupted: true,
    content: "[Interviewer reply interrupted]",
  });
  expect(JSON.stringify(transcript.live())).not.toContain("secret");
  expect(
    transcript.accept({
      type: "output_audio_buffer.stopped",
      response_id: "response-1",
    }).turns,
  ).toEqual([]);
  expect(
    transcript.accept({
      type: "response.output_audio_transcript.done",
      item_id: "assistant",
      transcript: "More unheard words",
    }).turns,
  ).toEqual([]);
});
it("keeps conversation order even when input transcription arrives after the interviewer output", () => {
  const transcript = new VoiceTranscript();
  transcript.accept({
    type: "conversation.item.added",
    item: { id: "candidate", role: "user" },
  });
  transcript.accept({
    type: "conversation.item.added",
    item: { id: "interviewer", role: "assistant" },
  });
  transcript.accept({
    type: "response.output_audio_transcript.done",
    item_id: "interviewer",
    response_id: "response-1",
    transcript: "How would you test revocations?",
  });
  const assistant = transcript.accept({
    type: "output_audio_buffer.stopped",
    response_id: "response-1",
  }).turns[0];
  const candidate = transcript.accept({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "candidate",
    transcript:
      "I filter the retrieved documents with the current permissions.",
  }).turns[0];
  expect(candidate.position).toBe(0);
  expect(assistant.position).toBe(1);
  expect(transcript.live().map((message) => message.role)).toEqual([
    "user",
    "assistant",
  ]);
});
it("handles playback stopping before transcription completion without losing or duplicating a turn", () => {
  const transcript = new VoiceTranscript();
  transcript.accept({
    type: "conversation.item.created",
    item: { id: "a", role: "assistant" },
  });
  expect(
    transcript.accept({ type: "output_audio_buffer.stopped" }).turns,
  ).toEqual([]);
  expect(
    transcript.accept({
      type: "response.output_audio_transcript.done",
      item_id: "a",
      transcript: "Which failure would you test?",
    }).turns,
  ).toHaveLength(1);
  expect(
    transcript.accept({ type: "output_audio_buffer.stopped" }).turns,
  ).toEqual([]);
});
it("tracks the last spoken answer until asynchronous transcription completes or fails", () => {
  const transcript = new VoiceTranscript();
  transcript.accept({
    type: "input_audio_buffer.speech_started",
    item_id: "last",
  });
  expect(transcript.hasPendingUser()).toBe(true);
  transcript.accept({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "last",
    transcript: "My final tradeoff is consistency over availability.",
  });
  expect(transcript.hasPendingUser()).toBe(false);
  transcript.accept({
    type: "input_audio_buffer.committed",
    item_id: "failed",
  });
  expect(transcript.hasPendingUser()).toBe(true);
  transcript.accept({
    type: "conversation.item.input_audio_transcription.failed",
    item_id: "failed",
  });
  expect(transcript.hasPendingUser()).toBe(false);
});
it("keeps typed answers and pacing controls in the same conversation and preserves unfinished user text", () => {
  const transcript = new VoiceTranscript();
  const typed = transcript.typed("I would use a permission-aware index.");
  expect(typed).toMatchObject({
    role: "user",
    typed: true,
    content: "I would use a permission-aware index.",
  });
  expect(transcript.typed("I've finished explaining.", "review")).toMatchObject(
    { source: "control", action: "review" },
  );
  transcript.accept({
    type: "conversation.item.input_audio_transcription.delta",
    item_id: "pending",
    delta: "My next point is",
  });
  expect(transcript.pendingUser()).toEqual(["My next point is"]);
});
it("extracts usage including cancelled responses and ASR separately without accepting audio as transcript", () => {
  const transcript = new VoiceTranscript();
  const result = transcript.accept({
    type: "response.done",
    response: {
      id: "r",
      status: "cancelled",
      usage: {
        input_token_details: {
          audio_tokens: 50,
          text_tokens: 20,
          cached_tokens_details: { audio_tokens: 10, text_tokens: 5 },
        },
        output_token_details: { audio_tokens: 25, text_tokens: 8 },
      },
    },
  });
  expect(result.usage).toMatchObject({
    audioIn: 50,
    cachedAudioIn: 10,
    cachedTextIn: 5,
    audioOut: 25,
  });
  expect(result.failed).toBe(false);
  expect(
    transcript.accept({
      type: "conversation.item.input_audio_transcription.completed",
      event_id: "usage-1",
      item_id: "u",
      transcript: "I would test stale permissions.",
      usage: { input_tokens: 12, output_tokens: 6 },
    }).transcriptionUsage,
  ).toMatchObject({ eventId: "usage-1", inputTokens: 12, outputTokens: 6 });
  transcript.accept({
    type: "response.output_audio.delta",
    item_id: "raw",
    delta: "base64-audio",
  });
  expect(JSON.stringify(transcript.live())).not.toContain("base64");
});
it("enforces the existing message cap and refuses a speaker change on an existing item", () => {
  const transcript = new VoiceTranscript();
  expect(() => transcript.typed("x".repeat(8001))).toThrow("length limit");
  transcript.accept({
    type: "conversation.item.created",
    item: { id: "id", role: "user" },
  });
  expect(() =>
    transcript.accept({
      type: "response.output_audio_transcript.done",
      item_id: "id",
      transcript: "Misattributed words",
    }),
  ).toThrow("changed speaker");
});
