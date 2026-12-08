# Voice review fixes

The five review items are implemented on `voice-a`. Each item has one commit,
with `npm run check` and `npm run build` run after it. Automated verification
uses mocked provider traffic and isolated local databases. The voice key stays
unset locally. No environment settings, dashboards, remote migrations, merges,
pushes or deployments were changed.

| Item | Result | Regression coverage |
| --- | --- | --- |
| Scheduler | Removed the Vercel minute job. QStash POST and authenticated GET require the forwarded existing bearer secret. | Preview and Production delivery, unauthorized signature/bypass-only requests, retryable cleanup and preserved daily cron |
| Turn cap | Up to 200 saved voice turns within 96,000 bytes. Confirmed segments merge through immutable revisions. The UI warns at 180 and ends for grading at the cap. | Warning, cap hangup, immutable merges, delayed multi-part transcription, Unicode byte ceiling, 200-turn local saves and larger text fallback |
| Mute | Five-minute countdown and heartbeats, with a fixed server mute deadline. Normal idle rules resume on unmute. | Browser countdown and heartbeats, no close at two muted minutes, close at five, stale heartbeats and ordinary idle restoration |
| Refunds | After two early refunds in 30 days, browser-reported failures are held for manual review. Server-visible failures still refund. | Both error sources, user-wide counting across environments, expiry, repeat requests and competing refund transactions |
| Mode | Explicit voice/text mode through trusted session state, grading, scorecards and result screens. | Signed checkpoints, old text-card defaults, scored/unscored results and misleading numeric thresholds |

## Operator steps

The full [setup guide](voice-mock-setup.md) lists the two QStash schedules,
forwarded bearer authorization, Preview protection-bypass header and verification.
This bearer option requires no new application environment variables. The QStash
API token belongs to schedule administration, not the application's destination
Authorization header.

Apply the new mute and refund-review migrations after the base voice migration,
if they are not already installed. Neither has been applied remotely:

- `supabase/migrations/20261208064021_voice_muted_grace.sql`
- `supabase/migrations/20261208064536_voice_refund_review.sql`

Held refund cases appear in the admin credit panel with mock ID, environment,
reason, time and duration. If approved, use the existing grant form with the mock
ID in the note. These records remain in the audit list after a manual grant.

## Decisions and limits

No requested fix was rejected. Consecutive segments merge only after their order
and playback are confirmed, and only within the existing per-message size cap.
Interrupted and out-of-order speech stays separate when merging could lose or
misattribute evidence. An answer that cannot fit the byte ceiling stays in local
recovery while the accepted transcript is graded.

QStash uses the explicitly permitted bearer option rather than signature
verification. Scheduler and provider outages can still delay hangup. There is
still no durable observer, so transcript, usage and activity are client-reported.
The five-minute mute allowance does not extend the interview or hard voice cap.
Phase B and Phase C remain deferred.

## Files changed

This list is generated from `git diff 9011dab --cached --name-only` before the
final review commit, plus this report. It excludes unrelated workspace changes.

- `docs/voice-mock-review.md`
- `docs/voice-mock-setup.md`
- `docs/voice-mock.md`
- `src/app/api/chat/route.ts`
- `src/app/api/cron/voice-sessions/route.ts`
- `src/app/api/interview/end/route.ts`
- `src/app/api/voice/session/[id]/[action]/route.ts`
- `src/components/admin-voice-credits.tsx`
- `src/components/interview-scorecard.tsx`
- `src/components/scorecard-review.test.ts`
- `src/components/short-interview-result.tsx`
- `src/components/voice/launcher.tsx`
- `src/components/voice/preflight.tsx`
- `src/components/voice/workspace.tsx`
- `src/lib/chat-turn.ts`
- `src/lib/end-interview.ts`
- `src/lib/interview-end.ts`
- `src/lib/interview-grading.test.ts`
- `src/lib/interview-grading.ts`
- `src/lib/interview-mode.test.ts`
- `src/lib/interview-mode.ts`
- `src/lib/interview-resume.ts`
- `src/lib/interview-session-record.ts`
- `src/lib/interview-session-store.ts`
- `src/lib/interview-sessions.ts`
- `src/lib/interview-transcript.ts`
- `src/lib/normalize-question-keys.test.ts`
- `src/lib/play/mock-outcome.test.ts`
- `src/lib/saved-interview.test.ts`
- `src/lib/saved-interview.ts`
- `src/lib/scorecard-calibration.ts`
- `src/lib/scorecard.ts`
- `src/lib/session-token.test.ts`
- `src/lib/session-token.ts`
- `src/lib/shared-session-record.test.ts`
- `src/lib/transcript-limits.ts`
- `src/lib/voice/call.ts`
- `src/lib/voice/cleanup.ts`
- `src/lib/voice/credits.ts`
- `src/lib/voice/grading.ts`
- `src/lib/voice/idle.test.ts`
- `src/lib/voice/idle.ts`
- `src/lib/voice/interview-input.ts`
- `src/lib/voice/limits.test.ts`
- `src/lib/voice/limits.ts`
- `src/lib/voice/protocol.ts`
- `src/lib/voice/store.ts`
- `src/lib/voice/text-fallback.ts`
- `src/lib/voice/transcript.test.ts`
- `src/lib/voice/transcript.ts`
- `supabase/migrations/20261208064021_voice_muted_grace.sql`
- `supabase/migrations/20261208064536_voice_refund_review.sql`
- `tests/admin-database.test.ts`
- `tests/boss-completion.test.ts`
- `tests/e2e/reporting-fixture.mjs`
- `tests/e2e/voice.spec.ts`
- `tests/fixtures/voice-migrations.ts`
- `tests/play-mock.test.ts`
- `tests/voice-credits.test.ts`
- `tests/voice-grading.test.ts`
- `tests/voice-scheduler.test.ts`
- `tests/voice-sessions.test.ts`
- `vercel.json`
