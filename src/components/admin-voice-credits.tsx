"use client";
import { useState } from "react";
import type { adminVoiceCredits } from "@/lib/voice/credits";
type Summary = Awaited<ReturnType<typeof adminVoiceCredits>>;
export function AdminVoiceCredits({
  userId,
  initial,
}: {
  userId: string;
  initial: Summary;
}) {
  const [data, setData] = useState(initial),
    [delta, setDelta] = useState(1),
    [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [operation, setOperation] = useState(() => crypto.randomUUID());
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/users/${userId}/voice-credits`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delta, note, operationId: operation }),
      });
      if (!response.ok)
        throw Error("Credit change failed. Check the amount and retry.");
      setData(await response.json());
      setOperation(crypto.randomUUID());
      setNote("");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Credit change failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="paper-card space-y-3 p-4">
      <h3>Voice credits</h3>
      <p>Balance: {data.balance}</p>
      {data.flagged && (
        <p role="status">
          {data.earlyRefunds} early refunds in 30 days. Automatic client-error
          refunds pause after two; server-visible failures remain refundable.
        </p>
      )}
      {data.reviewCases.length > 0 && (
        <section aria-label="Voice refund review">
          <h4>Client errors for manual review</h4>
          <p>
            These credits were not refunded automatically. If you approve a
            refund, grant one credit and include the mock ID in the note.
          </p>
          <ul>
            {data.reviewCases.map((row) => (
              <li key={row.mock_id}>
                Mock {row.mock_id} · {row.environment} · {row.end_reason} ·{" "}
                {String(row.voice_ended_at)} · {row.total_voice_seconds} seconds
              </li>
            ))}
          </ul>
        </section>
      )}
      <form onSubmit={submit} className="flex flex-wrap gap-3">
        <label>
          Credit change{" "}
          <input
            type="number"
            min={-1000}
            max={1000}
            required
            value={delta}
            disabled={busy}
            onChange={(event) => {
              setDelta(Number(event.target.value));
              setOperation(crypto.randomUUID());
            }}
          />
        </label>
        <label>
          Note{" "}
          <input
            required
            maxLength={500}
            value={note}
            disabled={busy}
            onChange={(event) => {
              setNote(event.target.value);
              setOperation(crypto.randomUUID());
            }}
          />
        </label>
        <button className="practice-primary" disabled={busy}>
          Apply credit change
        </button>
      </form>
      <p>
        Use a positive amount to grant credits or a negative amount to revoke
        them.
      </p>
      {error && <p role="alert">{error}</p>}
      <details>
        <summary>Credit history</summary>
        <ul>
          {data.history.map((row) => (
            <li key={String(row.id)}>
              {String(row.created_at)}: {String(row.delta)} ·{" "}
              {String(row.reason)} · {String(row.note ?? "")} ·{" "}
              {String(row.actor_id ?? "Server")}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
