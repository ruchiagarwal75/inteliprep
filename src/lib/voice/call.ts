import type { VoiceDevices } from "./browser";
import { micLevel } from "./browser";
import { voiceStartResult, type VoiceEndReason } from "./protocol";
import { VoiceIdleClock } from "./idle";

const openingInstructions =
  "For this response only, greet the candidate in one short sentence, say this is a 30 minute system design interview, then read the problem in plain words: design an AI assistant that answers employee questions from internal documents, cites its sources, and only shows information each employee can access. Invite them to think out loud and use the whiteboard. Ask what they would clarify first, then wait. Keep the whole opening to about 45 words and under 20 seconds of speech.";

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
  private disposeTimer?: ReturnType<typeof setTimeout>;
  private pendingTyped = false;
  private responding = false;
  private openingRequested = false;
  speaking = false;
  candidateSpeaking = false;
  constructor(
    readonly devices: VoiceDevices,
    private request: typeof fetch,
    readonly mockId: string,
  ) {
    devices.peer.ontrack = (event) => {
      devices.speaker.srcObject =
        event.streams[0] ?? new MediaStream([event.track]);
      void devices.speaker.play().catch(() => this.emit({ type: "error" }));
    };
    devices.channel.onmessage = (event) => {
      try {
        const value: unknown = JSON.parse(String(event.data));
        if (value && typeof value === "object" && "type" in value) {
          if (value.type === "response.created") {
            this.responding = true;
            this.pendingTyped = false;
          }
          if (value.type === "response.done") this.responding = false;
          if (value.type === "output_audio_buffer.started") {
            this.speaking = true;
            if (!this.muted && !this.candidateSpeaking)
              void devices.speaker
                .play()
                .catch(() => this.emit({ type: "error" }));
          }
          if (
            value.type === "output_audio_buffer.stopped" ||
            value.type === "output_audio_buffer.cleared"
          )
            this.speaking = false;
          if (value.type === "input_audio_buffer.speech_started") {
            this.candidateSpeaking = true;
            this.speaking = false;
            devices.speaker.pause();
          }
          if (value.type === "input_audio_buffer.speech_stopped") {
            this.candidateSpeaking = false;
            if (!this.muted)
              void devices.speaker
                .play()
                .catch(() => this.emit({ type: "error" }));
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
  send(value: unknown) {
    if (this.devices.channel.readyState === "open" && !this.closed)
      this.devices.channel.send(JSON.stringify(value));
  }
  private requestResponse() {
    if (this.closed || this.devices.channel.readyState !== "open") return;
    const first = !this.openingRequested;
    this.openingRequested = true;
    this.send({
      type: "response.create",
      ...(first ? { response: { instructions: openingInstructions } } : {}),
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
    for (const track of this.devices.stream.getAudioTracks())
      track.enabled = !value;
    this.devices.speaker.muted = value;
    if (value) {
      this.cancelOutput();
      this.speaking = false;
    }
    this.send({
      type: "session.update",
      session: {
        type: "realtime",
        audio: {
          input: {
            turn_detection: {
              type: "semantic_vad",
              eagerness: "low",
              create_response: !value,
              interrupt_response: true,
            },
          },
        },
      },
    });
    if (!value && this.pendingTyped && !this.candidateSpeaking) {
      this.pendingTyped = false;
      this.requestResponse();
    }
  }
  text(id: string, content: string) {
    this.devices.speaker.pause();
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
    if (!this.muted && !this.candidateSpeaking) this.requestResponse();
    else this.pendingTyped = true;
  }
  private cancelOutput() {
    if (this.responding) this.send({ type: "response.cancel" });
    if (this.speaking) this.send({ type: "output_audio_buffer.clear" });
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
    this.devices.close();
  }
  async end(reason: VoiceEndReason) {
    this.close();
    return this.post("end", { reason });
  }
}
