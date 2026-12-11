import { z } from "zod";
import { VOICE_DIAGRAM_ITEM_PREFIX } from "./board-summary";
import { voiceTurnSchema, voiceUsageSchema, type VoiceTurn } from "./protocol";
import type { ChatMessage } from "@/lib/chat";
import { VOICE_TURN_CAP, voiceTranscriptStatus } from "./limits";
import { MAX_TRANSCRIPT_BYTES } from "../transcript-limits";
import { latestVoiceTurns } from "./limits";
import { isTranscriptionHintEcho } from "./transcription-hint";
export class VoiceTranscriptLimit extends Error {}
const eventSchema = z.object({
  type: z.string(),
  event_id: z.string().max(180).optional(),
  usage: z
    .object({
      seconds: z.number().nonnegative().optional(),
      input_tokens: z.number().nonnegative().optional(),
      output_tokens: z.number().nonnegative().optional(),
    })
    .optional(),
  item_id: z.string().max(180).optional(),
  response_id: z.string().max(180).optional(),
  delta: z.string().optional(),
  transcript: z.string().optional(),
  content_index: z.number().int().nonnegative().optional(),
  item: z
    .object({ id: z.string().max(180), role: z.string().optional() })
    .optional(),
  response: z
    .object({
      id: z.string().optional(),
      metadata: z.object({ voice_holding: z.string().optional() }).nullish(),
      usage: z
        .object({
          input_token_details: z
            .object({
              audio_tokens: z.number().optional(),
              text_tokens: z.number().optional(),
              cached_tokens_details: z
                .object({
                  audio_tokens: z.number().optional(),
                  text_tokens: z.number().optional(),
                })
                .optional(),
            })
            .optional(),
          output_token_details: z
            .object({
              audio_tokens: z.number().optional(),
              text_tokens: z.number().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});
type Item = {
  id: string;
  role: "user" | "assistant";
  text: string;
  position: number;
  done: boolean;
  played: boolean;
  interrupted: boolean;
  sent: boolean;
  typed: boolean;
  action?: VoiceTurn["action"];
  revision: number;
  merged: boolean;
  parts: Map<number, string>;
  completedParts: Set<number>;
};
export class VoiceTranscript {
  private items = new Map<string, Item>();
  private failedTranscriptions = new Set<string>();
  private holdingResponses = new Set<string>();
  private activeAssistant?: string;
  private responses = new Map<string, string>();
  constructor(turns: VoiceTurn[] = []) {
    for (const turn of turns)
      this.items.set(turn.itemId, {
        id: turn.itemId,
        role: turn.role,
        text: turn.content,
        position: turn.position,
        done: true,
        played: true,
        interrupted: turn.interrupted,
        sent: true,
        typed: turn.typed,
        action: turn.action,
        revision: turn.revision,
        merged: false,
        parts: new Map([[0, turn.content]]),
        completedParts: new Set([0]),
      });
  }
  private item(id: string, role: "user" | "assistant") {
    let item = this.items.get(id);
    if (item && item.role !== role)
      throw Error(
        "A transcript item changed speaker unexpectedly. Your completed turns are saved.",
      );
    if (!item) {
      const position =
        Math.max(
          -1,
          ...Array.from(this.items.values(), (value) => value.position),
        ) + 1;
      if (position >= VOICE_TURN_CAP)
        throw new VoiceTranscriptLimit(
          "This interview reached its conversation limit. End it for feedback.",
        );
      item = {
        id,
        role,
        text: "",
        position,
        done: false,
        played: false,
        interrupted: false,
        sent: false,
        typed: false,
        revision: 0,
        merged: false,
        parts: new Map(),
        completedParts: new Set(),
      };
      this.items.set(id, item);
    }
    return item;
  }
  private finish(item: Item, finished: VoiceTurn[]) {
    if (item.sent || !item.done || (!item.played && !item.interrupted)) return;
    if (!item.text.trim() && !item.interrupted) return;
    const previous = [...this.items.values()].find(
      (value) => !value.merged && value.position === item.position - 1,
    );
    // Merge only confirmed consecutive segments. Late ASR must not reorder a
    // response already created by the provider, and controls keep their identity.
    const combine =
      previous &&
      previous.sent &&
      previous.role === item.role &&
      !previous.interrupted &&
      !item.interrupted &&
      !previous.typed &&
      !item.typed &&
      !previous.action &&
      !item.action &&
      previous.text.length + item.text.length + 2 <= 8000 &&
      ![...this.items.values()].some((value) => value.position > item.position);
    const root = combine ? previous : item;
    const turn = voiceTurnSchema.parse({
      itemId: root.id,
      segmentId: item.id,
      revision: root.revision + (combine ? 1 : 0),
      role: root.role,
      content: combine
        ? `${root.text}\n\n${item.text}`
        : root.interrupted
          ? "[Interviewer reply interrupted]"
          : root.text,
      position: root.position,
      interrupted: root.interrupted,
      typed: root.typed,
      ...(root.action ? { action: root.action, source: "control" } : {}),
    });
    if (
      voiceTranscriptStatus(latestVoiceTurns([...this.completed(), turn]))
        .bytes > MAX_TRANSCRIPT_BYTES
    )
      throw new VoiceTranscriptLimit(
        "The transcript is full. Your final unsent answer is kept in browser recovery.",
      );
    if (combine) {
      previous.text = turn.content;
      previous.revision = turn.revision;
      item.merged = true;
      item.position = previous.position;
    }
    item.sent = true;
    finished.push(turn);
  }
  private setText(item: Item, text: string) {
    if (text.length > 8000)
      throw Error(
        "This message reached its length limit. Your completed turns are saved.",
      );
    item.text = text;
  }
  private part(item: Item, index: number, text: string, done: boolean) {
    if (item.sent) return;
    item.parts.set(index, done ? text : (item.parts.get(index) ?? "") + text);
    if (done) item.completedParts.add(index);
    item.done = [...item.parts.keys()].every((part) =>
      item.completedParts.has(part),
    );
    this.setText(
      item,
      [...item.parts]
        .sort(([a], [b]) => a - b)
        .map(([, value]) => value)
        .join("\n\n"),
    );
  }
  interrupt(responseId?: string) {
    const finished: VoiceTurn[] = [];
    const id = responseId
      ? this.responses.get(responseId)
      : this.activeAssistant;
    const item = id ? this.items.get(id) : undefined;
    if (item && !item.played) {
      item.interrupted = true;
      item.done = true;
      this.finish(item, finished);
    }
    return finished;
  }
  typed(content: string, action?: VoiceTurn["action"]) {
    const id = `msg_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`,
      item = this.item(id, "user");
    this.setText(item, content);
    item.done = true;
    item.played = true;
    item.typed = true;
    item.action = action;
    const finished: VoiceTurn[] = [];
    this.finish(item, finished);
    return finished[0];
  }
  accept(input: unknown) {
    const parsed = eventSchema.safeParse(input);
    const turns: VoiceTurn[] = [];
    if (!parsed.success) return { turns };
    const event = parsed.data;
    const id = event.item_id ?? event.item?.id;
    if (event.response?.id && event.response.metadata?.voice_holding === "true")
      this.holdingResponses.add(event.response.id);
    if (
      event.type !== "response.done" &&
      event.response_id &&
      this.holdingResponses.has(event.response_id)
    )
      return { turns, type: event.type };
    if (
      id &&
      (event.type === "conversation.item.input_audio_transcription.failed" ||
        (event.type ===
          "conversation.item.input_audio_transcription.completed" &&
          isTranscriptionHintEcho(
            event.transcript ?? this.items.get(id)?.text ?? "",
          )))
    ) {
      const item = this.items.get(id);
      if (!item || (item.role === "user" && !item.sent)) {
        this.items.delete(id);
        this.failedTranscriptions.add(id);
      }
      return {
        turns,
        type: "conversation.item.input_audio_transcription.failed",
        speech: { id, text: "" },
      };
    }
    if (id && this.failedTranscriptions.has(id)) return { turns };
    if (
      id &&
      (event.type === "input_audio_buffer.speech_started" ||
        event.type === "input_audio_buffer.committed")
    )
      this.item(id, "user");
    if (
      (event.type === "conversation.item.created" ||
        event.type === "conversation.item.added" ||
        event.type === "response.output_item.added") &&
      event.item &&
      !event.item.id.startsWith(VOICE_DIAGRAM_ITEM_PREFIX) &&
      (event.item.role === "assistant" || event.item.role === "user")
    ) {
      const item = this.item(event.item.id, event.item.role);
      if (item.role === "assistant") {
        this.activeAssistant = item.id;
        if (event.response_id) this.responses.set(event.response_id, item.id);
      }
    }
    if (
      id &&
      (event.type === "response.output_audio_transcript.delta" ||
        event.type === "response.output_audio_transcript.done")
    ) {
      const item = this.item(id, "assistant");
      this.activeAssistant = id;
      if (event.response_id) this.responses.set(event.response_id, id);
      if (!item.interrupted) {
        this.part(
          item,
          event.content_index ?? 0,
          event.type.endsWith(".done")
            ? (event.transcript ?? item.text)
            : (event.delta ?? ""),
          event.type.endsWith(".done"),
        );
        this.finish(item, turns);
      }
    }
    if (
      id &&
      (event.type === "conversation.item.input_audio_transcription.delta" ||
        event.type === "conversation.item.input_audio_transcription.completed")
    ) {
      const item = this.item(id, "user");
      this.part(
        item,
        event.content_index ?? 0,
        event.type.endsWith(".completed")
          ? (event.transcript ?? item.text)
          : (event.delta ?? ""),
        event.type.endsWith(".completed"),
      );
      if (event.type.endsWith(".completed")) {
        item.played = true;
        this.finish(item, turns);
      }
    }
    if (event.type === "output_audio_buffer.cleared")
      turns.push(...this.interrupt(event.response_id));
    if (event.type === "output_audio_buffer.stopped") {
      const key =
          (event.response_id && this.responses.get(event.response_id)) ||
          this.activeAssistant,
        item = key ? this.items.get(key) : undefined;
      if (item) {
        item.played = true;
        this.finish(item, turns);
      }
    }
    const usage =
      event.type === "response.done" &&
      event.response?.id &&
      event.response.usage
        ? voiceUsageSchema.parse({
            responseId: event.response.id,
            audioIn:
              event.response.usage.input_token_details?.audio_tokens ?? 0,
            cachedAudioIn:
              event.response.usage.input_token_details?.cached_tokens_details
                ?.audio_tokens ?? 0,
            audioOut:
              event.response.usage.output_token_details?.audio_tokens ?? 0,
            textIn: event.response.usage.input_token_details?.text_tokens ?? 0,
            cachedTextIn:
              event.response.usage.input_token_details?.cached_tokens_details
                ?.text_tokens ?? 0,
            textOut:
              event.response.usage.output_token_details?.text_tokens ?? 0,
          })
        : undefined;
    return {
      turns,
      usage,
      speech:
        event.type ===
          "conversation.item.input_audio_transcription.completed" && id
          ? { id, text: event.transcript ?? "" }
          : undefined,
      transcriptionUsage:
        event.type ===
          "conversation.item.input_audio_transcription.completed" &&
        event.usage &&
        id
          ? {
              eventId: event.event_id ?? id,
              seconds: event.usage.seconds,
              inputTokens: event.usage.input_tokens ?? 0,
              outputTokens: event.usage.output_tokens ?? 0,
            }
          : undefined,
      type: event.type,
    };
  }
  live(): ChatMessage[] {
    return [...this.items.values()]
      .sort((a, b) => a.position - b.position)
      .filter((item) => !item.merged && (item.text.trim() || item.interrupted))
      .map((item) => ({
        role: item.role,
        content: item.interrupted
          ? "[Interviewer reply interrupted]"
          : item.text,
        ...(item.action
          ? { action: item.action, source: "control" as const }
          : {}),
      }));
  }
  pendingUser() {
    return [...this.items.values()]
      .filter((item) => item.role === "user" && !item.sent && item.text.trim())
      .map((item) => item.text);
  }
  hasPendingUser() {
    return [...this.items.values()].some(
      (item) => item.role === "user" && !item.done,
    );
  }
  status() {
    return voiceTranscriptStatus(this.completed());
  }
  private completed() {
    return [...this.items.values()]
      .filter((item) => item.sent && !item.merged)
      .map((item) =>
        voiceTurnSchema.parse({
          itemId: item.id,
          position: item.position,
          revision: item.revision,
          role: item.role,
          content: item.interrupted
            ? "[Interviewer reply interrupted]"
            : item.text,
          interrupted: item.interrupted,
          typed: item.typed,
          ...(item.action ? { action: item.action, source: "control" } : {}),
        }),
      );
  }
}
