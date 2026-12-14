"use client";
import { useMemo, useState, type FormEvent } from "react";
import { CalendarDays, ImageIcon, Link2, Pencil, Plus, Trash2, X } from "lucide-react";
import type { BoardCard, BoardStatus } from "@/lib/board/store";
import { BoardMarkdown, descriptionHints } from "./board-markdown";
import { useConfirmDialog } from "@/components/confirm-dialog";

// The team board: three columns, drag a card to move it, click it to edit.
// Telegram and agent (MCP/API) access settings live on /admin/security.

export type Person = { id: string; name: string; telegramUsername: string | null };
const COLUMNS: { status: BoardStatus; label: string }[] = [
  { status: "todo", label: "To do" },
  { status: "doing", label: "Doing" },
  { status: "done", label: "Done" },
];
type Draft = { id?: string; title: string; description: string; status: BoardStatus; assignee: string; dueDate: string };

export async function call<T>(url: string, method: string, body?: unknown): Promise<T> {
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

export function TeamBoard(props: { me: string; initialCards: BoardCard[]; people: Person[] }) {
  const [cards, setCards] = useState(props.initialCards);
  const [filter, setFilter] = useState("all");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<BoardStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, confirmDialog] = useConfirmDialog();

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
    if (!draft?.id) return;
    if (!(await confirm({ title: "Delete card", message: `Delete "${draft.title}"? This can't be undone.`, confirmLabel: "Delete", tone: "danger" }))) return;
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
      {confirmDialog}
      <h1 className="sr-only">Team board</h1>
      <div className="flex items-center justify-end gap-2">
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
                    onClick={() => setViewing(card.id)}
                    className={`flex h-36 w-full flex-col overflow-hidden rounded-lg border border-line bg-panel p-3 text-left shadow-sm hover:border-line-strong ${dragging === card.id ? "opacity-50" : ""}`}
                  >
                    <span className="block text-xs text-muted">#{card.number}</span>
                    <span className={`line-clamp-1 break-words text-sm font-medium ${card.status === "done" ? "text-muted line-through" : ""}`}>{card.title}</span>
                    {card.description && (
                      <span className="mt-1 line-clamp-2 break-words text-xs text-muted">
                        {card.description.replace(/!?\[([^\]]*)\]\((https?:[^)\s]+)\)/g, "$1").replace(/https?:\/\/\S+/g, "").replace(/[*`]/g, "").trim()}
                      </span>
                    )}
                    <span className="mt-auto flex flex-nowrap items-center gap-2 overflow-hidden pt-2 text-xs">
                      <span className="truncate rounded-full bg-surface px-2 py-0.5">{card.assignee?.name ?? "Unassigned"}</span>
                      {(() => {
                        const hints = descriptionHints(card.description);
                        return (
                          <>
                            {hints.links > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-muted" title={`${hints.links} link${hints.links === 1 ? "" : "s"}`}>
                                <Link2 size={12} aria-hidden="true" /> {hints.links}
                              </span>
                            )}
                            {hints.media > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-muted" title={`${hints.media} image${hints.media === 1 ? "" : "s"} or video${hints.media === 1 ? "" : "s"}`}>
                                <ImageIcon size={12} aria-hidden="true" /> {hints.media}
                              </span>
                            )}
                          </>
                        );
                      })()}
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

      {viewing && !draft && (() => {
        const card = cards.find((c) => c.id === viewing);
        if (!card) return null;
        return (
          <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4" onClick={() => setViewing(null)}>
            <article
              onClick={(e) => e.stopPropagation()}
              aria-label={`Card #${card.number}`}
              className="ui-panel max-h-[90vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-b-none p-5 sm:rounded-b-xl"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs text-muted">#{card.number} · {COLUMNS.find((c) => c.status === card.status)?.label}</p>
                  <h2 className="break-words text-lg font-semibold">{card.title}</h2>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" className="ui-button inline-flex items-center gap-1 px-3 py-1.5 text-sm" onClick={() => { setViewing(null); open(card); }}>
                    <Pencil size={14} aria-hidden="true" /> Edit
                  </button>
                  <button type="button" aria-label="Close" className="rounded p-1 text-muted hover:text-foreground" onClick={() => setViewing(null)}>
                    <X size={18} />
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="rounded-full bg-surface px-2 py-0.5">{card.assignee?.name ?? "Unassigned"}</span>
                {card.dueDate && (
                  <span className={`inline-flex items-center gap-1 ${card.status !== "done" && card.dueDate < today() ? "font-semibold text-danger" : "text-muted"}`}>
                    <CalendarDays size={12} aria-hidden="true" /> Due {dueLabel(card.dueDate)}
                  </span>
                )}
              </div>
              {card.description ? <BoardMarkdown text={card.description} /> : <p className="text-sm text-muted">No description.</p>}
            </article>
          </div>
        );
      })()}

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
              <textarea rows={6} maxLength={5000} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} className="w-full rounded-lg border border-line bg-input px-3 py-2" />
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
    </>
  );
}
