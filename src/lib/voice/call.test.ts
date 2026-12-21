import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { summarizeVoiceBoard } from "./board-summary";
import type { VoiceDevices } from "./browser";
import { VoiceCall } from "./call";
import { VOICE_DESIGN_HANDOFF } from "./review-protocol";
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
    call_id?: string;
    output?: string;
  };
  session?: {
    audio?: { input?: { turn_detection?: { create_response: boolean } } };
  };
  response?: {
    metadata: Record<string, string>;
    instructions?: string;
    tool_choice?: string;
  };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fixture() {
  const commands: Command[] = [];
  const channel = {
    readyState: "open",
    send: (text: string) => commands.push(JSON.parse(text)),
  } as unknown as RTCDataChannel;
  const micTrack = { enabled: true };
  const devices = {
    channel,
    peer: {},
    speaker: { play: vi.fn().mockResolvedValue(undefined) },
    stream: { getAudioTracks: () => [micTrack] },
    close: vi.fn(),
  } as unknown as VoiceDevices;
  const request = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith("/review")
      ? Response.json({ question })
      : Response.json({}),
  );
  const call = new VoiceCall(devices, request, "mock");
  call.subscribe(() => {}, boardSummary);
  const emit = (event: unknown) =>
    channel.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(event) }),
    );
  const replies = () =>
    commands.filter(({ type }) => type === "response.create");
  const outputs = () => commands.filter(({ item }) => item?.call_id);
  const reviews = () =>
    request.mock.calls.filter(([url]) => String(url).endsWith("/review"));
  const automaticReplies = () =>
    commands
      .map(
        ({ session }) => session?.audio?.input?.turn_detection?.create_response,
      )
      .filter((enabled) => enabled !== undefined);
  let replyNumber = 0;
  let responseId = "";
  const createResponse = () => {
    responseId = `reply_${++replyNumber}`;
    emit({
      type: "response.created",
      response: {
        id: responseId,
        metadata: replies().at(-1)?.response?.metadata,
      },
    });
    return responseId;
  };
  const startAudio = () => {
    createResponse();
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
  const connect = async () => {
    channel.onopen?.(new Event("open"));
    await vi.advanceTimersByTimeAsync(1);
  };
  const open = async () => {
    await connect();
    startAudio();
    finishAudio();
    commands.length = 0;
  };
  const startDesign = () =>
    call.setStage(1, "Current interview stage: Draw and explain.");
  const commitSpeech = (id: string) =>
    emit({ type: "input_audio_buffer.committed", item_id: id });
  const saveSpeech = (id: string, saved = Promise.resolve(true), root = id) =>
    call.saveSpokenCandidate(id, root, saved);
  const tool = (callId = "call_design") =>
    emit({
      type: "response.done",
      response: {
        id: "tool_response",
        status: "completed",
        output: [
          {
            type: "function_call",
            name: "review_design",
            call_id: callId,
            arguments: "{}",
          },
        ],
      },
    });
  return {
    call,
    commands,
    emit,
    replies,
    outputs,
    reviews,
    automaticReplies,
    request,
    connect,
    createResponse,
    micTrack,
    open,
    startDesign,
    startAudio,
    finishAudio,
    commitSpeech,
    saveSpeech,
    tool,
  };
}

it("plays the greeting before enabling the microphone and automatic replies", async () => {
  const { commands, connect, emit, micTrack, replies, startAudio } = fixture();
  expect(micTrack.enabled).toBe(false);
  emit({ type: "input_audio_buffer.speech_started" });
  await connect();
  expect(replies()).toHaveLength(1);
  expect(replies()[0].response?.instructions).toContain(
    "Welcome to your 30 minute system design interview.",
  );
  const greetingId = startAudio();
  emit({
    type: "response.done",
    response: { id: greetingId, status: "completed" },
  });
  emit({ type: "output_audio_buffer.stopped", response_id: "other_reply" });
  expect(commands.filter(({ type }) => type === "session.update")).toEqual([]);
  expect(micTrack.enabled).toBe(false);

  emit({ type: "output_audio_buffer.stopped", response_id: greetingId });
  expect(commands.filter(({ type }) => type === "session.update")).toEqual([
    expect.objectContaining({
      session: {
        type: "realtime",
        audio: {
          input: {
            turn_detection: {
              type: "semantic_vad",
              eagerness: "medium",
              create_response: true,
              interrupt_response: false,
            },
          },
        },
      },
    }),
  ]);
  await vi.advanceTimersByTimeAsync(300);
  expect(micTrack.enabled).toBe(true);
  expect(replies()).toHaveLength(1);
});

it.each(["failed", "cancelled"])(
  "retries a %s greeting and waits for the new greeting to play",
  async (status) => {
    const {
      automaticReplies,
      commands,
      connect,
      emit,
      finishAudio,
      micTrack,
      replies,
      startAudio,
    } = fixture();
    await connect();
    const first = startAudio();
    emit({ type: "response.done", response: { id: first, status } });
    await vi.advanceTimersByTimeAsync(1);

    expect(commands).toContainEqual({ type: "output_audio_buffer.clear" });
    expect(replies()).toHaveLength(2);
    expect(replies()[1].response?.instructions).toBe(
      replies()[0].response?.instructions,
    );
    emit({ type: "output_audio_buffer.stopped", response_id: first });
    expect(automaticReplies()).toEqual([]);
    expect(micTrack.enabled).toBe(false);

    startAudio();
    finishAudio();
    await vi.advanceTimersByTimeAsync(300);
    expect(automaticReplies()).toEqual([true]);
    expect(micTrack.enabled).toBe(true);
    await vi.runAllTimersAsync();
    expect(replies()).toHaveLength(2);
  },
);

it("uses the original 30 second deadline when the greeting retry also fails", async () => {
  const { automaticReplies, connect, createResponse, emit, micTrack, replies } =
    fixture();
  await connect();
  const first = createResponse();
  await vi.advanceTimersByTimeAsync(9999);
  emit({ type: "response.done", response: { id: first, status: "failed" } });
  await vi.advanceTimersByTimeAsync(1);
  const second = createResponse();
  emit({
    type: "response.done",
    response: { id: second, status: "cancelled" },
  });
  await vi.advanceTimersByTimeAsync(19998);
  expect(replies()).toHaveLength(2);
  expect(automaticReplies()).toEqual([]);
  expect(micTrack.enabled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(automaticReplies()).toEqual([true]);
  expect(micTrack.enabled).toBe(true);
});

it.each(["no acknowledgement", "generation stuck", "playback stuck"])(
  "opens the microphone and unblocks typed replies after 30 seconds with %s",
  async (state) => {
    const {
      automaticReplies,
      call,
      commands,
      connect,
      emit,
      micTrack,
      replies,
      startAudio,
    } = fixture();
    await connect();
    const greetingId =
      state === "no acknowledgement" ? "late-greeting" : startAudio();
    if (state === "playback stuck")
      emit({
        type: "response.done",
        response: { id: greetingId, status: "completed" },
      });
    call.text("candidate", answer);
    await vi.advanceTimersByTimeAsync(29998);
    expect(automaticReplies()).toEqual([]);
    expect(micTrack.enabled).toBe(false);

    await vi.advanceTimersByTimeAsync(2);
    expect(automaticReplies()).toEqual([true]);
    expect(micTrack.enabled).toBe(true);
    expect(replies()).toHaveLength(2);
    expect(replies()[1].response?.instructions).toBeUndefined();
    expect(commands).toContainEqual({ type: "output_audio_buffer.clear" });
    expect(
      commands.filter(({ type }) => type === "response.cancel"),
    ).toHaveLength(state === "playback stuck" ? 0 : 1);

    if (state === "no acknowledgement")
      emit({
        type: "response.created",
        response: { id: greetingId, metadata: replies()[0].response?.metadata },
      });
    emit({ type: "output_audio_buffer.started", response_id: greetingId });
    expect(micTrack.enabled).toBe(true);
  },
);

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

it("registers the design review tool once when leaving Clarify", async () => {
  const { call, commands, open, startDesign } = fixture();
  await open();
  call.setStage(0, "Current interview stage: Clarify.");
  const updates = () =>
    commands.filter(({ type }) => type === "session.update");
  expect(updates()).toEqual([]);
  startDesign();
  call.setStage(2, "Current interview stage: Core design.");
  expect(updates()).toEqual([
    {
      type: "session.update",
      session: {
        type: "realtime",
        tool_choice: "auto",
        tools: [
          {
            type: "function",
            name: "review_design",
            description: expect.any(String),
            parameters: {
              type: "object",
              properties: {},
              required: [],
              additionalProperties: false,
            },
          },
        ],
      },
    },
  ]);
});

it("keeps automatic replies and sends no review for mid-walkthrough turns", async () => {
  const {
    commitSpeech,
    emit,
    open,
    outputs,
    replies,
    reviews,
    saveSpeech,
    startDesign,
  } = fixture();
  await open();
  startDesign();
  for (const id of ["still-drawing", "next-sentence"]) {
    commitSpeech(id);
    saveSpeech(id);
    emit({
      type: "response.done",
      response: {
        id: `resp-${id}`,
        status: "completed",
        output: [{ type: "message", role: "assistant" }],
      },
    });
  }
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(0);
  expect(replies()).toHaveLength(0);
  expect(outputs()).toHaveLength(0);
});

it("waits for late transcription and its save, then handles the function call once", async () => {
  const {
    commands,
    commitSpeech,
    open,
    outputs,
    replies,
    reviews,
    saveSpeech,
    startDesign,
    tool,
  } = fixture();
  await open();
  startDesign();
  commitSpeech("latest");
  tool();
  await vi.advanceTimersByTimeAsync(100);
  expect(reviews()).toHaveLength(0);
  const save = Promise.withResolvers<boolean>();
  saveSpeech("latest", save.promise, "merged-candidate-turn");
  await vi.advanceTimersByTimeAsync(100);
  expect(reviews()).toHaveLength(0);
  save.resolve(true);
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(1);
  expect(reviews()[0][0]).toBe("/api/voice/session/mock/review");
  expect(JSON.parse(String(reviews()[0][1]?.body))).toEqual({
    turnId: "merged-candidate-turn",
    boardSummary: boardSummary(),
  });
  expect(outputs()).toMatchObject([
    {
      item: {
        type: "function_call_output",
        call_id: "call_design",
        output: question,
      },
    },
  ]);
  expect(commands.at(-2)).toBe(outputs()[0]);
  expect(replies()).toMatchObject([{ response: { tool_choice: "none" } }]);
  tool();
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(1);
  expect(outputs()).toHaveLength(1);
  expect(replies()).toHaveLength(1);
});

it("returns an empty tool result immediately during Clarify without making a review request", async () => {
  const { commitSpeech, open, outputs, replies, reviews, saveSpeech, tool } =
    fixture();
  await open();
  commitSpeech("clarify");
  saveSpeech("clarify");
  tool();
  expect(outputs()).toMatchObject([
    { item: { type: "function_call_output", output: "" } },
  ]);
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(0);
  expect(replies()).toHaveLength(1);
});

it("gives the handoff for a typed Clarify completion even after the stage advances", async () => {
  const { call, open, replies, reviews, startDesign } = fixture();
  await open();
  startDesign();
  call.text("clarify-complete", "OK, those are all my questions.");
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(0);
  expect(replies()).toMatchObject([
    {
      response: {
        tool_choice: "none",
        instructions: `For this response only, say exactly: "${VOICE_DESIGN_HANDOFF}" Then wait.`,
      },
    },
  ]);
});

it("skips a tool call and gives the handoff when a late transcript completes Clarify", async () => {
  const {
    call,
    commitSpeech,
    open,
    outputs,
    replies,
    reviews,
    startDesign,
    tool,
  } = fixture();
  await open();
  commitSpeech("clarify-complete");
  startDesign();
  tool();
  call.saveSpokenCandidate(
    "clarify-complete",
    "clarify-complete",
    Promise.resolve(true),
    "OK, those are all my questions.",
  );
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(0);
  expect(outputs()).toMatchObject([{ item: { output: "" } }]);
  expect(replies()).toMatchObject([
    {
      response: {
        tool_choice: "none",
        instructions: `For this response only, say exactly: "${VOICE_DESIGN_HANDOFF}" Then wait.`,
      },
    },
  ]);
});

it("reviews a saved typed answer only when the interviewer calls the tool", async () => {
  const {
    call,
    commands,
    open,
    outputs,
    replies,
    reviews,
    startDesign,
    startAudio,
    finishAudio,
    tool,
  } = fixture();
  await open();
  startDesign();
  call.text("typed", answer, Promise.resolve(true));
  await vi.runAllTimersAsync();
  expect(commands.find(({ item }) => item?.id === "typed")?.item).toMatchObject(
    {
      role: "user",
      content: [{ text: answer }],
    },
  );
  expect(reviews()).toHaveLength(0);
  expect(replies()).toHaveLength(1);
  startAudio();
  finishAudio();
  tool();
  await vi.runAllTimersAsync();
  expect(JSON.parse(String(reviews()[0][1]?.body))).toMatchObject({
    turnId: "typed",
  });
  expect(outputs()).toHaveLength(1);
  expect(replies()).toHaveLength(2);
});

it.each([
  "failed-save",
  "failed-transcription",
  "empty",
  "error",
  "invalid",
] as const)("sends an empty result and one reply on %s", async (outcome) => {
  const {
    call,
    commitSpeech,
    open,
    outputs,
    replies,
    request,
    reviews,
    saveSpeech,
    startDesign,
    tool,
  } = fixture();
  await open();
  startDesign();
  commitSpeech("candidate");
  if (outcome === "failed-transcription") call.saveSpokenCandidate("candidate");
  else saveSpeech("candidate", Promise.resolve(outcome !== "failed-save"));
  request.mockImplementationOnce(async () =>
    outcome === "error"
      ? new Response("Unavailable", { status: 503 })
      : Response.json({ question: outcome === "invalid" ? "invalid" : null }),
  );
  tool();
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(outcome.startsWith("failed-") ? 0 : 1);
  expect(outputs()).toMatchObject([{ item: { output: "" } }]);
  expect(replies()).toHaveLength(1);
  expect(replies()[0].response?.instructions).toContain(
    `if the candidate has yet to walk through a design, say exactly: "${VOICE_DESIGN_HANDOFF}"`,
  );
  expect(replies()[0].response?.instructions).toContain(
    'Otherwise ask exactly: "What would you like to go deeper on next?"',
  );
});

it("gives one response without a holding line when a review finishes within four seconds", async () => {
  const {
    commitSpeech,
    open,
    outputs,
    replies,
    request,
    saveSpeech,
    startDesign,
    tool,
  } = fixture();
  await open();
  startDesign();
  const review = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(review.promise);
  commitSpeech("fast");
  saveSpeech("fast");
  tool();
  await vi.advanceTimersByTimeAsync(3900);
  expect(replies()).toHaveLength(0);
  review.resolve(Response.json({ question }));
  await vi.runAllTimersAsync();
  expect(outputs()).toMatchObject([{ item: { output: question } }]);
  expect(
    replies().map(({ response }) => response?.metadata.voice_holding),
  ).toEqual([undefined]);
});

it("keeps speech in the conversation during a review and resumes automatic replies at playback", async () => {
  const {
    automaticReplies,
    call,
    commitSpeech,
    emit,
    open,
    replies,
    request,
    reviews,
    saveSpeech,
    startDesign,
    tool,
  } = fixture();
  await open();
  await vi.advanceTimersByTimeAsync(300);
  startDesign();
  const transcript = new VoiceTranscript();
  call.subscribe((event) => {
    const { speech } = transcript.accept(event);
    if (speech) saveSpeech(speech.id);
  }, boardSummary);

  const review = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(review.promise);
  const save = Promise.withResolvers<boolean>();
  commitSpeech("initial-answer");
  saveSpeech("initial-answer", save.promise);
  tool();
  expect(automaticReplies()).toEqual([false]);
  expect(reviews()).toHaveLength(0);
  save.resolve(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(reviews()).toHaveLength(1);

  emit({ type: "input_audio_buffer.speech_started", item_id: "extra-detail" });
  review.resolve(Response.json({ question }));
  await vi.advanceTimersByTimeAsync(100);
  expect(replies()).toHaveLength(0);
  emit({ type: "input_audio_buffer.speech_stopped", item_id: "extra-detail" });
  commitSpeech("extra-detail");
  const extraDetail = "The Retriever retries the filter on another worker.";
  emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "extra-detail",
    transcript: extraDetail,
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(transcript.live()).toEqual(
    expect.arrayContaining([expect.objectContaining({ content: extraDetail })]),
  );
  expect(replies()).toHaveLength(1);
  expect(replies()[0].response).not.toHaveProperty("input");
  expect(automaticReplies()).toEqual([false]);

  const followUp = "review-follow-up";
  emit({
    type: "response.created",
    response: { id: followUp, metadata: replies()[0].response?.metadata },
  });
  emit({
    type: "response.done",
    response: { id: followUp, status: "completed" },
  });
  expect(automaticReplies()).toEqual([false]);
  emit({ type: "output_audio_buffer.started", response_id: followUp });
  expect(automaticReplies()).toEqual([false, true]);
  expect(replies()).toHaveLength(1);
});

it.each(["before", "after"])(
  "skips the holding line if tool audio plays %s the tool call completes",
  async (timing) => {
    const {
      commitSpeech,
      emit,
      open,
      outputs,
      replies,
      request,
      saveSpeech,
      startDesign,
      tool,
    } = fixture();
    await open();
    startDesign();
    const review = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(review.promise);
    commitSpeech("spoke-before-review");
    saveSpeech("spoke-before-review");
    const playToolAudio = () => {
      emit({
        type: "output_audio_buffer.started",
        response_id: "tool_response",
      });
      emit({
        type: "output_audio_buffer.stopped",
        response_id: "tool_response",
      });
    };
    if (timing === "before") playToolAudio();
    tool();
    await vi.advanceTimersByTimeAsync(2000);
    if (timing === "after") playToolAudio();
    await vi.advanceTimersByTimeAsync(4000);
    expect(replies()).toHaveLength(0);

    review.resolve(Response.json({ question }));
    await vi.runAllTimersAsync();
    expect(outputs()).toMatchObject([{ item: { output: question } }]);
    expect(replies()).toHaveLength(1);
    expect(replies()[0].response?.metadata.voice_holding).toBeUndefined();
  },
);

it.each([
  { random: 0, holdingLine: "Give me a moment." },
  { random: 0.5, holdingLine: "Let me think about that." },
  { random: 0.99, holdingLine: "One second, looking at your design." },
])(
  "keeps the holding line $holdingLine out of the transcript and waits for playback before replying to the tool",
  async ({ random, holdingLine }) => {
    const {
      automaticReplies,
      call,
      commitSpeech,
      emit,
      finishAudio,
      open,
      outputs,
      replies,
      request,
      saveSpeech,
      startAudio,
      startDesign,
      tool,
    } = fixture();
    await open();
    startDesign();
    const transcript = new VoiceTranscript();
    const saved: string[] = [];
    call.subscribe((event) => {
      for (const turn of transcript.accept(event).turns)
        saved.push(turn.content);
    }, boardSummary);
    const review = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(review.promise);
    commitSpeech("slow");
    saveSpeech("slow");
    tool();
    await vi.advanceTimersByTimeAsync(3999);
    expect(replies()).toHaveLength(0);
    const selection = vi.spyOn(Math, "random").mockReturnValue(random);
    try {
      await vi.advanceTimersByTimeAsync(2);
    } finally {
      selection.mockRestore();
    }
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
    expect(replies()[0].response?.instructions).toBe(
      `Say exactly "${holdingLine}" and stop.`,
    );
    const holdingId = startAudio();
    expect(call.reviewingDesign).toBe(true);
    expect(automaticReplies()).toEqual([false]);
    emit({
      type: "response.output_item.added",
      response_id: holdingId,
      item: { id: "holding", role: "assistant" },
    });
    emit({
      type: "response.output_audio_transcript.done",
      response_id: holdingId,
      item_id: "holding",
      transcript: holdingLine,
    });
    emit({
      type: "response.done",
      response: { id: holdingId, status: "completed" },
    });
    review.resolve(Response.json({ question }));
    await vi.runAllTimersAsync();
    expect(outputs()).toMatchObject([{ item: { output: question } }]);
    expect(replies()).toHaveLength(1);
    expect(transcript.live()).toHaveLength(0);

    emit({ type: "output_audio_buffer.stopped", response_id: holdingId });
    await vi.runAllTimersAsync();
    expect(replies()).toHaveLength(2);
    expect(call.reviewingDesign).toBe(true);
    const realId = startAudio();
    expect(call.reviewingDesign).toBe(false);
    expect(automaticReplies()).toEqual([false, true]);
    emit({
      type: "response.output_audio_transcript.done",
      response_id: realId,
      item_id: "real",
      transcript: question,
    });
    finishAudio();
    expect(saved).toEqual([question]);
  },
);

it("aborts at 20 seconds across saving and review and returns one empty result", async () => {
  const {
    commitSpeech,
    finishAudio,
    open,
    outputs,
    replies,
    request,
    reviews,
    saveSpeech,
    startAudio,
    startDesign,
    tool,
  } = fixture();
  await open();
  startDesign();
  const save = Promise.withResolvers<boolean>();
  const review = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(review.promise);
  commitSpeech("deadline");
  saveSpeech("deadline", save.promise);
  tool();
  await vi.advanceTimersByTimeAsync(3000);
  expect(reviews()).toHaveLength(0);
  save.resolve(true);
  await vi.advanceTimersByTimeAsync(16999);
  expect(replies()).toHaveLength(1);
  expect(replies()[0].response?.metadata.voice_holding).toBe("true");
  startAudio();
  const signal = reviews()[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signal?.aborted).toBe(true);
  expect(outputs()).toMatchObject([{ item: { output: "" } }]);
  expect(replies()).toHaveLength(1);
  finishAudio();
  await vi.runAllTimersAsync();
  expect(replies()).toHaveLength(2);
  review.resolve(Response.json({ question }));
  await vi.runAllTimersAsync();
  expect(outputs()).toHaveLength(1);
  expect(replies()).toHaveLength(2);
});

it("returns empty at the same deadline when the candidate save stays pending", async () => {
  const {
    commitSpeech,
    open,
    outputs,
    replies,
    reviews,
    saveSpeech,
    startDesign,
    tool,
  } = fixture();
  await open();
  startDesign();
  const save = Promise.withResolvers<boolean>();
  commitSpeech("stalled");
  saveSpeech("stalled", save.promise);
  tool();
  await vi.advanceTimersByTimeAsync(19999);
  expect(replies()).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(2);
  expect(outputs()).toMatchObject([{ item: { output: "" } }]);
  expect(replies()).toHaveLength(1);
  save.resolve(true);
  await vi.runAllTimersAsync();
  expect(reviews()).toHaveLength(0);
  expect(replies()).toHaveLength(1);
});
