begin;
create schema if not exists interview_admin;
grant usage on schema interview_admin to mockmeai_reporting;
create table interview_admin.voice_sessions (
 mock_id uuid primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 environment text not null,
 problem_id text not null default 'enterprise-rag-assistant' check(problem_id='enterprise-rag-assistant'),
 level text not null default 'mid' check(level='mid'),
 duration_minutes integer not null default 30 check(duration_minutes=30),
 phase_index integer not null default 0 check(phase_index between 0 and 4),
 phase_entered_at timestamptz not null default now(),
 state text not null default 'setting_up' check(state in ('setting_up','active','text','ending','ended')),
 setup_at timestamptz not null default now(),
 key_minted_at timestamptz,
 call_id text unique,
 connected_at timestamptz,
 ended_at timestamptz,
 voice_ended_at timestamptz,
 end_reason text,
 reconnect_count integer not null default 0 check(reconnect_count=0),
 total_voice_seconds integer not null default 0 check(total_voice_seconds>=0),
 refund_status text not null default 'none' check(refund_status in ('none','early','midcall')),
 audio_in bigint not null default 0 check(audio_in>=0),
 cached_audio_in bigint not null default 0 check(cached_audio_in>=0),
 audio_out bigint not null default 0 check(audio_out>=0),
 text_in bigint not null default 0 check(text_in>=0),
 cached_text_in bigint not null default 0 check(cached_text_in>=0),
 text_out bigint not null default 0 check(text_out>=0),
 usage_source text not null default 'client_reported' check(usage_source='client_reported'),
 last_audio_at timestamptz not null default now(),
 hangup_due boolean not null default false,
 hangup_at timestamptz,
 frozen_evidence jsonb,
 text_interview jsonb,
 scorecard jsonb,
 grading_claimed_at timestamptz,
 created_at timestamptz not null default now(),
 check(voice_ended_at is null or voice_ended_at>=setup_at)
);
create unique index voice_one_live_call_per_user on interview_admin.voice_sessions(environment,user_id) where state in ('setting_up','active');
create index voice_sessions_due on interview_admin.voice_sessions(setup_at) where hangup_at is null;
create index voice_sessions_owner on interview_admin.voice_sessions(environment,user_id,created_at desc);
create table interview_admin.voice_credit_ledger (
 id uuid primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 environment text not null,
 delta integer not null check(delta<>0),
 reason text not null check(reason in ('admin_grant','admin_revoke','mock_start','refund_early_error','refund_midcall')),
 mock_id uuid references interview_admin.voice_sessions(mock_id),
 actor_id uuid references auth.users(id) on delete set null,
 note text check(length(note)<=500),
 operation_id uuid not null,
 created_at timestamptz not null default now(),
 unique(environment,user_id,reason,operation_id),
 check((reason='admin_grant' and delta>0 and actor_id is not null and note is not null and length(btrim(note))>0) or
       (reason='admin_revoke' and delta<0 and actor_id is not null and note is not null and length(btrim(note))>0) or
       (reason='mock_start' and delta=-1 and mock_id is not null) or
       (reason in ('refund_early_error','refund_midcall') and delta=1 and mock_id is not null))
);
create index voice_credit_balance on interview_admin.voice_credit_ledger(environment,user_id,created_at);
create unique index voice_one_refund_per_mock on interview_admin.voice_credit_ledger(mock_id) where reason in ('refund_early_error','refund_midcall');
create table interview_admin.voice_session_events (
 id uuid primary key,
 mock_id uuid not null references interview_admin.voice_sessions(mock_id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 environment text not null,
 event_key text not null check(length(event_key) between 1 and 200),
 kind text not null check(kind in ('turn','usage','transcription_usage')),
 payload jsonb not null,
 source text not null default 'client_reported' check(source='client_reported'),
 created_at timestamptz not null default now(),
 unique(mock_id,kind,event_key)
);
create index voice_events_order on interview_admin.voice_session_events(mock_id,created_at,id);
do $$ declare name text; begin
 foreach name in array array['voice_credit_ledger','voice_sessions','voice_session_events'] loop
  execute format('alter table interview_admin.%I enable row level security',name);
  execute format('revoke all on interview_admin.%I from public,anon,authenticated',name);
  execute format('grant select,insert on interview_admin.%I to mockmeai_reporting',name);
  execute format('create policy voice_owner on interview_admin.%I to mockmeai_reporting using (user_id=nullif(current_setting(''mockmeai.user_id'',true),'''')::uuid or current_setting(''mockmeai.admin_read'',true)=''true'') with check (user_id=nullif(current_setting(''mockmeai.user_id'',true),'''')::uuid)',name);
 end loop;
end $$;
grant update on interview_admin.voice_sessions to mockmeai_reporting;
-- Ledger and event records cannot be rewritten by the runtime or browser roles.
revoke update,delete on interview_admin.voice_credit_ledger,interview_admin.voice_session_events from mockmeai_reporting;
commit;
