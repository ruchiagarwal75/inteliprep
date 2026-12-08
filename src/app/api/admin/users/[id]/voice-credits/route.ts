import { adminRead, adminWrite } from "@/lib/admin-api";
import { readJsonBody } from "@/lib/api-request";
import { adminVoiceCredits, changeVoiceCredits } from "@/lib/voice/credits";
export const runtime = "nodejs";
const id = (request: Request) =>
  new URL(request.url).pathname.split("/").at(-2) ?? "";
export const GET = adminRead((request) => adminVoiceCredits(id(request)));
export const POST = adminWrite(async (request) =>
  changeVoiceCredits(id(request), await readJsonBody(request, 2048)),
);
