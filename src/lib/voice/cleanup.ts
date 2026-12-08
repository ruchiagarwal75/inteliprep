import "server-only";
import { reportingDb } from "@/lib/reporting-db";
import { reportingEnvironment } from "@/lib/admin-config";
import { voiceEnabled } from "./config";
import { hangupVoiceCall } from "./provider";
import { stopVoiceSession, type EndReason } from "./store";
/** Bounded provider I/O, outside SQL transactions. Failed hangups remain due. */
export async function cleanupVoiceSessions() {
  const rows = await reportingDb().begin("read only", async (sql) => {
    await sql`select set_config('mockmeai.admin_read','true',true)`;
    const [table] =
      await sql`select to_regclass('interview_admin.voice_sessions') as present`;
    if (!table.present) return [];
    return sql<
      {
        mock_id: string;
        user_id: string;
        call_id: string | null;
        reason: EndReason;
      }[]
    >`select mock_id,user_id,call_id,case when not ${voiceEnabled()} then 'server_error' when connected_at is null and setup_at<=now()-interval '60 seconds' then 'connection_timeout' when setup_at<=now()-interval '34 minutes' then 'deadline' else 'idle' end as reason from interview_admin.voice_sessions where environment=${reportingEnvironment()} and (hangup_due or (voice_ended_at is null and (not ${voiceEnabled()} or (connected_at is null and setup_at<=now()-interval '60 seconds') or setup_at<=now()-interval '34 minutes' or (case when muted_at is not null then muted_at<=now()-interval '5 minutes' or last_heartbeat_at<=now()-interval '2 minutes' else last_audio_at<=now()-interval '2 minutes' end)))) order by setup_at limit 20`;
  });
  const results = await Promise.allSettled(
    rows.map(async (row) => {
      if (row.call_id) await hangupVoiceCall(row.call_id);
      await stopVoiceSession(row.user_id, row.mock_id, row.reason, true);
    }),
  );
  return {
    closed: results.filter((result) => result.status === "fulfilled").length,
    failed: results.filter((result) => result.status === "rejected").length,
  };
}
