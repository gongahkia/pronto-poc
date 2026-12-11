"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  House,
  Inbox,
  Layers,
  MessageCircle,
  ArrowRight,
  LoaderCircle,
  MessagesSquare,
  Settings as SettingsIcon,
  Activity,
  X,
} from "lucide-react";
import type { Settings } from "@/lib/self-serve/store";
import { SelfServeMobileNav } from "./mobile-nav";
import type { SourceProgress } from "@/lib/self-serve/progress";
export type SourceView = {
  id: string;
  type: string;
  label: string;
  status: string;
  revision: number;
  error: string | null;
  created_at: string;
  can_retry?: boolean;
  progress?: SourceProgress;
};
export type RuleView = {
  id: string;
  source_id: string;
  text: string;
  ref: string;
  topic: string;
  live: boolean;
  checked: boolean;
  revision: number;
};
export type State = {
  settings: Settings | null;
  instagram?: { id: string; name: string; status: string }[];
  // Present only for private-pilot workspaces.
  ownerAlerts?: {
    email_enabled: boolean;
    recipients: string[];
    delivery_configured: boolean;
  } | null;
  sources: SourceView[];
  rules: RuleView[];
  conflicts: {
    id: string;
    rule_a: string;
    rule_b: string;
    topic: string;
    explanation: string;
  }[];
  jobs: { id: string; kind: string; status: string; error: string | null; retry_at?: string | null }[];
};
export async function api<T = State>(
  path = "",
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch("/api/self-serve" + path, {
    method,
    cache: "no-store",
    headers:
      body instanceof FormData ? {} : { "Content-Type": "application/json" },
    ...(body !== undefined
      ? { body: body instanceof FormData ? body : JSON.stringify(body) }
      : {}),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(result.error ?? "Unable to save. Try again.");
  return result;
}
type Workspace = {
  canViewConversations: boolean;
  state: State;
  name: string;
  busy: boolean;
  error: string;
  notice: string;
  refresh: () => Promise<void>;
  run: <T>(work: () => Promise<T>, message?: string) => Promise<T | undefined>;
};
const Context = createContext<Workspace | null>(null);
export function useWorkspace() {
  const value = useContext(Context);
  if (!value) throw new Error("Workspace context missing.");
  return value;
}
export function SelfServeWorkspace({
  name,
  initial,
  children,
  canManageKnowledge = true,
  canViewConversations = false,
  simulatorEnabled = true,
  privatePilot = false,
  showSetupLink = false,
  connectionNotice = null,
}: {
  name: string;
  initial: State;
  children: React.ReactNode;
  canManageKnowledge?: boolean;
  canViewConversations?: boolean;
  simulatorEnabled?: boolean;
  privatePilot?: boolean;
  showSetupLink?: boolean;
  connectionNotice?: string | null;
}) {
  const [state, setState] = useState(initial),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [noticeRoute, setNoticeRoute] = useState("");
  const path = usePathname();
  const alive = useRef(true);
  const refresh = useCallback(async () => {
    const next = await api();
    if (alive.current)
      setState((previous) =>
        previous.settings &&
        (!next.settings ||
          BigInt(next.settings.version) < BigInt(previous.settings.version))
          ? previous
          : next,
      );
  }, []);
  const run = useCallback(
    async <T,>(work: () => Promise<T>, message = "Saved.") => {
      setBusy(true);
      setError("");
      setNotice("");
      try {
        const result = await work();
        await refresh();
        setNoticeRoute(path);
        setNotice(message);
        return result;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Unable to save. Try again.");
        await refresh().catch(() => {});
      } finally {
        setBusy(false);
      }
    },
    [refresh, path],
  );
  const hasPending = state.sources.some(s => s.status === "processing" && !s.progress?.retryAt &&
    ["pending", "processing"].includes(s.progress?.jobStatus ?? "")) || state.jobs.some(
    (j) => j.status === "processing" || (j.status === "pending" && !j.retry_at),
  );
  useEffect(() => {
    if (!canManageKnowledge) return;
    alive.current = true;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        if (hasPending) await api("/process", "POST");
        await refresh();
      } catch {
        if (!stopped)
          setError(
            "Processing is temporarily unavailable. Your work is saved; keep this page open to retry.",
          );
      }
      if (!stopped) timer = setTimeout(tick, hasPending ? 1200 : 12000);
    };
    timer = setTimeout(tick, hasPending ? 300 : 12000);
    return () => {
      stopped = true;
      alive.current = false;
      clearTimeout(timer);
    };
  }, [refresh, hasPending, canManageKnowledge]);
  const nav = [
    { href: "/client/home", label: "Home", Icon: House },
    { href: "/client/handovers", label: "Handovers", Icon: Inbox },
    { href: "/client/rules", label: "Business rules", Icon: Layers },
    { href: "/client/voice", label: "Brand voice", Icon: MessageCircle },
    {
      href: "/client/conversations",
      label: "Conversations",
      Icon: MessagesSquare,
    },
    { href: "/client/settings", label: "Settings", Icon: SettingsIcon },
    {
      href: "/client/status",
      label: privatePilot ? "Service status" : "Status (dev)",
      Icon: Activity,
      muted: true,
    },
  ];
  const visibleNav = nav.filter(
    (item) =>
      canManageKnowledge ||
      ["Conversations", "Settings", "Status (dev)", "Service status"].includes(
        item.label,
      ),
  );
  // Phones: the daily destinations first, as tabs; the rest go under "More".
  const mobileOrder = ["/client/home", "/client/handovers", "/client/conversations", "/client/rules"];
  const mobileNav = [
    ...mobileOrder.flatMap((href) => visibleNav.filter((item) => item.href === href)),
    ...visibleNav.filter((item) => !mobileOrder.includes(item.href)),
  ].map(({ href, label, Icon }) => ({
    href,
    label,
    Icon,
    tabLabel:
      href === "/client/conversations" ? "Chats" : href === "/client/rules" ? "Rules" : undefined,
  }));
  const switchLink = (privatePilot ? showSetupLink : simulatorEnabled)
    ? { href: privatePilot ? "/client/setup" : "/demo", label: privatePilot ? "Set up Pronto" : "Switch demo view" }
    : null;
  return (
    <Context.Provider
      value={{ state, name, busy, error, notice, refresh, run, canViewConversations }}
    >
      <div className="selfserve">
        <a className="ss-skip" href="#workspace-content">
          Skip to content
        </a>
        <aside className="ss-sidebar">
          <nav aria-label="Workspace">
            {visibleNav.map(({ href, label, Icon, muted }) => (
              <Link
                key={href}
                href={href}
                className={muted ? "ss-nav-muted" : undefined}
                aria-current={path.startsWith(href) ? "page" : undefined}
              >
                <Icon size={17} />
                {label}
              </Link>
            ))}
          </nav>
          {switchLink && (
            <Link className="ss-switch" href={switchLink.href}>
              {switchLink.label} <ArrowRight size={14} />
            </Link>
          )}
        </aside>
        <SelfServeMobileNav items={mobileNav} extra={switchLink} />
        <main id="workspace-content" className="ss-main">
          {connectionNotice && (
            <div className="ss-feedback ss-warning" role="status">
              {connectionNotice}
              <Link className="ss-link" href="/client/setup">Set up Pronto</Link>
            </div>
          )}
          {error && (
            <div className="ss-feedback ss-error" role="alert">
              {error}
              <button onClick={() => setError("")} aria-label="Dismiss error">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          )}
          {notice && noticeRoute === path && (
            <div className="ss-feedback ss-success" role="status">
              {notice}
            </div>
          )}
          {!state.settings && canManageKnowledge ? (
            <section className="ss-panel">
              <h1>Welcome to Pronto</h1>
              <p>
                Bring your existing knowledge and voice into the self-serve
                workspace. Your conversation history stays with this business.
              </p>
              <button
                className="ss-primary"
                disabled={busy}
                onClick={() =>
                  run(
                    () => api("/initialize", "POST"),
                    "Workspace prepared. Sources are being checked.",
                  )
                }
              >
                Prepare workspace
              </button>
            </section>
          ) : (
            <>
              {state.settings && !state.settings.enabled && (
                <p className="ss-feedback ss-info" role="status">
                  <LoaderCircle className="ss-spin" size={16} />
                  Your existing sources are being checked. Customer replies keep
                  using the previous configuration until the import is ready.
                </p>
              )}
              {children}
            </>
          )}
        </main>
      </div>
    </Context.Provider>
  );
}
export function Header({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="ss-header">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {children}
    </header>
  );
}
export function Badge({
  children,
  tone = "blue",
}: {
  children: React.ReactNode;
  tone?: "blue" | "green" | "amber";
}) {
  return <span className={"ss-badge ss-" + tone}>{children}</span>;
}
