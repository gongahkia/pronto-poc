"use client";
import { useState } from "react";
import { Copy, KeyRound, Send } from "lucide-react";
import { call, type Person } from "./team-board";

// Team board access: Telegram username, bot connection and agent (MCP/API)
// personal access tokens. Shown on /admin/security.

type Token = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

export function BoardAccess(props: { me: string; people: Person[]; initialTokens: Token[]; baseUrl: string; telegramReady: boolean; telegramChatSet: boolean }) {
  const mine = props.people.find((p) => p.id === props.me);
  const [username, setUsername] = useState(mine?.telegramUsername ?? "");
  const [tokens, setTokens] = useState(props.initialTokens);
  const [tokenName, setTokenName] = useState("");
  const [newToken, setNewToken] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const act = async (body: Record<string, unknown>) => call<Record<string, unknown>>("/api/board/me", "POST", body);
  const run = async (work: () => Promise<void>) => {
    setMessage(null);
    try {
      await work();
    } catch (e) {
      setMessage((e as Error).message);
    }
  };
  const mcpUrl = `${props.baseUrl}/api/board/mcp`;
  const claudeCommand = `claude mcp add --transport http pronto-board ${mcpUrl} --header "Authorization: Bearer ${newToken ?? "<token>"}"`;

  return (
    <div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3 text-sm">
          <h3 className="font-semibold">Telegram</h3>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { await act({ action: "set_telegram", username: username || null }); setMessage("Telegram username saved."); }); }}>
            <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="@yourname" aria-label="Your Telegram username" className="min-w-0 flex-1 rounded-lg border border-line bg-input px-3 py-2" />
            <button type="submit" className="ui-button px-3 py-2">Save</button>
          </form>
          {props.telegramReady ? (
            <button type="button" className="ui-button inline-flex items-center gap-1 px-3 py-2" onClick={() => void run(async () => { const r = await act({ action: "register_bot" }); setMessage(`Bot connected to ${r.webhookUrl}${r.chatConfigured ? "." : ". Now send /chatid in your group and set TELEGRAM_BOARD_CHAT_ID."}`); })}>
              <Send size={15} aria-hidden="true" /> Connect bot
            </button>
          ) : (
            <p className="text-xs text-muted">Bot not configured on the server.</p>
          )}
          {props.telegramReady && !props.telegramChatSet && (
            <p className="text-xs text-muted">Group chat not set.</p>
          )}
        </div>
        <div className="space-y-3 text-sm">
          <h3 className="font-semibold">Agent access (MCP and API)</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted">MCP</dt><dd><code className="break-all">{mcpUrl}</code></dd>
            <dt className="text-muted">API</dt><dd><code className="break-all">{props.baseUrl}/api/board/cards</code></dd>
          </dl>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await act({ action: "create_token", name: tokenName }); setNewToken(String(r.token)); setTokens((t) => [{ id: String(r.id), name: tokenName, createdAt: new Date().toISOString(), lastUsedAt: null }, ...t]); setTokenName(""); }); }}>
            <input required maxLength={60} value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="Token name" aria-label="Token name" className="min-w-0 flex-1 rounded-lg border border-line bg-input px-3 py-2" />
            <button type="submit" className="ui-button inline-flex items-center gap-1 px-3 py-2"><KeyRound size={15} aria-hidden="true" /> Create</button>
          </form>
          {newToken && (
            <div className="space-y-2 rounded-lg border border-warning bg-warning-bg p-3">
              <p className="text-xs">Copy this token now; it won&rsquo;t be shown again.</p>
              <code className="block break-all text-xs">{newToken}</code>
              <p className="text-xs">Claude Code:</p>
              <code className="block break-all text-xs">{claudeCommand}</code>
              <button type="button" className="inline-flex items-center gap-1 text-xs underline" onClick={() => void navigator.clipboard.writeText(newToken)}>
                <Copy size={12} aria-hidden="true" /> Copy token
              </button>
            </div>
          )}
          <ul className="divide-y divide-line">
            {tokens.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-2 py-2">
                <span>
                  {t.name}
                  <span className="block text-xs text-muted">{t.lastUsedAt ? `Last used ${new Date(t.lastUsedAt).toLocaleString("en-SG")}` : "Never used"}</span>
                </span>
                <button type="button" className="text-xs text-danger underline" onClick={() => void run(async () => { await act({ action: "revoke_token", id: t.id }); setTokens((all) => all.filter((x) => x.id !== t.id)); })}>
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {message && <p role="status" className="mt-4 text-sm">{message}</p>}
    </div>
  );
}
