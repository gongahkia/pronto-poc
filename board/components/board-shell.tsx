"use client";
import { useEffect, useState, type ReactNode } from "react";
import { KeyRound, LogOut, X } from "lucide-react";
import { telegramWebApp } from "./telegram-web-app";
import { call } from "./team-board";

type Key = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

// Page frame: title, agent keys and sign out. Inside Telegram it follows
// Telegram's light or dark theme.
export function BoardShell({ name, children }: { name: string; children: ReactNode }) {
  const [keysOpen, setKeysOpen] = useState(false);

  useEffect(() => {
    const app = telegramWebApp();
    if (!app) return;
    app.ready();
    app.expand();
    if (app.colorScheme) document.documentElement.dataset.theme = app.colorScheme;
  }, []);

  async function signOut() {
    await fetch("/api/session", { method: "DELETE" });
    window.location.reload();
  }

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Team board</h1>
        <span className="text-sm text-muted">{name}</span>
        <button type="button" className="ui-button gap-1 px-3 py-1.5 text-sm" onClick={() => setKeysOpen(true)}>
          <KeyRound size={14} aria-hidden="true" /> Agent keys
        </button>
        <button type="button" aria-label="Sign out" className="ui-button px-2 py-1.5" onClick={signOut}>
          <LogOut size={15} />
        </button>
      </header>
      {children}
      {keysOpen && <AgentKeys onClose={() => setKeysOpen(false)} />}
    </main>
  );
}

function AgentKeys({ onClose }: { onClose: () => void }) {
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => call<{ keys: Key[] }>("/api/keys", "GET").then((r) => setKeys(r.keys), (e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  async function create() {
    setError(null);
    try {
      const { token } = await call<{ token: string }>("/api/keys", "POST", { name: label || "Agent" });
      setFresh(token);
      setLabel("");
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function revoke(id: string) {
    await call(`/api/keys/${id}`, "DELETE").catch((e: Error) => setError(e.message));
    await load();
  }

  const mcpUrl = typeof window === "undefined" ? "/api/mcp" : `${window.location.origin}/api/mcp`;
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 sm:items-center sm:p-4" onClick={onClose}>
      <section onClick={(e) => e.stopPropagation()} aria-label="Agent keys" className="ui-panel w-full max-w-lg space-y-3 rounded-b-none p-5 sm:rounded-b-xl">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Agent keys</h2>
          <button type="button" aria-label="Close" className="rounded p-1 text-muted hover:text-foreground" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <p className="text-sm text-muted">
          Lets an agent (Claude Code, Codex…) use the board as you. Add an HTTP MCP server at <code className="break-all">{mcpUrl}</code> with the header <code>Authorization: Bearer &lt;key&gt;</code>.
        </p>
        {fresh && (
          <p className="rounded-lg border border-line bg-surface p-3 text-sm">
            Copy it now, it won&apos;t be shown again:
            <code className="mt-1 block select-all break-all">{fresh}</code>
          </p>
        )}
        <div className="flex gap-2">
          <input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="Name, e.g. Claude Code laptop" className="min-w-0 flex-1 rounded-lg border border-line bg-input px-3 py-2 text-sm" />
          <button type="button" className="ui-button px-3 text-sm" onClick={create}>New key</button>
        </div>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <ul className="divide-y divide-line text-sm">
          {keys?.map((key) => (
            <li key={key.id} className="flex items-center gap-2 py-2">
              <span className="mr-auto">
                {key.name}
                <span className="block text-xs text-muted">{key.lastUsedAt ? `Last used ${new Date(key.lastUsedAt).toLocaleString("en-SG")}` : "Never used"}</span>
              </span>
              <button type="button" className="text-danger" onClick={() => revoke(key.id)}>Revoke</button>
            </li>
          ))}
          {keys?.length === 0 && <li className="py-2 text-muted">No keys yet.</li>}
        </ul>
      </section>
    </div>
  );
}
