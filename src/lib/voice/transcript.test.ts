import { expect, it } from "vitest";
import { VoiceTranscript, VoiceTranscriptLimit } from "./transcript";
import { VOICE_TRANSCRIPTION_HINT } from "./transcription-hint";

it.each([
  VOICE_TRANSCRIPTION_HINT,
  VOICE_TRANSCRIPTION_HINT.split(": ")[1].toLowerCase().replaceAll(",", ""),
])(
  "drops transcription hint echoes from the saved and recovered transcript",
  (echo) => {
    const transcript = new VoiceTranscript();
    const item_id = "pause";
    transcript.accept({ type: "input_audio_buffer.committed", item_id });
    transcript.accept({
      type: "conversation.item.input_audio_transcription.delta",
      item_id,
      delta: "RAG",
    });
    expect(
      transcript.accept({
        type: "conversation.item.input_audio_transcription.completed",
        item_id,
        transcript: echo,
      }),
    ).toMatchObject({
      turns: [],
      type: "conversation.item.input_audio_transcription.failed",
    });
    expect(transcript.pendingUser()).toEqual([]);
    expect(transcript.hasPendingUser()).toBe(false);
    expect(transcript.live()).toEqual([]);
    expect(
      transcript.accept({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "answer",
        transcript: "The RAG retriever uses embeddings stored in a vector DB.",
      }).turns,
    ).toHaveLength(1);
  },
);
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
  expect(
    transcript.accept({ type: "input_audio_buffer.speech_started" }).turns,
  ).toEqual([]);
  const interrupted = transcript.accept({
    type: "output_audio_buffer.cleared",
    response_id: "response-1",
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
    type: "conversation.item.input_audio_transcription.delta",
    item_id: "failed",
    delta: "Discard this partial transcription.",
  });
  const failure = transcript.accept({
    type: "conversation.item.input_audio_transcription.failed",
    item_id: "failed",
  });
  expect(failure.turns).toEqual([]);
  expect(transcript.hasPendingUser()).toBe(false);
  expect(transcript.pendingUser()).toEqual([]);
  expect(transcript.live().map((turn) => turn.content)).toEqual([
    "My final tradeoff is consistency over availability.",
  ]);
  expect(
    transcript.accept({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "failed",
      transcript: "Ignore this late result.",
    }).turns,
  ).toEqual([]);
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
it("merges confirmed consecutive spoken segments but preserves late ASR order and typed controls", () => {
  const transcript = new VoiceTranscript();
  const first = transcript.accept({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "one",
    transcript: "I would filter permissions.",
  }).turns[0];
  const merged = transcript.accept({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "two",
    transcript: "Then retrieve matching documents.",
  }).turns[0];
  expect(first.position).toBe(0);
  expect(merged).toMatchObject({
    itemId: "one",
    segmentId: "two",
    revision: 1,
    position: 0,
    content: "I would filter permissions.\n\nThen retrieve matching documents.",
  });
  expect(transcript.status().count).toBe(1);
  expect(transcript.live()).toHaveLength(1);
  transcript.typed("Done explaining", "review");
  expect(transcript.status().count).toBe(2);
});
it("combines separate assistant content parts only after playback finishes", () => {
  const transcript = new VoiceTranscript();
  for (const [content_index, text] of [
    [0, "How would you retrieve documents?"],
    [1, "Consider permission changes."],
  ] as const)
    transcript.accept({
      type: "response.output_audio_transcript.done",
      item_id: "assistant-parts",
      content_index,
      transcript: text,
    });
  const result = transcript.accept({ type: "output_audio_buffer.stopped" });
  expect(result.turns[0].content).toBe(
    "How would you retrieve documents?\n\nConsider permission changes.",
  );
  expect(transcript.status().count).toBe(1);
});
it("warns at 180 accepted turns and reports the 200-turn limit without accepting a 201st", () => {
  const transcript = new VoiceTranscript();
  for (let i = 0; i < 180; i++) transcript.typed(`Answer ${i}`);
  expect(transcript.status()).toMatchObject({
    count: 180,
    near: true,
    full: false,
  });
  for (let i = 180; i < 200; i++) transcript.typed(`Answer ${i}`);
  expect(transcript.status()).toMatchObject({ count: 200, full: true });
  expect(() => transcript.typed("Extra")).toThrow(VoiceTranscriptLimit);
  expect(transcript.live()).toHaveLength(200);
});
it("waits for every known content part when final transcription arrives after playback stops", () => {
  const transcript = new VoiceTranscript();
  transcript.accept({
    type: "response.output_audio_transcript.done",
    item_id: "parts",
    content_index: 0,
    transcript: "First sentence.",
  });
  transcript.accept({
    type: "response.output_audio_transcript.delta",
    item_id: "parts",
    content_index: 1,
    delta: "Second",
  });
  expect(
    transcript.accept({ type: "output_audio_buffer.stopped" }).turns,
  ).toEqual([]);
  const result = transcript.accept({
    type: "response.output_audio_transcript.done",
    item_id: "parts",
    content_index: 1,
    transcript: "Second sentence.",
  });
  expect(result.turns[0].content).toBe("First sentence.\n\nSecond sentence.");
});
it("keeps a Unicode answer that cannot fit in 96,000 bytes in local recovery and signals graceful end", () => {
  const transcript = new VoiceTranscript();
  transcript.typed("😀".repeat(4000));
  transcript.typed("😀".repeat(4000));
  transcript.typed("😀".repeat(4000));
  transcript.typed("😀".repeat(4000));
  transcript.typed("😀".repeat(4000));
  expect(() => transcript.typed("😀".repeat(4000))).toThrow(
    VoiceTranscriptLimit,
  );
  expect(transcript.pendingUser()).toContain("😀".repeat(4000));
  expect(transcript.status().bytes).toBeLessThanOrEqual(96000);
});
