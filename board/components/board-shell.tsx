"use client";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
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
    if (app.colorScheme) document.documentElement.dataset.prontoTheme = app.colorScheme === "dark" ? "night" : "day";
  }, []);

  async function signOut() {
    await fetch("/api/session", { method: "DELETE" });
    window.location.reload();
  }

  // Same frame as Pronto's admin (src/app/admin/layout.tsx).
  return (
    <div className="min-h-screen bg-surface text-foreground">
      <a href="#board-content" className="skip-link">
        Skip to main content
      </a>
      <header className="sticky top-0 z-30 border-b border-line bg-panel/95 px-4 py-2 backdrop-blur sm:px-8 lg:static lg:py-4">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
          <Link href="/" className="flex min-h-11 items-center text-lg font-semibold tracking-tight lg:text-xl">
            Pronto Team Board
          </Link>
          <div className="flex min-w-0 items-center gap-1 text-sm sm:gap-3">
            <button
              type="button"
              aria-label="Agent keys"
              title="Agent keys"
              onClick={() => setKeysOpen(true)}
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-foreground lg:h-10 lg:w-10"
            >
              <KeyRound size={20} aria-hidden="true" />
            </button>
            <span className="hidden truncate text-muted sm:inline">{name}</span>
            <button
              type="button"
              aria-label="Sign out"
              title="Sign out"
              onClick={signOut}
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-foreground lg:h-10 lg:w-10"
            >
              <LogOut size={20} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-7xl px-4 pt-5 pb-5 sm:px-8">
        <main id="board-content" className="min-w-0 space-y-6">
          {children}
        </main>
      </div>
      {keysOpen && <AgentKeys onClose={() => setKeysOpen(false)} />}
    </div>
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
          <input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="Name, e.g. Claude Code laptop" className="ui-input min-w-0 flex-1 px-3 py-2 text-sm" />
          <button type="button" className="ui-primary-button px-4 text-sm" onClick={create}>New key</button>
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
