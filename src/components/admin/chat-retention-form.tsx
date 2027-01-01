"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useConfirmDialog } from "@/components/confirm-dialog";
import type { ChatRetention } from "@/lib/chat-retention";

export function ChatRetentionForm({ clientId, initial }: { clientId: string; initial: Omit<ChatRetention, "changedAt"> }) {
  const router = useRouter(), [confirm, confirmDialog] = useConfirmDialog();
  const [setting, setSetting] = useState(initial), [busy, setBusy] = useState(false);
  const [days, setDays] = useState(initial.usesDefault ? "" : String(initial.days)), [locked, setLocked] = useState(initial.lockedByPronto);
  const [message, setMessage] = useState(""), [error, setError] = useState("");
  const chosen = days === "" ? null : Number(days), period = chosen ?? setting.defaultDays;
  const unchanged = locked === setting.lockedByPronto && chosen === (setting.usesDefault ? null : setting.days);
  async function save(event: FormEvent) {
    event.preventDefault(); setMessage(""); setError("");
    if (setting.active && period !== setting.days && !(await confirm({ title: "Change how long chats are kept?", confirmLabel: "Save", tone: "danger",
      message: `This business’s chats with no messages for more than ${period} days will be permanently deleted, starting 24 hours after this change. Deleted chats can’t be recovered.` }))) return;
    setBusy(true);
    try {
      const response = await fetch("/api/operator/chat-retention", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId, days: chosen, locked }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error);
      setSetting(result); setMessage("Saved."); router.refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to save. Try again."); }
    finally { setBusy(false); }
  }
  return <form onSubmit={save} className="space-y-3">
    {confirmDialog}
    {setting.days !== null && <p className="text-sm">{setting.active ? "Chats are deleted after" : "Chosen period:"} {setting.days} days{setting.active && " with no messages"}{setting.usesDefault && " (Pronto’s default)"}.</p>}
    {!setting.active && <p className="text-sm text-muted">Automatic deletion is switched off, so chats aren’t being deleted.</p>}
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <label className="block text-sm"><span className="mb-1 block text-muted">Days to keep chats ({setting.minDays} to {setting.maxDays})</span>
        <input className="w-full min-w-0 rounded-lg border border-line bg-input px-3 py-2" type="number" inputMode="numeric" min={setting.minDays} max={setting.maxDays} step={1}
          placeholder={setting.defaultDays === null ? "Pronto’s default" : `Pronto’s default (${setting.defaultDays})`} value={days} onChange={event => { setDays(event.target.value); setMessage(""); }} />
        <span className="mt-1 block text-xs text-muted">Leave blank to use Pronto’s default.</span></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={locked} onChange={event => { setLocked(event.target.checked); setMessage(""); }} /> Lock it, so the business can’t change it</label>
      <button className="ui-button px-4 py-2 text-sm disabled:opacity-50" disabled={unchanged}>{busy ? "Working…" : "Save"}</button>
    </fieldset>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </form>;
}
