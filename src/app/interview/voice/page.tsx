import { notFound, redirect } from "next/navigation";
import { requireCandidateIdentity } from "@/lib/candidate-auth";
import { voiceEnabled } from "@/lib/voice/config";
import { voiceBalance } from "@/lib/voice/credits";
import { CandidateAccountProvider } from "@/components/candidate-account-provider";
import { VoicePreflight } from "@/components/voice/preflight";
export const dynamic = "force-dynamic";
export default async function VoicePage() {
  if (!voiceEnabled()) notFound();
  const userId = await requireCandidateIdentity();
  if (!userId) redirect("/sign-in");
  return (
    <CandidateAccountProvider userId={userId}>
      <main className="practice-page">
        <VoicePreflight balance={await voiceBalance(userId)} />
      </main>
    </CandidateAccountProvider>
  );
}
