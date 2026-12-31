"use client";
// Pronto AI chat bubble: first pass for demos. Keith owns the final look.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { Sparkles, X, Send, LoaderCircle, Check, RotateCcw, History, MessageCircle } from "lucide-react";
import { useWorkspace } from "@/components/self-serve/workspace";
import { ChatMarkdown } from "./chat-markdown";
import { ChangeList } from "./change-list";

type Proposal = { tool: string; args: Record<string, unknown>; summary: string };
type Message = {
  role: "user" | "assistant";
  content: string;
  links?: { href: string; label: string }[];
  proposal?: Proposal | null;
  proposalState?: "pending" | "done" | "dismissed";
  guideOnly?: boolean;
  /** Set on a message Pronto AI posted by itself (a handover or gap notice). */
  noticeId?: string;
};
type Notice = { id: string; text: string; link: { href: string; label: string } | null };
// How often the bubble checks for new handovers and gaps while the page is open.
const NOTICE_POLL_MS = 60_000;
const STORAGE_KEY = "pronto-ai-chat";
const SEEN_KEY = "pronto-ai-seen";
const seenListeners = new Set<() => void>();
function readSeen() {
  try {
    return sessionStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
}
function markSeen() {
  try {
    sessionStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* private mode */
  }
  seenListeners.forEach((listener) => listener());
}
function subscribeSeen(listener: () => void) {
  seenListeners.add(listener);
  return () => seenListeners.delete(listener);
}
function loadHistory(): Message[] | null {
  try {
    const saved = sessionStorage.getItem(STORAGE_KEY);
    return saved ? (JSON.parse(saved) as Message[]) : null;
  } catch {
    return null;
  }
}
const GREETING: Message = {
  role: "assistant",
  content:
    "Hi, I’m Pronto AI. Ask me how to do anything in Pronto, or paste a conversation link and tell me what you didn’t like about a reply.",
};
const SUGGESTIONS = [
  "How do I stop Pronto answering refund questions?",
  "How do I add my menu?",
  "What questions couldn’t Pronto answer recently?",
];

export function ProntoAiWidget() {
  const { refresh } = useWorkspace();
  const router = useRouter();
  const path = usePathname() ?? "";
  const [open, setOpen] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  const [messages, setMessages] = useState<Message[]>([GREETING]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  // The bubble pulses until it is first opened in this browser session.
  const seen = useSyncExternalStore(subscribeSeen, readSeen, () => true);
  const loaded = useRef(false);
  // Notices not yet shown in the chat; they wait here until it is opened.
  const [inbox, setInbox] = useState<Message[]>([]);
  const readUntil = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!loaded.current) return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-30)));
    } catch {
      /* ignore */
    }
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
  }, [messages, open, showChanges]);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  // Shows waiting notices in the chat and marks them read.
  const deliver = useCallback((items: Message[]) => {
    if (!items.length) return;
    setMessages((current) => [...current, ...items.filter((n) => !current.some((m) => m.noticeId === n.noticeId))]);
    setInbox([]);
    if (readUntil.current)
      void fetch("/api/pronto-ai/notices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ until: readUntil.current }),
      }).catch(() => undefined);
  }, []);
  // Pronto AI raises new handovers and recurring gaps by itself.
  useEffect(() => {
    let cancelled = false;
    async function check() {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch("/api/pronto-ai/notices", { cache: "no-store" });
        if (!response.ok || cancelled) return;
        const body = (await response.json()) as { notices: Notice[]; until: string };
        readUntil.current = body.until;
        if (!body.notices.length) return;
        const items: Message[] = body.notices.map((notice) => ({
          role: "assistant" as const,
          content: notice.text,
          links: notice.link ? [notice.link] : undefined,
          noticeId: notice.id,
        }));
        if (openRef.current) deliver(items);
        else setInbox((current) => [...current, ...items.filter((n) => !current.some((m) => m.noticeId === n.noticeId))]);
      } catch {
        /* offline: try again next time */
      }
    }
    void check();
    const timer = setInterval(() => void check(), NOTICE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [deliver]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || pending) return;
    const next = [...messages, { role: "user" as const, content }];
    setMessages(next);
    setDraft("");
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/pronto-ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          page: path,
          messages: next
            .filter((m) => m !== GREETING)
            .slice(-12)
            .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) })),
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Pronto AI couldn’t answer just now.");
      setMessages((current) => [
        ...current,
        {
          role: "assistant",
          content: body.reply,
          links: body.links,
          proposal: body.proposal,
          proposalState: body.proposal ? "pending" : undefined,
          guideOnly: body.mode === "guide",
        },
      ]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Pronto AI couldn’t answer just now.");
    } finally {
      setPending(false);
    }
  }

  async function confirm(index: number, proposal: Proposal) {
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/pronto-ai/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool: proposal.tool, args: proposal.args }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "That change couldn’t be saved.");
      setMessages((current) => [
        ...current.map((m, i) => (i === index ? { ...m, proposalState: "done" as const } : m)),
        { role: "assistant", content: body.message },
      ]);
      await refresh().catch(() => undefined);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That change couldn’t be saved.");
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(draft);
  }

  return (
    <div className="pai-root">
      {open && (
        <section className="pai-panel" role="dialog" aria-label="Pronto AI">
          <header className="pai-header">
            <span className="pai-avatar" aria-hidden="true">
              <Sparkles size={16} />
            </span>
            <div>
              <h2>{showChanges ? "Changes" : "Pronto AI"}</h2>
              <p>{showChanges ? "Made by Pronto AI" : "Help with setting up and using Pronto"}</p>
            </div>
            <button
              className="pai-icon"
              aria-label={showChanges ? "Back to chat" : "What Pronto AI changed"}
              title={showChanges ? "Back to chat" : "Changes"}
              onClick={() => setShowChanges(!showChanges)}
            >
              {showChanges ? <MessageCircle size={16} /> : <History size={16} />}
            </button>
            <button
              className="pai-icon"
              aria-label="Start a new chat"
              title="New chat"
              onClick={() => {
                setShowChanges(false);
                setMessages([GREETING]);
                setError("");
              }}
            >
              <RotateCcw size={16} />
            </button>
            <button className="pai-icon" aria-label="Close Pronto AI" onClick={() => setOpen(false)}>
              <X size={18} />
            </button>
          </header>
          {showChanges ? <ChangeList onUndone={async () => { await refresh().catch(() => undefined); router.refresh(); }} /> : <>
          <div className="pai-messages" ref={list} aria-live="polite">
            {messages.map((message, index) => (
              <div key={index} className={`pai-message pai-${message.role}`}>
                {message.role === "assistant" ? <ChatMarkdown text={message.content} /> : <p>{message.content}</p>}
                {message.links && message.links.length > 0 && (
                  <div className="pai-links">
                    {message.links.map((link) => (
                      <Link key={link.href} href={link.href} className="pai-link">
                        {link.label} →
                      </Link>
                    ))}
                  </div>
                )}
                {message.proposal && (
                  <div className="pai-proposal">
                    <p>{message.proposal.summary}</p>
                    {message.proposalState === "pending" ? (
                      <div className="pai-proposal-actions">
                        <button
                          className="pai-secondary"
                          disabled={pending}
                          onClick={() =>
                            setMessages((current) =>
                              current.map((m, i) =>
                                i === index ? { ...m, proposalState: "dismissed" } : m,
                              ),
                            )
                          }
                        >
                          No thanks
                        </button>
                        <button
                          className="pai-primary"
                          disabled={pending}
                          onClick={() => confirm(index, message.proposal!)}
                        >
                          <Check size={14} /> Confirm
                        </button>
                      </div>
                    ) : (
                      <small>{message.proposalState === "done" ? "Done" : "Not applied"}</small>
                    )}
                  </div>
                )}
              </div>
            ))}
            {messages.length === 1 && (
              <div className="pai-suggestions">
                {SUGGESTIONS.map((suggestion) => (
                  <button key={suggestion} onClick={() => send(suggestion)} disabled={pending}>
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
            {pending && (
              <p className="pai-thinking" role="status">
                <LoaderCircle size={14} className="pai-spin" /> Thinking…
              </p>
            )}
            {error && (
              <p className="pai-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <form className="pai-input" onSubmit={submit}>
            <textarea
              ref={input}
              value={draft}
              rows={1}
              maxLength={2000}
              placeholder="Ask Pronto AI…"
              aria-label="Message Pronto AI"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send(draft);
                }
              }}
            />
            <button className="pai-send" aria-label="Send" disabled={pending || !draft.trim()}>
              <Send size={16} />
            </button>
          </form>
          </>}
        </section>
      )}
      <button
        className={`pai-bubble${(!seen || inbox.length > 0) && !open ? " pai-attention" : ""}`}
        aria-label={open ? "Close Pronto AI" : inbox.length ? `Open Pronto AI: ${inbox.length} new` : "Open Pronto AI"}
        aria-expanded={open}
        onClick={() => {
          if (!loaded.current) {
            loaded.current = true;
            const history = loadHistory();
            if (history?.length) setMessages(history);
          }
          if (!open) deliver(inbox);
          setOpen(!open);
          markSeen();
        }}
      >
        {open ? <X size={22} /> : <Sparkles size={22} />}
        {!open && inbox.length > 0 && (
          <span className="pai-badge" aria-hidden="true">
            {inbox.length}
          </span>
        )}
      </button>
    </div>
  );
}
