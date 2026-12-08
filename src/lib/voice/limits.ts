import { MAX_TRANSCRIPT_BYTES } from "../transcript-limits";
import { chatMessageSchema } from "../chat";
import type { VoiceTurn } from "./protocol";
export const VOICE_TURN_CAP = 200;
export const VOICE_TURN_WARNING = 180;
export const VOICE_LIMIT_WARNING =
  "Close to the transcript limit. Wrap up soon.";
export function voiceTranscriptStatus(turns: VoiceTurn[]) {
  const bytes = new TextEncoder().encode(
    JSON.stringify(turns.map((turn) => chatMessageSchema.parse(turn))),
  ).byteLength;
  return {
    count: turns.length,
    near:
      turns.length >= VOICE_TURN_WARNING ||
      bytes >= MAX_TRANSCRIPT_BYTES - 20_000,
    // Reserve enough room for a final in-flight 8,000-character turn.
    full:
      turns.length >= VOICE_TURN_CAP || bytes >= MAX_TRANSCRIPT_BYTES - 10_000,
    bytes,
  };
}
/** Events are immutable. A merged turn appends a revision, never rewrites history. */
export function latestVoiceTurns(turns: VoiceTurn[]) {
  const latest = new Map<string, VoiceTurn>();
  for (const turn of turns) {
    const previous = latest.get(turn.itemId);
    if (!previous || turn.revision > previous.revision)
      latest.set(turn.itemId, turn);
  }
  return [...latest.values()].sort((a, b) => a.position - b.position);
}
export const voiceTurnKey = (turn: VoiceTurn) =>
  `${turn.itemId}:${turn.revision}`;
