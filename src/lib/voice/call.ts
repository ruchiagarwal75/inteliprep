import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import { signalsClarifyCompletion } from "@/lib/candidate-actions";
import type { VoiceDevices } from "./browser";
import { micLevel } from "./browser";
import { logVoiceDebug } from "./debug";
import { voiceStartResult, type VoiceEndReason } from "./protocol";
import { VoiceIdleClock } from "./idle";
import {
  summarizeVoiceBoard,
  VOICE_DIAGRAM_ITEM_PREFIX,
} from "./board-summary";
import {
  completedReviewCalls,
  VOICE_DESIGN_HANDOFF,
  VOICE_HOLDING_LINES,
  VOICE_REVIEW_TOOL,
  voiceReviewResult,
} from "./review-protocol";

const openingGreeting = `Welcome to your ${INTERVIEW_LEVEL_CONFIG.mid.durationMinutes} minute system design interview. Design an AI assistant that answers employee questions from internal documents, cites sources, and respects access permissions. Think aloud and use the whiteboard. Where would you like to start?`;
const openingInstructions = `For this response only, say exactly: "${openingGreeting}" Then wait.`;
const greetingTimeoutMs = 30000;
const handoffInstructions = `For this response only, say exactly: "${VOICE_DESIGN_HANDOFF}" Then wait.`;
const emptyReviewInstructions = `For this response only, if the candidate has yet to walk through a design, say exactly: "${VOICE_DESIGN_HANDOFF}" Otherwise ask exactly: "What would you like to go deeper on next?" Then wait.`;
const automaticReplyWaitMs = 1500;
const micResumeDelayMs = 300;
const designReplyBudgetMs = 20000;
const holdingLineDelayMs = 4000;

type TypedInput = { id: string; content: string };
type ReplyRequest = {
  id: string;
  opening: boolean;
  typed: boolean;
  review?: PendingReview;
};
type PendingReview = {
  pending: boolean;
  toolResponseId?: string;
  toolPlayedAudio: boolean;
  instructions?: string;
  stop?: () => void;
  holdingReady?: boolean;
};
type CandidateSave = {
  finishedClarifying?: boolean;
  result: Promise<string | null>;
  resolve: (turnId: string | null | Promise<string | null>) => void;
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
  private greetingResponseId?: string;
  private greetingFinished = false;
  private greetingRetried = false;
  private greetingTimer?: ReturnType<typeof setTimeout>;
  private discardedGreetings = new Set<string>();
  private automaticReplies = false;
  private candidateSpeaking = false;
  private typedQueue: TypedInput[] = [];
  private retryTypedReply = false;
  private automaticReplyAt = 0;
  private replyTimer?: ReturnType<typeof setTimeout>;
  private requestNumber = 0;
  private requestedReply?: ReplyRequest;
  private responding = false;
  private playback?: { responseId?: string };
  private lastPlaybackResponseId?: string;
  private micResumeTimer?: ReturnType<typeof setTimeout>;
  private diagramTimer?: ReturnType<typeof setTimeout>;
  private diagramCount = 0;
  private diagramItem?: { id: string; text: string };
  private pendingDiagram?: string;
  private phaseIndex = 0;
  private latestCandidateId?: string;
  private candidateSaves = new Map<string, CandidateSave>();
  private handledReviewCalls = new Set<string>();
  private review?: PendingReview;
  private boardSummary = () => "";
  private reviewReplyId?: string;
  reviewingDesign = false;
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
    this.syncMic();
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
          if (
            value.type === "input_audio_buffer.committed" &&
            "item_id" in value &&
            typeof value.item_id === "string"
          ) {
            this.latestCandidateId = value.item_id;
            this.candidateSave(value.item_id);
          }
          const response =
            "response" in value &&
            value.response &&
            typeof value.response === "object"
              ? value.response
              : undefined;
          const responseId =
            "response_id" in value && typeof value.response_id === "string"
              ? value.response_id
              : response && "id" in response && typeof response.id === "string"
                ? response.id
                : undefined;
          if (responseId && this.discardedGreetings.has(responseId)) {
            if (
              value.type === "response.done" ||
              value.type === "output_audio_buffer.cleared"
            )
              this.emit(value);
            return;
          }
          if (value.type === "response.created") {
            const metadata =
              response && "metadata" in response
                ? response.metadata
                : undefined;
            const requestId =
              metadata &&
              typeof metadata === "object" &&
              "client_request_id" in metadata
                ? metadata.client_request_id
                : undefined;
            if (
              responseId &&
              metadata &&
              typeof metadata === "object" &&
              "voice_greeting" in metadata &&
              metadata.voice_greeting === "true" &&
              requestId !== this.requestedReply?.id
            ) {
              this.discardedGreetings.add(responseId);
              return;
            }
            this.responding = true;
            this.automaticReplyAt = 0;
            if (this.requestedReply && requestId === this.requestedReply.id) {
              if (responseId) {
                if (this.requestedReply.opening)
                  this.greetingResponseId = responseId;
                if (this.requestedReply.review) this.reviewReplyId = responseId;
              }
              this.requestedReply = undefined;
            }
          }
          if (value.type === "response.done") {
            this.responding = false;
            const status =
              response && "status" in response ? response.status : undefined;
            if (
              this.greetingResponseId &&
              responseId === this.greetingResponseId &&
              (status === "failed" || status === "cancelled")
            )
              this.retryGreeting();
            if (
              this.reviewReplyId &&
              responseId === this.reviewReplyId &&
              response &&
              (status === "failed" ||
                status === "cancelled" ||
                ("output" in response &&
                  Array.isArray(response.output) &&
                  response.output.length === 0))
            )
              this.resumeAfterReview();
            if (response && status === "failed") {
              const details =
                "status_details" in response && response.status_details;
              reportError(
                value.type,
                details && typeof details === "object" && "error" in details
                  ? details.error
                  : undefined,
              );
            }
            this.startReview(response, responseId);
          }

          if (value.type === "output_audio_buffer.started") {
            clearTimeout(this.micResumeTimer);
            this.micResumeTimer = undefined;
            this.playback = { responseId };
            if (responseId) this.lastPlaybackResponseId = responseId;
            const review = this.review;
            if (review && responseId && review.toolResponseId === responseId) {
              review.toolPlayedAudio = true;
              review.holdingReady = false;
            }
            this.candidateSpeaking = false;
            this.automaticReplyAt = 0;
            this.idle.audio();
            this.syncMic();
            this.send({ type: "input_audio_buffer.clear" });
            if (this.reviewReplyId && responseId === this.reviewReplyId)
              this.resumeAfterReview();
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
          if (
            value.type === "output_audio_buffer.cleared" &&
            this.reviewReplyId &&
            responseId === this.reviewReplyId
          )
            this.resumeAfterReview();
          if (
            value.type === "output_audio_buffer.stopped" &&
            this.greetingResponseId &&
            this.greetingResponseId === responseId
          )
            this.finishGreeting();

          if (this.greetingFinished && !this.micPaused) {
            if (value.type === "input_audio_buffer.speech_started")
              this.candidateSpeaking = true;
            if (value.type === "input_audio_buffer.speech_stopped")
              this.candidateSpeaking = false;
            if (
              this.automaticReplies &&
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
    if (request.opening) this.retryGreeting();
    if (
      !("code" in error) ||
      error.code !== "conversation_already_has_active_response"
    ) {
      if (request.review) this.resumeAfterReview();
      return;
    }
    // Retry after the active reply. The typed items and tool output are
    // already in the conversation.
    if (request.review) this.review = request.review;
    this.retryTypedReply ||= request.typed;
    if (!this.responding && !this.speaking)
      this.automaticReplyAt = Date.now() + automaticReplyWaitMs;
  }
  private scheduleReply() {
    clearTimeout(this.replyTimer);
    if (
      !this.connected ||
      this.closed ||
      this.finishing ||
      this.candidateSpeaking ||
      this.responding ||
      this.speaking ||
      this.requestedReply ||
      this.reviewReplyId ||
      (this.openingRequested && !this.greetingFinished) ||
      (this.review?.pending && !this.review.holdingReady) ||
      this.devices.channel.readyState !== "open" ||
      (this.openingRequested &&
        this.typedQueue.length === 0 &&
        !this.review &&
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
    const review = opening ? undefined : this.review;
    if (review?.pending) {
      if (review.holdingReady) {
        review.holdingReady = false;
        this.requestHoldingLine();
      }
      return;
    }
    const request = {
      id: `shardling_reply_${++this.requestNumber}`,
      opening,
      review,
      typed:
        !opening &&
        !review &&
        (this.typedQueue.length > 0 || this.retryTypedReply),
    };
    this.requestedReply = request;
    this.openingRequested = true;
    if (opening)
      this.greetingTimer ??= setTimeout(
        () => this.skipGreeting(),
        greetingTimeoutMs,
      );
    if (review) {
      this.review = undefined;
    } else if (!opening) {
      this.retryTypedReply = false;
      for (const input of this.typedQueue.splice(0)) this.sendTyped(input);
    }
    const typedHandoff =
      request.typed &&
      this.latestCandidateId &&
      this.candidateSaves.get(this.latestCandidateId)?.finishedClarifying;
    const instructions = opening
      ? openingInstructions
      : (review?.instructions ??
        (typedHandoff ? handoffInstructions : undefined));
    this.send({
      type: "response.create",
      event_id: request.id,
      response: {
        metadata: {
          client_request_id: request.id,
          ...(opening ? { voice_greeting: "true" } : {}),
        },
        ...(review || typedHandoff ? { tool_choice: "none" } : {}),
        ...(instructions ? { instructions } : {}),
      },
    });
  }
  private retryGreeting() {
    if (this.greetingRetried || this.greetingFinished || this.finishing) return;
    this.greetingRetried = true;
    this.discardGreetingAudio();
    this.openingRequested = false;
  }
  private discardGreetingAudio(cancelled = false) {
    if (this.greetingResponseId)
      this.discardedGreetings.add(this.greetingResponseId);
    this.greetingResponseId = undefined;
    if (this.playback || cancelled)
      this.send({ type: "output_audio_buffer.clear" });
    this.playback = undefined;
  }
  private skipGreeting() {
    const inFlight = this.responding || this.requestedReply?.opening === true;
    if (inFlight) {
      this.send({
        type: "response.cancel",
        response_id: this.greetingResponseId,
      });
      this.responding = false;
    }
    if (this.requestedReply?.opening) this.requestedReply = undefined;
    this.discardGreetingAudio(inFlight);
    clearTimeout(this.micResumeTimer);
    this.micResumeTimer = undefined;
    this.finishGreeting();
    this.scheduleReply();
  }
  private finishGreeting() {
    clearTimeout(this.greetingTimer);
    this.greetingTimer = undefined;
    this.greetingFinished = true;
    this.openingRequested = true;
    this.greetingResponseId = undefined;
    if (!this.finishing && !this.closed) this.setAutomaticReplies(true);
    this.syncMic();
  }
  private requestHoldingLine() {
    const id = `shardling_reply_${++this.requestNumber}`;
    const line =
      VOICE_HOLDING_LINES[
        Math.floor(Math.random() * VOICE_HOLDING_LINES.length)
      ];
    this.requestedReply = { id, opening: false, typed: false };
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
    this.latestCandidateId = id;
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
  setStage(phaseIndex: number, context: string) {
    const leavingClarify = this.phaseIndex === 0 && phaseIndex > 0;
    this.phaseIndex = phaseIndex;
    this.context(context);
    if (leavingClarify && !this.finishing)
      this.send({
        type: "session.update",
        session: {
          type: "realtime",
          tools: [VOICE_REVIEW_TOOL],
          tool_choice: "auto",
        },
      });
  }
  private candidateSave(id: string) {
    const existing = this.candidateSaves.get(id);
    if (existing) return existing;
    let resolve!: CandidateSave["resolve"];
    const result = new Promise<string | null>((done) => {
      resolve = done;
    });
    const save: CandidateSave = { result, resolve };
    this.candidateSaves.set(id, save);
    return save;
  }
  saveSpokenCandidate(
    id: string,
    turnId?: string,
    saved?: Promise<boolean>,
    content = "",
  ) {
    this.latestCandidateId ??= id;
    const save = this.candidateSave(id);
    save.finishedClarifying = signalsClarifyCompletion(content);
    save.resolve(
      saved && turnId
        ? saved.then(
            (success) => (success ? turnId : null),
            () => null,
          )
        : null,
    );
  }
  private sendReviewOutput(callId: string, question: string | null) {
    this.send({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output: question ?? "",
      },
    });
  }
  private startReview(response: unknown, responseId?: string) {
    if (this.closed || this.finishing) return;
    const calls = completedReviewCalls(response).filter((id) => {
      if (this.handledReviewCalls.has(id)) return false;
      this.handledReviewCalls.add(id);
      return true;
    });
    const callId =
      this.review || this.requestedReply?.review || this.reviewReplyId
        ? undefined
        : calls.shift();
    // If a new automatic turn calls the tool during an active review, resolve it without a second review.
    for (const id of calls) this.sendReviewOutput(id, null);
    if (!callId) return;
    const review: PendingReview = {
      pending: true,
      toolResponseId: responseId,
      toolPlayedAudio:
        responseId !== undefined && responseId === this.lastPlaybackResponseId,
    };
    this.review = review;
    this.automaticReplyAt = 0;
    const save = this.latestCandidateId
      ? this.candidateSave(this.latestCandidateId)
      : undefined;
    if (this.phaseIndex === 0 || !save || save.finishedClarifying) {
      review.pending = false;
      if (save?.finishedClarifying) review.instructions = handoffInstructions;
      else if (this.phaseIndex > 0)
        review.instructions = emptyReviewInstructions;
      this.sendReviewOutput(callId, null);
      return;
    }
    // VAD keeps committing candidate speech without starting its own replies.
    this.setAutomaticReplies(false);
    const controller = new AbortController();
    let holdingTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (question: string | null) => {
      clearTimeout(budgetTimer);
      clearTimeout(holdingTimer);
      if (this.review !== review || !review.pending) return;
      review.pending = false;
      review.holdingReady = false;
      delete review.stop;
      if (save.finishedClarifying) review.instructions = handoffInstructions;
      else if (!question) review.instructions = emptyReviewInstructions;
      this.sendReviewOutput(callId, question);
      this.scheduleReply();
    };
    review.stop = () => {
      controller.abort();
      finish(null);
    };
    const budgetTimer = setTimeout(review.stop, designReplyBudgetMs);
    void (async () => {
      const turnId = await save.result;
      if (!turnId || save.finishedClarifying || controller.signal.aborted)
        return null;
      this.reviewingDesign = true;
      if (!review.toolPlayedAudio)
        holdingTimer = setTimeout(() => {
          if (review.toolPlayedAudio) return;
          review.holdingReady = true;
          this.scheduleReply();
        }, holdingLineDelayMs);
      const response = await this.post(
        "review",
        { turnId, boardSummary: this.boardSummary() },
        controller.signal,
      );
      return voiceReviewResult.parse(await response.json()).question;
    })().then(finish, () => finish(null));
  }
  private stopReview() {
    const review = this.review;
    this.review = undefined;
    review?.stop?.();
    this.reviewingDesign = false;
  }
  private resumeAfterReview() {
    this.reviewReplyId = undefined;
    this.reviewingDesign = false;
    if (!this.finishing && !this.closed) this.setAutomaticReplies(true);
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
  subscribe(sink: (event: unknown) => void, boardSummary = () => "") {
    clearTimeout(this.disposeTimer);
    this.sink = sink;
    this.boardSummary = boardSummary;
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
      this.greetingFinished &&
      !this.muted &&
      !this.micPaused &&
      !this.closed &&
      !this.finishing;
    for (const track of this.devices.stream.getAudioTracks())
      track.enabled = enabled;
  }
  finishInput() {
    if (this.closed) return;
    this.finishing = true;
    clearTimeout(this.replyTimer);
    clearTimeout(this.greetingTimer);
    clearTimeout(this.diagramTimer);
    this.stopReview();
    this.mute(true);
    this.devices.speaker.pause();
    this.setAutomaticReplies(false);
    if (this.candidateSpeaking)
      this.send({ type: "input_audio_buffer.commit" });
  }
  private setAutomaticReplies(enabled: boolean) {
    if (this.automaticReplies === enabled) return;
    this.automaticReplies = enabled;
    this.send({
      type: "session.update",
      session: {
        type: "realtime",
        audio: {
          input: {
            turn_detection: {
              type: "semantic_vad",
              eagerness: "medium",
              create_response: enabled,
              interrupt_response: false,
            },
          },
        },
      },
    });
  }
  text(id: string, content: string, saved?: Promise<boolean>) {
    if (this.closed || this.finishing) return;
    const save = this.candidateSave(id);
    save.finishedClarifying = signalsClarifyCompletion(content);
    save.resolve(
      saved
        ? saved.then(
            (success) => (success ? id : null),
            () => null,
          )
        : null,
    );
    this.typedQueue.push({ id, content });
    this.scheduleReply();
  }
  private context(text: string) {
    this.send({
      type: "conversation.item.create",
      item: {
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
      !this.greetingFinished || this.muted || this.micPaused
        ? 0
        : micLevel(this.devices.analyser);
    if (level > 0.02 || this.speaking) this.idle.audio();
    return level;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.disposeTimer);
    clearTimeout(this.replyTimer);
    clearTimeout(this.greetingTimer);
    clearTimeout(this.micResumeTimer);
    clearTimeout(this.diagramTimer);
    this.stopReview();
    this.micResumeTimer = undefined;
    this.playback = undefined;
    this.devices.close();
  }
  async end(reason: VoiceEndReason) {
    this.close();
    return this.post("end", { reason });
  }
}
