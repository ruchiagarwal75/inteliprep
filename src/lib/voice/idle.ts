export const VOICE_IDLE_MS = 2 * 60_000;
export const VOICE_MUTE_GRACE_MS = 5 * 60_000;
/** A heartbeat never extends the absolute deadline of a continuous mute. */
export class VoiceIdleClock {
  lastAudio: number;
  mutedUntil: number | undefined;
  private idleSince: number;
  constructor(now = Date.now()) {
    this.lastAudio = now;
    this.idleSince = now;
  }
  audio(now = Date.now()) {
    this.lastAudio = now;
    this.idleSince = now;
  }
  mute(value: boolean, now = Date.now()) {
    if (value) this.mutedUntil ??= now + VOICE_MUTE_GRACE_MS;
    else if (this.mutedUntil !== undefined) {
      this.mutedUntil = undefined;
      this.idleSince = now;
    }
  }
  expired(now = Date.now()) {
    return this.mutedUntil !== undefined
      ? now >= this.mutedUntil
      : now - this.idleSince >= VOICE_IDLE_MS;
  }
  remaining(now = Date.now()) {
    return this.mutedUntil === undefined
      ? 0
      : Math.max(0, Math.ceil((this.mutedUntil - now) / 1000));
  }
}
