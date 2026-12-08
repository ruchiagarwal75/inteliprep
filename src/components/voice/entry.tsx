"use client";
import Link from "next/link";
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
        <Link className="practice-primary" href="/interview/voice">
          Start 30 min voice interview (1 credit)
        </Link>
      ) : (
        <p>{VOICE_BROWSER_MESSAGE}</p>
      )}
    </div>
  );
}
const subscribeBrowser = () => () => {};
const serverBrowser = () => undefined;
