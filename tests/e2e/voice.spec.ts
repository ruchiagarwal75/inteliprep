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
) {
  await page.addInitScript(
    ({ blocked, iceFails }) => {
      const state: Window["voiceTest"] = {
        commands: [],
        emit: () => {},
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
            this.emit({ type: "response.created" });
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
    { blocked, iceFails },
  );
}
async function mockCall(page: import("@playwright/test").Page) {
  let id = "",
    startedAt = "";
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
    const state = {
      mockId: id,
      state: "active",
      startedAt,
      serverTime: new Date().toISOString(),
      deadlineAt: new Date(Date.parse(startedAt) + 1800000).toISOString(),
      phaseIndex: 0,
      voiceSeconds: 1,
      refundStatus: "none",
    };
    if (action === "turns") turns.push(body);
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
test("mocked call supports typing, mute, interruption, board saving and the existing scorecard", async ({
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
    page.getByText("Interviewer speaking", { exact: true }),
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
  await page
    .getByLabel("Type an answer")
    .fill("I would filter documents using the employee permissions.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() =>
      turns.some((turn) => turn.role === "user" && turn.typed === true),
    )
    .toBe(true);
  await expect(
    page.getByText("How would you test permission changes?", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.voiceTest.playing)).toBe(true);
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
  expect(responseCreates[0]).toEqual({
    type: "response.create",
    response: {
      instructions: expect.stringMatching(
        /greet the candidate.*30 minute system design interview.*internal documents.*cites its sources.*each employee can access.*think out loud.*whiteboard.*End with "Where would you like to start\?".*under 20 seconds/,
      ),
    },
  });
  expect(responseCreates.slice(1)).toEqual([{ type: "response.create" }]);
  const quietOverlap = await page.evaluate(() => {
    const { emit, commands, speaker } = window.voiceTest;
    if (!speaker) throw Error("Mock speaker missing");
    speaker.volume = 0.8;
    emit({ type: "response.created" });
    emit({
      type: "response.output_item.added",
      response_id: "interrupt-response",
      item: { id: "interrupted", role: "assistant" },
    });
    emit({
      type: "output_audio_buffer.started",
      response_id: "interrupt-response",
    });
    emit({
      type: "response.output_audio_transcript.delta",
      item_id: "interrupted",
      response_id: "interrupt-response",
      delta: "These words were never heard.",
    });
    const commandOffset = commands.length;
    window.voiceTest.micAmplitude = 8;
    emit({ type: "input_audio_buffer.speech_started" });
    setTimeout(() => {
      window.voiceTest.micAmplitude = 0;
      emit({ type: "input_audio_buffer.speech_stopped" });
    }, 200);
    return {
      commandOffset,
      volume: speaker.volume,
      playing: window.voiceTest.playing,
    };
  });
  expect(quietOverlap.volume).toBeCloseTo(0.24);
  expect(quietOverlap.playing).toBe(true);
  await page.clock.runFor(900);
  expect(
    await page.evaluate(
      (offset) => ({
        volume: window.voiceTest.speaker?.volume,
        playing: window.voiceTest.playing,
        commands: window.voiceTest.commands.slice(offset),
      }),
      quietOverlap.commandOffset,
    ),
  ).toEqual({ volume: 0.8, playing: true, commands: [] });
  expect(turns.some((turn) => turn.interrupted === true)).toBe(false);

  await page.evaluate(() => {
    window.voiceTest.micAmplitude = 1;
    window.voiceTest.emit({ type: "input_audio_buffer.speech_started" });
  });
  await page.clock.runFor(1100);
  expect(
    await page.evaluate(
      (offset) => ({
        volume: window.voiceTest.speaker?.volume,
        playing: window.voiceTest.playing,
        commands: window.voiceTest.commands.slice(offset),
      }),
      quietOverlap.commandOffset,
    ),
  ).toEqual({ volume: 0.8, playing: true, commands: [] });

  await page.evaluate(() => {
    window.voiceTest.micAmplitude = 8;
    window.voiceTest.emit({ type: "input_audio_buffer.speech_stopped" });
    window.voiceTest.emit({
      type: "input_audio_buffer.speech_started",
      item_id: "empty-audio",
    });
  });
  await page.clock.runFor(810);
  expect(
    await page.evaluate(
      (offset) => ({
        volume: window.voiceTest.speaker?.volume,
        playing: window.voiceTest.playing,
        commands: window.voiceTest.commands.slice(offset),
      }),
      quietOverlap.commandOffset,
    ),
  ).toEqual({
    volume: 0.8,
    playing: false,
    commands: [
      { type: "response.cancel" },
      { type: "output_audio_buffer.clear" },
    ],
  });
  await page.evaluate(() => {
    window.voiceTest.emit({ type: "response.done" });
    window.voiceTest.emit({
      type: "output_audio_buffer.cleared",
      response_id: "interrupt-response",
    });
    window.voiceTest.micAmplitude = 0;
    window.voiceTest.emit({
      type: "input_audio_buffer.speech_stopped",
      item_id: "empty-audio",
    });
    window.voiceTest.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "empty-audio",
      transcript: "",
    });
  });
  expect(await page.evaluate(() => window.voiceTest.playing)).toBe(false);
  await expect
    .poll(() => turns.some((turn) => turn.interrupted === true))
    .toBe(true);
  expect(
    turns.find((turn) => turn.interrupted === true)?.content,
  ).not.toContain("never heard");
  await page.clock.runFor(2500);
  expect(await page.evaluate(() => window.voiceTest.commands.at(-1))).toEqual({
    type: "response.create",
    response: {
      instructions:
        "You were briefly cut off by background noise. Say one short natural line like 'Sorry, as I was saying' and finish your previous point.",
    },
  });
  expect(await page.evaluate(() => window.voiceTest.playing)).toBe(true);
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
test("a real spoken reply uses the provider response and the stall watchdog waits while muted", async ({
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
    page.getByText("Where would you like to start?", { exact: true }),
  ).toBeVisible();
  await page.clock.runFor(60);

  const requests = () =>
    page.evaluate(() =>
      window.voiceTest.commands.filter(
        (command) => command.type === "response.create",
      ),
    );
  async function interrupt(itemId: string) {
    const responseId = `reply-for-${itemId}`;
    await page.evaluate(
      ({ itemId, responseId }) => {
        const state = window.voiceTest;
        state.emit({ type: "response.created" });
        state.emit({
          type: "response.output_item.added",
          response_id: responseId,
          item: { id: responseId, role: "assistant" },
        });
        state.emit({
          type: "output_audio_buffer.started",
          response_id: responseId,
        });
        state.micAmplitude = 8;
        state.emit({
          type: "input_audio_buffer.speech_started",
          item_id: itemId,
        });
      },
      { itemId, responseId },
    );
    await page.clock.runFor(810);
    expect(await page.evaluate(() => window.voiceTest.commands.at(-1))).toEqual(
      {
        type: "output_audio_buffer.clear",
      },
    );
    await page.evaluate(
      ({ itemId, responseId }) => {
        const state = window.voiceTest;
        state.micAmplitude = 0;
        state.emit({ type: "response.done" });
        state.emit({
          type: "output_audio_buffer.cleared",
          response_id: responseId,
        });
        state.emit({
          type: "input_audio_buffer.speech_stopped",
          item_id: itemId,
        });
      },
      { itemId, responseId },
    );
  }

  await interrupt("real-speech");
  await page.evaluate(() => {
    const { emit } = window.voiceTest;
    emit({ type: "response.created" });
    emit({ type: "response.done" });
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "real-speech",
      transcript: "I would cache the permission checks.",
    });
  });
  await page.clock.fastForward(2500);
  expect(await requests()).toHaveLength(1);
  await page.evaluate(() => {
    const { emit } = window.voiceTest;
    emit({
      type: "output_audio_buffer.started",
      response_id: "real-speech-reply",
    });
    emit({
      type: "output_audio_buffer.stopped",
      response_id: "real-speech-reply",
    });
  });
  await page.clock.fastForward(8000);
  expect(await requests()).toHaveLength(1);

  await interrupt("stalled-response");
  await page.evaluate(() => {
    window.voiceTest.emit({ type: "response.created" });
    window.voiceTest.emit({ type: "response.done" });
  });
  await page.clock.fastForward(2500);
  expect(await requests()).toHaveLength(1);
  await page.getByRole("button", { name: "Mute mic", exact: true }).click();
  await page.clock.fastForward(6000);
  expect(await requests()).toHaveLength(1);
  await page.getByRole("button", { name: "Unmute mic", exact: true }).click();
  await expect.poll(requests).toHaveLength(2);
  expect((await requests()).at(-1)).toEqual({
    type: "response.create",
    response: {
      instructions: expect.stringContaining("finish your previous point."),
    },
  });
});
test("typed answers during speech get a reply when the provider does not start one", async ({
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
  await expect.poll(typedItems).toBe(1);
  await page.clock.fastForward(1600);
  expect(await responseRequests()).toBe(1);

  await page.evaluate(() =>
    window.voiceTest.emit({ type: "input_audio_buffer.speech_stopped" }),
  );
  await page.clock.fastForward(1500);
  await expect(
    page.getByText("How would you test permission changes?", { exact: true }),
  ).toBeVisible();
  expect(await responseRequests()).toBe(2);

  await page.evaluate(() =>
    window.voiceTest.emit({ type: "input_audio_buffer.speech_started" }),
  );
  await page
    .getByLabel("Type an answer")
    .fill("I would verify access revocation.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(typedItems).toBe(2);
  await page.evaluate(() => {
    window.voiceTest.emit({ type: "input_audio_buffer.speech_stopped" });
    window.voiceTest.emit({ type: "response.created" });
  });
  await page.clock.fastForward(1600);
  expect(await responseRequests()).toBe(2);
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
