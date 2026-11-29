"use client";
import { useState, type FormEvent } from "react";
export function OwnerSupportNote({
  conversationId,
}: {
  conversationId: string;
}) {
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setStatus("");
    try {
      const response = await fetch(
        `/api/client/conversations/${conversationId}/support-notes`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body }),
        },
      );
      if (!response.ok) throw Error("Could not save this note.");
      setBody("");
      setStatus("Note shared with Pronto support.");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not save this note.");
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="ui-panel p-5">
      <h2 className="font-semibold">Private note to Pronto support</h2>
      <p className="mt-1 text-xs text-muted">
        Visible to Pronto support. Never sent to the customer.
      </p>
      <form onSubmit={submit} className="mt-3 space-y-3">
        <label className="sr-only" htmlFor="support-note">
          Support note
        </label>
        <textarea
          id="support-note"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          required
          maxLength={2000}
          className="w-full rounded-lg border border-line bg-input p-3 text-sm"
          placeholder="Tell us what needs checking…"
        />
        <button disabled={pending} className="ui-button px-4 py-2 text-sm">
          {pending ? "Saving…" : "Share note"}
        </button>
        {status && (
          <p role="status" className="text-sm">
            {status}
          </p>
        )}
      </form>
    </section>
  );
}
