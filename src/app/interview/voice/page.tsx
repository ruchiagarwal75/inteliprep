import { notFound, redirect } from "next/navigation";
import { requireCandidateIdentity } from "@/lib/candidate-auth";
import { voiceEnabled } from "@/lib/voice/config";
import { voiceBalance } from "@/lib/voice/credits";
import { CandidateAccountProvider } from "@/components/candidate-account-provider";
import { VoiceLauncher } from "@/components/voice/launcher";
import { getProblem } from "@/lib/problems";
export const dynamic = "force-dynamic";
export default async function VoicePage() {
  if (!voiceEnabled()) notFound();
  const userId = await requireCandidateIdentity();
  if (!userId) redirect("/sign-in");
  return (
    <CandidateAccountProvider userId={userId}>
      <VoiceLauncher
        balance={await voiceBalance(userId)}
        opening={
          getProblem("enterprise-rag-assistant")?.levels.mid.openingMessage ??
          "What would you clarify before starting your design?"
        }
      />
    </CandidateAccountProvider>
  );
}
