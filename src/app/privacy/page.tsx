import { pageMetadata } from "@/lib/site-metadata";
import { BRAND } from "@/lib/brand";
import { LegalPage } from "@/components/legal-page";
import { voiceEnabled } from "@/lib/voice/config";
import { VOICE_PRIVACY_COPY } from "@/lib/voice/copy";
export const metadata = pageMetadata("Privacy policy", "/privacy");
export default function PrivacyPage() {
  const voice = voiceEnabled();
  return (
    <LegalPage
      title="Privacy policy"
      updated={voice ? "December 7, 2026" : undefined}
    >
      <p>
        {BRAND.name} provides AI system design interview practice. This policy
        describes the data used to run the beta.
      </p>
      <h2>Your account and browser history</h2>
      <p>
        Guest progress is stored with an anonymous account until you sign in.
      </p>
      <p>
        Play stores your drill answers and results, level progress, points,
        streaks, time zone, badges, readiness and review schedule with your
        account on the server. These records sync when you sign in. Signing out
        or clearing browser storage does not remove Play progress. Contact the
        beta operator to request deletion. Play course quizzes are checked on
        our server without sending answers to an AI provider. Mock interviews
        still use the AI provider described below.
      </p>
      <p>
        Google sign-in through Supabase provides your account ID, email and
        basic profile. Authentication cookies keep you signed in. Full saved
        interviews, whiteboard drawings, chat, feedback and unsent drafts are
        stored in this browser in an account-specific IndexedDB database.
        Signing out keeps that history unless you select “Also remove my
        practice history from this browser”. On the not-invited page, removal is
        selected by default. Removal clears only this account’s saved interviews
        and draft copies on this browser. History does not sync across devices.
      </p>
      <p>
        We store your invited Google email, beta approval status, and when and
        by which admin that status changed. Approvals control access to practice
        interviews and can be withdrawn without deleting your saved history.
      </p>
      <p>
        When access is restored, we send your email address and an access
        notification to Resend for email delivery. Our private database keeps
        the notification, delivery-attempt status and a debugging reference.
        These emails do not include interview answers or drawings.
      </p>
      <p>
        On your first successful sign-in, we send a welcome email and notify the
        app owner of your account email and signup time. Resend delivers these
        account emails. The owner also receives shared AI budget alerts. These
        emails never contain your practice answers or drawings.
      </p>
      <h2>Interview processing</h2>
      <p>
        The server uses Redis for the verified transcript, interview progress,
        timing, locks and cached feedback. Temporary interview state expires
        after two hours without activity. Rate-limit counters can remain for
        their daily limit window.
      </p>
      <p>
        To produce replies and feedback, we send the interview question, your
        messages, relevant transcript, diagram labels and connections, and an
        exported whiteboard image when available to OpenAI. Requests are sent
        from our server. OpenAI processes them under the API service terms and
        the project&apos;s data settings. See{" "}
        <a href="https://platform.openai.com/docs/guides/your-data">
          OpenAI&apos;s API data controls
        </a>
        .
      </p>
      {voice && (
        <>
          <h2>Voice interviews</h2>
          <p>{VOICE_PRIVACY_COPY}</p>
          <p>
            Your browser sends microphone audio directly to OpenAI over an
            encrypted WebRTC connection, and plays the AI interviewer&apos;s
            generated voice. OpenAI also transcribes your speech. Typed answers
            join the same conversation. Our server sets up and ends the call. It
            does not receive or record the audio stream. The free device check
            uses your microphone locally and contacts a public Google STUN
            server to check network connectivity. It sends no interview audio to
            OpenAI.
          </p>
          <p>
            Your browser saves your transcript, native drawing, drafts and
            feedback in its account-specific interview history. Our private
            database also keeps the voice transcript, final board evidence and
            feedback so we can finish the interview and retry grading. It keeps
            credit grants and debits, refunds, call identifiers, server
            timestamps and usage estimates with your account. Transcript turns,
            activity and usage supplied by the browser are marked as
            client-reported. Uncertain interrupted interviewer text is excluded
            from grading. These server records remain until the operator removes
            them and do not use the temporary text-session expiry. Deleting
            browser history does not delete these server records. Contact the
            beta operator to request deletion.
          </p>
          <p>
            We send the saved transcript and final whiteboard evidence to OpenAI
            for feedback. OpenAI&apos;s default API abuse-monitoring logs may
            retain content for up to 30 days, and longer when required by law or
            to protect its services or others. Retention also depends on the
            project&apos;s approved data controls. API content is not used to
            train OpenAI models by default. We do not promise zero retention by
            OpenAI. See{" "}
            <a href="https://developers.openai.com/api/docs/guides/your-data">
              OpenAI&apos;s API data controls
            </a>
            .
          </p>
        </>
      )}
      <h2>Operational reporting and first visits</h2>
      <p>
        We record sign-in sessions, verified interview milestones and whether
        you open a scorecard to understand where beta testers stop. These
        records do not contain interview answers.
      </p>
      <p>
        Feedback you send is saved with your account and only the {BRAND.name}{" "}
        admin can see it. We also record when the first-quiz feedback popup is
        displayed, skipped or closed, to understand how the prompt is used.
      </p>
      <p>
        We save which mock access cards you view and which beta trials you
        request, along with approval and trial use, so the admin can manage
        access and understand interest in future paid features.
      </p>
      <p>
        Our private admin database records account signup information, interview
        milestones, elapsed duration and outcome, selected feedback summaries,
        failure reference IDs, model token usage and estimated cost. It does not
        copy full answers, raw drawings or audio into reporting. These
        operational records remain until the operator removes them; they do not
        share Redis&apos;s two-hour expiry.
      </p>
      <p>
        A first-party preference cookie remembers when you finish or skip the
        home-page welcome intro. It does not create an account or store learning
        progress.
      </p>
      <p>
        A first-party random ID in localStorage lets us count a browser&apos;s
        first visit. We store a hash of that ID, its first-visit time,
        environment, an admin/test exclusion flag and an account reference when
        you are signed in. We also record each verified account&apos;s first
        visit once per environment, so multiple browsers do not inflate the
        account count. We separately record a guest or registered account&apos;s
        first known connection country, account type, visit times and test flag.
        Country estimates come from Vercel and can reflect a VPN or proxy. Known
        automated clients are excluded using browser automation signals and
        request user-agent checks; user-agent strings are not stored. Another
        browser or cleared storage can count again in the browser records. There
        is no session replay or third-party analytics integration.
      </p>
      <p>
        For a separate connection-count comparison, the server reads the IP
        address supplied by Vercel and stores a keyed hash, the raw address,
        estimated country, first and most recent visit times, environment and a
        test-activity flag. Raw addresses are restricted to server reporting and
        are cleared by a daily cleanup after 30 days without a recorded visit.
        They are not included in browser responses or intentionally logged.
        Country summaries, hashes and visit times remain until the operator
        removes them. No account ID is attached to the stored raw IP. This
        comparison does not prove how many people visited. We do not store
        browsing trails or device fingerprints for this comparison.
      </p>
      <p>
        Server logs contain limited diagnostic metadata such as request IDs,
        error categories and code locations. We do not intentionally log
        secrets, chat answers, cookies, transcripts or raw audio. Hosting and
        infrastructure providers process requests and maintain their own
        operational logs under their terms.
      </p>
      <h2>Delete your data</h2>
      <p>
        Use Delete in practice history to remove a saved attempt from this
        browser. Clearing {BRAND.name} site data in your browser removes local
        history, drafts, sign-in cookies and the visitor ID. This does not
        delete account records, server reporting or copies already processed by
        providers.
      </p>
      <p>
        To request deletion of your Supabase account and associated server
        reporting, contact the person who invited you to the beta and provide
        the Google email you use with {BRAND.name}. The operator will verify
        your account before handling the request. Provider retention is governed
        by the applicable provider settings and policies.
      </p>
      <h2>Questions and changes</h2>
      <p>
        Contact the person who invited you with privacy questions. We will
        update this page when these practices change.
      </p>
    </LegalPage>
  );
}
