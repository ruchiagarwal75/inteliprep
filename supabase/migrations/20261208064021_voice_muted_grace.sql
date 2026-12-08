begin;
alter table interview_admin.voice_sessions
 add column muted_at timestamptz,
 add column last_heartbeat_at timestamptz not null default now();
commit;
