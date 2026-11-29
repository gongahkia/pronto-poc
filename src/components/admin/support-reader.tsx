"use client";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
export function SupportReader({
  clientId,
  conversationId,
}: {
  clientId: string;
  conversationId: string;
}) {
  const router = useRouter();
  const requestVersion = useRef(0);
  const [open, setOpen] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const [result, setResult] = useState<{
    messages: {
      id: string;
      sender_role: string;
      body: string;
      created_at: string;
    }[];
    truncated: boolean;
  } | null>(null);
  async function read(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason"));
    const version = ++requestVersion.current;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/operator/console", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "support",
          clientId,
          conversationId,
          reason,
        }),
      });
      if (!response.ok)
        throw new Error(
          "Transcript unavailable. Check access and business scope.",
        );
      const payload = await response.json();
      if (version === requestVersion.current) {
        setResult(payload);
        router.refresh();
      }
    } catch (error) {
      if (version === requestVersion.current)
        setError(error instanceof Error ? error.message : "Request failed.");
    } finally {
      if (version === requestVersion.current) setPending(false);
    }
  }
  if (!open)
    return (
      <button
        className="text-sm text-accent underline"
        onClick={() => setOpen(true)}
      >
        Open audited support view
      </button>
    );
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-line p-3">
      <button
        className="text-sm underline"
        onClick={() => {
          requestVersion.current++;
          setPending(false);
          setOpen(false);
          setResult(null);
          setError("");
        }}
      >
        Close support view
      </button>
      {!result && (
        <form onSubmit={read} className="space-y-2">
          <label className="block text-sm">
            Support reason (recorded in the audit log)
            <textarea
              name="reason"
              required
              minLength={10}
              maxLength={500}
              className="mt-1 block w-full rounded-lg border border-line p-2"
            />
          </label>
          <button disabled={pending} className="ui-button px-3 py-2 text-sm">
            {pending ? "Opening…" : "Record reason and view messages"}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <div className="max-h-96 space-y-3 overflow-y-auto">
          {result.truncated && (
            <p className="text-sm text-warning">
              Showing the latest 100 messages.
            </p>
          )}
          {result.messages.length === 0 && <p>No messages.</p>}
          {result.messages.map((message) => (
            <article key={message.id} className="rounded-lg bg-surface p-3">
              <p className="text-xs text-muted">
                {message.sender_role} ·{" "}
                {new Date(message.created_at).toLocaleString("en-SG", {
                  timeZone: "Asia/Singapore",
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </p>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm">
                {message.body}
              </p>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
