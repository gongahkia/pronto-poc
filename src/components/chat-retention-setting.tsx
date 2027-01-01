"use client";
import { useState } from "react";
import { useConfirmDialog } from "@/components/confirm-dialog";
import { api } from "@/components/self-serve/workspace";

type Retention = { active: boolean; days: number | null; usesDefault: boolean; defaultDays: number | null;
  minDays: number; maxDays: number; lockedByPronto: boolean };
export function ChatRetentionSetting({ initial }: { initial: Retention }) {
  const [setting, setSetting] = useState(initial), [days, setDays] = useState(String(initial.days ?? ""));
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const [confirm, confirmDialog] = useConfirmDialog();
  async function save(next: number | null) {
    const period = next ?? setting.defaultDays;
    setError(""); setSaved(false);
    if (setting.active && !(await confirm({ title: "Change how long chats are kept?", confirmLabel: "Save", tone: "danger",
      message: `Chats with no messages for more than ${period} days will be permanently deleted, starting 24 hours after this change. Deleted chats can’t be recovered.` }))) return;
    setBusy(true);
    try {
      const result = await api<Retention>("/chat-retention", "PATCH", { days: next });
      setSetting(result); setDays(String(result.days ?? "")); setSaved(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to save. Try again."); }
    finally { setBusy(false); }
  }
  return <section className="ss-panel" aria-labelledby="chat-retention-heading">
    {confirmDialog}
    <h2 id="chat-retention-heading">How long to keep chats</h2>
    {setting.days !== null && <p>{setting.active ? "Customer chats are deleted after" : "Chosen period:"} <strong>{setting.days} days</strong>{setting.active && " with no messages"}{setting.usesDefault && " (Pronto’s default)"}.</p>}
    {!setting.active && <p className="ss-muted">Automatic deletion is switched off at the moment, so chats aren’t being deleted.</p>}
    {setting.lockedByPronto ? <p className="ss-feedback ss-info">Pronto has set this for your business. Contact us to change it.</p> :
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void save(Number(days)); }}>
        <label className="ss-field">Days to keep chats
          <input type="number" inputMode="numeric" required min={setting.minDays} max={setting.maxDays} step={1} value={days} onChange={event => { setDays(event.target.value); setSaved(false); }} />
          <small>From {setting.minDays} to {setting.maxDays} days.</small>
        </label>
        <div className="ss-inline">
          <button className="ss-secondary" disabled={busy || !setting.usesDefault && Number(days) === setting.days}>{busy ? "Saving…" : "Save"}</button>
          {!setting.usesDefault && <button type="button" className="ss-text-button" disabled={busy} onClick={() => void save(null)}>Use Pronto’s default{setting.defaultDays !== null && ` (${setting.defaultDays} days)`}</button>}
        </div>
      </form>}
    {error && <p role="alert" className="ss-feedback ss-error">{error}</p>}
    {saved && <p role="status" className="ss-feedback ss-success">Saved.</p>}
  </section>;
}
