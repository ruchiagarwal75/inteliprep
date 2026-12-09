"use client";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import { useSyncExternalStore } from "react";
import { voiceBrowserReady, VOICE_BROWSER_MESSAGE } from "@/lib/voice/browser";
export function VoiceEntry({ balance }: { balance: number }) {
  const supported = useSyncExternalStore<boolean | undefined>(
    subscribeBrowser,
    voiceBrowserReady,
    serverBrowser,
  );
  if (balance < 1 || supported === undefined) return null;
  return (
    <div className="paper-card space-y-2 p-4">
      <h3>RAG voice interview</h3>
      <p>Voice credits: {balance}</p>
      {supported ? (
        // eslint-disable-next-line @next/next/no-html-link-for-pages -- Microphone policy is set on document navigation.
        <a className="practice-primary" href="/interview/voice">
          Start {INTERVIEW_LEVEL_CONFIG.mid.durationMinutes} min voice interview
          (1 credit)
        </a>
      ) : (
        <p>{VOICE_BROWSER_MESSAGE}</p>
      )}
    </div>
  );
}
const subscribeBrowser = () => () => {};
const serverBrowser = () => undefined;
