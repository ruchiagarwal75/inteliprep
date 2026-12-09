"use client";
import { useState } from "react";
import { useCandidateAccount } from "@/components/candidate-account-context";
import { newSavedInterview } from "@/lib/saved-interview";
import { VoicePreflight } from "./preflight";
import { VoiceWorkspace } from "./workspace";
import { VoiceCall } from "@/lib/voice/call";
import type { VoiceDevices } from "@/lib/voice/browser";
import { VOICE_PROBLEM } from "@/lib/voice/protocol";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import { voicePhaseTitle } from "@/lib/voice/pacing";
export function VoiceLauncher({
  balance,
  opening,
}: {
  balance: number;
  opening: string;
}) {
  const { request, storage } = useCandidateAccount();
  const [active, setActive] = useState<{
      saved: ReturnType<typeof newSavedInterview>;
      call: VoiceCall;
    }>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function start(devices: VoiceDevices) {
    setBusy(true);
    setError("");
    const call = new VoiceCall(devices, request, crypto.randomUUID());
    try {
      const result = await call.setup();
      const saved = newSavedInterview(
        {
          sessionId: result.mockId,
          problemId: VOICE_PROBLEM,
          level: "mid",
          mode: "voice",
          track: "genai",
          timing: {
            startedAt: result.startedAt,
            deadlineAt: result.deadlineAt,
            durationMinutes: INTERVIEW_LEVEL_CONFIG.mid.durationMinutes,
          },
          serverTime: result.serverTime,
          phase: {
            id: "clarify-requirements",
            title: voicePhaseTitle(0),
            position: 1,
            total: 5,
          },
          openingMessage: { role: "assistant", content: opening },
        },
        { elements: [], appState: { viewBackgroundColor: "" }, files: {} },
      );
      saved.voice = { source: "client_reported", turns: [] };
      await storage.saveInterview(saved);
      setActive({ saved, call });
      window.history.replaceState(null, "", `/interview/${saved.id}`);
      await call.attach(result.answer);
    } catch {
      await call.end("client_error").catch(() => {});
      call.fail();
      setError(
        "Voice could not start. Your work is saved if a mock was created. Server setup failures return a credit. Repeated connection failures reported by your browser may need manual review.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (active)
    return <VoiceWorkspace initial={active.saved} call={active.call} />;
  return (
    <main className="practice-page">
      {busy ? (
        <p role="status">Connecting your voice interview...</p>
      ) : (
        <VoicePreflight
          balance={balance}
          onReady={(devices) => void start(devices)}
        />
      )}{" "}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
