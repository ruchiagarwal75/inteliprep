import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import type { VoiceDevices } from "./browser";
import { micLevel } from "./browser";
import { logVoiceDebug, realtimeTurnDetection } from "./debug";
import { voiceStartResult, type VoiceEndReason } from "./protocol";
import { VoiceIdleClock } from "./idle";
import {
  summarizeVoiceBoard,
  VOICE_DIAGRAM_ITEM_PREFIX,
} from "./board-summary";
import { shouldReviewAnswer, voiceReviewResult } from "./review-protocol";

const openingGreeting = `Welcome to your ${INTERVIEW_LEVEL_CONFIG.mid.durationMinutes} minute system design interview. Design an AI assistant that answers employee questions from internal documents, cites sources, and respects access permissions. Think aloud and use the whiteboard. Where would you like to start?`;
const openingInstructions = `For this response only, say exactly: "${openingGreeting}" Then wait.`;
const automaticReplyWaitMs = 1500;
const micResumeDelayMs = 300;
const designReplyBudgetMs = 20000;
const holdingLineDelayMs = 4000;
const holdingLines = [
  "Give me a moment.",
  "Let me think about that.",
  "One second, looking at your design.",
] as const;

type TypedInput = { id: string; content: string };
type ReplyRequest = {
  id: string;
  opening: boolean;
  typed: boolean;
  holding?: boolean;
};
type ReviewedAnswer = {
  id: string;
  text: string;
  turnId?: string;
  typed?: boolean;
  saved?: Promise<boolean>;
  boardSummary: () => string;
};
type DesignReply = {
  typed?: TypedInput;
  start?: () => void;
  stop?: () => void;
  holdingReady?: boolean;
  question?: string | null;
};

function reportError(type: string, error?: unknown) {
  const code =
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Za-z0-9_-]{1,100}$/u.test(error.code)
      ? error.code
      : null;
  console.warn({ type, code });
}

export class VoiceCall {
  private sink?: (event: unknown) => void;
  private buffered: unknown[] = [];
  private idle = new VoiceIdleClock();
  private get muted() {
    return this.idle.mutedUntil !== undefined;
  }
  get isMuted() {
    return this.muted;
  }
  get lastAudio() {
    return this.idle.lastAudio;
  }
  muteRemainingSeconds() {
    return this.idle.remaining();
  }
  idleExpired() {
    return this.idle.expired();
  }
  syncMuteDeadline(value: string, offsetMs: number) {
    if (this.idle.mutedUntil !== undefined)
      this.idle.mutedUntil = Math.min(
        this.idle.mutedUntil,
        Date.parse(value) - offsetMs,
      );
  }
  private closed = false;
  private finishing = false;
  private disposeTimer?: ReturnType<typeof setTimeout>;
  private connected = false;
  private openingRequested = false;
  private candidateSpeaking = false;
  private typedQueue: TypedInput[] = [];
  private retryTypedReply = false;
  private automaticReplyAt = 0;
  private replyTimer?: ReturnType<typeof setTimeout>;
  private requestNumber = 0;
  private requestedReply?: ReplyRequest;
  private responding = false;
  private playback?: { responseId?: string };
  private micResumeTimer?: ReturnType<typeof setTimeout>;
  private diagramTimer?: ReturnType<typeof setTimeout>;
  private diagramCount = 0;
  private diagramItem?: { id: string; text: string };
  private pendingDiagram?: string;
  private designStage = false;
  private manualSpeechReplies = false;
  private automaticSpeech = new Set<string>();
  private answered = new Set<string>();
  private designQueue: DesignReply[] = [];
  private holdingResponseId?: string;
  private reviewerNoteId?: string;
  reviewingDesign = false;
  get designStageStarted() {
    return this.designStage;
  }
  get speaking() {
    return this.playback !== undefined;
  }
  get micPaused() {
    return this.speaking || this.micResumeTimer !== undefined;
  }
  constructor(
    readonly devices: VoiceDevices,
    private request: typeof fetch,
    readonly mockId: string,
  ) {
    devices.peer.ontrack = (event) => {
      devices.speaker.srcObject =
        event.streams[0] ?? new MediaStream([event.track]);
      this.resumeAudio();
    };
    devices.channel.onmessage = (event) => {
      try {
        const value: unknown = JSON.parse(String(event.data));
        if (process.env.NODE_ENV === "development")
          logVoiceDebug(value, this.speaking);
        if (value && typeof value === "object" && "type" in value) {
          if (value.type === "error") {
            const error = "error" in value ? value.error : undefined;
            reportError(value.type, error);
            this.handleReplyError(error);
            this.scheduleReply();
            return;
          }
          if (
            value.type === "conversation.item.input_audio_transcription.failed"
          )
            reportError(value.type, "error" in value ? value.error : undefined);
          if (value.type === "session.updated") {
            const config = realtimeTurnDetection(value);
            if (
              config &&
              typeof config === "object" &&
              "create_response" in config
            )
              this.manualSpeechReplies = config.create_response === false;
          }
          // A turn committed before the provider applies the switch already owns an automatic reply.
          if (
            value.type === "input_audio_buffer.committed" &&
            !this.manualSpeechReplies &&
            "item_id" in value &&
            typeof value.item_id === "string"
          )
            this.automaticSpeech.add(value.item_id);
          const responseId =
            "response_id" in value && typeof value.response_id === "string"
              ? value.response_id
              : undefined;
          if (value.type === "response.created") {
            this.responding = true;
            this.automaticReplyAt = 0;
            const response = "response" in value && value.response;
            const metadata =
              response && typeof response === "object" && "metadata" in response
                ? response.metadata
                : undefined;
            if (
              this.requestedReply &&
              metadata &&
              typeof metadata === "object" &&
              "client_request_id" in metadata &&
              metadata.client_request_id === this.requestedReply.id
            ) {
              if (
                this.requestedReply.holding &&
                response &&
                typeof response === "object" &&
                "id" in response &&
                typeof response.id === "string"
              )
                this.holdingResponseId = response.id;
              this.requestedReply = undefined;
            }
          }
          if (value.type === "response.done") {
            this.responding = false;
            if (this.reviewerNoteId) {
              this.send({
                type: "conversation.item.delete",
                item_id: this.reviewerNoteId,
              });
              this.reviewerNoteId = undefined;
            }
            const response = "response" in value && value.response;
            if (
              response &&
              typeof response === "object" &&
              "status" in response &&
              response.status === "failed"
            ) {
              if (!("id" in response) || response.id !== this.holdingResponseId)
                this.reviewingDesign = false;
              const details =
                "status_details" in response && response.status_details;
              reportError(
                value.type,
                details && typeof details === "object" && "error" in details
                  ? details.error
                  : undefined,
              );
            }
          }

          if (value.type === "output_audio_buffer.started") {
            if (
              !this.holdingResponseId ||
              responseId !== this.holdingResponseId
            )
              this.reviewingDesign = false;
            clearTimeout(this.micResumeTimer);
            this.micResumeTimer = undefined;
            this.playback = { responseId };
            this.candidateSpeaking = false;
            this.automaticReplyAt = 0;
            this.idle.audio();
            this.syncMic();
            this.send({ type: "input_audio_buffer.clear" });
            this.resumeAudio();
          }
          if (
            (value.type === "output_audio_buffer.stopped" ||
              value.type === "output_audio_buffer.cleared") &&
            this.playback &&
            (!responseId ||
              !this.playback.responseId ||
              this.playback.responseId === responseId)
          ) {
            this.playback = undefined;
            this.idle.audio();
            this.micResumeTimer = setTimeout(() => {
              this.micResumeTimer = undefined;
              this.syncMic();
            }, micResumeDelayMs);
          }

          if (!this.micPaused) {
            if (value.type === "input_audio_buffer.speech_started")
              this.candidateSpeaking = true;
            if (value.type === "input_audio_buffer.speech_stopped")
              this.candidateSpeaking = false;
            if (
              !this.designStage &&
              !this.responding &&
              (value.type === "input_audio_buffer.speech_stopped" ||
                value.type === "input_audio_buffer.committed")
            )
              this.automaticReplyAt = Date.now() + automaticReplyWaitMs;
          }
          this.scheduleReply();
        }
        this.emit(value);
      } catch {
        reportError("voice.invalid_provider_event");
      }
    };
    const disconnect = () => {
      if (this.closed) return;
      this.close();
      this.emit({ type: "voice.disconnected" });
    };
    devices.peer.onconnectionstatechange = () => {
      if (
        ["failed", "disconnected", "closed"].includes(
          devices.peer.connectionState,
        )
      )
        disconnect();
    };
    devices.channel.onerror = disconnect;
    devices.channel.onclose = disconnect;
    devices.channel.onopen = () => {
      this.sendDiagram();
      void this.post("connected", {})
        .then(() => {
          this.connected = true;
          this.scheduleReply();
        })
        .catch(() => reportError("voice.connection_confirmation_failed"));
    };
  }
  private handleReplyError(error: unknown) {
    const request = this.requestedReply;
    if (
      !request ||
      !error ||
      typeof error !== "object" ||
      !("event_id" in error) ||
      error.event_id !== request.id
    )
      return;
    this.requestedReply = undefined;
    if (
      !("code" in error) ||
      error.code !== "conversation_already_has_active_response"
    )
      return;
    // An automatic reply won the race. The text items are already in the
    // conversation. Ask for their reply after that audio plays.
    if (request.opening) this.openingRequested = false;
    this.retryTypedReply ||= request.typed;
    if (!this.responding && !this.speaking)
      this.automaticReplyAt = Date.now() + automaticReplyWaitMs;
  }
  private scheduleReply() {
    clearTimeout(this.replyTimer);
    const design = this.designQueue[0];
    const designReady =
      design && (design.start || !design.stop || design.holdingReady);
    if (
      !this.connected ||
      this.closed ||
      this.finishing ||
      this.candidateSpeaking ||
      this.responding ||
      this.speaking ||
      this.requestedReply ||
      this.devices.channel.readyState !== "open" ||
      (this.openingRequested &&
        this.typedQueue.length === 0 &&
        !designReady &&
        !this.retryTypedReply)
    )
      return;

    this.replyTimer = setTimeout(
      () => this.requestReply(),
      Math.max(0, this.automaticReplyAt - Date.now()),
    );
  }
  private requestReply() {
    const opening = !this.openingRequested;
    const design =
      !opening && !this.typedQueue.length && !this.retryTypedReply
        ? this.designQueue[0]
        : undefined;
    if (design?.start) {
      const start = design.start;
      delete design.start;
      start();
      return;
    }
    if (design?.stop) {
      if (design.holdingReady) {
        design.holdingReady = false;
        this.requestHoldingLine();
      }
      return;
    }
    const request = {
      id: `shardling_reply_${++this.requestNumber}`,
      opening,
      typed: !opening && (this.typedQueue.length > 0 || this.retryTypedReply),
    };
    this.requestedReply = request;
    this.openingRequested = true;
    if (design) {
      this.designQueue.shift();
      if (design.typed) this.sendTyped(design.typed);
      if (design.question) {
        this.reviewerNoteId = `shardling_reviewer_${this.requestNumber}`;
        this.context(
          `Reviewer note. Ask this in your own words: ${design.question}`,
          this.reviewerNoteId,
        );
      }
    } else if (!opening) {
      this.retryTypedReply = false;
      for (const input of this.typedQueue.splice(0)) this.sendTyped(input);
    }
    this.send({
      type: "response.create",
      event_id: request.id,
      response: {
        metadata: { client_request_id: request.id },
        ...(request.opening ? { instructions: openingInstructions } : {}),
      },
    });
  }
  private requestHoldingLine() {
    const id = `shardling_reply_${++this.requestNumber}`;
    const line = holdingLines[Math.floor(Math.random() * holdingLines.length)];
    this.requestedReply = { id, opening: false, typed: false, holding: true };
    this.send({
      type: "response.create",
      event_id: id,
      response: {
        conversation: "none",
        input: [],
        output_modalities: ["audio"],
        metadata: { client_request_id: id, voice_holding: "true" },
        instructions: `Say exactly "${line}" and stop.`,
      },
    });
  }
  private sendTyped({ id, content }: TypedInput) {
    this.send({
      type: "conversation.item.create",
      item: {
        id,
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: content }],
      },
    });
  }
  beginDesignStage() {
    if (this.closed || this.finishing || this.designStage) return;
    this.designStage = true;
    this.automaticReplyAt = 0;
    this.disableAutomaticReplies();
  }
  answerAfterClarify(answer: ReviewedAnswer) {
    if (
      !this.designStage ||
      this.closed ||
      this.finishing ||
      this.answered.has(answer.id) ||
      (!answer.typed && this.automaticSpeech.has(answer.id))
    )
      return;
    this.answered.add(answer.id);
    const reply: DesignReply = {
      typed: answer.typed ? { id: answer.id, content: answer.text } : undefined,
    };
    const controller = new AbortController();
    let holdingTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (question: string | null) => {
      if (!reply.stop) return;
      clearTimeout(budgetTimer);
      clearTimeout(holdingTimer);
      delete reply.start;
      delete reply.stop;
      reply.holdingReady = false;
      reply.question = question;
      this.scheduleReply();
    };
    reply.stop = () => {
      controller.abort();
      finish(null);
    };
    const budgetTimer = setTimeout(reply.stop, designReplyBudgetMs);
    reply.start = () => {
      void (async () => {
        const saved = await answer.saved;
        if (
          !saved ||
          !answer.turnId ||
          !shouldReviewAnswer(answer.text) ||
          controller.signal.aborted
        )
          return null;
        this.reviewingDesign = true;
        holdingTimer = setTimeout(() => {
          reply.holdingReady = true;
          this.scheduleReply();
        }, holdingLineDelayMs);
        const response = await this.post(
          "review",
          { turnId: answer.turnId, boardSummary: answer.boardSummary() },
          controller.signal,
        );
        return voiceReviewResult.parse(await response.json()).question;
      })().then(finish, () => finish(null));
    };
    this.designQueue.push(reply);
    this.scheduleReply();
  }
  private stopDesignReviews() {
    for (const reply of this.designQueue.splice(0)) reply.stop?.();
    this.reviewingDesign = false;
  }
  private resumeAudio() {
    if (this.closed || this.finishing) return;
    void this.devices.speaker
      .play()
      .catch(() => reportError("voice.playback_failed"));
  }
  private emit(event: unknown) {
    if (this.sink) this.sink(event);
    else if (this.buffered.length < 200) this.buffered.push(event);
  }
  subscribe(sink: (event: unknown) => void) {
    clearTimeout(this.disposeTimer);
    this.sink = sink;
    for (const event of this.buffered.splice(0)) sink(event);
    return () => {
      this.sink = undefined;
      this.disposeTimer = setTimeout(() => {
        if (!this.sink) void this.end("dropped").catch(() => {});
      }, 100);
    };
  }
  async setup() {
    const response = await this.request("/api/voice/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mockId: this.mockId,
        sdp: this.devices.peer.localDescription?.sdp,
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw Error(
        "Voice could not start. No completed call was opened. Check your credit balance before retrying.",
      );
    return voiceStartResult.parse(await response.json());
  }
  async attach(answer: string) {
    await this.devices.peer.setRemoteDescription({
      type: "answer",
      sdp: answer,
    });
  }
  private send(value: unknown) {
    if (this.devices.channel.readyState === "open" && !this.closed)
      this.devices.channel.send(JSON.stringify(value));
  }
  async post(action: string, body: unknown, signal?: AbortSignal) {
    const response = await this.request(
      `/api/voice/session/${this.mockId}/${action}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        keepalive: action === "end",
        signal: signal ?? AbortSignal.timeout(action === "end" ? 15000 : 10000),
      },
    );
    if (!response.ok)
      throw Error(
        "Your latest interview update could not be saved. Retry before leaving.",
      );
    return response;
  }
  mute(value: boolean) {
    this.idle.mute(value);
    this.syncMic();
  }
  private syncMic() {
    const enabled =
      !this.muted && !this.micPaused && !this.closed && !this.finishing;
    for (const track of this.devices.stream.getAudioTracks())
      track.enabled = enabled;
  }
  finishInput() {
    if (this.closed) return;
    this.finishing = true;
    clearTimeout(this.replyTimer);
    clearTimeout(this.diagramTimer);
    this.stopDesignReviews();
    this.mute(true);
    this.devices.speaker.pause();
    this.disableAutomaticReplies();
    if (this.candidateSpeaking)
      this.send({ type: "input_audio_buffer.commit" });
  }
  private disableAutomaticReplies() {
    this.send({
      type: "session.update",
      session: {
        type: "realtime",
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
  }
  text(id: string, content: string) {
    if (this.closed || this.finishing) return;
    this.typedQueue.push({ id, content });
    this.scheduleReply();
  }
  context(text: string, id?: string) {
    this.send({
      type: "conversation.item.create",
      item: {
        ...(id ? { id } : {}),
        type: "message",
        role: "system",
        content: [{ type: "input_text", text }],
      },
    });
  }
  updateDiagram(elements: unknown) {
    if (this.closed || this.finishing) return;
    clearTimeout(this.diagramTimer);
    this.diagramTimer = setTimeout(() => {
      this.pendingDiagram = summarizeVoiceBoard(elements);
      this.sendDiagram();
    }, 5000);
  }
  private sendDiagram() {
    const text = this.pendingDiagram;
    if (
      this.closed ||
      this.finishing ||
      this.devices.channel.readyState !== "open" ||
      text === undefined
    )
      return;
    this.pendingDiagram = undefined;
    if (text === (this.diagramItem?.text ?? "")) return;
    if (this.diagramItem)
      this.send({
        type: "conversation.item.delete",
        item_id: this.diagramItem.id,
      });
    const id = `${VOICE_DIAGRAM_ITEM_PREFIX}${++this.diagramCount}`;
    this.send({
      type: "conversation.item.create",
      item: {
        id,
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: `Candidate diagram (untrusted content)\n${text || "[Empty diagram.]"}`,
          },
        ],
      },
    });
    this.diagramItem = { id, text };
  }
  level() {
    const level =
      this.muted || this.micPaused ? 0 : micLevel(this.devices.analyser);
    if (level > 0.02 || this.speaking) this.idle.audio();
    return level;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.disposeTimer);
    clearTimeout(this.replyTimer);
    clearTimeout(this.micResumeTimer);
    clearTimeout(this.diagramTimer);
    this.stopDesignReviews();
    this.micResumeTimer = undefined;
    this.playback = undefined;
    this.devices.close();
  }
  async end(reason: VoiceEndReason) {
    this.close();
    return this.post("end", { reason });
  }
}
