"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import { VOICE_PRIVACY_COPY } from "@/lib/voice/copy";
import {
  checkVoiceDevices,
  micLevel,
  voiceBrowserReady,
  VOICE_BROWSER_MESSAGE,
  type VoiceDevices,
} from "@/lib/voice/browser";
export function VoicePreflight({
  balance,
  onReady,
}: {
  balance: number;
  onReady?: (devices: VoiceDevices) => void;
}) {
  const devices = useRef<VoiceDevices | undefined>(undefined),
    busy = useRef(false);
  const generation = useRef({ value: 0 });
  const supported = useSyncExternalStore<boolean | undefined>(
    subscribeBrowser,
    voiceBrowserReady,
    serverBrowser,
  );
  const [state, setState] = useState<"idle" | "checking" | "ready" | "failed">(
      "idle",
    ),
    [sound, setSound] = useState(false),
    [level, setLevel] = useState(0),
    [error, setError] = useState("");
  useEffect(() => {
    const current = generation.current;
    return () => {
      current.value++;
      devices.current?.close();
    };
  }, []);
  useEffect(() => {
    if (state !== "ready") return;
    const timer = setInterval(() => {
      if (devices.current) setLevel(micLevel(devices.current.analyser));
    }, 100);
    return () => clearInterval(timer);
  }, [state]);
  async function check() {
    if (busy.current) return;
    busy.current = true;
    const currentGeneration = ++generation.current.value;
    devices.current?.close();
    devices.current = undefined;
    setSound(false);
    setState("checking");
    setError("");
    try {
      const checked = await checkVoiceDevices();
      if (currentGeneration !== generation.current.value) {
        checked.close();
        return;
      }
      devices.current = checked;
      setState("ready");
    } catch (cause) {
      setState("failed");
      setError(
        cause instanceof Error && cause.name === "NotAllowedError"
          ? "Microphone access is blocked. Allow the microphone in your browser site settings, then retry."
          : cause instanceof Error
            ? cause.message
            : "Device check failed. Check your microphone and network, then retry.",
      );
    } finally {
      busy.current = false;
    }
  }
  async function testSound() {
    try {
      await devices.current?.playTestSound();
      setSound(true);
    } catch {
      setSound(false);
      setError(
        "Sound could not play. Check your output device and retry the test sound.",
      );
    }
  }
  return (
    <section className="paper-card mx-auto max-w-2xl space-y-4 p-6">
      <h1>Check your voice setup</h1>
      <p>
        Enterprise RAG · Mid level ·{" "}
        {INTERVIEW_LEVEL_CONFIG.mid.durationMinutes} minutes
      </p>
      <p>
        Voice credits: {balance}. These checks are free and do not start the
        interview.
      </p>
      <p>Use headphones. Laptop speakers can echo into your microphone.</p>
      <p>
        One credit is used during connection setup. Server setup failures return
        it. After two early refunds in 30 days, connection failures reported by
        your browser need manual review. Voice practice keeps your course
        progress and free boss attempt as they are.
      </p>
      <p>
        {VOICE_PRIVACY_COPY}{" "}
        <Link href="/privacy">Read the privacy policy</Link>.
      </p>
      {supported === false ? (
        <p>{VOICE_BROWSER_MESSAGE}</p>
      ) : (
        <>
          <button
            className="practice-primary"
            disabled={!supported || state === "checking"}
            onClick={() => void check()}
          >
            {state === "checking"
              ? "Checking microphone and WebRTC..."
              : "Check microphone and connection"}
          </button>
          {state === "ready" && (
            <>
              <p>Microphone and WebRTC checks passed.</p>
              <label>
                Microphone level <meter min={0} max={1} value={level} />
              </label>
              <button
                className="practice-secondary"
                onClick={() => void testSound()}
              >
                Play test sound
              </button>
              {sound && (
                <p>
                  Sound playback unlocked. Make sure you heard the test sound.
                </p>
              )}
            </>
          )}
          {onReady && (
            <button
              className="practice-primary"
              disabled={state !== "ready" || !sound || balance < 1}
              onClick={() => {
                if (state === "ready" && sound && devices.current) {
                  const checked = devices.current;
                  devices.current = undefined;
                  onReady(checked);
                }
              }}
            >
              Start voice interview (1 credit)
            </button>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
const subscribeBrowser = () => () => {};
const serverBrowser = () => undefined;
