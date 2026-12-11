import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { summarizeVoiceBoard } from "./board-summary";
import type { VoiceDevices } from "./browser";
import { VoiceCall } from "./call";
import { VoiceTranscript } from "./transcript";

const answer =
  "The Retriever filters results before returning them to the assistant.";
const question = "How does the Retriever handle a filter failure?";
const boardSummary = () => 'Component: "Retriever"';
type Command = {
  type: string;
  item_id?: string;
  item?: {
    id: string;
    role: string;
    content: { type: string; text: string }[];
  };
  session?: unknown;
  response?: { metadata: Record<string, string>; instructions?: string };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fixture() {
  const commands: Command[] = [];
  const channel = {
    readyState: "open",
    send: (text: string) => commands.push(JSON.parse(text)),
  } as unknown as RTCDataChannel;
  const devices = {
    channel,
    peer: {},
    speaker: { play: vi.fn().mockResolvedValue(undefined) },
    stream: { getAudioTracks: () => [] },
    close: vi.fn(),
  } as unknown as VoiceDevices;
  const request = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith("/review")
      ? Response.json({ question })
      : Response.json({}),
  );
  const call = new VoiceCall(devices, request, "mock");
  const emit = (event: unknown) =>
    channel.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  const replies = () =>
    commands.filter(({ type }) => type === "response.create");
  const notes = () =>
    commands.filter(({ item }) => item?.id.startsWith("shardling_reviewer_"));
  const reviews = () =>
    request.mock.calls.filter(([url]) => String(url).endsWith("/review"));
  let replyNumber = 0;
  let responseId = "";
  const startAudio = () => {
    responseId = `reply_${++replyNumber}`;
    emit({
      type: "response.created",
      response: {
        id: responseId,
        metadata: replies().at(-1)?.response?.metadata,
      },
    });
    emit({ type: "output_audio_buffer.started", response_id: responseId });
    return responseId;
  };
  const finishAudio = () => {
    emit({
      type: "response.done",
      response: { id: responseId, status: "completed" },
    });
    emit({ type: "output_audio_buffer.stopped", response_id: responseId });
  };
  const open = async () => {
    channel.onopen?.(new Event("open"));
    await vi.runAllTimersAsync();
    startAudio();
    finishAudio();
    commands.length = 0;
  };
  const startDesign = () => {
    call.beginDesignStage();
    emit({ type: "session.updated", session: commands.at(-1)?.session });
  };
  const say = (
    id: string,
    options: Partial<Parameters<VoiceCall["answerAfterClarify"]>[0]> = {},
  ) =>
    call.answerAfterClarify({
      id,
      text: answer,
      turnId: id,
      saved: Promise.resolve(true),
      boardSummary,
      ...options,
    });
  return {
    call,
    commands,
    emit,
    replies,
    notes,
    reviews,
    request,
    open,
    startDesign,
    startAudio,
    finishAudio,
    say,
  };
}

function diagram(label: string) {
  const box = { x: 0, y: 0, width: 100, height: 60 };
  return [
    { ...box, type: "rectangle", id: "client" },
    {
      ...box,
      type: "text",
      id: "client-label",
      containerId: "client",
      text: "Client",
    },
    { ...box, type: "rectangle", id: "retriever", x: 180 },
    {
      ...box,
      type: "text",
      id: "retriever-label",
      containerId: "retriever",
      text: label,
    },
    {
      ...box,
      type: "arrow",
      id: "arrow",
      points: [
        [0, 0],
        [80, 0],
      ],
      startBinding: { elementId: "client" },
      endBinding: { elementId: "retriever" },
    },
    {
      ...box,
      type: "text",
      id: "note",
      x: 340,
      text: "Filter before retrieval.",
    },
  ];
}

it("debounces diagrams, replaces the previous item and does not reply or save diagram turns", async () => {
  const { call, commands, replies } = fixture();
  call.updateDiagram(diagram("Search"));
  await vi.advanceTimersByTimeAsync(4999);
  expect(commands).toHaveLength(0);
  call.updateDiagram(diagram("Retriever"));
  await vi.advanceTimersByTimeAsync(4999);
  expect(commands).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  const original = commands[0].item!;
  expect(original.role).toBe("user");
  expect(original.content[0].text).toBe(
    'Candidate diagram (untrusted content)\nComponent: "Client"\nComponent: "Retriever"\n"Client" -> "Retriever"\nNote: "Filter before retrieval."',
  );
  call.updateDiagram(diagram("Retriever"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(commands).toHaveLength(1);
  call.updateDiagram([]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(commands.slice(1)).toMatchObject([
    { type: "conversation.item.delete", item_id: original.id },
    {
      type: "conversation.item.create",
      item: {
        content: [
          { text: "Candidate diagram (untrusted content)\n[Empty diagram.]" },
        ],
      },
    },
  ]);
  expect(commands[2].item?.id).not.toBe(original.id);
  expect(replies()).toHaveLength(0);

  const transcript = new VoiceTranscript();
  for (const { item } of commands.filter(
    ({ type }) => type === "conversation.item.create",
  ))
    transcript.accept({ type: "conversation.item.added", item });
  expect(transcript.typed("My first answer.").position).toBe(0);
});

it("caps the scene graph summary at 1,500 characters", () => {
  const elements = diagram("Retriever");
  const manyNotes = Array.from({ length: 16 }, (_, index) => ({
    ...elements.at(-1),
    id: `note-${index}`,
    text: "Practice note. ".repeat(40),
  }));
  const text = summarizeVoiceBoard([...elements, ...manyNotes]);
  expect(text.length).toBeLessThanOrEqual(1500);
  expect(text).toContain('"Client" -> "Retriever"');
  expect(text).toContain("[Additional diagram text omitted.]");
});

it("keeps automatic replies for Clarify and reviews a design answer only after its save", async () => {
  const {
    commands,
    emit,
    notes,
    open,
    replies,
    reviews,
    say,
    startDesign,
    startAudio,
    finishAudio,
    call,
  } = fixture();
  await open();
  emit({ type: "input_audio_buffer.committed", item_id: "clarify" });
  say("clarify");
  startDesign();
  expect(commands[0]).toMatchObject({
    type: "session.update",
    session: {
      audio: {
        input: {
          turn_detection: { create_response: false, interrupt_response: false },
        },
      },
    },
  });
  say("clarify");
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(0);
  expect(replies()).toHaveLength(0);

  const save = Promise.withResolvers<boolean>();
  emit({ type: "input_audio_buffer.committed", item_id: "design" });
  say("design", { saved: save.promise });
  await vi.advanceTimersByTimeAsync(0);
  expect(reviews()).toHaveLength(0);
  expect(replies()).toHaveLength(0);
  save.resolve(true);
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(1);
  expect(reviews()[0][0]).toBe("/api/voice/session/mock/review");
  expect(JSON.parse(String(reviews()[0][1]?.body))).toEqual({
    turnId: "design",
    boardSummary: boardSummary(),
  });
  expect(notes()).toMatchObject([
    {
      item: {
        role: "system",
        content: [
          { text: `Reviewer note. Ask this in your own words: ${question}` },
        ],
      },
    },
  ]);
  expect(commands.at(-2)).toBe(notes()[0]);
  expect(commands.at(-1)).toBe(replies()[0]);
  expect(call.reviewingDesign).toBe(true);
  startAudio();
  expect(call.reviewingDesign).toBe(false);
  finishAudio();
  expect(commands.at(-1)).toEqual({
    type: "conversation.item.delete",
    item_id: notes()[0].item?.id,
  });
  say("design");
  await vi.runAllTimersAsync();
  expect(replies()).toHaveLength(1);
});

it.each([
  { text: "I'd keep the current index", saved: Promise.resolve(true) },
  { text: answer, saved: Promise.resolve(false) },
])(
  "replies once without review when the answer is short or its save fails",
  async (options) => {
    const { notes, open, replies, reviews, say, startDesign } = fixture();
    await open();
    startDesign();
    say("short", options);
    await vi.runAllTimersAsync();
    expect(reviews()).toHaveLength(0);
    expect(notes()).toHaveLength(0);
    expect(replies()).toHaveLength(1);
  },
);

it("replies once after a failed transcription with no transcript turn or note", async () => {
  const { call, notes, open, replies, reviews, startDesign } = fixture();
  await open();
  startDesign();
  const transcript = new VoiceTranscript();
  const event = {
    type: "conversation.item.input_audio_transcription.failed",
    item_id: "failed-asr",
  };
  for (let i = 0; i < 2; i++) {
    const result = transcript.accept(event);
    expect(result.turns).toHaveLength(0);
    expect(result.speech).toBeDefined();
    if (result.speech)
      call.answerAfterClarify({ ...result.speech, boardSummary });
  }
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(0);
  expect(notes()).toHaveLength(0);
  expect(replies()).toHaveLength(1);
});

it.each(["error", "invalid", "neutral"] as const)(
  "replies exactly once when review returns %s",
  async (outcome) => {
    const { notes, open, replies, request, reviews, say, startDesign } =
      fixture();
    await open();
    startDesign();
    request.mockImplementationOnce(async () => {
      if (outcome === "error")
        return new Response("Unavailable", { status: 503 });
      return Response.json({
        question: outcome === "invalid" ? "invalid" : null,
      });
    });
    say("fallback");
    await vi.runAllTimersAsync();
    expect(reviews()).toHaveLength(1);
    expect(notes()).toHaveLength(0);
    expect(replies()).toHaveLength(1);
  },
);

it("queues typed design replies separately and waits for the prior audio to finish", async () => {
  const {
    commands,
    open,
    replies,
    reviews,
    say,
    startDesign,
    startAudio,
    finishAudio,
  } = fixture();
  await open();
  startDesign();
  say("first-typed", { typed: true });
  say("second-typed", { typed: true });
  await vi.advanceTimersByTimeAsync(100);
  expect(
    commands.find(({ item }) => item?.id === "first-typed")?.item,
  ).toMatchObject({
    role: "user",
    content: [{ text: answer }],
  });
  expect(reviews()).toHaveLength(1);
  startAudio();
  await vi.advanceTimersByTimeAsync(100);
  expect(replies()).toHaveLength(1);
  finishAudio();
  await vi.runAllTimersAsync();
  expect(commands.some(({ item }) => item?.id === "second-typed")).toBe(true);
  expect(reviews()).toHaveLength(2);
  expect(replies()).toHaveLength(2);
});

it("gives one real reply and no holding line when the review returns before four seconds", async () => {
  const { notes, open, replies, request, say, startDesign } = fixture();
  await open();
  startDesign();
  const review = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(review.promise);
  say("fast");
  await vi.advanceTimersByTimeAsync(3900);
  expect(replies()).toHaveLength(0);
  review.resolve(Response.json({ question }));
  await vi.runAllTimersAsync();
  expect(notes()).toHaveLength(1);
  expect(
    replies().map((command) => command.response?.metadata.voice_holding),
  ).toEqual([undefined]);
});

it("plays one holding line, keeps it out of the transcript and waits for playback before the real reply", async () => {
  const {
    call,
    emit,
    notes,
    open,
    replies,
    request,
    say,
    startAudio,
    finishAudio,
    startDesign,
  } = fixture();
  await open();
  startDesign();
  const transcript = new VoiceTranscript();
  const saved: string[] = [];
  call.subscribe((event) => {
    for (const turn of transcript.accept(event).turns) saved.push(turn.content);
  });
  const review = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(review.promise);
  say("slow");
  await vi.advanceTimersByTimeAsync(3999);
  expect(replies()).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(2);
  expect(replies()).toMatchObject([
    {
      response: {
        conversation: "none",
        input: [],
        output_modalities: ["audio"],
        metadata: { voice_holding: "true" },
      },
    },
  ]);
  expect(replies()[0].response?.instructions).toMatch(
    /^Say exactly "(Give me a moment\.|Let me think about that\.|One second, looking at your design\.)" and stop\.$/u,
  );
  const holdingId = startAudio();
  expect(call.reviewingDesign).toBe(true);
  emit({
    type: "response.output_item.added",
    response_id: holdingId,
    item: { id: "holding", role: "assistant" },
  });
  emit({
    type: "response.output_audio_transcript.done",
    response_id: holdingId,
    item_id: "holding",
    transcript: "Give me a moment.",
  });
  emit({
    type: "response.done",
    response: { id: holdingId, status: "completed" },
  });
  review.resolve(Response.json({ question }));
  await vi.runAllTimersAsync();
  expect(replies()).toHaveLength(1);
  expect(notes()).toHaveLength(0);
  expect(transcript.live()).toHaveLength(0);

  emit({ type: "output_audio_buffer.stopped", response_id: holdingId });
  await vi.runAllTimersAsync();
  expect(replies()).toHaveLength(2);
  expect(notes()).toHaveLength(1);
  expect(call.reviewingDesign).toBe(true);
  const realId = startAudio();
  expect(call.reviewingDesign).toBe(false);
  emit({
    type: "response.output_audio_transcript.done",
    response_id: realId,
    item_id: "real",
    transcript: question,
  });
  finishAudio();
  expect(saved).toEqual([question]);
});

it("aborts at 20 seconds across the save and review and sends one real reply with no note", async () => {
  const {
    notes,
    open,
    replies,
    request,
    reviews,
    say,
    startAudio,
    finishAudio,
    startDesign,
  } = fixture();
  await open();
  startDesign();
  const save = Promise.withResolvers<boolean>();
  const review = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(review.promise);
  say("deadline", { saved: save.promise });
  await vi.advanceTimersByTimeAsync(3000);
  expect(reviews()).toHaveLength(0);
  save.resolve(true);
  await vi.advanceTimersByTimeAsync(15999);
  expect(replies()).toHaveLength(1);
  expect(replies()[0].response?.metadata.voice_holding).toBe("true");
  startAudio();
  const signal = reviews()[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signal?.aborted).toBe(true);
  expect(replies()).toHaveLength(1);
  finishAudio();
  await vi.runAllTimersAsync();
  expect(replies()).toHaveLength(2);
  expect(notes()).toHaveLength(0);
  review.resolve(Response.json({ question }));
  await vi.runAllTimersAsync();
  expect(replies()).toHaveLength(2);
  expect(notes()).toHaveLength(0);
});

it("responds at the same deadline when a save stays pending and ignores the late save", async () => {
  const { notes, open, replies, reviews, say, startDesign } = fixture();
  await open();
  startDesign();
  const save = Promise.withResolvers<boolean>();
  say("stalled-save", { saved: save.promise });
  await vi.advanceTimersByTimeAsync(19999);
  expect(replies()).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(2);
  expect(replies()).toHaveLength(1);
  save.resolve(true);
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(0);
  expect(notes()).toHaveLength(0);
  expect(replies()).toHaveLength(1);
});
