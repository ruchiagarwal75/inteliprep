import "server-only";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import type { InterviewDuration } from "@/lib/interview-timer";
import urlShortener from "@/lib/problems/url-shortener.json";
import singleServerScaling from "@/lib/problems/single-server-scaling.json";
import rateLimiter from "@/lib/problems/rate-limiter.json";
import chatService from "@/lib/problems/chat-service.json";
import newsFeed from "@/lib/problems/news-feed.json";
import notificationSystem from "@/lib/problems/notification-system.json";
import fileStorage from "@/lib/problems/file-storage.json";
import videoStreaming from "@/lib/problems/video-streaming.json";
import enterpriseRagAssistant from "@/lib/problems/enterprise-rag-assistant.json";
import {
  interviewLevelSchema,
  type InterviewLevel,
  type InterviewStart,
  type ProblemSummary,
} from "@/lib/interview-selection";
import { publicPhase } from "@/lib/phase-config";
import { initializeTranscript } from "@/lib/interview-transcript";
import {
  problemSchema,
  type ProblemDefinition,
} from "@/lib/problem-definition";
export type { ProblemDefinition } from "@/lib/problem-definition";
import { questionAtEnd } from "@/lib/open-question";
import {
  createInterviewSession,
  interviewSessionCheckpoint,
} from "@/lib/interview-sessions";

import aiChatAssistant from "@/lib/problems/ai-chat-assistant.json";

import toolUsingAiAgent from "@/lib/problems/tool-using-ai-agent.json";

import videoRecommendations from "@/lib/problems/video-recommendations.json";

import adClickPrediction from "@/lib/problems/ad-click-prediction.json";

const problems: ProblemDefinition[] = [
  problemSchema.parse(singleServerScaling),
  problemSchema.parse(urlShortener),
  problemSchema.parse(rateLimiter),
  problemSchema.parse(chatService),
  problemSchema.parse(newsFeed),
  problemSchema.parse(notificationSystem),
  problemSchema.parse(fileStorage),
  problemSchema.parse(videoStreaming),
  problemSchema.parse(enterpriseRagAssistant),
  problemSchema.parse(aiChatAssistant),
  problemSchema.parse(toolUsingAiAgent),
  problemSchema.parse(videoRecommendations),
  problemSchema.parse(adClickPrediction),
];

export function getProblem(problemId: string): ProblemDefinition | undefined {
  return problems.find((problem) => problem.id === problemId);
}

/** Explicit allowlist: only this projection may be sent to the browser. */
export function listProblems(): ProblemSummary[] {
  return problems.map((problem) => ({
    problemId: problem.id,
    track: problem.track,
    stageNames: problem.phases.map(
      (_, index) => publicPhase(problem.phases, index, problem.track).title,
    ),
    title: problem.title,
    summary: problem.summary,
    levels: [...interviewLevelSchema.options],
  }));
}

/** Only the candidate-visible openings join the public catalog for the Brief page. */
export function problemBriefs() {
  return listProblems().map((summary) => {
    const problem = getProblem(summary.problemId);
    return {
      ...summary,
      brief: problem
        ? {
            mid: problem.levels.mid.openingMessage,
            senior: problem.levels.senior.openingMessage,
            staff: problem.levels.staff.openingMessage,
          }
        : undefined,
    };
  });
}

/** The opening is configured and deterministic; starting makes no LLM call. */
export function createInterviewStart(
  problem: ProblemDefinition,
  level: InterviewLevel,
  durationMinutes: InterviewDuration = INTERVIEW_LEVEL_CONFIG[level]
    .durationMinutes,
): InterviewStart {
  const selection = { problemId: problem.id, level };
  const openingQuestion = questionAtEnd(problem.levels[level].openingMessage);
  if (!openingQuestion) throw new Error("Missing configured opening question");
  const sessionId = createInterviewSession(selection, durationMinutes);
  initializeTranscript(sessionId, {
    role: "assistant",
    content: openingQuestion,
  });
  const checkpoint = interviewSessionCheckpoint(sessionId, selection);
  return {
    problemId: problem.id,
    level,
    mode: "text",
    track: problem.track,
    stageNames: problem.phases.map(
      (_, index) => publicPhase(problem.phases, index, problem.track).title,
    ),
    sessionId,
    resumeToken: checkpoint.resumeToken,
    timing: checkpoint.timing,
    serverTime: checkpoint.serverTime,
    phase: publicPhase(problem.phases, 0, problem.track),
    openingMessage: {
      role: "assistant",
      content: openingQuestion,
    },
  };
}
