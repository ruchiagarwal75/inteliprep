# Enable and test voice mocks

Use this checklist after reviewing `voice-a`. Nothing in this implementation
changes dashboard settings or applies a remote migration. Keep the flag off
until the database and scheduled cleanup are ready. See the
[Phase A reference](voice-mock.md) for storage, timing and limitations.

## Prepare the database and provider

1. In the intended Supabase project, apply
   [`20261208045037_voice_credit_ledger.sql`](../supabase/migrations/20261208045037_voice_credit_ledger.sql)
   once with the operator connection or SQL Editor. The existing Auth, private
   admin and Play schemas must already be installed. This migration creates
   three private tables and their permissions. It does not change course progress
   or backfill credits. The existing `npm run db:admin` script does not apply it.
   Then apply [`20261208064021_voice_muted_grace.sql`](../supabase/migrations/20261208064021_voice_muted_grace.sql).
   It adds server mute and heartbeat timestamps. Then apply
   [`20261208064536_voice_refund_review.sql`](../supabase/migrations/20261208064536_voice_refund_review.sql)
   for manual-review flags. If the base migration is already installed, apply
   only missing follow-ups in filename order. No remote migration has been
   applied by the agent.
2. In OpenAI, create a separate voice project with its own budget and a server
   API key. Confirm access to `gpt-realtime-2.1`, transcription and the Realtime
   call setup and hangup endpoints. Review that project's data controls. The
   existing scorecard continues to use the existing text-model configuration.
3. Configure the following server variables in the intended environment yourself.
   Keep `OPENAI_VOICE_API_KEY` unset locally. No `NEXT_PUBLIC_` voice key is used.

| Variable | Safe default | Value needed to enable |
| --- | --- | --- |
| `VOICE_MOCK_ENABLED` | `false` | `true` after setup and review |
| `VOICE_REALTIME_MODEL` | `gpt-realtime-2.1` | The approved supported realtime model |
| `VOICE_REALTIME_VOICE` | `marin` | One fixed supported interviewer voice |
| `OPENAI_VOICE_API_KEY` | Unset | The separate voice project's server secret |
| `CRON_SECRET` | Unset | Existing shared cleanup secret, at least 32 characters |

The first four variables are new. `CRON_SECRET` already protects visitor-IP
cleanup and is reused for voice cleanup. Keep an existing valid value; no
rotation is required. An unset key or invalid cleanup secret blocks setup before
a credit is charged. Existing Supabase runtime, Auth, admin, Redis, resume-secret
and grader settings still apply. There are no new email variables.

## Prepare cleanup and access

1. In the Upstash QStash console, create two schedules with cron `* * * * *`
   and method POST. Use the Production origin plus `/api/cron/voice-sessions`
   for one destination, and the intended Preview URL plus that path for the other.
   Use the stable Preview alias if it tracks the deployment you want to test.
   Remove schedules for obsolete previews so they cannot keep processing the
   shared Preview environment. No minute job remains in `vercel.json`; its daily
   visitor-IP cleanup is unchanged. See [QStash schedules](https://upstash.com/docs/qstash/features/schedules).
2. On each schedule, set destination header `Authorization` to
   `Bearer <that environment's existing CRON_SECRET>`. Through the QStash REST
   API, use `Upstash-Forward-Authorization: Bearer <CRON_SECRET>` to forward it.
   The API request to QStash itself uses your QStash token, which is not the app's
   cleanup secret. The route verifies the forwarded bearer with a constant-time
   comparison. A QStash signature alone is not accepted. No new application
   environment variables are required. See [header forwarding](https://upstash.com/docs/qstash/howto/publishing).
3. For protected Preview, open Vercel project **Settings > Deployment Protection >
   Protection Bypass for Automation**. Use an existing valid automation bypass
   secret or create one yourself. Add destination header
   `x-vercel-protection-bypass: <bypass secret>` to the Preview schedule.
   Through the QStash REST API, use
   `Upstash-Forward-x-vercel-protection-bypass: <bypass secret>`.
   Keep bearer authorization too. The bypass passes Vercel protection; it does
   not authorize cleanup inside the app. Keep secrets in headers rather than
   destination URLs. No bypass cookie is needed for independent POST requests.
   See [Vercel's automation bypass](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation).
4. Confirm a successful delivery in each schedule's logs and monitor retries and
   failed hangups. Incomplete cleanup returns 503 so QStash can retry safely.
   A Vercel protection page means the bypass failed; an app 401 means the forwarded
   bearer is missing or wrong. Never enable voice without working minute cleanup.
   The first scheduled delivery can take up to a minute. These jobs can call the
   live hangup API for existing calls, so you perform dashboard verification.
   No schedules, secrets or dashboard settings were changed by the agent.
5. Release reviewed code through the process in [deployment.md](deployment.md).
   Production comes only from Git `main`. No merge, push or deployment has been
   performed by this implementation.
6. Sign in as the existing admin, open `/admin/users/<user-id>`, and grant a test
   credit with a note. The same panel shows balance, history and repeated early
   refund flags. Credits belong to the selected deployment environment.

To disable voice, turn the flag off. Keep the voice key and cleanup job available
until every active provider call has ended so scheduled hangups can still run.

## Run the manual call checklist

Run these checks yourself in desktop Chrome, Edge and Safari over HTTPS. These
steps make live OpenAI calls only when you deliberately start a real call.

1. With the flag off, confirm ordinary Mock, text interview, chat and privacy
   pages retain their current behavior. Voice entry is absent and voice APIs
   reject requests. With the flag on, check that a signed-in user with a credit
   sees **Start 30 min voice interview (1 credit)** without completing Topic 9.
2. Deny microphone access. Then test a network that blocks STUN. Each failure
   must explain what to fix, keep Start disabled and leave the balance unchanged.
   With a working setup, check the meter and test sound before starting.
3. Start one call. Confirm one debit, a running 30-minute timer and no OpenAI key
   in the setup response. In two tabs with one credit, only one start can succeed.
4. Use headphones and speak naturally through pauses. Talk over the interviewer.
   Playback must stop, and unheard interrupted words must not enter graded
   evidence. Type an answer and confirm it joins the same conversation.
5. Select **Mute mic** during an interviewer reply. Confirm the microphone
   turns off and the reply finishes. Type while muted and confirm you hear a
   reply before selecting **Unmute mic**. Draw with Excalidraw and use Space to pan.
   Confirm the five-minute mute countdown and regular heartbeats. Stay muted beyond two minutes and
   confirm the call stays open; at five minutes it must idle-close. Heartbeats
   must not restart that five-minute countdown. The interview timer keeps running.
6. End while the last answer is being transcribed. Confirm finished turns and
   the final drawing survive the scorecard and a page reload. End before
   15 minutes to see an unscored result. After 15 minutes and meaningful answers
   in two stages, confirm the ordinary weighted scorecard is eligible.
7. Interrupt the connection inside three minutes. Confirm one refund and an
   unscored end for each of the first two early refunds in 30 days. Then confirm
   browser-reported errors stop automatic refunds and appear under **Client
   errors for manual review** in the admin credit panel. Server-visible setup,
   timeout and server failures must still refund. The allowance counts the same
   user across environments. If you approve a held case, grant one credit with
   the mock ID in the note. The case remains in the audit list. After three
   minutes, confirm a drop continues in text with the
   same transcript, drawing, draft and original 30-minute deadline. Confirm no
   extra credit is charged and no game progress or free boss attempt changes.
8. Check two minutes without audio, the 30-minute work cutoff and server hangup
   by the 35-minute cap under a healthy minute schedule. Confirm that closing the
   tab before connection still leads to a refund on cleanup. Inspect retry status
   if the provider hangup fails. After two early refunds in 30 days, the admin
   panel must show the automatic client-error refund restriction.
9. Check the privacy disclosure before and during the call. On mobile, iPad,
   Firefox and other unsupported browsers, confirm **Voice needs desktop Chrome,
   Edge or Safari.** No voice start is offered.

In Safari, check that the same speaker used for the test sound plays the first
interviewer response after connection. In each browser, also test the operating
system's microphone permission, output-device selection and tab backgrounding.

## Repeat automated verification without provider calls

Keep the voice key unset and run:

```sh
OPENAI_KEY= OPENAI_VOICE_API_KEY= OPENAI_API_KEY= OPENAI_TEST_KEY= npm run check
OPENAI_KEY= OPENAI_VOICE_API_KEY= OPENAI_API_KEY= OPENAI_TEST_KEY= npm run build
SHARDLING_VOICE_E2E=1 OPENAI_KEY= OPENAI_VOICE_API_KEY= OPENAI_API_KEY= OPENAI_TEST_KEY= npx playwright test tests/e2e/voice.spec.ts
```

Database tests use isolated local Postgres. Browser tests use fake microphone,
WebRTC and provider responses. They never mint a real key, start a real call or
send a real email. Real browser/provider compatibility remains a manual check.
