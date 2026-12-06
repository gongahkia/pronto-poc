"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CustomerAvatar } from "@/components/customer-avatar";
import { channelDefinition } from "@/lib/channels/catalog";
export type PilotSetupProps = { paused: boolean; prepared: boolean; metaConfigured: boolean; connectionResult?: string; showWelcome?: boolean;
  channels: { id: string; name: string; status: string; username: string; state: string; revision: string; approved: boolean; photoUrl?: string }[];
  stages: { stage: string; state: string; revision: number; details: Record<string, unknown>; evidence: Record<string, unknown> }[] };
export function PilotSetup(props: PilotSetupProps) {
  const router = useRouter(), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [approval, setApproval] = useState("");
  const connectionPending = !props.channels.some(channel => channel.status !== "disabled" &&
    ["connected", "subscription_check_required"].includes(channel.state));
  const reconnect = props.channels.some(channel => channel.state !== "not_connected");
  async function act(input: Record<string, unknown>, connect = false) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(connect ? "/api/client/instagram-unified/start" : "/api/client/pilot", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error);
      if (connect) { window.location.assign(result.url); return; }
      setNotice("Saved."); router.refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to save. Try again."); }
    finally { setBusy(false); }
  }
  return <div className="grid gap-6">
    {props.showWelcome && <section className="ss-panel" aria-labelledby="pilot-welcome-heading">
      <h2 id="pilot-welcome-heading">Welcome to Pronto</h2>
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li><strong>Connect Instagram.</strong> Choose your business account and approve message access in Meta.</li>
        <li><strong>Review your setup.</strong> Add business rules and choose your brand voice and when staff should step in.</li>
        <li><strong>Start replies.</strong> Once Pronto verifies the connection, you choose when to turn on customer replies.</li>
      </ol>
      <Link href="/client/setup#instagram-connection" replace className="ss-secondary">Continue setup</Link>
    </section>}
    <section id="instagram-connection" className="ss-panel"><h2>Your Instagram connection</h2>
      {connectionPending && <p>Meta will ask you to select one professional Instagram account and approve message access. Pronto checks the connection before replies can start.</p>}
      {props.connectionResult === "failed" && <p role="alert">Instagram authorisation was not completed. Check account access, grant messaging permission and select one account, then reconnect.</p>}
      {props.connectionResult === "connected" && <p role="status">Account connected. Customer replies remain off until approval and activation.</p>}
      {props.connectionResult === "subscription-check" && <p role="alert">Account saved. Its message subscription needs a check before activation.</p>}
      {props.channels.map(channel => <div className="my-4 rounded border p-4" key={channel.id}>
        <div className="flex items-center gap-3">
          <CustomerAvatar photoUrl={channel.photoUrl} fallback={channelDefinition("instagram").iconPath} />
          <div className="min-w-0">
            <strong>{channel.username ? "@" + channel.username : channel.name}</strong>
            <p>Connection: {channel.status === "disabled" && channel.state === "connected" ? "reconnect required" : channel.state.replace(/_/g, " ")} · Replies: {channel.status === "active" && !props.paused ? "on" : "off"}</p>
          </div>
        </div>
        {["connected", "subscription_check_required"].includes(channel.state) && <div className="mt-3 flex flex-wrap gap-2">
          {channel.state === "subscription_check_required" && <button className="ss-secondary" disabled={busy} onClick={() => act({ action: "check_subscription", channelId: channel.id })}>Check message subscription</button>}
          <button className="ss-secondary" disabled={busy} onClick={() => act({ action: "disconnect", channelId: channel.id })}>Disconnect Instagram</button>
        </div>}
        {channel.state === "connected" && channel.status === "draft" && <div className="mt-4 grid gap-2">
          <p>Review your <Link href="/client/rules">business rules</Link>, <Link href="/client/voice">brand voice</Link> and <Link href="/client/handovers">handovers</Link> before approving this connection.</p>
          {channel.approved ? <p>Business approval recorded. Awaiting Pronto activation checks.</p> : <>
            <label>Approval note<input className="mt-1 block w-full rounded border p-2" value={approval} onChange={e => setApproval(e.target.value)} maxLength={2000} placeholder="I reviewed the account, business rules, voice and handovers." /></label>
            <button className="ss-secondary" disabled={busy || !approval.trim()} onClick={() => act({ action: "approve_channel", channelId: channel.id, revision: channel.revision, evidence: approval })}>Approve this connection</button></>}
        </div>}
      </div>)}
      {connectionPending && (props.metaConfigured
        ? <button className="ss-secondary" disabled={busy} onClick={() => act({}, true)}>{reconnect ? "Reconnect Instagram" : "Connect Instagram"}</button>
        : <p>Pronto needs to finish Instagram setup before you can connect.</p>)}
      {props.channels.some(channel => ["connected", "subscription_check_required"].includes(channel.state)) &&
        <p className="ss-muted">Disconnect stops Pronto locally and removes its saved credentials. You can also revoke the integration in Meta’s business settings. Existing conversation history follows your pilot agreement.</p>}
    </section>
    <section className="ss-panel"><h2>Business setup & replies</h2>
      {!props.prepared && <button className="ss-secondary" disabled={busy} onClick={() => act({ action: "prepare" })}>Prepare workspace</button>}
      <p>Customer replies are {props.paused ? "paused" : "enabled"}. Staff reply in the Instagram app when a conversation needs attention.</p>
      <button className="ss-secondary" disabled={busy || props.paused && !props.channels.some(c => c.status === "active")} onClick={() => act({ action: props.paused ? "resume" : "pause" })}>{props.paused ? "Start customer replies" : "Pause customer replies"}</button>
      <p>Starting replies applies to future messages. Paused or disconnected backlog is not replayed.</p>
    </section>
    {props.stages.filter(s => s.state === "pending_review").map(stage => <section className="ss-panel" key={stage.stage}>
      <h2>Review {stage.stage} setup</h2><dl>{Object.entries(stage.details).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>
      <p>Evidence: {Object.values(stage.evidence).map(String).join(" · ")}</p>
      <button className="ss-secondary" disabled={busy} onClick={() => act({ action: "approve_stage", stage: stage.stage, revision: stage.revision })}>Approve this setup revision</button>
    </section>)}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
  </div>;
}
