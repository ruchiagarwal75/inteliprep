import type { ChatMessage } from "@/lib/chat";
export type AdaptiveTurn = {
  minute: number;
  stage: number;
  step: string;
  message: ChatMessage;
  reply: string;
  modelCalls: number;
  image: boolean;
  topic?: string;
};
export type FullScriptRow = {
  minute: number;
  task?: string;
  action?: ChatMessage["action"];
  content?: string;
  diagram?: boolean;
  image?: boolean;
};
/** Only timing and UI controls are scripted. Every candidate answer is generated from the actual conversation. */
export function fullInterviewScript(): FullScriptRow[] {
  return [
    ...[0.25, 0.75, 1.25, 1.75, 2.25, 2.75, 3.25].map((minute) => ({
      minute,
      task: "Ask one or two related clarification questions about raw requirements still unknown. Use the answers already given, do not repeat a question or ask for a design solution. Prioritize constraints that matter to this particular public brief. If the remaining unknowns are your design choices, state your assumptions and readiness to draw instead of inventing another requirement question.",
    })),
    {
      minute: 3.75,
      task: "State your working assumptions and estimate the important capacity dimensions from the supplied raw facts. Show your own arithmetic and units. For an agent, keep math brief and focus on safety and recovery complexity.",
    },
    {
      minute: 4,
      action: "draw",
      content: "Start drawing",
      diagram: true,
      task: "Draw your proposed end-to-end architecture using full node labels and directed edges. Include the components you actually intend to use. In message, briefly state your plan.",
    },
    { minute: 5, action: "explain", content: "Ready to explain" },
    {
      minute: 6.5,
      task: "Walk through the main request path in your current drawing. Explain each critical decision and stored state concretely. Save deeper operational and rollout topics for the discussion.",
    },
    {
      minute: 8.5,
      task: "Finish the core walkthrough with the important data boundaries, correctness rules and one justified tradeoff. Use your drawing and previous explanation. Do not repeat the whole walkthrough.",
    },
    { minute: 10, action: "review", content: "Done explaining", image: true },
    ...[
      10.75, 11.5, 12.25, 13, 13.75, 14.5, 15.25, 16, 16.75, 17.5, 18.25, 19,
    ].map((minute) => ({
      minute,
      task: "Answer the actual latest interviewer question directly. If it challenges a previous answer, address the precise gap instead of repeating that answer.",
    })),
    {
      minute: 19.5,
      action: "draw",
      content: "Pause to draw",
      diagram: true,
      task: "Revise your drawing based on the discussion. Make one useful concrete change of your own choice. Return the full revised diagram, preserving components still in use. Explain only what changed in message.",
    },
    { minute: 20, action: "explain", content: "Ready to explain" },
    {
      minute: 21,
      task: "Describe only what changed in your latest drawing and why. Do not restart the full walkthrough.",
    },
    { minute: 22, action: "review", content: "Done explaining", image: true },
    ...[23, 24.5, 26, 26.75, 27.5, 28.25, 29, 29.5].map((minute) => ({
      minute,
      task: "Answer the actual latest interviewer question, including its specific scenario. If asked for a final tradeoff or recap, give it concisely with your concrete rationale.",
    })),
  ];
}
