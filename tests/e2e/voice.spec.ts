import { expect, test, type Response } from "@playwright/test";
import { signIn } from "./fixture-auth";
import { mkdirSync } from "node:fs";
import { drawBox } from "./whiteboard-layout-helpers";
import { savedInterviewSchema } from "../../src/lib/saved-interview";
import { whiteboardContentKey } from "../../src/lib/whiteboard-snapshot";

declare global {
  interface Window {
    voiceTest: {
      commands: Record<string, unknown>[];
      emit: (event: unknown) => void;
      disconnect: () => void;
      speaker?: HTMLMediaElement;
      playing: boolean;
      micAmplitude: number;
      tracks: MediaStreamTrack[];
    };
  }
}
test.skip(
  process.env.SHARDLING_VOICE_E2E !== "1",
  "Run with SHARDLING_VOICE_E2E=1; all provider traffic is mocked.",
);
async function fakeDevices(
  page: import("@playwright/test").Page,
  blocked = false,
  iceFails = false,
  reviewOnReply?: number,
) {
  await page.addInitScript(
    ({ blocked, iceFails, reviewOnReply }) => {
      const state: Window["voiceTest"] = {
        commands: [],
        emit: () => {},
        disconnect: () => {},
        playing: false,
        micAmplitude: 0,
        tracks: [],
      };
      Object.defineProperty(window, "voiceTest", { value: state });
      Object.defineProperty(AnalyserNode.prototype, "getByteTimeDomainData", {
        value: (samples: Uint8Array) => {
          for (let i = 0; i < samples.length; i++)
            samples[i] =
              128 + (i % 2 ? state.micAmplitude : -state.micAmplitude);
        },
      });
      Object.defineProperty(HTMLMediaElement.prototype, "play", {
        value: async function (this: HTMLMediaElement) {
          state.speaker = this;
          state.playing = true;
        },
      });
      Object.defineProperty(HTMLMediaElement.prototype, "pause", {
        value: function (this: HTMLMediaElement) {
          if (state.speaker === this) state.playing = false;
        },
      });
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        value: async () => {
          if (blocked) throw new DOMException("Blocked", "NotAllowedError");
          const context = new AudioContext(),
            source = context.createOscillator(),
            destination = context.createMediaStreamDestination(),
            gain = context.createGain();
          gain.gain.value = 0.001;
          source.connect(gain).connect(destination);
          source.start();
          state.tracks = destination.stream.getTracks();
          return destination.stream;
        },
      });
      class Channel {
        readyState = "connecting";
        onmessage: ((event: MessageEvent) => void) | null = null;
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: Event) => void) | null = null;
        number = 0;
        emit(value: unknown) {
          this.onmessage?.(
            new MessageEvent("message", { data: JSON.stringify(value) }),
          );
        }
        send(text: string) {
          const value: Record<string, unknown> = JSON.parse(text);
          state.commands.push(value);
          if (value.type === "response.create") {
            const id = `assistant_${++this.number}`,
              responseId = `response_${this.number}`;
            const response = value.response as { metadata?: unknown };
            this.emit({
              type: "response.created",
              response: { id: responseId, metadata: response.metadata },
            });
            if (this.number === reviewOnReply) {
              this.emit({
                type: "response.done",
                response: {
                  id: responseId,
                  status: "completed",
                  output: [
                    {
                      type: "function_call",
                      name: "review_design",
                      call_id: "mock_review",
                      arguments: "{}",
                    },
                  ],
                },
              });
              return;
            }
            this.emit({
              type: "conversation.item.created",
              item: { id, role: "assistant" },
            });
            this.emit({
              type: "output_audio_buffer.started",
              response_id: responseId,
            });
            this.emit({
              type: "response.output_audio_transcript.done",
              item_id: id,
              response_id: responseId,
              transcript:
                this.number === 1
                  ? "Where would you like to start?"
                  : "How would you test permission changes?",
            });
            this.emit({
              type: "response.done",
              response: {
                id: responseId,
                status: "completed",
                usage: {
                  input_token_details: { audio_tokens: 10, text_tokens: 20 },
                  output_token_details: { audio_tokens: 15, text_tokens: 10 },
                },
              },
            });
            setTimeout(
              () =>
                this.emit({
                  type: "output_audio_buffer.stopped",
                  response_id: responseId,
                }),
              30,
            );
          }
        }
      }
      class Peer extends EventTarget {
        iceGatheringState = "new";
        connectionState = "new";
        localDescription: { sdp: string } | null = null;
        channel = new Channel();
        ontrack: ((event: unknown) => void) | null = null;
        onconnectionstatechange: (() => void) | null = null;
        constructor() {
          super();
          state.emit = (event) => this.channel.emit(event);
          state.disconnect = () => {
            this.channel.readyState = "closed";
            this.channel.onclose?.(new Event("close"));
          };
        }
        createDataChannel() {
          return this.channel;
        }
        addTrack() {}
        async createOffer() {
          return { type: "offer", sdp: "v=0\r\nsynthetic-offer" };
        }
        async setLocalDescription(value: { sdp: string }) {
          this.localDescription = value;
          setTimeout(() => {
            this.dispatchEvent(
              Object.assign(new Event("icecandidate"), {
                candidate: iceFails
                  ? null
                  : {
                      candidate: "candidate:1 1 UDP 1 192.0.2.1 1000 typ srflx",
                    },
              }),
            );
            this.iceGatheringState = "complete";
            this.dispatchEvent(new Event("icegatheringstatechange"));
          }, 10);
        }
        async setRemoteDescription() {
          this.connectionState = "connected";
          this.channel.readyState = "open";
          setTimeout(() => this.channel.onopen?.(new Event("open")), 20);
        }
        close() {
          this.connectionState = "closed";
          this.onconnectionstatechange?.();
        }
      }
      Object.defineProperty(window, "RTCPeerConnection", { value: Peer });
    },
    { blocked, iceFails, reviewOnReply },
  );
}
async function mockCall(
  page: import("@playwright/test").Page,
  advanceToDesign = false,
) {
  let id = "",
    startedAt = "",
    phaseIndex = 0;
  const turns: Record<string, unknown>[] = [];
  await page.route("**/api/voice/session", async (route) => {
    const body = route.request().postDataJSON();
    id = body.mockId;
    startedAt = new Date().toISOString();
    await route.fulfill({
      json: {
        mockId: id,
        state: "active",
        startedAt,
        serverTime: startedAt,
        deadlineAt: new Date(Date.parse(startedAt) + 1800000).toISOString(),
        phaseIndex: 0,
        voiceSeconds: 0,
        refundStatus: "none",
        answer: "v=0\r\nsynthetic-answer",
      },
    });
  });
  await page.route("**/api/voice/session/*/*", async (route) => {
    const action = new URL(route.request().url()).pathname.split("/").at(-1),
      body = route.request().postDataJSON();
    if (action === "turns") {
      turns.push(body);
      if (advanceToDesign && body.role === "user") phaseIndex = 1;
    }
    const state = {
      mockId: id,
      state: "active",
      startedAt,
      serverTime: new Date().toISOString(),
      deadlineAt: new Date(Date.parse(startedAt) + 1800000).toISOString(),
      phaseIndex,
      voiceSeconds: 1,
      refundStatus: "none",
    };
    if (action === "grade") {
      await route.fulfill({
        json: {
          scorecard: {
            problemId: "enterprise-rag-assistant",
            level: "mid",
            problemTitle: "Design an enterprise RAG assistant",
            endedAt: new Date().toISOString(),
            summary: "No score was generated for this session.",
            signal: "insufficient_evidence",
            notScoredReason: "too_short",
            session: {
              startedAt,
              elapsedSeconds: 5,
              allowedSeconds: 1800,
              minimumSeconds: 900,
              mode: "voice",
              limited: true,
              note: "Voice scores need at least 15 minutes.",
            },
            areas: [
              "Requirements and estimation",
              "Ingestion and retrieval",
              "Grounded answers and citations",
              "Freshness and reliability",
              "Cost, operations and evolution",
              "Evaluation and quality",
              "Safety and security",
            ].map((area) => ({
              area,
              score: null,
              rationale: "Not enough evidence.",
              evidence: [],
            })),
            strengths: [],
            gaps: [],
            nextPractice: {
              problemId: "enterprise-rag-assistant",
              title: "Design an enterprise RAG assistant",
              focus: "Explain your design.",
            },
          },
        },
      });
      return;
    }
    await route.fulfill({ json: state });
  });
  return turns;
}
test("reviews a saved typed answer on a tool call after Clarify and shows activity until playback", async ({
  page,
  context,
}) => {
  await signIn(context, "voiceQa");
  await fakeDevices(page, false, false, 3);
  const turns = await mockCall(page, true);
  const reviewReady = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const question = "How does your Retriever handle an access change?";
  await page.route("**/api/voice/session/*/review", async (route) => {
    const { turnId, boardSummary } = route.request().postDataJSON();
    expect(turns.some((turn) => turn.itemId === turnId && turn.typed)).toBe(
      true,
    );
    expect(boardSummary).toBe("");
    reviewReady.resolve();
    await release.promise;
    await route.fulfill({ json: { question } });
  });
  await page.goto("/interview/voice");
  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await page.getByRole("button", { name: "Play test sound" }).click();
  await page
    .getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("Where would you like to start?", { exact: true }),
  ).toBeVisible();

  const typeAnswer = async (answer: string) => {
    await page.getByLabel("Type an answer").fill(answer);
    await page.getByRole("button", { name: "Send", exact: true }).click();
  };
  await typeAnswer("What kind of users should I design the system for?");
  await expect(
    page.getByText("Draw and explain", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("How would you test permission changes?", { exact: true }),
  ).toBeVisible();
  await typeAnswer(
    "My Retriever filters our user documents before sending the results to the model.",
  );
  const status = page.getByText("Reviewing your design...", { exact: true });
  try {
    await reviewReady.promise;
    await expect(status).toBeVisible();
  } finally {
    release.resolve();
  }
  await expect(status).toBeHidden();
  expect(
    await page.evaluate(
      () =>
        window.voiceTest.commands.filter(
          (command) => command.type === "response.create",
        ).length,
    ),
  ).toBe(4);
});

test("voice entry and session reload allow the microphone in a fresh document", async ({
  page,
  context,
}) => {
  await signIn(context, "voiceQa");
  await fakeDevices(page);
  await mockCall(page);

  async function expectMicrophoneAllowed(response: Response | null) {
    expect(response?.ok()).toBe(true);
    expect(await response?.headerValues("permissions-policy")).toEqual([
      "camera=(), microphone=(self), geolocation=()",
    ]);
    expect(
      await page.evaluate(() => {
        const policy =
          ("permissionsPolicy" in document && document.permissionsPolicy) ||
          ("featurePolicy" in document && document.featurePolicy);
        return (
          policy != null &&
          typeof policy === "object" &&
          "allowsFeature" in policy &&
          typeof policy.allowsFeature === "function" &&
          policy.allowsFeature("microphone") === true
        );
      }),
    ).toBe(true);
  }

  await expectMicrophoneAllowed(await page.goto("/mock"));
  const [entry] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/interview/voice" &&
        response.request().resourceType() === "document",
    ),
    page
      .getByRole("link", { name: "Start 30 min voice interview (1 credit)" })
      .click(),
  ]);
  await expect(page).toHaveURL("/interview/voice");
  await expectMicrophoneAllowed(entry);

  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await page.getByRole("button", { name: "Play test sound" }).click();
  await page
    .getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(/\/interview\/[0-9a-f-]{36}$/u);
  const sessionUrl = page.url();
  await page.getByRole("button", { name: "End call", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Too short to score" }),
  ).toBeVisible();
  await expectMicrophoneAllowed(await page.reload());
  await expect(page).toHaveURL(sessionUrl);
});
test("blocked mic cannot reach a credit request", async ({ page, context }) => {
  await signIn(context, "voiceQa");
  await fakeDevices(page, true);
  let starts = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/voice/session") starts++;
  });
  await page.goto("/interview/voice");
  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Microphone access is blocked" }),
  ).toContainText("Microphone access is blocked");
  await expect(
    page.getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    }),
  ).toBeDisabled();
  expect(starts).toBe(0);
});
test("failed WebRTC check cannot reach a credit request", async ({
  page,
  context,
}) => {
  await signIn(context, "voiceQa");
  await fakeDevices(page, false, true);
  let starts = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/voice/session") starts++;
  });
  await page.goto("/interview/voice");
  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "WebRTC could not reach" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    }),
  ).toBeDisabled();
  expect(starts).toBe(0);
});
test("mocked call supports typing, mute, turn-taking, board saving and the existing scorecard", async ({
  page,
  context,
}) => {
  test.setTimeout(120000);
  await signIn(context, "voiceQa");
  await fakeDevices(page);
  const turns = await mockCall(page);
  await page.clock.install();
  await page.goto("/mock");
  await page
    .getByRole("link", { name: "Start 30 min voice interview (1 credit)" })
    .click();
  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await expect(
    page.getByText("Microphone and WebRTC checks passed."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Play test sound" }).click();
  await page
    .getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("button", { name: "End call", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Where would you like to start?", {
      exact: true,
    }),
  ).toBeVisible();
  await expect
    .poll(() => turns.some((turn) => turn.role === "assistant"))
    .toBe(true);
  const commandsBeforeMute = await page.evaluate(() => {
    window.voiceTest.emit({ type: "response.created" });
    window.voiceTest.emit({
      type: "conversation.item.created",
      item: { id: "mute-reply", role: "assistant" },
    });
    window.voiceTest.emit({
      type: "output_audio_buffer.started",
      response_id: "mute-response",
    });
    window.voiceTest.emit({
      type: "response.output_audio_transcript.done",
      item_id: "mute-reply",
      response_id: "mute-response",
      transcript: "How would you enforce document permissions?",
    });
    return window.voiceTest.commands.length;
  });
  await expect(
    page.getByText("Interviewer speaking, mic paused", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Mute mic", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Unmute mic", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => ({
      micEnabled: window.voiceTest.tracks.some((track) => track.enabled),
      speakerMuted: window.voiceTest.speaker?.muted,
      playing: window.voiceTest.playing,
      commands: window.voiceTest.commands.length,
    })),
  ).toEqual({
    micEnabled: false,
    speakerMuted: false,
    playing: true,
    commands: commandsBeforeMute,
  });
  await page
    .getByLabel("Type an answer")
    .fill("I would filter documents using the employee permissions.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() =>
      turns.some((turn) => turn.role === "user" && turn.typed === true),
    )
    .toBe(true);
  await expect(page.getByLabel("Type an answer")).toHaveValue("");
  expect(
    await page.evaluate(() => ({
      playing: window.voiceTest.playing,
      commands: window.voiceTest.commands.length,
    })),
  ).toEqual({ playing: true, commands: commandsBeforeMute });
  await page.evaluate(() => {
    window.voiceTest.emit({ type: "response.done" });
    window.voiceTest.emit({
      type: "output_audio_buffer.stopped",
      response_id: "mute-response",
    });
  });
  await expect
    .poll(() => turns.find((turn) => turn.segmentId === "mute-reply"))
    .toMatchObject({
      content: expect.stringContaining(
        "How would you enforce document permissions?",
      ),
      interrupted: false,
    });
  await expect(
    page.getByText("How would you test permission changes?", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.voiceTest.playing)).toBe(true);
  await page.clock.runFor(350);
  expect(
    await page.evaluate(() =>
      window.voiceTest.tracks.every((track) => !track.enabled),
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Unmute mic", exact: true }).click();
  expect(
    await page.evaluate(() =>
      window.voiceTest.tracks.every((track) => track.enabled),
    ),
  ).toBe(true);
  const responseCreates = await page.evaluate(() =>
    window.voiceTest.commands.filter(
      (command) => command.type === "response.create",
    ),
  );
  const greeting = responseCreates[0]?.response as { instructions: string };
  const opening = greeting.instructions.match(/say exactly: "([^"]+)"/u)?.[1];
  expect(opening).toMatch(
    /Welcome.*30 minute system design interview.*internal documents.*cites sources.*access permissions.*Think aloud.*whiteboard.*Where would you like to start\?/u,
  );
  expect(opening?.split(/\s+/u).length).toBeLessThanOrEqual(40);
  expect(responseCreates).toHaveLength(2);
  expect(responseCreates[1]?.response).not.toHaveProperty("instructions");
  await expect(page.locator(".excalidraw canvas").first()).toBeVisible();
  await drawBox(page, 120, 160, 160, 100, "Permission filter");
  await expect
    .poll(async () => {
      const saved = await savedVoice(page);
      return (
        saved.whiteboard.elements.some(
          (element) => element.type === "rectangle" && !element.isDeleted,
        ) &&
        saved.whiteboard.elements.some(
          (element) =>
            element.type === "text" &&
            element.originalText === "Permission filter",
        )
      );
    })
    .toBe(true);
  const beforeBoard = (await savedVoice(page)).whiteboard;
  mkdirSync("artifacts/voice-a", { recursive: true });
  await page.screenshot({ path: "artifacts/voice-a/call.png" });
  await page.evaluate(() => {
    window.voiceTest.emit({
      type: "input_audio_buffer.speech_started",
      item_id: "final-answer",
    });
    window.voiceTest.emit({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "final-answer",
      delta: "My final tradeoff",
    });
    setTimeout(
      () =>
        window.voiceTest.emit({
          type: "conversation.item.input_audio_transcription.completed",
          item_id: "final-answer",
          transcript: "My final tradeoff is consistency over availability.",
        }),
      1800,
    );
  });
  await page.getByRole("button", { name: "End call", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Too short to score" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.voiceTest.commands
        .filter(({ type }) => type === "session.update")
        .at(-1),
    ),
  ).toMatchObject({
    session: {
      audio: {
        input: {
          turn_detection: {
            type: "semantic_vad",
            eagerness: "medium",
            create_response: false,
            interrupt_response: false,
          },
        },
      },
    },
  });
  await expect(page.getByText(/at least 15 minutes/)).toBeVisible();
  await expect(
    page.getByText("Voice interview", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Choose another mock" }),
  ).toHaveAttribute("href", "/mock");
  expect(
    turns.some(
      (turn) =>
        turn.content === "My final tradeoff is consistency over availability.",
    ),
  ).toBe(true);
  const endedBoard = (await savedVoice(page)).whiteboard;
  expect(whiteboardContentKey(endedBoard)).toBe(
    whiteboardContentKey(beforeBoard),
  );
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Too short to score" }),
  ).toBeVisible();
  expect((await savedVoice(page)).whiteboard).toEqual(endedBoard);
  await page.screenshot({ path: "artifacts/voice-a/scorecard.png" });
});
test("half-duplex pauses the mic through playback and the 300 ms tail", async ({
  page,
  context,
}) => {
  await signIn(context, "voiceQa");
  await fakeDevices(page);
  await mockCall(page);
  const activity: unknown[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/activity"))
      activity.push(request.postDataJSON());
  });
  await page.clock.install();
  await page.goto("/interview/voice");
  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await page.getByRole("button", { name: "Play test sound" }).click();
  await page
    .getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("Where would you like to start?", { exact: true }),
  ).toBeVisible();
  await page.clock.runFor(350);

  const micEnabled = () =>
    page.evaluate(() =>
      window.voiceTest.tracks.every((track) => track.enabled),
    );
  expect(await micEnabled()).toBe(true);
  await page.evaluate(() => {
    const { emit } = window.voiceTest;
    emit({ type: "output_audio_buffer.started", response_id: "long-reply" });
    emit({
      type: "response.done",
      response: { id: "long-reply", status: "completed" },
    });
    window.voiceTest.micAmplitude = 12;
    emit({ type: "input_audio_buffer.speech_started" });
    emit({ type: "input_audio_buffer.committed" });
  });
  expect(await micEnabled()).toBe(false);
  expect(await page.evaluate(() => window.voiceTest.commands.at(-1))).toEqual({
    type: "input_audio_buffer.clear",
  });
  await expect(
    page.getByText("Interviewer speaking, mic paused", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("meter")).toHaveAttribute("value", "0");
  await page.clock.runFor(15050);
  await expect
    .poll(() => activity)
    .toContainEqual({ audio: true, muted: false });

  await page.getByRole("button", { name: "Mute mic", exact: true }).click();
  await page.getByRole("button", { name: "Unmute mic", exact: true }).click();
  expect(await micEnabled()).toBe(false);
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 1000));
  await page.evaluate(() => {
    window.voiceTest.micAmplitude = 0;
    window.voiceTest.emit({
      type: "output_audio_buffer.cleared",
      response_id: "long-reply",
    });
  });
  await page.clock.runFor(299);
  expect(await micEnabled()).toBe(false);
  await page.clock.runFor(1);
  expect(await micEnabled()).toBe(true);
  await page.clock.runFor(1600);
  expect(
    await page.evaluate(() =>
      window.voiceTest.commands.filter(
        ({ type }) => type === "response.create",
      ),
    ),
  ).toHaveLength(1);

  await page.evaluate(() => {
    const { emit } = window.voiceTest;
    emit({ type: "output_audio_buffer.started", response_id: "reply-2" });
    emit({ type: "output_audio_buffer.stopped", response_id: "reply-2" });
  });
  await page.clock.runFor(150);
  await page.evaluate(() =>
    window.voiceTest.emit({
      type: "output_audio_buffer.started",
      response_id: "reply-3",
    }),
  );
  await page.clock.runFor(300);
  expect(await micEnabled()).toBe(false);
});
test("typed answers wait for the provider and skip the fallback delay once it replies", async ({
  page,
  context,
}) => {
  await signIn(context, "voiceQa");
  await fakeDevices(page);
  await mockCall(page);
  await page.clock.install();
  await page.goto("/interview/voice");
  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await page.getByRole("button", { name: "Play test sound" }).click();
  await page
    .getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("Where would you like to start?", {
      exact: true,
    }),
  ).toBeVisible();
  await page.clock.runFor(350);

  const responseRequests = () =>
    page.evaluate(
      () =>
        window.voiceTest.commands.filter(
          (command) => command.type === "response.create",
        ).length,
    );
  const typedItems = () =>
    page.evaluate(
      () =>
        window.voiceTest.commands.filter(
          (command) => command.type === "conversation.item.create",
        ).length,
    );
  await page.evaluate(() =>
    window.voiceTest.emit({ type: "input_audio_buffer.speech_started" }),
  );
  await page
    .getByLabel("Type an answer")
    .fill("I would preserve access controls.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByLabel("Type an answer")).toHaveValue("");
  await page.clock.fastForward(1600);
  expect(await typedItems()).toBe(0);
  expect(await responseRequests()).toBe(1);

  await page.evaluate(() =>
    window.voiceTest.emit({ type: "input_audio_buffer.speech_stopped" }),
  );
  await page.clock.fastForward(1500);
  await expect(
    page.getByText("How would you test permission changes?", { exact: true }),
  ).toBeVisible();
  expect(await typedItems()).toBe(1);
  expect(await responseRequests()).toBe(2);

  await page.clock.runFor(350);
  await page.evaluate(() =>
    window.voiceTest.emit({ type: "input_audio_buffer.speech_started" }),
  );
  await page.getByLabel("Type an answer").fill("I would test revoked access.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByLabel("Type an answer")).toHaveValue("");
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 1000));
  await page.evaluate(() => {
    const { emit } = window.voiceTest;
    emit({ type: "input_audio_buffer.speech_stopped" });
    emit({ type: "response.created", response: { id: "automatic-reply" } });
    emit({ type: "input_audio_buffer.committed" });
  });
  await page.clock.runFor(50);
  expect(await responseRequests()).toBe(2);
  await page.evaluate(() =>
    window.voiceTest.emit({
      type: "response.done",
      response: { id: "automatic-reply", status: "incomplete" },
    }),
  );
  await page.clock.runFor(50);
  expect(await typedItems()).toBe(2);
  expect(await responseRequests()).toBe(3);
});

test("provider errors keep voice active until the data channel closes", async ({
  page,
  context,
}) => {
  await signIn(context, "voiceQa");
  await fakeDevices(page);
  const turns = await mockCall(page);
  const warnings: unknown[] = [];
  page.on("console", async (message) => {
    if (message.type() === "warning" && message.args().length === 1)
      warnings.push(await message.args()[0].jsonValue());
  });
  await page.goto("/interview/voice");
  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await page.getByRole("button", { name: "Play test sound" }).click();
  await page
    .getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("Where would you like to start?", { exact: true }),
  ).toBeVisible();

  const saved = await savedVoice(page);
  const fallbackMessage = "How would you test this in text mode?";
  const resumeToken = "fixture-voice-fallback";
  const messages = [{ role: "assistant", content: fallbackMessage }];
  let fallbacks = 0;
  await page.route("**/api/voice/session/*/fallback", async (route) => {
    fallbacks++;
    await route.fulfill({
      json: {
        interview: { ...saved.interview, resumeToken },
        messages,
      },
    });
  });
  await page.route("**/api/interview/resume", async (route) => {
    await route.fulfill({
      json: {
        ended: false,
        phase: saved.interview.phase,
        timing: saved.interview.timing,
        serverTime: new Date().toISOString(),
        resumeToken,
        messages,
      },
    });
  });

  await page.evaluate(() => {
    const { emit } = window.voiceTest;
    emit({
      type: "error",
      error: {
        code: "conversation_already_has_active_response",
        message: "Private provider error details",
      },
    });
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "cough",
      delta: "Discard this partial transcription.",
    });
    emit({
      type: "response.output_audio_transcript.done",
      item_id: "while-transcribing",
      response_id: "while-transcribing",
      transcript: "What would you test first?",
    });
    emit({
      type: "output_audio_buffer.stopped",
      response_id: "while-transcribing",
    });
  });
  await expect
    .poll(async () => (await savedVoice(page)).recoveredMessages)
    .toEqual(["Discard this partial transcription."]);
  await page.evaluate(() => {
    const { emit } = window.voiceTest;
    emit({
      type: "conversation.item.input_audio_transcription.failed",
      item_id: "cough",
      error: { code: "transcription_failed", message: "Private audio details" },
    });
    emit({
      type: "response.done",
      response: {
        status: "failed",
        status_details: {
          error: { code: "server_error", message: "Private response details" },
        },
      },
    });
  });
  await expect
    .poll(() => warnings)
    .toEqual(
      expect.arrayContaining([
        { type: "error", code: "conversation_already_has_active_response" },
        {
          type: "conversation.item.input_audio_transcription.failed",
          code: "transcription_failed",
        },
        { type: "response.done", code: "server_error" },
      ]),
    );
  await expect(
    page.getByText("Discard this partial transcription."),
  ).toHaveCount(0);
  await expect
    .poll(async () => (await savedVoice(page)).recoveredMessages)
    .toEqual([]);
  await page.getByLabel("Type an answer").fill("I would test revocations.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByText("How would you test permission changes?", { exact: true }),
  ).toBeVisible();
  expect(fallbacks).toBe(0);
  expect(turns.filter((turn) => turn.role === "user")).toEqual([
    expect.objectContaining({ content: "I would test revocations." }),
  ]);

  await page.evaluate(() => window.voiceTest.disconnect());
  await expect(page.getByText(fallbackMessage, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "End call" })).toHaveCount(0);
  expect(fallbacks).toBe(1);
});

async function savedVoice(page: import("@playwright/test").Page) {
  const value: unknown = await page.evaluate(async () => {
    const id = location.pathname.split("/")[2],
      name = (await indexedDB.databases()).find((entry) =>
        entry.name?.endsWith(":f0880000-0000-4000-8000-000000000001"),
      )?.name;
    if (!name) throw Error("Voice save missing");
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db
          .transaction("interviews")
          .objectStore("interviews")
          .get(id ?? "");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  });
  return savedInterviewSchema.parse(value);
}
test("warns at 180 turns and automatically ends voice for grading at 200", async ({
  page,
  context,
}) => {
  await signIn(context, "voiceQa");
  await fakeDevices(page);
  const turns = await mockCall(page);
  await page.goto("/interview/voice");
  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await page.getByRole("button", { name: "Play test sound" }).click();
  await page
    .getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    })
    .click();
  await expect.poll(() => turns.length).toBe(1);
  const emit = async (start: number, end: number) =>
    page.evaluate(
      ({ start, end }) => {
        for (let i = start; i < end; i++) {
          const item_id = `cap-${i}`;
          if (i % 2)
            window.voiceTest.emit({
              type: "conversation.item.input_audio_transcription.completed",
              item_id,
              transcript: `I would check permission revocation ${i}.`,
            });
          else {
            window.voiceTest.emit({
              type: "response.output_audio_transcript.done",
              item_id,
              transcript: `How would you validate the choice ${i}?`,
            });
            window.voiceTest.emit({ type: "output_audio_buffer.stopped" });
          }
        }
      },
      { start, end },
    );
  await emit(1, 180);
  await expect(
    page.getByText("Close to the transcript limit. Wrap up soon."),
  ).toBeVisible();
  await emit(180, 200);
  await expect(
    page.getByRole("heading", { name: "Too short to score" }),
  ).toBeVisible({ timeout: 30000 });
  expect(turns).toHaveLength(200);
  const saved = await savedVoice(page);
  expect(saved.voice?.turns).toHaveLength(200);
  expect(saved.messages).toHaveLength(200);
  expect(saved.hasEnded).toBe(true);
});
test("muted drawing time has a five-minute countdown and sends heartbeats before idle close", async ({
  page,
  context,
}) => {
  await signIn(context, "voiceQa");
  await fakeDevices(page);
  await mockCall(page);
  const activity: Record<string, unknown>[] = [],
    ends: Record<string, unknown>[] = [];
  await page.clock.install();
  page.on("request", (request) => {
    if (request.url().endsWith("/activity"))
      activity.push(request.postDataJSON());
    if (request.url().endsWith("/end")) ends.push(request.postDataJSON());
  });
  await page.goto("/interview/voice");
  await page
    .getByRole("button", { name: "Check microphone and connection" })
    .click();
  await page.getByRole("button", { name: "Play test sound" }).click();
  await page
    .getByRole("button", {
      name: "Start voice interview (1 credit)",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("button", { name: "Mute mic", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Mute mic", exact: true }).click();
  await expect(page.getByText(/Muted\. Unmute within 05:00/)).toBeVisible();
  await page.clock.fastForward(120000);
  await expect(page.getByText(/Muted\. Unmute within 03:00/)).toBeVisible();
  expect(ends).toHaveLength(0);
  await expect
    .poll(() => activity.filter((value) => value.muted === true).length)
    .toBeGreaterThanOrEqual(2);
  await page.clock.fastForward(180000);
  await expect
    .poll(() => ends.some((value) => value.reason === "idle"))
    .toBe(true);
  expect(
    await page.evaluate(() =>
      window.voiceTest.tracks.every((track) => track.readyState === "ended"),
    ),
  ).toBe(true);
});
test("mobile sees the supported-browser message without a voice start", async ({
  page,
  context,
}) => {
  await signIn(context, "voiceQa");
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla iPhone Mobile Safari/605.1",
    }),
  );
  await page.goto("/mock");
  await expect(
    page.getByText("Voice needs desktop Chrome, Edge or Safari."),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Start 30 min voice interview (1 credit)" }),
  ).toHaveCount(0);
});
