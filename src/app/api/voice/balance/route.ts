import { voiceApi, voiceUserId } from "@/lib/voice/api";
import { voiceBalance } from "@/lib/voice/credits";
export const GET = voiceApi("voiceEvent", "/api/voice/balance", async () =>
  Response.json({ balance: await voiceBalance(voiceUserId()) }),
);
