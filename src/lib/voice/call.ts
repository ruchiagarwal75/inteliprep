import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import type { VoiceDevices } from "./browser";
import { micLevel } from "./browser";
import { voiceStartResult, type VoiceEndReason } from "./protocol";
import { VoiceIdleClock } from "./idle";

const openingInstructions = `For this response only, greet the candidate in one short sentence and say this is a ${INTERVIEW_LEVEL_CONFIG.mid.durationMinutes} minute system design interview. Read the problem in plain words. Design an AI assistant that answers employee questions from internal documents, cites its sources, and only shows information each employee can access. Invite them to think out loud and use the whiteboard. End with "Where would you like to start?" Then wait. Keep the whole opening to about 45 words and under 20 seconds of speech.`;
const resumeInstructions =
  "You were briefly cut off by background noise. Say one short natural line like 'Sorry, as I was saying' and finish your previous point.";
const typedReplyWaitMs = 1500;
const bargeInWaitMs = 800;
const micSampleMs = 50;
const speechLevel = 0.08;
const requiredSpeechFraction = 0.75;
const replyWaitMs = 2500;
const stallWaitMs = 8000;
const overlapVolume = 0.3;

type VoicePlayback = {
  responseId?: string;
  overlap?: { volume: number; timer: ReturnType<typeof setInterval> };
};

type InterruptedReply = {
  cutOffAt: number;
  itemId?: string;
  stoppedAt?: number;
  transcript?: "speech" | "noise";
  responseCreated: boolean;
  requested: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

function transcriptHasSpeech(transcript: string) {
  const words =
    transcript
      .replace(/\[[^\]]*\]|\([^)]*\)|<[^>]*>/gu, " ")
      .match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? [];
  return (
    words.length >= 2 &&
    !/^(?:(?:(?:ambient|background|room|static|white|wind) noise|no (?:speech(?: detected)?|audio)|blank audio|(?:inaudible|unintelligible) speech|keyboard clicks|(?:typing|breathing) sounds|(?:music|silence) only)(?: |$))+$/iu.test(
      words.join(" "),
    )
  );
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
  private pendingTyped = false;
  private typedReplyTimer?: ReturnType<typeof setTimeout>;
  private responding = false;
  private openingRequested = false;
  private playback?: VoicePlayback;
  get speaking() {
    return this.playback !== undefined;
  }
  private candidateSpeaking = false;
  private candidateItemId?: string;
  private interruptedReply?: InterruptedReply;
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
        if (value && typeof value === "object" && "type" in value) {
          const responseId =
            "response_id" in value && typeof value.response_id === "string"
              ? value.response_id
              : undefined;
          if (value.type === "response.created") {
            this.responding = true;
            if (!this.candidateSpeaking) {
              this.pendingTyped = false;
              clearTimeout(this.typedReplyTimer);
              if (this.interruptedReply) {
                this.interruptedReply.responseCreated = true;
                this.watchInterruptedReply();
              }
            }
          }
          if (value.type === "response.done") {
            this.responding = false;
            this.watchInterruptedReply();
          }
          if (value.type === "output_audio_buffer.started") {
            this.clearInterruptedReply();
            this.restorePlaybackVolume();
            this.playback = { responseId };
            if (this.candidateSpeaking) this.duckPlayback();
            this.resumeAudio();
          }
          if (
            (value.type === "output_audio_buffer.stopped" ||
              value.type === "output_audio_buffer.cleared") &&
            (!responseId ||
              !this.playback?.responseId ||
              this.playback.responseId === responseId)
          ) {
            this.restorePlaybackVolume();
            this.playback = undefined;
          }
          if (value.type === "input_audio_buffer.speech_started") {
            this.candidateSpeaking = true;
            this.candidateItemId =
              "item_id" in value && typeof value.item_id === "string"
                ? value.item_id
                : undefined;
            clearTimeout(this.typedReplyTimer);
            if (this.interruptedReply) {
              this.interruptedReply.itemId = this.candidateItemId;
              this.interruptedReply.stoppedAt = undefined;
              this.interruptedReply.transcript = undefined;
              this.interruptedReply.responseCreated = false;
              this.watchInterruptedReply();
            }
            this.duckPlayback();
          }
          if (value.type === "input_audio_buffer.speech_stopped") {
            this.candidateSpeaking = false;
            this.restorePlaybackVolume();
            if (this.interruptedReply) {
              if ("item_id" in value && typeof value.item_id === "string")
                this.interruptedReply.itemId = value.item_id;
              this.interruptedReply.stoppedAt ??= Date.now();
              this.watchInterruptedReply();
            }
            if (this.pendingTyped && !this.finishing) {
              // Speech can already trigger a reply for the same conversation.
              clearTimeout(this.typedReplyTimer);
              this.typedReplyTimer = setTimeout(() => {
                this.clearInterruptedReply();
                this.requestResponse();
              }, typedReplyWaitMs);
            }
          }
          if (
            value.type ===
              "conversation.item.input_audio_transcription.completed" &&
            this.interruptedReply &&
            "item_id" in value &&
            value.item_id === this.interruptedReply.itemId &&
            "transcript" in value &&
            typeof value.transcript === "string"
          ) {
            this.interruptedReply.transcript = transcriptHasSpeech(
              value.transcript,
            )
              ? "speech"
              : "noise";
            this.watchInterruptedReply();
          }
        }
        this.emit(value);
      } catch {
        this.emit({ type: "error" });
      }
    };
    devices.peer.onconnectionstatechange = () => {
      if (
        !this.closed &&
        ["failed", "disconnected", "closed"].includes(
          devices.peer.connectionState,
        )
      )
        this.emit({ type: "voice.disconnected" });
    };
    devices.channel.onopen = () => {
      void this.post("connected", {})
        .then(() => {
          if (!this.openingRequested) this.requestResponse();
        })
        .catch(() => this.emit({ type: "error" }));
    };
  }
  private duckPlayback() {
    const playback = this.playback;
    if (
      !playback ||
      playback.overlap ||
      this.muted ||
      this.finishing ||
      this.closed
    )
      return;
    const volume = this.devices.speaker.volume;
    this.devices.speaker.volume = volume * overlapVolume;
    const windowSize = bargeInWaitMs / micSampleMs;
    const samples: boolean[] = [];
    playback.overlap = {
      volume,
      timer: setInterval(() => {
        samples.push(micLevel(this.devices.analyser) >= speechLevel);
        if (samples.length < windowSize) return;
        if (
          samples.filter(Boolean).length >=
          windowSize * requiredSpeechFraction
        ) {
          this.interruptedReply = {
            cutOffAt: Date.now(),
            itemId: this.candidateItemId,
            responseCreated: false,
            requested: false,
          };
          this.cancelOutput();
          this.emit({
            type: "voice.barge_in",
            response_id: playback.responseId,
          });
        } else {
          // Keep sampling the overlap in case the candidate starts speaking over the noise.
          this.devices.speaker.volume = volume;
          samples.shift();
        }
      }, micSampleMs),
    };
  }
  private restorePlaybackVolume() {
    const playback = this.playback;
    if (!playback?.overlap) return;
    clearInterval(playback.overlap.timer);
    this.devices.speaker.volume = playback.overlap.volume;
    playback.overlap = undefined;
  }
  private clearInterruptedReply() {
    clearTimeout(this.interruptedReply?.timer);
    this.interruptedReply = undefined;
  }
  private canRecoverReply() {
    return (
      !this.muted &&
      !this.candidateSpeaking &&
      !this.pendingTyped &&
      !this.closed &&
      !this.finishing &&
      this.devices.channel.readyState === "open"
    );
  }
  private watchInterruptedReply() {
    const reply = this.interruptedReply;
    if (!reply) return;
    clearTimeout(reply.timer);
    if (reply.stoppedAt === undefined || !this.canRecoverReply()) return;

    const replyDeadline = reply.stoppedAt + replyWaitMs;
    const stallDeadline = Math.max(reply.cutOffAt + stallWaitMs, replyDeadline);
    const awaitingReply =
      !reply.responseCreated ||
      (reply.transcript === "noise" && !this.responding);
    const deadline =
      awaitingReply && !reply.requested ? replyDeadline : stallDeadline;
    reply.timer = setTimeout(
      () => this.recoverReply(reply, stallDeadline),
      Math.max(0, deadline - Date.now()),
    );
  }
  private recoverReply(reply: InterruptedReply, stallDeadline: number) {
    if (this.interruptedReply !== reply || !this.canRecoverReply()) return;
    if (micLevel(this.devices.analyser) >= speechLevel) {
      // The local mic can pick up speech before the provider's speech-start event arrives.
      reply.timer = setTimeout(
        () => this.recoverReply(reply, stallDeadline),
        micSampleMs,
      );
      return;
    }
    if (this.responding) this.cancelOutput();
    if (Date.now() >= stallDeadline) this.clearInterruptedReply();
    else {
      reply.requested = true;
      this.watchInterruptedReply();
    }
    this.requestResponse(
      reply.transcript === "speech" ? undefined : resumeInstructions,
    );
  }
  private resumeAudio() {
    if (
      this.closed ||
      this.finishing ||
      (this.candidateSpeaking && !this.playback?.overlap && !this.muted)
    )
      return;
    void this.devices.speaker.play().catch(() => this.emit({ type: "error" }));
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
  private requestResponse(instructions?: string) {
    if (
      this.closed ||
      this.finishing ||
      this.devices.channel.readyState !== "open"
    )
      return;
    clearTimeout(this.typedReplyTimer);
    if (!this.candidateSpeaking) this.pendingTyped = false;
    const responseInstructions =
      instructions ??
      (!this.openingRequested ? openingInstructions : undefined);
    this.openingRequested = true;
    this.send({
      type: "response.create",
      ...(responseInstructions
        ? { response: { instructions: responseInstructions } }
        : {}),
    });
  }
  async post(action: string, body: unknown) {
    const response = await this.request(
      `/api/voice/session/${this.mockId}/${action}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        keepalive: action === "end",
        signal: AbortSignal.timeout(action === "end" ? 15000 : 10000),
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
    if (value) this.restorePlaybackVolume();
    for (const track of this.devices.stream.getAudioTracks())
      track.enabled = !value;
    this.watchInterruptedReply();
  }
  finishInput() {
    if (this.closed) return;
    this.finishing = true;
    clearTimeout(this.typedReplyTimer);
    this.clearInterruptedReply();
    this.mute(true);
    this.cancelOutput();
    this.send({
      type: "session.update",
      session: {
        type: "realtime",
        audio: {
          input: {
            turn_detection: {
              type: "semantic_vad",
              eagerness: "low",
              create_response: false,
              interrupt_response: false,
            },
          },
        },
      },
    });
    if (this.candidateSpeaking)
      this.send({ type: "input_audio_buffer.commit" });
  }
  text(id: string, content: string) {
    this.clearInterruptedReply();
    this.cancelOutput();
    this.send({
      type: "conversation.item.create",
      item: {
        id,
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: content }],
      },
    });
    if (this.candidateSpeaking) this.pendingTyped = true;
    else this.requestResponse();
  }
  private cancelOutput() {
    this.devices.speaker.pause();
    const wasSpeaking = this.speaking;
    this.restorePlaybackVolume();
    this.playback = undefined;
    if (this.responding) {
      this.responding = false;
      this.send({ type: "response.cancel" });
    }
    // For WebRTC, clearing the buffer truncates the item at the provider's playback position.
    if (wasSpeaking) this.send({ type: "output_audio_buffer.clear" });
  }
  fail() {
    this.emit({ type: "voice.disconnected" });
    this.close();
  }
  context(text: string) {
    this.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "system",
        content: [{ type: "input_text", text }],
      },
    });
  }
  level() {
    const level = this.muted ? 0 : micLevel(this.devices.analyser);
    if (level > 0.02 || this.speaking) this.idle.audio();
    return level;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.disposeTimer);
    clearTimeout(this.typedReplyTimer);
    this.clearInterruptedReply();
    this.restorePlaybackVolume();
    this.devices.close();
  }
  async end(reason: VoiceEndReason) {
    this.close();
    return this.post("end", { reason });
  }
}
