import { readFile, readdir } from "node:fs/promises";
import type { startPlayPostgres } from "./play-postgres";
export async function applyVoiceMigrations(
  operator: Awaited<ReturnType<typeof startPlayPostgres>>["operator"],
) {
  for (const name of (await readdir("supabase/migrations"))
    .filter((name) => name.includes("_voice_") && name.endsWith(".sql"))
    .sort())
    await operator.unsafe(
      await readFile(`supabase/migrations/${name}`, "utf8"),
    );
}
