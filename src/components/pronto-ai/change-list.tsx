"use client";
import { useCallback, useEffect, useState } from "react";
import { LoaderCircle, Undo2 } from "lucide-react";

type Change = { id: string; summary: string; at: string; by: string | null; undo: { summary: string } | null; undoneAt: string | null };
const when = (at: string) => new Date(at).toLocaleString("en-SG", { dateStyle: "medium", timeStyle: "short" });
/** What Pronto AI changed for this business, newest first, with undo where possible. */
export function ChangeList({ onUndone }: { onUndone: () => Promise<void> }) {
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/pronto-ai/changes", { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setChanges(body.changes);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Pronto AI’s changes couldn’t be loaded."); }
  }, []);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  async function undo(id: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/pronto-ai/changes/${id}/undo`, { method: "POST" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setNotice(body.message); setAsking(null);
      await Promise.all([load(), onUndone()]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "That change couldn’t be undone."); }
    finally { setBusy(false); }
  }
  return <div className="pai-messages">
    {error && <p className="pai-error" role="alert">{error}</p>}
    {notice && <p className="pai-notice" role="status">{notice}</p>}
    {!changes && !error && <p className="pai-thinking" role="status"><LoaderCircle size={14} className="pai-spin" /> Loading…</p>}
    {changes?.length === 0 && <p className="pai-empty">Pronto AI hasn’t changed anything yet. Changes you confirm in the chat are listed here.</p>}
    {changes && changes.length > 0 && <ul className="pai-changes">
      {changes.map(change => <li key={change.id}>
        <p>{change.summary}</p>
        <small>{when(change.at)}{change.by && ` · confirmed by ${change.by}`}{change.undoneAt && " · undone"}</small>
        {change.undo && (asking === change.id ? <div className="pai-proposal">
          <p>{change.undo.summary}</p>
          <div className="pai-proposal-actions">
            <button className="pai-secondary" disabled={busy} onClick={() => setAsking(null)}>Keep it</button>
            <button className="pai-primary" disabled={busy} onClick={() => void undo(change.id)}>Undo</button>
          </div>
        </div> : <button className="pai-undo" disabled={busy} aria-label={`Undo: ${change.summary}`} onClick={() => { setAsking(change.id); setError(""); setNotice(""); }}><Undo2 size={14} aria-hidden="true" /> Undo</button>)}
      </li>)}
    </ul>}
  </div>;
}
