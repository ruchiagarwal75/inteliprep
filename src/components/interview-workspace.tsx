"use client";
import { useBriefPreferences } from "@/components/use-brief-preferences";
import { ThemeToggle } from "@/components/theme-toggle";
import { Brand } from "@/components/brand";
import { PracticeSkeleton } from "@/components/practice-skeleton";

import { useCallback, useRef, useState, useEffect } from "react";
import type { WhiteboardScene } from "@/lib/whiteboard-snapshot";
import type { ProblemSummary } from "@/lib/interview-selection";
import { useInterviewLibrary } from "@/components/use-interview-library";
import {
  useInterviewStarter,
  type InterviewChoice,
} from "@/components/use-interview-starter";
import { useInterviewNavigation } from "@/components/use-interview-navigation";
import { InterviewSessionWorkspace } from "@/components/interview-session-workspace";
import { PracticeHome } from "@/components/practice-home";
import { InterviewBrief } from "@/components/interview-brief";
import { withMascotTest } from "@/lib/mascot-timing";
import { interviewHref } from "@/lib/interview-navigation";
import {
  INTERVIEW_LEVEL_CONFIG,
  LEGACY_UNTIMED_INTERVIEW_MINUTES,
} from "@/lib/interview-duration";
import { nextInterviewSelection } from "@/lib/interview-restart";
import { remainingInterviewSeconds } from "@/lib/interview-timer";
import dynamic from "next/dynamic";
const VoiceWorkspace = dynamic(() =>
  import("@/components/voice/workspace").then(
    (module) => module.VoiceWorkspace,
  ),
);

const emptyBoard: WhiteboardScene = {
  elements: [],
  appState: { viewBackgroundColor: "" },
  files: {},
};

export function InterviewWorkspace({
  problems,
  view = "interview",
  sessionId,
}: {
  problems: ProblemSummary[];
  view?: "home" | "brief" | "interview" | "results";
  sessionId?: string;
}) {
  const sceneRef = useRef<WhiteboardScene>(emptyBoard);
  const [busy, setBusy] = useState(false);
  const getScene = useCallback(() => sceneRef.current, []);
  const restoreScene = useCallback((scene: WhiteboardScene) => {
    sceneRef.current = scene;
  }, []);
  const library = useInterviewLibrary(getScene, restoreScene, sessionId);
  const starter = useInterviewStarter(
    library.start,
    library.prepareReplacement,
    {
      problemId: problems[0]?.problemId ?? "single-server-scaling",
      level: "mid",
      durationMinutes: INTERVIEW_LEVEL_CONFIG.mid.durationMinutes,
    },
  );
  useInterviewNavigation({
    ready: library.ready,
    busy: busy || starter.isStarting || library.isOpening,
    open: library.open,
    reset: library.reset,
  });
  const setBriefChoice = useBriefPreferences(
    view === "brief" && library.ready,
    problems,
    library.entries,
    starter.setChoice,
  );
  useEffect(() => {
    if (!library.opened) return;
    const href =
      interviewHref(library.opened.id) +
      (library.opened.hasEnded ||
      (library.opened.interview.timing &&
        remainingInterviewSeconds(
          library.opened.interview.timing,
          Date.now() + (library.opened.clockOffsetMs ?? 0),
        ) === 0)
        ? "/results"
        : "");
    if (window.location.pathname !== href)
      window.history.replaceState(
        null,
        "",
        withMascotTest(href, window.location.search),
      );
  }, [library.opened]);
  const changed = library.changed;
  const updateScene = useCallback(
    (scene: WhiteboardScene) => {
      sceneRef.current = scene;
      changed();
    },
    [changed],
  );
  const selected: InterviewChoice = library.opened
    ? {
        problemId: library.opened.interview.problemId,
        level: library.opened.interview.level,
        durationMinutes:
          library.opened.interview.timing?.durationMinutes ??
          LEGACY_UNTIMED_INTERVIEW_MINUTES,
      }
    : starter.choice;

  if (!library.ready) return <PracticeSkeleton view={view} />;
  if (view === "home")
    return (
      <PracticeHome
        entries={library.entries}
        problems={problems}
        error={library.error}
        onDelete={library.remove}
      />
    );
  if (view === "brief")
    return (
      <InterviewBrief
        problems={problems}
        starter={starter}
        onChoice={setBriefChoice}
      />
    );
  if (!library.opened)
    return sessionId ? (
      <main className="p-6">
        <header className="sign-in-header">
          <Brand />
          <ThemeToggle />
        </header>
        <p role="alert">
          {library.error ?? "This interview is not saved in this browser."}
        </p>
      </main>
    ) : (
      <InterviewBrief
        problems={problems}
        starter={starter}
        onChoice={setBriefChoice}
      />
    );
  if (library.opened.voice) return <VoiceWorkspace initial={library.opened} />;
  return (
    <InterviewSessionWorkspace
      key={library.opened?.revision ?? "setup"}
      saved={library.opened}
      initialScene={library.opened?.whiteboard ?? emptyBoard}
      problems={problems}
      library={library}
      getScene={getScene}
      restoreScene={restoreScene}
      updateScene={updateScene}
      starter={starter}
      onBusy={setBusy}
      onNew={() => {
        void starter.start(nextInterviewSelection(selected), true);
      }}
      onChangeProblem={() => {
        starter.setChoice(selected);
        void library.reset();
      }}
    />
  );
}
