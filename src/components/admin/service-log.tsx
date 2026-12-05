"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Copy, ScrollText, X } from "lucide-react";
import type { ServiceLogEntry } from "@/lib/operator-console";
import { Badge } from "./primitives";

const timestamp = new Intl.DateTimeFormat("en-SG", {
  timeZone: "Asia/Singapore",
  dateStyle: "medium",
  timeStyle: "medium",
});

export function ServiceLog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ServiceLogEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [copiedCount, setCopiedCount] = useState(0);
  const [manualCopy, setManualCopy] = useState("");

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    let loading = false;

    async function refresh() {
      if (loading || document.visibilityState !== "visible") return;
      loading = true;
      try {
        const response = await fetch("/api/operator/console", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "service_log" }),
          signal: abort.signal,
        });
        if (!response.ok) throw new Error("Service log unavailable.");
        const data: { entries: ServiceLogEntry[] } = await response.json();
        if (!abort.signal.aborted) {
          setEntries(data.entries);
          setFailed(false);
        }
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      } finally {
        loading = false;
      }
    }

    void refresh();
    const interval = window.setInterval(() => void refresh(), 20_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      abort.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [open]);

  async function copyLogs() {
    if (!entries?.length) return;
    const text = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
    setCopiedCount(0);
    setManualCopy("");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCount(entries.length);
    } catch {
      setManualCopy(text);
    }
  }

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
        className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-medium hover:bg-surface"
      >
        <ScrollText size={16} aria-hidden="true" />
        Logs
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={title}
        onClose={() => {
          setOpen(false);
          setCopiedCount(0);
          setManualCopy("");
        }}
        className="m-auto max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-2xl overflow-auto rounded-xl border border-line bg-panel p-0 text-foreground shadow-2xl backdrop:bg-black/35"
      >
        <div className="sticky top-0 flex items-center justify-between gap-3 border-b border-line bg-panel px-5 py-3">
          <h2 id={title} className="text-lg font-semibold">Service log</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!entries?.length}
              onClick={() => void copyLogs()}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-line px-3 py-2 text-sm font-medium hover:bg-surface disabled:opacity-50"
            >
              <Copy size={16} aria-hidden="true" />
              Copy logs
            </button>
            <button
              type="button"
              aria-label="Close service log"
              autoFocus
              onClick={() => dialog.current?.close()}
              className="rounded-lg p-2 text-muted hover:bg-surface"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="px-5">
          {copiedCount > 0 && <p role="status" className="py-3 text-sm text-muted">Copied {copiedCount} log {copiedCount === 1 ? "entry" : "entries"}.</p>}
          {manualCopy && (
            <div className="space-y-2 py-3">
              <p role="status" className="text-sm text-muted">Clipboard unavailable. Copy the log text below.</p>
              <textarea
                aria-label="Log text to copy"
                readOnly
                autoFocus
                onFocus={(event) => event.currentTarget.select()}
                value={manualCopy}
                rows={5}
                className="w-full rounded-lg border border-line bg-input p-2 font-mono text-xs"
              />
            </div>
          )}
          {failed && <p role="status" className="py-3 text-sm text-warning">Couldn’t refresh the log. Retrying shortly.</p>}
          {!failed && entries === null && <p role="status" className="py-5 text-sm text-muted">Loading events…</p>}
          {!failed && entries?.length === 0 && <p className="py-5 text-sm text-muted">No recent service events.</p>}
          <ol aria-label="Recent service events" className="divide-y divide-line">
            {entries?.map((entry) => (
              <li key={entry.id} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <code className="break-all font-medium">{entry.event}</code>
                  <time dateTime={new Date(entry.occurred_at).toISOString()} className="text-xs text-muted">
                    {timestamp.format(new Date(entry.occurred_at))}
                  </time>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge warning={entry.level !== "info"}>{entry.level}</Badge>
                  <span className="text-xs text-muted">{entry.source}</span>
                  {entry.client_id && (
                    <Link
                      href={`/admin/businesses/${entry.client_id}`}
                      onClick={() => dialog.current?.close()}
                      className="text-xs text-accent hover:underline"
                    >
                      Open business
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>
      </dialog>
    </>
  );
}
