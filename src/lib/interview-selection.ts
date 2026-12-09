import { z } from "zod";
import { interviewPhaseSchema } from "@/lib/interview-phase";
import {
  newInterviewDurationSchema,
  interviewTimingSchema,
} from "@/lib/interview-timer";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import { interviewModeSchema } from "@/lib/interview-mode";

/** Public selection and response types; no interviewer configuration lives here. */
export const interviewLevelSchema = z.enum(["mid", "senior", "staff"]);
export const problemIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const interviewSelectionSchema = z.object({
  problemId: problemIdSchema,
  level: interviewLevelSchema,
});
export const interviewStartSchema = interviewSelectionSchema.extend({
  mode: interviewModeSchema.optional(),
  timing: interviewTimingSchema.optional(),
  serverTime: z.iso.datetime().optional(),
  sessionId: z.uuid(),
  resumeToken: z.string().min(1).max(8_000).optional(),
  phase: interviewPhaseSchema,
  track: z.enum(["core", "genai"]).optional(),
  stageNames: z.array(z.string().min(1).max(100)).min(4).max(10).optional(),
  openingMessage: z.object({
    role: z.literal("assistant"),
    content: z.string().min(1).max(8_000),
  }),
});
export const interviewStartRequestSchema = interviewSelectionSchema
  .extend({
    requestId: z.uuid().optional(),
    durationMinutes: newInterviewDurationSchema.optional(),
    launch: z.literal("rag_boss").optional(),
  })
  .refine(
    ({ level, durationMinutes }) =>
      durationMinutes === undefined ||
      durationMinutes === 1 ||
      durationMinutes === INTERVIEW_LEVEL_CONFIG[level].durationMinutes,
    {
      path: ["durationMinutes"],
      message: "Invalid duration for this interview level",
    },
  )
  .transform(({ level, durationMinutes, ...selection }) => ({
    ...selection,
    level,
    durationMinutes:
      durationMinutes ?? INTERVIEW_LEVEL_CONFIG[level].durationMinutes,
  }));
export type InterviewLevel = z.infer<typeof interviewLevelSchema>;
export type InterviewSelection = z.infer<typeof interviewSelectionSchema>;
export type InterviewStart = z.infer<typeof interviewStartSchema>;
export type ProblemTrack = "core" | "genai";
export type ProblemSummary = {
  track?: ProblemTrack;
  stageNames?: string[];
  problemId: string;
  title: string;
  summary: string;
  levels: InterviewLevel[];
  brief?: Record<InterviewLevel, string>;
};
export const INTERVIEW_LEVEL_LABELS: Record<InterviewLevel, string> = {
  mid: "Mid-level",
  senior: "Senior",
  staff: "Staff",
};
