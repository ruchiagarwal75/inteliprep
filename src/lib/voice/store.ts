import "server-only";
import { after } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { withPlayer, type PlayTransaction } from "@/lib/play/database";
import { reportingEnvironment } from "@/lib/admin-config";
import { ApiRequestError } from "@/lib/api-request";
import {
  takeVoiceCredit,
  refundVoiceCredit,
  recentEarlyVoiceRefunds,
} from "./credits";
import {
  createVoiceCall,
  hangupVoiceCall,
  voiceProviderSettings,
} from "./provider";
import {
  voicePublicSchema,
  voiceTurnSchema,
  voiceUsageSchema,
  voiceTranscriptionUsageSchema,
  voiceActivityInput,
  type VoiceEndReason,
} from "./protocol";
import { chatMessageSchema } from "@/lib/chat";
import { MAX_TRANSCRIPT_BYTES } from "@/lib/interview-transcript";
import {
  inferCandidateAction,
  signalsClarifyCompletion,
} from "@/lib/candidate-actions";
import { nextVoicePhase } from "./pacing";
import { INTERVIEW_LEVEL_CONFIG } from "@/lib/interview-duration";
import { interviewDurationSchema } from "@/lib/interview-timer";
import {
  latestVoiceTurns,
  voiceTranscriptStatus,
  VOICE_TURN_CAP,
} from "./limits";
const rowSchema = z.object({
  mock_id: z.uuid(),
  user_id: z.uuid(),
  state: voicePublicSchema.shape.state,
  setup_at: z.coerce.date(),
  connected_at: z.coerce.date().nullable(),
  voice_ended_at: z.coerce.date().nullable(),
  ended_at: z.coerce.date().nullable(),
  phase_index: z.number(),
  phase_entered_at: z.coerce.date(),
  call_id: z.string().nullable(),
  refund_status: voicePublicSchema.shape.refundStatus,
  total_voice_seconds: z.number(),
  duration_minutes: interviewDurationSchema,
  frozen_evidence: z.unknown(),
  scorecard: z.unknown(),
  text_interview: z.unknown(),
  muted_at: z.coerce.date().nullable(),
  refund_review_required: z.boolean(),
});
export type VoiceRow = z.infer<typeof rowSchema>;
export async function ownedVoiceSession(
  sql: PlayTransaction,
  userId: string,
  id: string,
) {
  const [row] =
    await sql`select * from interview_admin.voice_sessions where mock_id=${id} and user_id=${userId} and environment=${reportingEnvironment()}`;
  if (!row) throw new ApiRequestError("Voice interview not found.", 404);
  return rowSchema.parse(row);
}
export function publicVoiceSession(row: VoiceRow) {
  return voicePublicSchema.parse({
    mockId: row.mock_id,
    state: row.state,
    startedAt: row.setup_at.toISOString(),
    serverTime: new Date().toISOString(),
    deadlineAt: new Date(
      row.setup_at.getTime() + row.duration_minutes * 60000,
    ).toISOString(),
    phaseIndex: row.phase_index,
    voiceSeconds: Math.max(
      0,
      Math.floor(
        ((row.voice_ended_at?.getTime() ?? Date.now()) -
          row.setup_at.getTime()) /
          1000,
      ),
    ),
    refundStatus: row.refund_status,
    refundReviewRequired: row.refund_review_required,
    mutedUntil: row.muted_at
      ? new Date(row.muted_at.getTime() + 5 * 60000).toISOString()
      : null,
  });
}
export function getVoiceSession(userId: string, id: string) {
  return withPlayer(userId, async (sql) =>
    publicVoiceSession(await ownedVoiceSession(sql, userId, id)),
  );
}
export async function startVoiceSession(
  userId: string,
  id: string,
  sdp: string,
) {
  voiceProviderSettings();
  await withPlayer(userId, async (sql) => {
    const [previous] =
      await sql`select mock_id,total_voice_seconds from interview_admin.voice_sessions where mock_id=${id}`;
    if (previous)
      throw new ApiRequestError(
        previous.total_voice_seconds >= 2100
          ? "This mock has reached its voice time limit."
          : "This voice mock was already started. Reconnecting is not available yet.",
        409,
      );
    const [active] =
      await sql`select 1 from interview_admin.voice_sessions where user_id=${userId} and environment=${reportingEnvironment()} and state in ('setting_up','active')`;
    if (active)
      throw new ApiRequestError(
        "Another voice call is already open for this account.",
        409,
      );
    await sql`insert into interview_admin.voice_sessions(mock_id,user_id,environment,duration_minutes) values(${id},${userId},${reportingEnvironment()},${INTERVIEW_LEVEL_CONFIG.mid.durationMinutes})`;
    await takeVoiceCredit(sql, userId, id);
  });
  let call: Awaited<ReturnType<typeof createVoiceCall>> | undefined;
  try {
    call = await createVoiceCall(sdp);
    const connected = call;
    const row = await withPlayer(userId, async (sql) => {
      await sql`update interview_admin.voice_sessions set call_id=${connected.callId},state=case when voice_ended_at is null then 'active' else state end,hangup_due=(voice_ended_at is not null) where mock_id=${id} and user_id=${userId}`;
      return ownedVoiceSession(sql, userId, id);
    });
    if (row.voice_ended_at)
      throw new ApiRequestError(
        "Voice setup expired. Your credit was returned.",
        409,
      );
    return { ...publicVoiceSession(row), answer: call.answer };
  } catch (cause) {
    if (call) await hangupVoiceCall(call.callId).catch(() => {});
    await stopVoiceSession(userId, id, "setup_error");
    throw cause instanceof ApiRequestError
      ? cause
      : new ApiRequestError(
          "Voice connection failed. Your credit was returned.",
          502,
        );
  }
}
export async function connectVoiceSession(userId: string, id: string) {
  return withPlayer(userId, async (sql) => {
    const row = await ownedVoiceSession(sql, userId, id);
    if (row.voice_ended_at || Date.now() - row.setup_at.getTime() > 60000)
      throw new ApiRequestError(
        "Voice setup expired. Please return to the mock page.",
        409,
      );
    await sql`update interview_admin.voice_sessions set connected_at=coalesce(connected_at,now()) where mock_id=${id}`;
    return publicVoiceSession(await ownedVoiceSession(sql, userId, id));
  });
}
export type EndReason =
  VoiceEndReason | "setup_error" | "connection_timeout" | "server_error";
/** /end receipt or successful cron hangup defines the end, never a client duration. */
export async function stopVoiceSession(
  userId: string,
  id: string,
  reason: EndReason,
  hungUp = false,
) {
  const { row, callToHangUp } = await withPlayer(userId, async (sql) => {
    const previous = await ownedVoiceSession(sql, userId, id);
    if (!previous.voice_ended_at) {
      const early =
        (["setup_error", "connection_timeout"].includes(reason) ||
          !previous.connected_at ||
          Date.now() - previous.setup_at.getTime() <= 180000) &&
        [
          "setup_error",
          "connection_timeout",
          "server_error",
          "client_error",
          "dropped",
        ].includes(reason);
      const clientReported = reason === "client_error" || reason === "dropped";
      const reviewRequired =
        early &&
        clientReported &&
        (await recentEarlyVoiceRefunds(sql, userId)) >= 2;
      if (early && !reviewRequired)
        await refundVoiceCredit(sql, userId, id, "refund_early_error");
      const nextState =
        reason === "dropped" && early
          ? "ending"
          : reason === "dropped" || reason === "idle"
            ? "text"
            : reason === "setup_error" || reason === "connection_timeout"
              ? "ended"
              : "ending";
      await sql`update interview_admin.voice_sessions set voice_ended_at=now(),ended_at=case when ${nextState}='text' then null else least(now(),setup_at+duration_minutes*interval '1 minute') end,end_reason=${reason},state=${nextState},total_voice_seconds=greatest(0,floor(extract(epoch from now()-setup_at)))::int,refund_status=${early && !reviewRequired ? "early" : "none"},refund_review_required=${reviewRequired},hangup_due=(call_id is not null) where mock_id=${id}`;
    }
    if (hungUp)
      await sql`update interview_admin.voice_sessions set hangup_at=coalesce(hangup_at,now()),hangup_due=false where mock_id=${id}`;
    const row = await ownedVoiceSession(sql, userId, id);
    return {
      row,
      callToHangUp: !hungUp && !previous.voice_ended_at ? row.call_id : null,
    };
  });
  if (callToHangUp)
    after(async () => {
      try {
        await hangupVoiceCall(callToHangUp);
        await withPlayer(
          userId,
          (sql) =>
            sql`update interview_admin.voice_sessions set hangup_at=coalesce(hangup_at,now()),hangup_due=false where mock_id=${id}`,
        );
      } catch {
        // Cleanup retries the persisted job if either the hangup or its update fails.
      }
    });
  return publicVoiceSession(row);
}
export async function voiceMessages(
  sql: PlayTransaction,
  userId: string,
  id: string,
) {
  const turns = await voiceTurns(sql, userId, id);
  return turns
    .filter((turn) => !turn.interrupted)
    .map((turn) => chatMessageSchema.parse(turn));
}
export async function voiceTurns(
  sql: PlayTransaction,
  userId: string,
  id: string,
) {
  const rows =
    await sql`select payload from interview_admin.voice_session_events where mock_id=${id} and user_id=${userId} and kind='turn' order by (payload->>'position')::int,id`;
  return latestVoiceTurns(
    rows.map((row) => voiceTurnSchema.parse(row.payload)),
  );
}
export async function saveVoiceTurn(
  userId: string,
  id: string,
  input: unknown,
) {
  const value = voiceTurnSchema.parse(input);
  const turn = value.interrupted
    ? { ...value, content: "[Interviewer reply interrupted]" }
    : value;
  const result = await withPlayer(userId, async (sql) => {
    const session = await ownedVoiceSession(sql, userId, id);
    const eventKey = turn.revision
      ? `${turn.itemId}:${turn.revision}`
      : turn.itemId;
    const [previous] =
      await sql`select payload from interview_admin.voice_session_events where mock_id=${id} and kind='turn' and event_key=${eventKey}`;
    if (previous) {
      if (
        JSON.stringify(voiceTurnSchema.parse(previous.payload)) !==
        JSON.stringify(turn)
      )
        throw new ApiRequestError("A saved turn cannot be rewritten.", 409);
      return {
        ...publicVoiceSession(session),
        transcript: voiceTranscriptStatus(await voiceTurns(sql, userId, id)),
      };
    }
    if (
      session.frozen_evidence ||
      session.state === "ended" ||
      Date.now() - session.setup_at.getTime() > 35 * 60000
    )
      throw new ApiRequestError("This transcript is closed.", 409);
    const saved = await voiceTurns(sql, userId, id);
    const root = saved.find((item) => item.itemId === turn.itemId);
    const append =
      root &&
      turn.revision === root.revision + 1 &&
      turn.position === root.position &&
      turn.role === root.role &&
      !root.interrupted &&
      !turn.interrupted &&
      !root.typed &&
      !turn.typed &&
      !root.action &&
      !turn.action &&
      !root.source &&
      !turn.source &&
      turn.segmentId &&
      turn.segmentId !== root.segmentId &&
      turn.content.startsWith(`${root.content}\n\n`) &&
      saved.at(-1)?.itemId === root.itemId;
    if (
      (root && !append) ||
      (!root && turn.revision !== 0) ||
      saved.some(
        (item) =>
          item.position === turn.position && item.itemId !== turn.itemId,
      )
    )
      throw new ApiRequestError(
        "A saved turn can only append a consecutive same-speaker segment.",
        409,
      );
    const next = latestVoiceTurns([...saved, turn]);
    const transcript = voiceTranscriptStatus(next);
    if (next.length > VOICE_TURN_CAP || transcript.bytes > MAX_TRANSCRIPT_BYTES)
      throw new ApiRequestError(
        "This interview reached its conversation limit. End it for feedback.",
        409,
      );
    const [first] = root
      ? await sql`select payload from interview_admin.voice_session_events where mock_id=${id} and kind='turn' and event_key=${root.itemId}`
      : [];
    const serverStage = first
      ? z.object({ serverStage: z.number() }).parse(first.payload).serverStage
      : session.phase_index;
    await sql`insert into interview_admin.voice_session_events(id,mock_id,user_id,environment,event_key,kind,payload) values(${randomUUID()},${id},${userId},${reportingEnvironment()},${eventKey},'turn',${sql.json({ ...turn, serverStage })})`;
    const action =
      turn.role === "user"
        ? (turn.action ??
          inferCandidateAction(
            root ? turn.content.slice(root.content.length + 2) : turn.content,
          ))
        : undefined;
    const readyToDraw =
      turn.role === "user" &&
      session.phase_index === 0 &&
      (action === "draw" ||
        next.some(
          ({ role, revision, content }) =>
            role === "user" &&
            (revision > 0
              ? content.split("\n\n").some(signalsClarifyCompletion)
              : signalsClarifyCompletion(content)),
        ));
    if (turn.role === "user" && (!root || readyToDraw)) {
      const next = nextVoicePhase(
        {
          phaseIndex: session.phase_index,
          enteredAt: session.phase_entered_at.getTime(),
          startedAt: session.setup_at.getTime(),
          durationMinutes: session.duration_minutes,
        },
        action === "review" || readyToDraw,
      );
      if (next !== session.phase_index)
        await sql`update interview_admin.voice_sessions set phase_index=${next},phase_entered_at=now() where mock_id=${id}`;
    }
    return {
      ...publicVoiceSession(await ownedVoiceSession(sql, userId, id)),
      transcript,
    };
  });
  if (result.transcript.full)
    return {
      ...(await stopVoiceSession(userId, id, "transcript_limit")),
      transcript: result.transcript,
    };
  return result;
}
export async function saveVoiceUsage(
  userId: string,
  id: string,
  input: unknown,
) {
  const value = voiceUsageSchema.parse(input);
  return withPlayer(userId, async (sql) => {
    await ownedVoiceSession(sql, userId, id);
    const inserted =
      await sql`insert into interview_admin.voice_session_events(id,mock_id,user_id,environment,event_key,kind,payload) values(${randomUUID()},${id},${userId},${reportingEnvironment()},${value.responseId},'usage',${sql.json(value)}) on conflict do nothing returning id`;
    if (inserted.length)
      await sql`update interview_admin.voice_sessions set audio_in=audio_in+${value.audioIn},cached_audio_in=cached_audio_in+${value.cachedAudioIn},audio_out=audio_out+${value.audioOut},text_in=text_in+${value.textIn},cached_text_in=cached_text_in+${value.cachedTextIn},text_out=text_out+${value.textOut} where mock_id=${id}`;
    return { saved: true, source: "client_reported" };
  });
}
export async function recordVoiceActivity(
  userId: string,
  id: string,
  input: unknown,
) {
  const activity = voiceActivityInput.parse(input);
  return withPlayer(userId, async (sql) => {
    const row = await ownedVoiceSession(sql, userId, id);
    if (row.voice_ended_at)
      throw new ApiRequestError("This call has ended.", 410);
    await sql`update interview_admin.voice_sessions set last_heartbeat_at=now(),last_audio_at=case when ${activity.audio} or (muted_at is not null and not ${activity.muted}) then now() else last_audio_at end,muted_at=case when ${activity.muted} then coalesce(muted_at,now()) else null end where mock_id=${id}`;
    return publicVoiceSession(await ownedVoiceSession(sql, userId, id));
  });
}
export async function saveVoiceTranscriptionUsage(
  userId: string,
  id: string,
  input: unknown,
) {
  const value = voiceTranscriptionUsageSchema.parse(input);
  return withPlayer(userId, async (sql) => {
    await ownedVoiceSession(sql, userId, id);
    await sql`insert into interview_admin.voice_session_events(id,mock_id,user_id,environment,event_key,kind,payload) values(${randomUUID()},${id},${userId},${reportingEnvironment()},${value.eventId},'transcription_usage',${sql.json(value)}) on conflict do nothing`;
    return { saved: true, source: "client_reported" };
  });
}
