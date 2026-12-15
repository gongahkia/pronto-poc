"use client";
import { useState } from "react";
import { Check, Copy, KeyRound } from "lucide-react";

// Operator agent keys on /admin/security. A key lets an agent act as you in
// the admin (through the ops MCP server and the admin API), audited under your
// name. Actions that need your authenticator code stay with you.

type Key = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

async function call<T>(body?: unknown): Promise<T> {
  const response = await fetch("/api/agent-keys", {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? "Something went wrong.");
  return data as T;
}

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">{label}</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs text-accent"
          onClick={() => void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-surface p-2 text-xs">{text}</pre>
    </div>
  );
}

export function AgentKeys(props: { initialKeys: Key[]; baseUrl: string }) {
  const [keys, setKeys] = useState(props.initialKeys);
  const [name, setName] = useState("");
  const [newKey, setNewKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const run = async (work: () => Promise<void>) => {
    setMessage(null);
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const mcpUrl = `${props.baseUrl}/api/operator/mcp`;
  const claudeCode = `claude mcp add --scope user --transport http pronto-ops ${mcpUrl} --header "Authorization: Bearer ${newKey ?? "<key>"}"`;

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted">
        Lets an agent (Claude Code, Codex…) read and change the admin as you, including customer conversations (every read is audited).
        The team board is a separate app with its own keys.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const label = name.trim() || "Claude";
          void run(async () => {
            const r = await call<{ id: string; token: string }>({ action: "create", name: label });
            setNewKey(r.token);
            setKeys((all) => [{ id: r.id, name: label, createdAt: new Date().toISOString(), lastUsedAt: null }, ...all]);
            setName("");
          });
        }}
        className="flex gap-2"
      >
        <input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude" aria-label="Key name" className="min-w-0 flex-1 rounded-lg border border-line bg-input px-3 py-2" />
        <button type="submit" disabled={busy} className="ui-button inline-flex items-center gap-1 px-3 py-2">
          <KeyRound size={15} aria-hidden="true" /> New agent key
        </button>
      </form>
      {newKey ? (
        <div className="space-y-3 rounded-lg border border-warning bg-warning-bg p-3">
          <p className="text-xs">Copy what you need now; the key won&rsquo;t be shown again.</p>
          <CopyBlock label="Claude Code (run in a terminal)" text={claudeCode} />
          <CopyBlock label="Key only" text={newKey} />
        </div>
      ) : (
        <p className="text-xs text-muted">MCP: <code className="break-all">{mcpUrl}</code></p>
      )}
      <ul className="divide-y divide-line">
        {keys.map((k) => (
          <li key={k.id} className="flex items-center justify-between gap-2 py-2">
            <span>
              {k.name}
              <span className="block text-xs text-muted">{k.lastUsedAt ? `Last used ${new Date(k.lastUsedAt).toLocaleString("en-SG")}` : "Never used"}</span>
            </span>
            <button
              type="button"
              className="text-xs text-danger underline"
              onClick={() => void run(async () => { await call({ action: "revoke", id: k.id }); setKeys((all) => all.filter((x) => x.id !== k.id)); })}
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
