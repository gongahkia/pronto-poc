"use client";
import { useEffect, useRef, useState, useId, type FormEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { OwnerInviteDraft } from "./owner-invite-draft";
import {
  Search,
  Plus,
  ArrowUp,
  ArrowDown,
  CornerDownLeft,
  X,
  Building2,
  Settings,
  LayoutDashboard,
  Activity,
  Inbox,
  Copy,
  Check,
} from "lucide-react";
type Command = {
  id: string;
  label: string;
  keywords?: string;
  href?: string;
  create?: boolean;
  settings?: boolean;
};
const OPEN_ONBOARDING = "pronto:admin-onboarding";
export const OPEN_ADMIN_SEARCH = "pronto:admin-search";
export function OnboardBusinessButton() {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(OPEN_ONBOARDING))}
      className="ui-button inline-flex items-center gap-2 px-3 py-2 text-sm"
    >
      <Plus size={16} aria-hidden="true" />
      Onboard business
    </button>
  );
}
export function AdminTools() {
  const router = useRouter(),
    pathname = usePathname();
  const palette = useRef<HTMLDialogElement>(null),
    onboard = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(""),
    [selected, setSelected] = useState(0),
    [businesses, setBusinesses] = useState<{ id: string; name: string }[]>([]),
    [loading, setLoading] = useState(false),
    [searchError, setSearchError] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<{ clientId: string; url: string; businessName: string; ownerName: string; ownerEmail: string } | null>(
      null,
    ),
    [copied, setCopied] = useState(false);
  const requestId = useRef<string | null>(null),
    inFlight = useRef(false),
    listId = useId(),
    paletteTitle = useId(),
    onboardTitle = useId();
  function showPalette() {
    if (document.querySelector("dialog[open]")) return;
    setQuery("");
    setSelected(0);
    setBusinesses([]);
    setOpen(true);
    palette.current?.showModal();
  }
  function showOnboard() {
    palette.current?.close();
    setOpen(false);
    onboard.current?.showModal();
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k" &&
        !event.altKey
      ) {
        if (document.querySelector("dialog[open]") && !palette.current?.open)
          return;
        event.preventDefault();
        if (palette.current?.open) {
          palette.current.close();
          setOpen(false);
        } else showPalette();
      }
    }
    function startOnboarding() {
      if (!document.querySelector("dialog[open]")) showOnboard();
    }
    document.addEventListener("keydown", key);
    window.addEventListener(OPEN_ONBOARDING, startOnboarding);
    window.addEventListener(OPEN_ADMIN_SEARCH, showPalette);
    return () => {
      document.removeEventListener("keydown", key);
      window.removeEventListener(OPEN_ONBOARDING, startOnboarding);
      window.removeEventListener(OPEN_ADMIN_SEARCH, showPalette);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setSearchError("");
      try {
        const response = await fetch(
          `/api/operator/business-search?q=${encodeURIComponent(query.slice(0, 100))}`,
          { signal: abort.signal, cache: "no-store" },
        );
        if (!response.ok) throw Error("Business search unavailable.");
        const data = await response.json();
        if (!abort.signal.aborted) setBusinesses(data.businesses);
      } catch (e) {
        if (!abort.signal.aborted) {
          setBusinesses([]);
          setSearchError(
            e instanceof Error ? e.message : "Business search unavailable.",
          );
        }
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    }, 150);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [open, query]);
  const businessId = pathname.match(
    /^\/admin\/businesses\/([a-f0-9-]{36})(?:\/settings)?$/,
  )?.[1];
  const actions: Command[] = [
    { id: "dashboard", label: "Dashboard", href: "/admin" },
    {
      id: "onboard",
      label: "Onboard a business",
      keywords: "create add invite new",
      create: true,
    },
    { id: "services", label: "Service status", href: "/admin#services" },
    { id: "queued", label: "Queued work", href: "/admin#queued" },
    { id: "stopped", label: "Stopped work", href: "/admin#stopped" },
    ...(businessId
      ? [
          {
            id: "overview",
            label: "This business · Overview",
            href: `/admin/businesses/${businessId}`,
          },
          {
            id: "settings",
            label: "This business · Settings",
            keywords: "pause replies allowances limits",
            href: `/admin/businesses/${businessId}/settings`,
            settings: true,
          },
          {
            id: "invite",
            label: "This business · Invite owner",
            href: `/admin/businesses/${businessId}/settings#invitations`,
          },
          {
            id: "connections",
            label: "This business · Connections",
            href: `/admin/businesses/${businessId}#connections`,
          },
          {
            id: "usage",
            label: "This business · Usage",
            href: `/admin/businesses/${businessId}#usage`,
          },
          {
            id: "support",
            label: "This business · Conversation support",
            href: `/admin/businesses/${businessId}#support`,
          },
          {
            id: "audit",
            label: "This business · Audit log",
            href: `/admin/businesses/${businessId}#audit`,
          },
        ]
      : []),
  ];
  const commands: Command[] = [
    ...actions.filter((a) =>
      `${a.label} ${a.keywords ?? ""}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    ),
    ...businesses.flatMap((b) => [
      { id: b.id, label: b.name, href: `/admin/businesses/${b.id}` },
      {
        id: b.id + "-settings",
        label: `${b.name} · Settings`,
        href: `/admin/businesses/${b.id}/settings`,
        settings: true,
      },
    ]),
  ];
  const active = Math.min(selected, Math.max(0, commands.length - 1));
  useEffect(() => {
    if (open)
      document
        .getElementById(`${listId}-${active}`)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [open, active, listId]);
  function run(command: Command) {
    if (command.create) {
      showOnboard();
      return;
    }
    palette.current?.close();
    setOpen(false);
    if (command.href) router.push(command.href);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const businessName = String(form.get("name") ?? "").trim();
    const ownerName = String(form.get("ownerName") ?? "").trim();
    const ownerEmail = String(form.get("ownerEmail") ?? "").trim().toLowerCase();
    if (!requestId.current) {
      try {
        const saved = sessionStorage.getItem("pronto.admin.onboardingRequest");
        requestId.current =
          saved && /^[a-f0-9-]{36}$/.test(saved) ? saved : crypto.randomUUID();
        sessionStorage.setItem(
          "pronto.admin.onboardingRequest",
          requestId.current,
        );
      } catch {
        requestId.current = crypto.randomUUID();
      }
    }
    try {
      const response = await fetch("/api/operator/onboarding-business", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: requestId.current,
          name: businessName,
          ownerName,
          ownerEmail,
          dailyCallLimit: Number(form.get("dailyCallLimit")),
          dailyTokenLimit: Number(form.get("dailyTokenLimit")),
        }),
      });
      const data = await response.json();
      if (!response.ok)
        throw Error(data.error ?? "Setup unavailable. Retry the same details.");
      setResult({ clientId: data.clientId, url: data.url, businessName, ownerName, ownerEmail });
      router.refresh();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Setup unavailable. Retry the same details.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <dialog
        ref={palette}
        aria-labelledby={paletteTitle}
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
        className="fixed inset-x-0 top-[12dvh] mx-auto max-h-[75dvh] w-[calc(100%_-_2rem)] max-w-xl overflow-hidden rounded-xl border border-line bg-panel p-0 text-foreground shadow-2xl backdrop:bg-black/35"
      >
        <h2 id={paletteTitle} className="sr-only">
          Admin commands
        </h2>
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search size={19} className="text-muted" aria-hidden="true" />
          <input
            autoFocus
            role="combobox"
            aria-label="Search commands and businesses"
            aria-expanded={open}
            aria-controls={listId}
            aria-activedescendant={
              commands.length ? `${listId}-${active}` : undefined
            }
            aria-autocomplete="list"
            value={query}
            maxLength={100}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
              setBusinesses([]);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setSelected(
                  (active +
                    (e.key === "ArrowDown" ? 1 : -1) +
                    commands.length) %
                    Math.max(1, commands.length),
                );
              }
              if (e.key === "Enter" && commands[active]) {
                e.preventDefault();
                run(commands[active]);
              }
            }}
            placeholder="Search commands or businesses…"
            className="min-w-0 flex-1 border-0 bg-transparent py-4 text-sm outline-none focus-visible:outline-none"
          />
          <button
            aria-label="Close command palette"
            onClick={() => palette.current?.close()}
            className="rounded p-1 text-muted"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>
        <div
          role="listbox"
          id={listId}
          aria-label="Admin commands"
          className="max-h-[52dvh] overflow-y-auto p-2"
        >
          {commands.map((command, index) => (
            <button
              key={command.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              tabIndex={-1}
              onMouseMove={() => setSelected(index)}
              onClick={() => run(command)}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm ${index === active ? "bg-surface-hover" : "hover:bg-surface"}`}
            >
              {command.create ? (
                <Plus size={16} aria-hidden="true" />
              ) : command.settings ? (
                <Settings size={16} aria-hidden="true" />
              ) : command.id === "dashboard" ? (
                <LayoutDashboard size={16} aria-hidden="true" />
              ) : command.href?.startsWith("/admin/businesses") ? (
                <Building2 size={16} aria-hidden="true" />
              ) : command.id === "services" ? (
                <Activity size={16} aria-hidden="true" />
              ) : (
                <Inbox size={16} aria-hidden="true" />
              )}
              <span className="min-w-0 flex-1 truncate">{command.label}</span>
              {index === active && (
                <CornerDownLeft
                  size={14}
                  className="text-muted"
                  aria-hidden="true"
                />
              )}
            </button>
          ))}
          {!commands.length && !loading && (
            <p className="p-4 text-sm text-muted">
              No matching commands or businesses.
            </p>
          )}
        </div>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 text-xs text-muted">
          <span role="status">
            {loading
              ? "Searching businesses…"
              : searchError || "Jump to a page or start setup"}
          </span>
          <span className="hidden items-center gap-1 sm:inline-flex">
            <ArrowUp size={12} />
            <ArrowDown size={12} /> Navigate · Enter select · Esc close
          </span>
        </footer>
      </dialog>
      <dialog
        ref={onboard}
        aria-labelledby={onboardTitle}
        className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-xl border border-line bg-panel p-0 text-foreground shadow-2xl backdrop:bg-black/35"
      >
        <header className="flex items-center justify-between border-b border-line p-5">
          <h2 id={onboardTitle} className="font-semibold">
            Onboard business
          </h2>
          <button
            aria-label="Close onboarding"
            onClick={() => onboard.current?.close()}
            className="rounded p-1"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        {!result ? (
          <form onSubmit={submit} className="space-y-4 p-5">
            <p className="text-sm text-muted">
              Create a paused workspace and its owner’s invitation.
            </p>
            <fieldset disabled={busy} className="space-y-4">
              {[
                ["name", "Business name", "text"],
                ["ownerName", "Owner name", "text"],
                ["ownerEmail", "Owner email", "email"],
              ].map(([name, label, type]) => (
                <label key={name} className="block text-sm font-medium">
                  {label}
                  <input
                    name={name}
                    type={type}
                    required
                    maxLength={name === "ownerEmail" ? 254 : 100}
                    className="mt-1 block w-full rounded-lg border border-line bg-input p-2"
                  />
                </label>
              ))}
              <details>
                <summary className="cursor-pointer text-sm text-muted">
                  Daily limits
                </summary>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <label className="text-sm">
                    Model calls
                    <input
                      name="dailyCallLimit"
                      type="number"
                      min={1}
                      max={10000}
                      defaultValue={100}
                      required
                      className="mt-1 w-full rounded-lg border border-line bg-input p-2"
                    />
                  </label>
                  <label className="text-sm">
                    Reserved tokens
                    <input
                      name="dailyTokenLimit"
                      type="number"
                      min={1000}
                      max={100000000}
                      defaultValue={100000}
                      required
                      className="mt-1 w-full rounded-lg border border-line bg-input p-2"
                    />
                  </label>
                </div>
              </details>
              <button className="ui-button w-full px-4 py-2 text-sm">
                {busy ? "Creating workspace…" : "Create workspace & invitation"}
              </button>
            </fieldset>
            {error && (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            )}
          </form>
        ) : (
          <div className="space-y-4 p-5">
            <p className="flex items-center gap-2 font-medium">
              <Check size={18} className="text-accent" aria-hidden="true" />
              Workspace ready. Replies are paused.
            </p>
            <OwnerInviteDraft businessName={result.businessName} ownerName={result.ownerName}
              ownerEmail={result.ownerEmail} invitationUrl={result.url} />
            <input
              aria-label="Private owner invitation"
              readOnly
              value={result.url}
              className="w-full rounded-lg border border-line bg-input p-3 text-xs"
              onFocus={(e) => e.currentTarget.select()}
            />
            <button
              className="ui-button inline-flex items-center gap-2 px-4 py-2 text-sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(result.url);
                  setCopied(true);
                } catch {
                  setCopied(false);
                }
              }}
            >
              <Copy size={15} aria-hidden="true" />
              {copied ? "Copied" : "Copy invitation"}
            </button>
            <Link
              href={`/admin/businesses/${result.clientId}`}
              onClick={() => onboard.current?.close()}
              className="block text-sm text-accent"
            >
              Open business overview
            </Link>
            <button
              className="text-sm text-muted underline"
              onClick={() => {
                setResult(null);
                setCopied(false);
                requestId.current = null;
                try {
                  sessionStorage.removeItem("pronto.admin.onboardingRequest");
                } catch {}
                setError("");
              }}
            >
              Onboard another business
            </button>
          </div>
        )}
      </dialog>
    </>
  );
}
