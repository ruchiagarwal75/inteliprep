import { z } from "zod";
import { interviewPhaseSchema } from "@/lib/interview-phase";
import {
  textInterviewDurationSchema,
  interviewTimingSchema,
} from "@/lib/interview-timer";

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
export const interviewStartRequestSchema = interviewSelectionSchema.extend({
  requestId: z.uuid().optional(),
  durationMinutes: textInterviewDurationSchema.default(45),
  launch: z.literal("rag_boss").optional(),
});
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
