import { candidateIdentity } from "@/lib/candidate-auth";
import { voiceEnabled } from "@/lib/voice/config";
import { voiceBalance } from "@/lib/voice/credits";
import { VoiceEntry } from "./entry";
export async function VoiceEntrySlot() {
  if (!voiceEnabled()) return null;
  const userId = await candidateIdentity({ requireInvite: true });
  if (!userId) return null;
  return <VoiceEntry balance={await voiceBalance(userId)} />;
}
