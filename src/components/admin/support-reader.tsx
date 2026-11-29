"use client";
import { useRef, useState, useEffect, useId, type FormEvent } from "react";
import { X, MessageSquare, StickyNote, LockKeyhole } from "lucide-react";
import { dateLabel } from "./primitives";
import { useRouter } from "next/navigation";
export function SupportReader({
  clientId,
  conversationId,
}: {
  clientId: string;
  conversationId: string;
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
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
    notes?: {
      id: string;
      body: string;
      author_name: string | null;
      created_at: string;
    }[];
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
  function close() {
    requestVersion.current++;
    setPending(false);
    setOpen(false);
    setResult(null);
    setError("");
  }
  useEffect(() => {
    if (open) {
      if (dialog.current?.showModal) dialog.current.showModal();
      else dialog.current?.setAttribute("open", "");
    }
  }, [open]);
  return (
    <>
      <button
        className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm text-accent hover:bg-surface"
        onClick={() => setOpen(true)}
      >
        <MessageSquare size={15} aria-hidden="true" />
        Open audited support view
      </button>
      {open && (
        <dialog
          ref={dialog}
          aria-labelledby={heading}
          onClose={close}
          onCancel={close}
          className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%_-_2rem)] max-w-6xl overflow-y-auto rounded-2xl border border-line bg-panel p-0 text-foreground shadow-xl backdrop:bg-black/40"
        >
          <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line bg-panel p-5">
            <div>
              <h2 id={heading} className="font-semibold">
                Conversation support
              </h2>
              <p className="mt-1 text-xs text-muted">
                Private business support · {conversationId.slice(0, 8)}
              </p>
            </div>
            <button
              aria-label="Close support view"
              onClick={() => {
                dialog.current?.close?.();
                close();
              }}
              className="rounded-full p-2 hover:bg-surface"
            >
              <X size={20} aria-hidden="true" />
              <span className="sr-only">Close support view</span>
            </button>
          </header>
          {!result && (
            <form onSubmit={read} className="mx-auto max-w-lg space-y-4 p-6">
              <LockKeyhole
                className="text-accent"
                size={24}
                aria-hidden="true"
              />
              <label className="block text-sm font-medium">
                Support reason (recorded in the audit log)
                <textarea
                  name="reason"
                  required
                  minLength={10}
                  maxLength={500}
                  className="mt-2 block w-full rounded-lg border border-line bg-input p-3"
                  placeholder="What are you investigating?"
                />
              </label>
              <button
                disabled={pending}
                className="ui-button px-4 py-2 text-sm"
              >
                {pending ? "Opening…" : "Record reason and view messages"}
              </button>
            </form>
          )}
          {error && (
            <p role="alert" className="p-5 text-sm text-danger">
              {error}
            </p>
          )}
          {result && (
            <div className="grid md:grid-cols-[minmax(0,1.7fr)_minmax(16rem,1fr)]">
              <section
                aria-label="Customer conversation"
                className="min-w-0 bg-surface p-5"
              >
                <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold">
                  <MessageSquare size={16} aria-hidden="true" />
                  Conversation
                </h3>
                <div className="max-h-[65dvh] space-y-4 overflow-y-auto pr-2">
                  {result.truncated && (
                    <p className="text-xs text-warning">
                      Showing the latest 100 messages.
                    </p>
                  )}
                  {!result.messages.length && (
                    <p className="text-sm text-muted">No messages.</p>
                  )}
                  {result.messages.map((message) => (
                    <article
                      key={message.id}
                      className={`max-w-[90%] rounded-2xl p-4 ${message.sender_role === "customer" ? "mr-auto border border-line bg-panel" : "ml-auto bg-accent/10"}`}
                    >
                      <p className="mb-2 text-xs font-medium text-muted">
                        {message.sender_role === "customer"
                          ? "Customer"
                          : message.sender_role === "agent"
                            ? "Pronto"
                            : message.sender_role === "operator"
                              ? "Business"
                              : "System"}
                      </p>
                      <p className="whitespace-pre-wrap break-words text-sm leading-6">
                        {message.body}
                      </p>
                      <time className="mt-2 block text-[11px] text-muted">
                        {dateLabel(message.created_at)}
                      </time>
                    </article>
                  ))}
                </div>
              </section>
              <aside
                aria-label="Private owner notes"
                className="min-w-0 border-t border-line p-5 md:border-l md:border-t-0"
              >
                <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
                  <StickyNote size={16} aria-hidden="true" />
                  Owner notes
                </h3>
                <p className="mb-5 text-xs text-muted">
                  Private notes shared with Pronto support.
                </p>
                <div className="max-h-[65dvh] space-y-3 overflow-y-auto">
                  {!result.notes?.length && (
                    <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">
                      No owner notes yet.
                    </p>
                  )}
                  {result.notes?.map((note) => (
                    <article
                      key={note.id}
                      className="rounded-xl border border-line p-4"
                    >
                      <p className="text-xs font-medium">
                        {note.author_name ?? "Business team"}
                      </p>
                      <p className="my-2 whitespace-pre-wrap break-words text-sm leading-6">
                        {note.body}
                      </p>
                      <time className="text-xs text-muted">
                        {dateLabel(note.created_at)}
                      </time>
                    </article>
                  ))}
                </div>
              </aside>
            </div>
          )}
        </dialog>
      )}
    </>
  );
}
