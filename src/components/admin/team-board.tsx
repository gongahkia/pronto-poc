"use client";
import { useMemo, useState, type FormEvent } from "react";
import { CalendarDays, Copy, KeyRound, Plus, Send, Trash2, X } from "lucide-react";
import type { BoardCard, BoardStatus } from "@/lib/board/store";

// The team board: three columns, drag a card to move it, click it to edit.
// Settings below cover the Telegram bot and agent (MCP/API) access tokens.

type Person = { id: string; name: string; telegramUsername: string | null };
type Token = { id: string; name: string; createdAt: string; lastUsedAt: string | null };
const COLUMNS: { status: BoardStatus; label: string }[] = [
  { status: "todo", label: "To do" },
  { status: "doing", label: "Doing" },
  { status: "done", label: "Done" },
];
type Draft = { id?: string; title: string; description: string; status: BoardStatus; assignee: string; dueDate: string };

async function call<T>(url: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? "Something went wrong.");
  return data as T;
}

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Singapore" });
const dueLabel = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString("en-SG", { day: "numeric", month: "short" });

export function TeamBoard(props: {
  me: string;
  initialCards: BoardCard[];
  people: Person[];
  initialTokens: Token[];
  baseUrl: string;
  telegramReady: boolean;
  telegramChatSet: boolean;
}) {
  const [cards, setCards] = useState(props.initialCards);
  const [filter, setFilter] = useState("all");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<BoardStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const visible = useMemo(
    () => cards.filter((c) => filter === "all" || (filter === "none" ? !c.assignee : c.assignee?.id === filter)),
    [cards, filter],
  );
  const replace = (card: BoardCard) => setCards((all) => [...all.filter((c) => c.id !== card.id), card]);

  async function move(id: string, status: BoardStatus) {
    const card = cards.find((c) => c.id === id);
    if (!card || card.status === status) return;
    setCards((all) => all.map((c) => (c.id === id ? { ...c, status, position: Number.MAX_SAFE_INTEGER } : c)));
    try {
      replace((await call<{ card: BoardCard }>(`/api/board/cards/${id}`, "PATCH", { status })).card);
    } catch (e) {
      replace(card);
      setError((e as Error).message);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true);
    setError(null);
    const body = {
      title: draft.title,
      description: draft.description,
      status: draft.status,
      assignee: draft.assignee || null,
      dueDate: draft.dueDate || null,
    };
    try {
      const { card } = draft.id
        ? await call<{ card: BoardCard }>(`/api/board/cards/${draft.id}`, "PATCH", body)
        : await call<{ card: BoardCard }>("/api/board/cards", "POST", body);
      replace(card);
      setDraft(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!draft?.id || !window.confirm("Delete this card?")) return;
    setBusy(true);
    try {
      await call(`/api/board/cards/${draft.id}`, "DELETE");
      setCards((all) => all.filter((c) => c.id !== draft.id));
      setDraft(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const open = (card?: BoardCard, status: BoardStatus = "todo") =>
    setDraft(
      card
        ? { id: card.id, title: card.title, description: card.description, status: card.status, assignee: card.assignee?.id ?? "", dueDate: card.dueDate ?? "" }
        : { title: "", description: "", status, assignee: filter !== "all" && filter !== "none" ? filter : "", dueDate: "" },
    );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Team board</h1>
          <p className="text-sm text-muted">Drag cards between columns. Click a card to edit it.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-sm text-muted" htmlFor="board-filter">Show</label>
          <select
            id="board-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="rounded-lg border border-line bg-input px-3 py-2 text-sm"
          >
            <option value="all">Everyone</option>
            <option value={props.me}>Me</option>
            {props.people.filter((p) => p.id !== props.me).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
            <option value="none">Unassigned</option>
          </select>
          <button type="button" className="ui-button inline-flex items-center gap-1 px-3 py-2 text-sm" onClick={() => open()}>
            <Plus size={16} aria-hidden="true" /> Add card
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-danger bg-danger-bg px-3 py-2 text-sm">
          {error}{" "}
          <button type="button" className="underline" onClick={() => setError(null)}>Dismiss</button>
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-3">
        {COLUMNS.map((column) => {
          const items = visible.filter((c) => c.status === column.status).sort((a, b) => a.position - b.position || a.number - b.number);
          return (
            <section
              key={column.status}
              aria-label={column.label}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(column.status);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                if (dragging) void move(dragging, column.status);
                setDragging(null);
              }}
              className={`ui-panel flex min-h-48 flex-col gap-2 p-3 transition-colors ${over === column.status ? "bg-accent-soft" : ""}`}
            >
              <header className="flex items-center justify-between px-1">
                <h2 className="text-sm font-semibold">
                  {column.label} <span className="ml-1 text-muted">{items.length}</span>
                </h2>
                {column.status !== "done" && (
                  <button type="button" aria-label={`Add a card to ${column.label}`} className="rounded p-1 text-muted hover:bg-surface-hover hover:text-foreground" onClick={() => open(undefined, column.status)}>
                    <Plus size={16} />
                  </button>
                )}
              </header>
              {items.map((card) => {
                const overdue = card.dueDate && card.status !== "done" && card.dueDate < today();
                return (
                  <button
                    key={card.id}
                    type="button"
                    draggable
                    onDragStart={() => setDragging(card.id)}
                    onDragEnd={() => setDragging(null)}
                    onClick={() => open(card)}
                    className={`w-full rounded-lg border border-line bg-panel p-3 text-left shadow-sm hover:border-line-strong ${dragging === card.id ? "opacity-50" : ""}`}
                  >
                    <span className="block text-xs text-muted">#{card.number}</span>
                    <span className={`block text-sm font-medium ${card.status === "done" ? "text-muted line-through" : ""}`}>{card.title}</span>
                    {card.description && <span className="mt-1 line-clamp-2 block text-xs text-muted">{card.description}</span>}
                    <span className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded-full bg-surface px-2 py-0.5">{card.assignee?.name ?? "Unassigned"}</span>
                      {card.dueDate && (
                        <span className={`inline-flex items-center gap-1 ${overdue ? "font-semibold text-danger" : "text-muted"}`}>
                          <CalendarDays size={12} aria-hidden="true" /> {dueLabel(card.dueDate)}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
              {/* Keyboard and touch users move cards with the Status field in the editor. */}
            </section>
          );
        })}
      </div>

      {draft && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4" onClick={() => setDraft(null)}>
          <form
            onSubmit={save}
            onClick={(e) => e.stopPropagation()}
            className="ui-panel w-full max-w-lg space-y-3 rounded-b-none p-5 sm:rounded-b-xl"
            aria-label={draft.id ? "Edit card" : "New card"}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">{draft.id ? `Card #${cards.find((c) => c.id === draft.id)?.number}` : "New card"}</h2>
              <button type="button" aria-label="Close" className="rounded p-1 text-muted hover:text-foreground" onClick={() => setDraft(null)}>
                <X size={18} />
              </button>
            </div>
            <label className="block text-sm">
              <span className="mb-1 block text-muted">Title</span>
              <input required maxLength={200} autoFocus value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} className="w-full rounded-lg border border-line bg-input px-3 py-2" />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-muted">Description</span>
              <textarea rows={4} maxLength={5000} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} className="w-full rounded-lg border border-line bg-input px-3 py-2" />
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block text-sm">
                <span className="mb-1 block text-muted">Assigned to</span>
                <select value={draft.assignee} onChange={(e) => setDraft({ ...draft, assignee: e.target.value })} className="w-full rounded-lg border border-line bg-input px-3 py-2">
                  <option value="">Unassigned</option>
                  {props.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-muted">Due date</span>
                <input type="date" value={draft.dueDate} onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })} className="w-full rounded-lg border border-line bg-input px-3 py-2" />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-muted">Status</span>
                <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as BoardStatus })} className="w-full rounded-lg border border-line bg-input px-3 py-2">
                  {COLUMNS.map((c) => <option key={c.status} value={c.status}>{c.label}</option>)}
                </select>
              </label>
            </div>
            <div className="flex items-center justify-between pt-2">
              {draft.id ? (
                <button type="button" disabled={busy} onClick={remove} className="inline-flex items-center gap-1 text-sm text-danger">
                  <Trash2 size={15} aria-hidden="true" /> Delete
                </button>
              ) : <span />}
              <button type="submit" disabled={busy} className="ui-button px-4 py-2 text-sm disabled:opacity-50">
                {draft.id ? "Save" : "Add card"}
              </button>
            </div>
          </form>
        </div>
      )}

      <BoardSettings {...props} />
    </>
  );
}

function BoardSettings(props: { me: string; people: Person[]; initialTokens: Token[]; baseUrl: string; telegramReady: boolean; telegramChatSet: boolean }) {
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
    <details className="ui-panel p-4 sm:p-6">
      <summary className="cursor-pointer text-sm font-semibold">Telegram bot and agent access</summary>
      <div className="mt-4 grid gap-6 lg:grid-cols-2">
        <div className="space-y-3 text-sm">
          <h3 className="font-semibold">Telegram</h3>
          <p className="text-muted">
            The bot answers slash commands (/task, /mine, /board, /assign, /due, /move, /done) in your group, acting as whoever sent them. Link your Telegram username so it knows you.
          </p>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { await act({ action: "set_telegram", username: username || null }); setMessage("Telegram username saved."); }); }}>
            <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="@yourname" aria-label="Your Telegram username" className="min-w-0 flex-1 rounded-lg border border-line bg-input px-3 py-2" />
            <button type="submit" className="ui-button px-3 py-2">Save</button>
          </form>
          {props.telegramReady ? (
            <button type="button" className="ui-button inline-flex items-center gap-1 px-3 py-2" onClick={() => void run(async () => { const r = await act({ action: "register_bot" }); setMessage(`Bot connected to ${r.webhookUrl}${r.chatConfigured ? "." : ". Now send /chatid in your group and set TELEGRAM_BOARD_CHAT_ID."}`); })}>
              <Send size={15} aria-hidden="true" /> Connect bot
            </button>
          ) : (
            <p className="rounded-lg border border-line bg-surface p-3 text-xs text-muted">
              To turn the bot on, set TELEGRAM_BOARD_BOT_TOKEN and TELEGRAM_BOARD_WEBHOOK_SECRET on the server, then press Connect bot here.
            </p>
          )}
          {props.telegramReady && !props.telegramChatSet && (
            <p className="text-xs text-muted">Chat not set yet: after connecting, send /chatid in your group and set TELEGRAM_BOARD_CHAT_ID to the number it replies with.</p>
          )}
        </div>
        <div className="space-y-3 text-sm">
          <h3 className="font-semibold">Agent access (MCP and API)</h3>
          <p className="text-muted">
            Give Claude, Codex or another agent a personal access token. It acts as you. MCP endpoint: <code className="break-all">{mcpUrl}</code>. JSON API: <code>{props.baseUrl}/api/board/cards</code>.
          </p>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await act({ action: "create_token", name: tokenName }); setNewToken(String(r.token)); setTokens((t) => [{ id: String(r.id), name: tokenName, createdAt: new Date().toISOString(), lastUsedAt: null }, ...t]); setTokenName(""); }); }}>
            <input required maxLength={60} value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="Token name, e.g. Claude Code laptop" aria-label="Token name" className="min-w-0 flex-1 rounded-lg border border-line bg-input px-3 py-2" />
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
    </details>
  );
}
