"use client";
import { useState } from "react";
import { Check, Copy, ExternalLink, KeyRound, Send, Users } from "lucide-react";
import { call } from "./team-board";
import { useConfirmDialog } from "@/components/confirm-dialog";

// Team board access on /admin/security: connect the Telegram bot, link your
// Telegram account (one-time code), and connect agents (MCP/API tokens).

type Token = { id: string; name: string; admin: boolean; createdAt: string; lastUsedAt: string | null };
type TelegramStatus = { botUsername: string; chatSet: boolean; chatTitle: string | null } | null;
type LinkCode = { code: string; privateLink: string; groupLink: string };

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

export function BoardAccess(props: {
  initialTokens: Token[];
  baseUrl: string;
  telegram: TelegramStatus;
  telegramLink: { username: string | null } | null;
}) {
  const [telegram, setTelegram] = useState<TelegramStatus>(props.telegram);
  const [linked, setLinked] = useState(props.telegramLink);
  const [botToken, setBotToken] = useState("");
  const [linkCode, setLinkCode] = useState<LinkCode | null>(null);
  const [tokens, setTokens] = useState(props.initialTokens);
  const [tokenName, setTokenName] = useState("");
  const [adminAccess, setAdminAccess] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, confirmDialog] = useConfirmDialog();
  const [message, setMessage] = useState<string | null>(null);
  const act = async <T = Record<string, unknown>,>(body: Record<string, unknown>) => call<T>("/api/board/me", "POST", body);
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
  const refresh = () =>
    run(async () => {
      const me = await call<{ telegram: TelegramStatus; telegramLink: { username: string | null } | null }>("/api/board/me", "GET");
      setTelegram(me.telegram);
      setLinked(me.telegramLink);
      if (me.telegramLink) setLinkCode(null);
    });
  const openLink = (kind: "privateLink" | "groupLink") =>
    run(async () => {
      const code = await act<LinkCode>({ action: "link_code" });
      setLinkCode(code);
      window.open(code[kind], "_blank", "noopener");
    });

  const mcpUrl = `${props.baseUrl}/api/board/mcp`;
  const token = newToken ?? "<token>";
  const claudeCode = `claude mcp add --scope user --transport http pronto-board ${mcpUrl} --header "Authorization: Bearer ${token}"`;
  const claudeDesktop = JSON.stringify(
    {
      mcpServers: {
        "pronto-board": {
          command: "npx",
          args: ["-y", "mcp-remote", mcpUrl, "--header", "Authorization:${PRONTO_BOARD_AUTH}"],
          env: { PRONTO_BOARD_AUTH: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );

  return (
    <div>
      {confirmDialog}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3 text-sm" aria-label="Telegram">
          <h3 className="font-semibold">Telegram</h3>
          {!telegram ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  const r = await act<{ botUsername: string }>({ action: "connect_bot", token: botToken });
                  setBotToken("");
                  setTelegram({ botUsername: r.botUsername, chatSet: false, chatTitle: null });
                });
              }}
            >
              <a href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-accent">
                Create a bot with @BotFather <ExternalLink size={12} aria-hidden="true" />
              </a>
              <div className="flex gap-2">
                <input
                  type="password"
                  required
                  autoComplete="off"
                  value={botToken}
                  onChange={(e) => setBotToken(e.target.value)}
                  placeholder="Bot token"
                  aria-label="Bot token from BotFather"
                  className="min-w-0 flex-1 rounded-lg border border-line bg-input px-3 py-2"
                />
                <button type="submit" disabled={busy} className="ui-button inline-flex items-center gap-1 px-3 py-2">
                  <Send size={15} aria-hidden="true" /> Connect
                </button>
              </div>
            </form>
          ) : (
            <dl className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2">
              <dt className="text-muted">Bot</dt>
              <dd>
                <a href={`https://t.me/${telegram.botUsername}`} target="_blank" rel="noopener noreferrer" className="text-accent">@{telegram.botUsername}</a>
              </dd>
              <dd>
                <button type="button" disabled={busy} className="text-xs text-danger underline" onClick={async () => { if (await confirm({ title: "Disconnect bot", message: "The bot stops answering until it's connected again.", confirmLabel: "Disconnect", tone: "danger" })) void run(async () => { await act({ action: "disconnect_bot" }); setTelegram(null); setLinkCode(null); }); }}>
                  Disconnect
                </button>
              </dd>
              <dt className="text-muted">Group</dt>
              <dd>{telegram.chatSet ? telegram.chatTitle ?? "Set" : "Not set"}</dd>
              <dd>
                {telegram.chatSet ? (
                  <button type="button" disabled={busy} className="text-xs underline" onClick={() => void run(async () => { await act({ action: "reset_chat" }); setTelegram({ ...telegram, chatSet: false, chatTitle: null }); })}>
                    Change
                  </button>
                ) : (
                  <button type="button" disabled={busy} className="ui-button inline-flex items-center gap-1 px-2 py-1 text-xs" onClick={() => void openLink("groupLink")}>
                    <Users size={12} aria-hidden="true" /> Add to group
                  </button>
                )}
              </dd>
              <dt className="text-muted">You</dt>
              <dd>{linked ? (linked.username ? `@${linked.username}` : "Linked") : "Not linked"}</dd>
              <dd>
                {linked ? (
                  <button type="button" disabled={busy} className="text-xs underline" onClick={() => void run(async () => { await act({ action: "unlink_telegram" }); setLinked(null); })}>
                    Unlink
                  </button>
                ) : (
                  <button type="button" disabled={busy} className="ui-button inline-flex items-center gap-1 px-2 py-1 text-xs" onClick={() => void openLink("privateLink")}>
                    <Send size={12} aria-hidden="true" /> Link my Telegram
                  </button>
                )}
              </dd>
            </dl>
          )}
          {linkCode && (
            <div className="space-y-2 rounded-lg border border-line p-3">
              <CopyBlock label="Or send this to the bot (valid 30 minutes)" text={`/start ${linkCode.code}`} />
              <button type="button" disabled={busy} className="text-xs text-accent underline" onClick={() => void refresh()}>
                Done, refresh
              </button>
            </div>
          )}
        </section>

        <section className="space-y-3 text-sm" aria-label="Agent access">
          <h3 className="font-semibold">Agent access (MCP and API)</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = tokenName.trim() || "Claude";
              void run(async () => {
                const r = await act({ action: "create_token", name, admin: adminAccess });
                setNewToken(String(r.token));
                setTokens((t) => [{ id: String(r.id), name, admin: adminAccess, createdAt: new Date().toISOString(), lastUsedAt: null }, ...t]);
                setTokenName("");
                setAdminAccess(false);
              });
            }}
            className="space-y-2"
          >
            <div className="flex gap-2">
              <input maxLength={60} value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="Claude" aria-label="Token name" className="min-w-0 flex-1 rounded-lg border border-line bg-input px-3 py-2" />
              <button type="submit" disabled={busy} className="ui-button inline-flex items-center gap-1 px-3 py-2">
                <KeyRound size={15} aria-hidden="true" /> Connect an agent
              </button>
            </div>
            <label className="flex items-start gap-2 text-xs">
              <input type="checkbox" checked={adminAccess} onChange={(e) => setAdminAccess(e.target.checked)} className="mt-0.5" />
              <span>
                Admin access: the agent can read and change everything in the admin as you, including customer conversations
                (audited). Actions that need your authenticator code stay with you.
              </span>
            </label>
          </form>
          {newToken ? (
            <div className="space-y-3 rounded-lg border border-warning bg-warning-bg p-3">
              <p className="text-xs">Copy what you need now; the token won&rsquo;t be shown again.</p>
              <CopyBlock label="Claude Code (run in a terminal)" text={claudeCode} />
              <CopyBlock label="Claude desktop app (claude_desktop_config.json)" text={claudeDesktop} />
              <CopyBlock label="Token only" text={newToken} />
            </div>
          ) : (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted">MCP</dt><dd><code className="break-all">{mcpUrl}</code></dd>
              <dt className="text-muted">API</dt><dd><code className="break-all">{props.baseUrl}/api/board/cards</code></dd>
            </dl>
          )}
          <ul className="divide-y divide-line">
            {tokens.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-2 py-2">
                <span>
                  {t.name}
                  {t.admin && <span className="ml-2 rounded bg-warning-bg px-1.5 py-0.5 text-xs">Admin</span>}
                  <span className="block text-xs text-muted">{t.lastUsedAt ? `Last used ${new Date(t.lastUsedAt).toLocaleString("en-SG")}` : "Never used"}</span>
                </span>
                <button type="button" className="text-xs text-danger underline" onClick={() => void run(async () => { await act({ action: "revoke_token", id: t.id }); setTokens((all) => all.filter((x) => x.id !== t.id)); })}>
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
      {message && <p role="status" className="mt-4 text-sm">{message}</p>}
    </div>
  );
}
