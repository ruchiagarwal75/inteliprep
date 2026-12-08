begin;
alter table interview_admin.voice_sessions
 add column refund_review_required boolean not null default false;
create index voice_refund_review_queue on interview_admin.voice_sessions(user_id,voice_ended_at desc)
 where refund_review_required;
commit;
