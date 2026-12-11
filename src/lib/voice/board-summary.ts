import { limitDiagramText } from "@/lib/diagram-format";
import { sceneSchema } from "@/lib/scene";
import { sceneToGraph } from "@/lib/scene-graph";

export const VOICE_BOARD_LIMIT = 1500;
export const VOICE_DIAGRAM_ITEM_PREFIX = "shardling_diagram_";

export function summarizeVoiceBoard(elements: unknown) {
  const scene = sceneSchema.safeParse({ elements });
  if (!scene.success) return "";
  const { components, connections, notes } = sceneToGraph(scene.data);
  const lines = [
    ...components.map(({ label }) => `Component: ${JSON.stringify(label)}`),
    ...connections.map(({ start, end, direction, label }) => {
      const from = JSON.stringify(start?.label ?? "unresolved endpoint");
      const to = JSON.stringify(end?.label ?? "unresolved endpoint");
      const path =
        direction === "<-" ? `${to} -> ${from}` : `${from} ${direction} ${to}`;
      return label ? `${path} (${JSON.stringify(label)})` : path;
    }),
    ...notes.map(({ text }) => `Note: ${JSON.stringify(text)}`),
  ];
  return limitDiagramText(
    lines.join("\n"),
    VOICE_BOARD_LIMIT,
    "[Additional diagram text omitted.]",
  );
}
