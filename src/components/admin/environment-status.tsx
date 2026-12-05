"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ExternalLink, Layers, RefreshCw, X } from "lucide-react";
import type { EnvironmentStatus } from "@/lib/operator-environments";
import { Badge } from "@/components/badge";
import { dateLabel } from "./primitives";

const buttonStyle = "inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-medium hover:bg-surface disabled:opacity-50";
const runtimeMessages = {
  no_origin: "No app URL configured",
  invalid_origin: "Invalid app URL",
  no_response: "No status response. The app may be starting up.",
  wrong_environment: "This URL did not identify itself as this environment.",
};
const deployMessages = {
  not_configured: "Render tracking not configured",
  unavailable: "Render status unavailable",
  none: "No deploys recorded",
};

export function EnvironmentStatusDialog() {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [report, setReport] = useState<EnvironmentStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => () => request.current?.abort(), []);

  async function refresh() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch("/api/operator/console", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "environment_status" }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Environment status unavailable.");
      const data: EnvironmentStatus = await response.json();
      if (!controller.signal.aborted) setReport(data);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <>
      <button type="button" aria-haspopup="dialog" className={buttonStyle} onClick={() => {
        dialog.current?.showModal();
        setReport(null);
        void refresh();
      }}>
        <Layers size={16} aria-hidden="true" /> Environments
      </button>
      <dialog ref={dialog} aria-labelledby={title} onClose={() => request.current?.abort()}
        className="m-auto max-h-[85dvh] w-[calc(100%_-_2rem)] max-w-2xl overflow-auto rounded-xl border border-line bg-panel p-0 text-foreground shadow-2xl backdrop:bg-black/35">
        <div className="sticky top-0 flex flex-wrap items-center justify-between gap-3 border-b border-line bg-panel px-5 py-3">
          <h2 id={title} className="text-lg font-semibold">Environments</h2>
          <div className="flex items-center gap-2">
            <button type="button" className={buttonStyle} disabled={loading} onClick={() => void refresh()}>
              <RefreshCw size={16} aria-hidden="true" /> Refresh
            </button>
            <button type="button" aria-label="Close environments" autoFocus onClick={() => dialog.current?.close()}
              className="rounded-lg p-2 text-muted hover:bg-surface">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="space-y-3 p-5">
          {loading && <p role="status" className="text-sm text-muted">Checking environments…</p>}
          {failed && <p role="status" className="text-sm text-warning">Couldn’t refresh environment status.</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            {report?.environments.map(({ environment, origin, runtime, deployment }) => (
              <section key={environment} className="min-w-0 rounded-xl border border-line p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">{environment === "staging" ? "Preprod" : "Production"}</h3>
                  {origin && (
                    <div className="flex flex-wrap gap-x-3 gap-y-1">
                      {[["/admin", "Admin"], ["/client", "Client app"]].map(([path, label]) => (
                        <a key={path} href={`${origin}${path}`} target="_blank" rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                          {label} <ExternalLink size={12} aria-hidden="true" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
                <dl className="space-y-2 text-sm">
                  {runtime.state === "checked" ? (
                    <>
                      <StatusRow label="Application" value={runtime.application} tone={runtime.application === "Responding" ? "green" : "amber"} />
                      <StatusRow label="Database" value={runtime.database} tone={runtime.database === "Connected" ? "green" : runtime.database === "Unavailable" ? "amber" : "neutral"} />
                      <StatusRow label="Processing" value={runtime.processing} tone={runtime.processing === "Ready" ? "green" : runtime.processing === "Needs attention" ? "amber" : "neutral"} />
                      {runtime.revision && (
                        <div className="flex items-baseline justify-between gap-2">
                          <dt className="text-muted">Running commit</dt>
                          <dd><code title={runtime.revision}>{runtime.revision.slice(0, 7)}</code></dd>
                        </div>
                      )}
                    </>
                  ) : (
                    <div>
                      <dt className="sr-only">Application</dt>
                      <dd className={runtime.state === "no_origin" ? "text-muted" : "text-warning"}>{runtimeMessages[runtime.state]}</dd>
                    </div>
                  )}
                </dl>
                <dl className="mt-2 border-t border-line pt-2 text-sm">
                  {deployment.state === "checked" ? (
                    <StatusRow label="Latest deploy" value={deployment.label} tone={deployment.label === "Live" ? "green" : deployment.warning ? "amber" : "neutral"} detail={
                      <>
                        {deployment.revision && <><code title={deployment.revision}>{deployment.revision.slice(0, 7)}</code> · </>}
                        <time dateTime={deployment.createdAt}>{dateLabel(deployment.createdAt)}</time>
                      </>
                    } />
                  ) : (
                    <>
                      <dt className="text-muted">Latest deploy</dt>
                      <dd className="text-xs text-muted">{deployMessages[deployment.state]}</dd>
                    </>
                  )}
                </dl>
              </section>
            ))}
          </div>
          {report && (
            <p className="text-xs text-muted">
              Checked <time dateTime={report.checkedAt}>{dateLabel(report.checkedAt)}</time>
            </p>
          )}
        </div>
      </dialog>
    </>
  );
}

function StatusRow({ label, value, tone, detail }: { label: string; value: string; tone: "green" | "amber" | "neutral"; detail?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right">
        <Badge tone={tone}>{value}</Badge>
        {detail && <div className="mt-1 text-xs text-muted">{detail}</div>}
      </dd>
    </div>
  );
}
