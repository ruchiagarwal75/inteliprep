import { INTERVIEW_STAGE_NAMES } from "@/lib/interview-stage-names";
export const VOICE_LEVEL_CONFIG = {
  mid: {
    durationMinutes: 30,
    stages: [
      { target: 240, min: 240, max: 300 },
      { target: 360, min: 240, max: 480 },
      { target: 560, min: 420, max: 700 },
      { target: 400, min: 300, max: 500 },
      { target: 240, min: 240, max: Infinity },
    ],
  },
} as const;
export function voicePhaseTitle(index: number) {
  return INTERVIEW_STAGE_NAMES[index] ?? "Interview";
}
/** Soft gates run between finished candidate turns. The overall deadline stays fixed. */
export function nextVoicePhase(
  state: { phaseIndex: number; enteredAt: number; startedAt: number },
  ready: boolean,
  now = Date.now(),
) {
  const phase = state.phaseIndex,
    remaining =
      state.startedAt + VOICE_LEVEL_CONFIG.mid.durationMinutes * 60000 - now;
  if (remaining <= 240000) return 4;
  if (phase >= 4) return phase;
  const stage = VOICE_LEVEL_CONFIG.mid.stages[phase];
  if (!stage) return phase;
  const elapsed = (now - state.enteredAt) / 1000;
  if (elapsed < stage.min) return phase;
  if (ready || elapsed >= stage.max) return phase + 1;
  return phase;
}
