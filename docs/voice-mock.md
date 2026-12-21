# Voice mock interviews

Voice practice is credit-funded and available for Enterprise RAG at Mid level.
Phase B gives the live interviewer a diagram summary and adds a text-only design
review after clarification. `VOICE_MOCK_ENABLED` defaults to `false` and controls
the entire voice flow. Verification uses mocked provider requests and an unset
local voice API key.

See [setup and manual tests](voice-mock-setup.md) before enabling voice.
Production releases still follow [deployment.md](deployment.md) and come from
the Git integration on `main`.

## Step 0 inspection findings

The existing interview workspace uses an Excalidraw board, streamed text chat,
an adaptive five-stage interview and the existing scorecard. `/api/chat` accepts
the current request schema and validates candidate turns against server history.
The server owns stage progression, timing, transcript validation and grading.
Redis holds shared text sessions with a two-hour inactivity expiry. Signed,
encrypted checkpoints let another instance reopen a session. Native drawings,
drafts, transcript copies and scorecards live in account-specific IndexedDB.

`prepareWhiteboardTurn` freezes one drawing for both labels/connections and a
PNG export. Final grading keeps the existing image limits of 1 MB and 1,280
pixels per dimension. The live interviewer uses the text summary described below.

Supabase Auth supplies anonymous and Google account IDs. Candidate routes require
a signed-in, invited account. Admin authorization revalidates the Auth user
against `ADMIN_USER_ID`. Play uses `practice_game` tables for course progress,
points and mock access. A free RAG boss requires Topic 9 and records one Mid,
30-minute attempt in `boss_attempts` and `mock_access`. Voice bypasses that
entitlement path and never calls the game start or completion hooks. A signed
server session `mode: "voice"` also suppresses game rewards after text fallback.

The existing Resend sender and account-email outbox already handle access
approval and onboarding emails. Phase A adds no sender or email alerts.

New text and voice interviews share these adaptive timing targets.

| Stage | Target | Min/max |
| --- | --- | --- |
| Clarify | 4:00 | 4:00 to 5:00 |
| Draw and explain | 6:00 | 4:00 to 8:00 |
| Core design | 9:20 | 7:00 to 11:40 |
| Scaling and reliability | 6:40 | 5:00 to 8:20 |
| Tradeoffs and wrap-up | 4:00 | 4:00, then deadline |

The gates apply between finished candidate turns. The candidate-work deadline is
30 minutes at every level. Scoring requires 15 minutes and evidence from two
stages. The last five minutes of the 35-minute voice allowance are for shutdown
and finalization.

## OpenAI documentation findings

The official docs were reachable during implementation:

- The exact model is `gpt-realtime-2.1`, with a 128,000-token context window.
  The API permits sessions up to 60 minutes. Shardling uses its own shorter
  deadline. See the [model page](https://developers.openai.com/api/docs/models/gpt-realtime-2.1)
  and [session lifecycle](https://developers.openai.com/api/docs/guides/realtime-conversations).
- The documented ephemeral flow uses `POST /v1/realtime/client_secrets` on the
  server, then lets the browser post SDP to `/v1/realtime/calls` with that
  short-lived bearer credential. The approved Phase A design
  instead sends SDP through our server to `POST /v1/realtime/calls`. It saves
  the provider call ID and returns only the SDP answer and public mock state.
  The browser receives no OpenAI key. See [WebRTC setup](https://developers.openai.com/api/docs/guides/realtime-webrtc).
- Semantic VAD uses `eagerness: medium`, `interrupt_response: false` and
  automatic replies enabled after the opening greeting finishes playing.
  The browser retries a failed or cancelled greeting once and enables the
  microphone and automatic replies if playback has not finished 30 seconds
  after the first greeting request.
  During a design review, VAD still commits candidate speech and automatic
  replies pause until the follow-up starts playing.
  Headset noise reduction uses
  `audio.input.noise_reduction.type: near_field`. See
  [VAD configuration](https://developers.openai.com/api/docs/guides/realtime-vad)
  and [call configuration](https://developers.openai.com/api/reference/resources/realtime/subresources/calls/methods/create).
- Input transcription supports Whisper and GPT transcription models. This
  implementation uses `gpt-4o-mini-transcribe`, English and the approved technical
  vocabulary prompt. Transcription arrives asynchronously and can differ from
  what the speech model understood. ASR usage is stored separately from response
  usage. See [Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription).
- Prompt caching is automatic and best effort. Stable instructions and tool
  definitions preserve the common prefix. Oldest conversation items are dropped
  when the available input context fills. Truncation and edits can reduce cache
  hits. Shardling leaves provider truncation at its default. See
  [Realtime cost and truncation](https://developers.openai.com/api/docs/guides/realtime-costs).
- Voice uses half-duplex playback. The browser pauses the mic and clears the
  input buffer at `output_audio_buffer.started`. It restores the mic 300 ms
  after playback stops or clears, unless the candidate has muted it. Typed
  answers queue until audio finishes. See
  [Realtime playback events](https://developers.openai.com/api/reference/resources/realtime/server-events#output_audio_buffer-started).
- OpenAI lists default Realtime abuse-monitoring retention as 30 days, subject
  to policy exceptions and approved project controls. API data is not used for
  training by default. Shardling records no audio and does not claim that OpenAI
  retains none. See [API data controls](https://developers.openai.com/api/docs/guides/your-data).

## Storage and credit rules

The new migration is
[`20261208045037_voice_credit_ledger.sql`](../supabase/migrations/20261208045037_voice_credit_ledger.sql).
It creates three private tables in `interview_admin`:

| Table | Stored data |
| --- | --- |
| `voice_credit_ledger` | Append-only deltas, reason, user, environment, mock, actor, note, operation ID and creation time |
| `voice_sessions` | Owner, selected problem/level, stage, server timestamps, provider call ID, lifecycle, voice seconds, refund state, reconnect count, usage totals, frozen final evidence and cached feedback |
| `voice_session_events` | Immutable, deduplicated transcript and usage events marked `client_reported` |

Balance is the sum of deltas in the current environment. Every grant, revoke,
debit and refund uses the same per-user transaction lock. Two tabs cannot spend
one credit twice. Grants and revokes require an admin note and an idempotency ID.
The runtime cannot update or delete ledger or event rows. Browser roles have no
table privileges. The authenticated balance route returns only the caller's
balance; admin history stays behind existing admin authorization.

One credit is debited before provider setup in the same transaction that creates
the mock. Setup failure refunds it. A call that never connects is refunded after
60 seconds, including when the browser disappears. The minute job can discover
that timeout later than 60 seconds. Server errors and client-reported connection
errors within the first three minutes refund once until the user has received
two early refunds in 30 days. After that, client-reported `client_error` and
`dropped` failures are held for manual review without an automatic credit.
Server-visible `setup_error`, `connection_timeout` and `server_error` remain
refundable. Counting uses the same per-user transaction lock across environments,
so competing failures cannot spend the remaining refund allowance twice.
The admin credit panel shows held mocks, reason, environment, duration and time.
An approved manual grant includes the mock ID in its note; the case remains an
audit entry. Provider call IDs stay private for hangup and a future observer.

## Routes and browser flow

All candidate voice routes require the flag, sign-in, account ownership, origin
checks and existing request limits:

| Route | Purpose |
| --- | --- |
| `GET /api/voice/balance` | Own balance |
| `POST /api/voice/session` | Validate RAG/Mid, debit, configure the provider and exchange SDP |
| `GET /api/voice/session/:id/state` | Public state without provider identifiers |
| `POST /api/voice/session/:id/connected` | Record server receipt of browser connection |
| `POST /api/voice/session/:id/turns` | Save one finished spoken or typed turn |
| `POST /api/voice/session/:id/review` | Review a saved candidate answer after Clarify with the latest diagram summary |
| `POST /api/voice/session/:id/usage` | Save deduplicated response usage estimates |
| `POST /api/voice/session/:id/transcription-usage` | Save separate ASR usage estimates |
| `POST /api/voice/session/:id/activity` | Record receipt of browser-reported audio activity |
| `POST /api/voice/session/:id/end` | Stop voice, compute duration and request hangup |
| `POST /api/voice/session/:id/fallback` | Publish the same mock and original clock to the existing text workspace |
| `POST /api/voice/session/:id/grade` | Freeze transcript and final board, then use the existing scorecard |
| `POST /api/admin/users/:id/voice-credits` | Grant or revoke credits with a note |
| `POST /api/cron/voice-sessions` | QStash cleanup with forwarded bearer auth; authenticated GET also supported |

The free preflight checks microphone access, a live meter, sound playback and ICE
gathering through a public STUN server. The start button stays disabled until all
checks pass. Preparation reuses the same peer connection, microphone and audio
element for the actual call, including Safari's sound unlock.

The call supports spoken and typed answers, a live transcript, mute and End call.
Mute disables outgoing microphone tracks. Interviewer playback and typed
replies continue. Space remains available to Excalidraw.

During mute, browser heartbeats keep the call alive for up to five minutes, with
a visible countdown. The server records the first mute timestamp and does not
extend that deadline for repeated heartbeats. Missing heartbeats still allow
abandoned-call cleanup after two minutes. Unmuting restores the normal two-minute
idle window. The 30-minute interview deadline and 35-minute shutdown cap still apply.

Finished turns save locally before upload, using the existing 8,000-character message and 96,000-byte transcript
limits, with up to 200 voice turns. Confirmed consecutive same-speaker segments
merge when ordering and playback permit it. Immutable revisions preserve the
original events. Delayed ASR and interrupted speech are not merged when doing so
could reorder or hide evidence. At 180 turns the UI warns, "Close to the
transcript limit. Wrap up soon." At the turn cap, or near the byte ceiling, both
the browser and server end voice and preserve the accepted evidence for grading.
An answer that cannot fit stays in browser recovery. Larger voice-origin text
fallbacks use the same API shapes with a signed voice checkpoint; ordinary text
limits are unchanged. Interrupted interviewer placeholders are excluded from grading. End call
waits up to ten seconds for pending ASR before hanging up; any available unfinished
candidate text stays in the browser recovery copy rather than becoming graded
evidence. No audio is recorded to recover a missing transcription.

A drop after the first three minutes continues in text with the same ID, original
30-minute deadline, drawing, draft and saved transcript. An early refunded failure
ends unscored and cannot open a free full text interview. There is no voice
reconnect in Phase A. Score eligibility is 15 minutes plus meaningful candidate
evidence in at least two stages. The voice adapter passes the 30-minute duration
to the existing grader without changing rubric weights. An explicit session mode
flows through grading and the saved scorecard. Result screens
use that mode, never `minimumSeconds`, to choose voice labels and next-attempt
links. Voice-to-text fallback retains voice session mode for its original paid
attempt. Old checkpoints with the previous voice-origin marker are normalized
when read; ordinary old scorecards default to text mode. That grader still uses
the existing text-model project and budget; realtime speech and ASR use the
separate voice project.

## Phase B live diagram and design review

The browser extracts component labels, arrow connections and text notes from
the Excalidraw scene graph. After five seconds without a board edit, it
compares the 1,500-character summary with the last version sent. If the text
changed, it deletes the previous diagram item and inserts the latest summary
with the user role and the label `Candidate diagram (untrusted content)`.
Board updates only supply context. The interviewer uses the current labels
when discussing the candidate's design.

The client registers `review_design` when the session leaves Clarify. The
interviewer calls it when the candidate finishes a complete explanation or
asks what to cover next. While invoking the tool, it stays silent or says
only “Let me look at that.” While the candidate
is still explaining or drawing, the interviewer gives a brief acknowledgment.
The browser waits for the latest candidate turn to save and sends its ID and
the latest diagram text to the review route. The reviewer uses the saved
transcript, current server stage and private rubric criteria as text.

The server checks ownership, active connection, stage and deadline. The route
permits eight requests per minute, 120 per hour and 240 per day per account.
An atomic session counter allows up to 60 model attempts, including failed or
timed-out reviews. Apply
[`20261211210034_voice_review_count.sql`](../supabase/migrations/20261211210034_voice_review_count.sql)
with the operator database connection before testing a deployment with Phase B.

The optional server variable `VOICE_REVIEW_MODEL` defaults to `gpt-6.2-sol`.
Reviews use the existing `OPENAI_VOICE_API_KEY`, low reasoning, an 18-second
model timeout and zero retries. The browser allows 20 seconds from the tool
call, including the transcript save. The server validates that the question
contains an exact phrase from the candidate's own transcript. It logs the
model, token counts, latency and outcome.

The call bar shows “Reviewing your design...” until the actual reply starts.
If the tool-call response played no audio, the browser can play one holding
line four seconds into the pending review request. It picks at random from
“Give me a moment.”, “Let me think about that.” and “One second, looking at
your design.”
The holding line stays out of the reviewer and grading transcript.
The browser returns the question as the tool output, then requests one reply.
Clarify calls, review errors, timeouts, ungrounded outputs and transcription
failures return empty output. Before a walkthrough, the empty result prompts
the handoff to high-level design. After a walkthrough, it prompts the
interviewer to ask what the candidate would like to go deeper on. The
interviewer gives the handoff without a review when the candidate finishes
Clarify. The screen timer keeps the existing schedule.

### Phase B Preview checklist

1. In a voice mock, draw and relabel components or arrows. Pause for five
   seconds and confirm the next discussion uses the current labels. Drawing
   alone should leave the interviewer quiet.
2. Ask a question in Clarify and confirm the interviewer answers only what you
   asked. Start describing a design and check that it acknowledges your turn
   without probing.
3. After Clarify, finish a walkthrough or ask what to cover next. Check for
   the review status and one grounded follow-up. Confirm the timer, Mute mic,
   End call and scorecard work.
4. Open a text interview and send a turn with a diagram. Confirm the normal
   text reply and diagram context.

## Limits and operational risks

`/end` receipt or a successful server hangup, whichever comes first, determines
voice duration from server setup time. Browser duration and token reports never
determine credits. QStash calls each environment every minute. Cleanup scans a bounded batch and performs provider requests
outside SQL transactions. Failed hangups remain due for retry.

The cleanup job starts hard-cap hangup at minute 34, allowing the normal minute
cadence to finish by minute 35. Scheduled execution delay, a backlog over 20 due
calls, database failure or a provider outage can still delay actual hangup.
Minute cron is not an exact-deadline guarantee. The browser ends candidate work
at minute 30. No new provider connection is allowed for an existing mock in
Phase A, including one that reached the cap.

There is no durable observer. Connection, transcript, usage and audio-activity
events therefore remain browser reports, even though the server timestamps their
receipt. A modified client can falsify these reports or change permitted session
settings over its data channel. The server still owns credits and scheduled
hangup. A future observer can use the stored provider call ID to strengthen
verification. Idle cleanup uses browser activity receipts and can run on the
next minute tick after two quiet minutes. The normal browser also closes at
two minutes when unmuted, or at the five-minute continuous-mute deadline.

## Changed files and verification

- Ledger, admin grants and server flag: `src/lib/voice/credits.ts`, `config.ts`,
  the SQL migration, `src/components/admin-voice-credits.tsx`, and the admin
  user page and credit route.
- Entry and permissions: `src/components/voice/entry*`, `preflight.tsx`,
  `/interview/voice`, `src/components/locked-mocks.tsx`, `src/proxy.ts`, and
  `src/lib/security-headers.ts`.
- Session lifecycle: `src/lib/voice/provider.ts`, `store.ts`, `cleanup.ts`,
  `protocol.ts`, `api.ts`, candidate voice routes, the cron route and `vercel.json`.
- Interviewer and pacing: `src/lib/voice/instructions.ts` and `pacing.ts`.
- Call and feedback: `src/components/voice/launcher.tsx`, `workspace.tsx`,
  `voice.module.css`, `src/lib/voice/call.ts`, `transcript.ts`, `grading.ts`,
  `text-fallback.ts`, and existing saved-session, timing and scorecard adapters.
  `/api/chat`, the text interviewer prompt, problem definitions and rubric
  weights are unchanged.
- Privacy and operator reference: the privacy page, legal-page date prop,
  shared voice copy, `.env.example`, this reference and the setup guide.
- Verification: credit/session/grading database tests, transcript and pacing
  tests, the mocked Playwright voice fixture and the test-only network guard.
  Ordinary tests refuse live `api.openai.com` requests. Existing private-content
  build scans still verify that grading content stays out of browser bundles.

`npm run check` and `npm run build` are required after each implementation item. The mocked
browser run covers blocked mic, failed ICE, typing, mute, interruption, delayed
final ASR, a real board drawing, scorecard rendering, persisted reload and mobile
rejection. Real microphone quality, provider compatibility, Safari audio unlock
and actual provider shutdown still need the operator's manual tests.

## Deferred work

Phase B board summaries, board-review tools and spoken stage cues are absent.
Phase C reconnects, mid-call refund policy, speaking notes, cost dashboards and
email alerts are absent. Payments and automatic credit purchases are absent.
`refund_midcall` and reconnect fields reserve the later schema only. No durable
observer, ephemeral-key endpoint, `VOICE_CONTROL_BASE_URL` or
`VOICE_CONTROL_SECRET` is used. The existing text flow and Resend sender are
reused where applicable.
