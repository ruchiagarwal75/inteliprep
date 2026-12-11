"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useCandidateAccount } from "@/components/candidate-account-context";
import { Whiteboard } from "@/components/whiteboard";
import { ChatTranscript } from "@/components/chat-transcript";
import { InterviewScorecard } from "@/components/interview-scorecard";
import { useInterviewTimer } from "@/components/use-interview-timer";
import { voicePhaseTitle } from "@/lib/voice/pacing";
import { VoiceTranscript, VoiceTranscriptLimit } from "@/lib/voice/transcript";
import { summarizeVoiceBoard } from "@/lib/voice/board-summary";
import {
  latestVoiceTurns,
  voiceTurnKey,
  VOICE_LIMIT_WARNING,
  voiceTranscriptStatus,
  VOICE_TURN_CAP,
} from "@/lib/voice/limits";
import type { VoiceCall } from "@/lib/voice/call";
import { VOICE_PRIVACY_COPY } from "@/lib/voice/copy";
import {
  voicePublicSchema,
  type VoiceEndReason,
  type VoiceTurn,
} from "@/lib/voice/protocol";
import { interviewStartSchema } from "@/lib/interview-selection";
import { chatMessageSchema, type ChatMessage } from "@/lib/chat";
import { scorecardSchema } from "@/lib/scorecard";
import { z } from "zod";
import {
  updateSavedInterview,
  type SavedInterview,
  type InterviewSaveUpdate,
} from "@/lib/saved-interview";
import {
  captureWhiteboard,
  whiteboardContentKey,
  type WhiteboardScene,
} from "@/lib/whiteboard-snapshot";
import { prepareWhiteboardTurn } from "@/lib/whiteboard-turn";
import { formatInterviewTime } from "@/lib/interview-timer";
import { captureScene } from "@/lib/scene-snapshot";
import styles from "./voice.module.css";
class VoiceSaveError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function VoiceWorkspace({
  initial,
  call,
}: {
  initial: SavedInterview;
  call?: VoiceCall;
}) {
  const { storage, request } = useCandidateAccount();
  const saved = useRef(initial),
    board = useRef(initial.whiteboard),
    boardContentKey = useRef(whiteboardContentKey(initial.whiteboard)),
    boardViewKey = useRef(JSON.stringify(initial.whiteboard.appState)),
    committed = useRef(initial.revision),
    localQueue = useRef<Promise<void>>(Promise.resolve()),
    serverQueue = useRef<Promise<void>>(Promise.resolve()),
    ending = useRef(false),
    idleTriggered = useRef(false);
  const turns = useRef<VoiceTurn[]>(initial.voice?.turns ?? []),
    pending = useRef(
      new Map(
        (initial.voice?.turns ?? []).map((turn) => [voiceTurnKey(turn), turn]),
      ),
    );
  const [recorder] = useState(() => new VoiceTranscript(initial.voice?.turns));
  const [messages, setMessages] = useState<ChatMessage[]>(initial.messages),
    [draft, setDraft] = useState(initial.draftText),
    [error, setError] = useState(""),
    [status, setStatus] = useState("Saved in this browser"),
    [muted, setMuted] = useState(false),
    [muteRemaining, setMuteRemaining] = useState(300),
    [level, setLevel] = useState(0),
    [speaking, setSpeaking] = useState(false),
    [reviewing, setReviewing] = useState(false),
    [micPaused, setMicPaused] = useState(false),
    [ended, setEnded] = useState(initial.hasEnded),
    [busy, setBusy] = useState(false),
    [phase, setPhase] = useState(initial.phase),
    [card, setCard] = useState(initial.scorecard),
    [finalBoard, setFinalBoard] = useState(initial.whiteboard),
    [lost, setLost] = useState(!call && !initial.scorecard),
    [transcriptStatus, setTranscriptStatus] = useState(
      voiceTranscriptStatus(initial.voice?.turns ?? []),
    );
  const endForLimit = useRef<() => void>(() => {});
  const logRef = useRef<HTMLDivElement>(null),
    saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const timer = useInterviewTimer(
    initial.interview.timing,
    initial.clockOffsetMs,
    ended,
  );
  const latestBoardSummary = useCallback(
    () => summarizeVoiceBoard(board.current.elements),
    [],
  );
  const post = useCallback(
    async (action: string, body: unknown) => {
      const response = await request(
        `/api/voice/session/${initial.id}/${action}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          keepalive: action === "end",
          signal: AbortSignal.timeout(action === "grade" ? 195000 : 15000),
        },
      );
      if (!response.ok) {
        const value = z
          .object({ error: z.string().max(1500) })
          .safeParse(await response.json().catch(() => null));
        throw new VoiceSaveError(
          value.success
            ? value.data.error
            : "Your update could not be saved. Please retry.",
          response.status,
        );
      }
      return response;
    },
    [request, initial.id],
  );
  const persist = useCallback(
    (update: InterviewSaveUpdate = {}) => {
      const next = updateSavedInterview(
        saved.current,
        update,
        captureWhiteboard(board.current),
      );
      saved.current = next;
      const work = localQueue.current
        .catch(() => {})
        .then(async () => {
          await storage.saveInterview(next, committed.current);
          committed.current = next.revision;
          setStatus("Saved in this browser");
        });
      localQueue.current = work;
      return work;
    },
    [storage],
  );
  const heartbeat = useCallback(async () => {
    if (!call) return;
    const response = await post("activity", {
      audio: !call.isMuted && Date.now() - call.lastAudio < 15000,
      muted: call.isMuted,
    });
    const state = voicePublicSchema.parse(await response.json());
    if (state.mutedUntil)
      call.syncMuteDeadline(state.mutedUntil, initial.clockOffsetMs);
  }, [call, post, initial.clockOffsetMs]);
  const upload = useCallback(
    async (turn: VoiceTurn) => {
      const response = await post("turns", turn),
        state = voicePublicSchema.parse(await response.json());
      pending.current.delete(voiceTurnKey(turn));
      if (state.transcript?.full) endForLimit.current();
      if (state.phaseIndex !== saved.current.phase.position - 1) {
        const next = {
          id: `voice-stage-${state.phaseIndex}`,
          title: voicePhaseTitle(state.phaseIndex),
          position: state.phaseIndex + 1,
          total: 5,
        };
        setPhase(next);
        if (state.phaseIndex > 0) call?.beginDesignStage();
        await persist({ phase: next });
        call?.context(
          `Current interview stage: ${next.title}. Remaining interview seconds: ${Math.max(0, Math.ceil((Date.parse(state.deadlineAt) - Date.parse(state.serverTime)) / 1000))}. Use this quietly for pacing; do not announce a time cue.`,
        );
      }
    },
    [post, persist, call],
  );
  const record = useCallback(
    (turn: VoiceTurn) => {
      if (
        turns.current.some(
          (previous) =>
            previous.itemId === turn.itemId &&
            previous.revision >= turn.revision,
        )
      )
        return;
      turns.current = latestVoiceTurns([...turns.current, turn]);
      pending.current.set(voiceTurnKey(turn), turn);
      setTranscriptStatus(voiceTranscriptStatus(turns.current));
      const complete = turns.current
        .filter((item) => !item.interrupted)
        .map((item) => chatMessageSchema.parse(item));
      void persist({
        voice: { source: "client_reported", turns: turns.current },
        messages: complete.length ? complete : initial.messages,
        recoveredMessages: recorder.pendingUser(),
      }).catch(() => {
        setError(
          "Browser saving failed. Keep this page open and retry saving.",
        );
        setStatus("Not saved");
      });
      const work = serverQueue.current.catch(() => {}).then(() => upload(turn));
      serverQueue.current = work.catch((cause) => {
        setError(
          cause instanceof Error ? cause.message : "Transcript saving failed.",
        );
      });
      return work.then(
        () => true,
        () => false,
      );
    },
    [persist, upload, initial.messages, recorder],
  );
  const flush = useCallback(async () => {
    clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    await persist();
    await serverQueue.current.catch(() => {});
    for (const turn of [...pending.current.values()].sort(
      (a, b) => a.position - b.position,
    ))
      await upload(turn);
    await localQueue.current;
  }, [persist, upload]);
  const continueText = useCallback(async () => {
    if (ending.current) return;
    ending.current = true;
    setBusy(true);
    setError("");
    try {
      call?.close();
      await flush();
      const response = await post("fallback", {});
      const result = z
        .object({
          interview: interviewStartSchema,
          messages: z.array(chatMessageSchema).min(1).max(VOICE_TURN_CAP),
        })
        .parse(await response.json());
      const next = updateSavedInterview(
        saved.current,
        {
          voice: undefined,
          messages: result.messages,
          hasEnded: false,
          recoveredMessages: [
            ...new Set([
              ...(saved.current.recoveredMessages ?? []),
              ...recorder.pendingUser(),
            ]),
          ],
        },
        board.current,
      );
      next.interview = result.interview;
      next.phase = result.interview.phase;
      await storage.saveInterview(next, committed.current);
      window.location.reload();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not open text mode. Your work is still on this page.",
      );
      setLost(true);
      if (cause instanceof VoiceSaveError && cause.status === 410) {
        setEnded(true);
        await persist({ hasEnded: true }).catch(() => {});
      }
    } finally {
      ending.current = false;
      setBusy(false);
    }
  }, [call, flush, post, storage, recorder, persist]);
  const finish = useCallback(
    async (reason: VoiceEndReason) => {
      if (ending.current || card) return;
      ending.current = true;
      setBusy(true);
      setError("");
      setEnded(true);
      setFinalBoard(captureWhiteboard(board.current));
      setSpeaking(false);
      setMicPaused(false);
      setMuted(true);
      try {
        for (const turn of recorder.interrupt()) record(turn);
        call?.finishInput();
        // ASR finishes asynchronously. Keep the data channel open briefly after
        // muting, before the server hangs up, so the final answer can be saved.
        const drainUntil = Date.now() + 10000;
        while (call && recorder.hasPendingUser() && Date.now() < drainUntil)
          await new Promise((resolve) => setTimeout(resolve, 100));
        call?.close();
        await post("end", { reason });
        await flush();
        let snapshot = saved.current.endRequest;
        if (!snapshot) {
          const captured = await prepareWhiteboardTurn(board.current);
          snapshot = {
            sessionId: initial.id,
            problemId: initial.interview.problemId,
            level: "mid",
            messages: saved.current.messages,
            scene: captured.scene,
            diagramImage: captured.diagramImage,
          };
          await persist({
            hasEnded: true,
            endRequest: snapshot,
            recoveredMessages: [
              ...new Set([
                ...(saved.current.recoveredMessages ?? []),
                ...recorder.pendingUser(),
              ]),
            ],
          });
        }
        const response = await post("grade", {
          scene: snapshot.scene,
          diagramImage: snapshot.diagramImage,
        });
        const result = z
          .object({ scorecard: scorecardSchema })
          .parse(await response.json());
        await persist({
          hasEnded: true,
          scorecard: result.scorecard,
          gradingError: undefined,
        });
        setCard(result.scorecard);
        setMessages(saved.current.messages);
      } catch (cause) {
        call?.close();
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not prepare your scorecard. Your evidence is saved.",
        );
        await persist({
          hasEnded: true,
          gradingError: "Retry scorecard to use the same saved evidence.",
        }).catch(() => {});
      } finally {
        ending.current = false;
        setBusy(false);
      }
    },
    [
      card,
      recorder,
      record,
      call,
      post,
      flush,
      initial.id,
      initial.interview.problemId,
      persist,
    ],
  );
  const onEvent = useCallback(
    (event: unknown) => {
      if (
        event &&
        typeof event === "object" &&
        "type" in event &&
        event.type === "voice.disconnected"
      ) {
        if (!ending.current) {
          setLost(true);
          void continueText();
        }
        return;
      }
      try {
        const result = recorder.accept(event);
        let spokenTurn: VoiceTurn | undefined;
        let spokenSave: Promise<boolean> | undefined;
        for (const turn of result.turns) {
          const save = record(turn);
          if (turn.role === "user" && turn.segmentId === result.speech?.id) {
            spokenTurn = turn;
            spokenSave = save;
          }
        }
        setMessages(recorder.live());
        if (
          result.type ===
            "conversation.item.input_audio_transcription.failed" &&
          saved.current.recoveredMessages?.length
        )
          void persist({ recoveredMessages: recorder.pendingUser() }).catch(
            () => setStatus("Not saved"),
          );
        if (recorder.status().full && !ending.current)
          void finish("transcript_limit");
        if (result.speech && !ending.current)
          call?.answerAfterClarify({
            ...result.speech,
            turnId: spokenTurn?.itemId,
            saved: spokenSave,
            boardSummary: latestBoardSummary,
          });
        if (result.usage)
          void post("usage", result.usage).catch(() =>
            setError(
              "A usage estimate could not be saved. Your credit charge is unchanged.",
            ),
          );
        if (result.transcriptionUsage)
          void post("transcription-usage", result.transcriptionUsage).catch(
            () =>
              setError("A transcription usage estimate could not be saved."),
          );
        if (
          result.type === "output_audio_buffer.started" ||
          result.type === "output_audio_buffer.stopped" ||
          result.type === "output_audio_buffer.cleared"
        ) {
          setSpeaking(call?.speaking ?? false);
          setMicPaused(call?.micPaused ?? false);
        }
      } catch (cause) {
        if (cause instanceof VoiceTranscriptLimit) {
          void finish("transcript_limit");
          return;
        }
        setError(
          cause instanceof Error
            ? cause.message
            : "Voice transcript could not be read.",
        );
      }
    },
    [
      recorder,
      record,
      persist,
      post,
      call,
      continueText,
      finish,
      latestBoardSummary,
    ],
  );
  useEffect(() => {
    endForLimit.current = () => {
      void finish("transcript_limit");
    };
  }, [finish]);
  useEffect(() => {
    if (call) return call.subscribe(onEvent);
  }, [call, onEvent]);
  useEffect(() => {
    if (initial.whiteboard.elements.length)
      call?.updateDiagram(initial.whiteboard.elements);
  }, [call, initial.whiteboard]);
  useEffect(() => {
    if (!call || ended) return;
    const meter = setInterval(() => {
      try {
        setLevel(call.level());
      } catch {
        setLevel(0);
      }
      setSpeaking(call.speaking);
      setReviewing(call.reviewingDesign);
      setMicPaused(call.micPaused);
      if (call.isMuted) setMuteRemaining(call.muteRemainingSeconds());
      if (call.idleExpired() && !ending.current && !idleTriggered.current) {
        idleTriggered.current = true;
        call.close();
        setLost(true);
        void post("end", { reason: "idle" })
          .then(() => continueText())
          .catch(() =>
            setError("The quiet call ended. Retry opening text mode."),
          );
      }
    }, 100);
    const activity = setInterval(() => {
      if (call.isMuted || Date.now() - call.lastAudio < 15000)
        void heartbeat().catch(() => {});
    }, 15000);
    const unload = () => {
      void call.end("dropped").catch(() => {});
    };
    window.addEventListener("beforeunload", unload);
    return () => {
      clearInterval(meter);
      clearInterval(activity);
      window.removeEventListener("beforeunload", unload);
    };
  }, [call, ended, post, continueText, heartbeat]);
  useEffect(() => {
    if (timer.expired && !ended) {
      const task = setTimeout(() => void finish("deadline"), 0);
      return () => clearTimeout(task);
    }
  }, [timer.expired, ended, finish]);
  useEffect(() => {
    if (!call && !card && !initial.hasEnded) {
      const task = setTimeout(() => {
        if (recorder.status().full) void finish("transcript_limit");
        else void continueText();
      }, 0);
      return () => clearTimeout(task);
    }
  }, [call, card, initial.hasEnded, continueText, recorder, finish]);
  useEffect(() => () => clearTimeout(saveTimer.current), []);
  async function send(content = draft.trim(), action?: VoiceTurn["action"]) {
    if (!content || !call || busy || ended || timer.isExpiredNow() || lost)
      return;
    try {
      const designReply = call.designStageStarted;
      const turn = recorder.typed(content, action);
      const savedTurn = record(turn);
      setMessages(recorder.live());
      if (recorder.status().full) {
        setDraft("");
        await persist({ draftText: "" });
        await finish("transcript_limit");
        return;
      }
      if (designReply) {
        call.answerAfterClarify({
          id: turn.itemId,
          text: content,
          turnId: turn.itemId,
          typed: true,
          saved: savedTurn,
          boardSummary: latestBoardSummary,
        });
      } else {
        await serverQueue.current;
        call.text(turn.itemId, content);
      }
      setDraft("");
      await persist({ draftText: "" });
    } catch (cause) {
      if (cause instanceof VoiceTranscriptLimit) {
        void finish("transcript_limit");
        return;
      }
      setError(
        cause instanceof Error
          ? cause.message
          : "Your typed answer could not be sent.",
      );
    }
  }
  function changeBoard(scene: WhiteboardScene) {
    if (ending.current || ended || timer.isExpiredNow()) return;
    board.current = scene;
    const contentKey = whiteboardContentKey(scene);
    const viewKey = JSON.stringify(scene.appState);
    if (
      contentKey === boardContentKey.current &&
      viewKey === boardViewKey.current
    )
      return;
    if (contentKey !== boardContentKey.current)
      call?.updateDiagram(scene.elements);
    boardContentKey.current = contentKey;
    boardViewKey.current = viewKey;
    // Meter renders also trigger editor callbacks. Save actual drawing changes,
    // and do not postpone a pending save while the candidate keeps drawing.
    if (saveTimer.current) return;
    saveTimer.current = setTimeout(() => {
      saveTimer.current = undefined;
      void persist().catch(() =>
        setError("Board saving failed. Keep this page open and retry saving."),
      );
    }, 400);
  }
  return (
    <main className={styles.workspace}>
      <header className={styles.header}>
        <Link href="/mock">Mock interviews</Link>
        <h1>RAG voice interview · Mid</h1>
        <span>{phase.title}</span>
        <strong
          aria-label={ended ? "Interview ended" : "Interview time remaining"}
        >
          {ended
            ? "Interview ended"
            : formatInterviewTime(timer.remainingSeconds)}
        </strong>
        <span role="status">{status}</span>
      </header>
      {error && (
        <div role="alert" className="paper-card p-3">
          {error}
          <button
            className="practice-secondary"
            disabled={busy}
            onClick={() =>
              void flush()
                .then(() => setError(""))
                .catch((cause) => setError(String(cause)))
            }
          >
            Retry save
          </button>
        </div>
      )}
      {card ? (
        <div className={styles.results}>
          <InterviewScorecard
            scorecard={card}
            scene={captureScene(finalBoard.elements)}
          />
          <details>
            <summary>Saved transcript</summary>
            {messages.map((message, index) => (
              <p key={index}>
                <strong>
                  {message.role === "user" ? "You" : "Interviewer"}:
                </strong>{" "}
                {message.content}
              </p>
            ))}
          </details>
          <Whiteboard
            initialScene={finalBoard}
            onInitialize={() => {}}
            onChange={() => {}}
            readOnly
          />
        </div>
      ) : (
        <>
          <div className={styles.callbar}>
            <span
              className={speaking ? styles.speaking : ""}
              aria-live="polite"
            >
              {reviewing && !lost && !ended ? (
                <span className={styles.reviewing}>
                  <span className={styles.spinner} aria-hidden="true" />
                  Reviewing your design...
                </span>
              ) : micPaused ? (
                "Interviewer speaking, mic paused"
              ) : (
                "Interviewer listening"
              )}
            </span>
            <label>
              Mic{" "}
              <meter min={0} max={1} value={muted || micPaused ? 0 : level} />
            </label>
            <button
              className="practice-secondary"
              disabled={!call || ended || lost}
              aria-pressed={muted}
              onClick={() => {
                const next = !muted;
                call?.mute(next);
                setMuted(next);
                setMuteRemaining(call?.muteRemainingSeconds() ?? 300);
                void heartbeat().catch(() =>
                  setError(
                    "Your microphone is muted, but the connection heartbeat failed. Checking again shortly.",
                  ),
                );
              }}
            >
              {muted ? "Unmute mic" : "Mute mic"}
            </button>
            <button
              className="practice-primary"
              disabled={busy}
              onClick={() => void finish("user_end")}
            >
              {ended ? "Retry scorecard" : "End call"}
            </button>
            {lost && !ended && (
              <button
                className="practice-primary"
                disabled={busy}
                onClick={() => void continueText()}
              >
                Continue in text
              </button>
            )}
            <p>{VOICE_PRIVACY_COPY}</p>
            {transcriptStatus.near && (
              <p role="status">{VOICE_LIMIT_WARNING}</p>
            )}
            {muted && (
              <p>
                Muted. Unmute within {formatInterviewTime(muteRemaining)} to
                keep this call open. The interview timer keeps running.
              </p>
            )}
            {busy && (
              <p role="status">
                Saving your interview and preparing the next screen...
              </p>
            )}
          </div>
          <div className={styles.panels}>
            <Whiteboard
              initialScene={initial.whiteboard}
              onInitialize={(scene) => {
                board.current = scene;
              }}
              onChange={changeBoard}
              readOnly={ended || busy || timer.expired}
            />
            <section className="paper-card flex min-h-0 flex-col">
              <ChatTranscript
                logRef={logRef}
                messages={messages.length ? messages : initial.messages}
                imageWarning={null}
                isStreaming={speaking}
              />
              <div className={`${styles.composer} space-y-2 p-3`}>
                <p>
                  Explain your design as you draw. Your final board is included
                  in feedback.
                </p>
                <button
                  className="practice-secondary"
                  disabled={busy || ended || lost}
                  onClick={() =>
                    void send(
                      "I've finished explaining. Let's discuss my design.",
                      "review",
                    )
                  }
                >
                  Done explaining
                </button>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void send();
                  }}
                >
                  <label className="block">
                    Type an answer
                    <textarea
                      className="w-full"
                      rows={3}
                      maxLength={8000}
                      value={draft}
                      disabled={ended || busy || lost}
                      onChange={(event) => {
                        setDraft(event.target.value);
                        void persist({ draftText: event.target.value }).catch(
                          () => setError("Draft saving failed."),
                        );
                      }}
                    />
                  </label>
                  <button
                    className="practice-primary"
                    disabled={!draft.trim() || ended || busy || lost}
                  >
                    Send
                  </button>
                </form>
              </div>
            </section>
          </div>
        </>
      )}
    </main>
  );
}
