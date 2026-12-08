import { z } from "zod";
export const interviewModeSchema = z.enum(["voice", "text"]);
export type InterviewMode = z.infer<typeof interviewModeSchema>;
