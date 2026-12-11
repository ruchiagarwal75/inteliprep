begin;

alter table interview_admin.voice_sessions
  add column review_count integer not null default 0
    check (review_count between 0 and 60);

commit;
