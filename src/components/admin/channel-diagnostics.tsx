"use client";
import Image from "next/image";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Radio, RefreshCw } from "lucide-react";
import { Badge, Panel, dateLabel } from "./primitives";
type Connection = {
  id: string;
  name: string;
  kind: string;
  status: string;
  external_id: string | null;
  connection_state: string | null;
  last_health_status: string | null;
  last_health_check_at: Date | string | null;
  last_inbound_at?: Date | string | null;
  last_outbound_at?: Date | string | null;
};
export function ChannelDiagnostics({
  clientId,
  channels,
}: {
  clientId: string;
  channels: Connection[];
}) {
  const router = useRouter();
  const [polling, setPolling] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState("");
  const ids = channels.map((c) => c.id).join(",");
  useEffect(() => {
    const abort = new AbortController();
    let running = false;
    async function poll() {
      if (running) return;
      if (
        document.visibilityState !== "visible" ||
        document.querySelector("dialog[open]")
      )
        return;
      running = true;
      setNow(Date.now());
      setPolling(true);
      setError("");
      try {
        for (const id of ids.split(",").filter(Boolean)) {
          const response = await fetch("/api/operator/console", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "poll_health", clientId, id }),
            signal: abort.signal,
          });
          if (!response.ok)
            throw Error(
              "Connection update unavailable. Retrying automatically.",
            );
        }
        if (!abort.signal.aborted) router.refresh();
      } catch (e) {
        if (!abort.signal.aborted)
          setError(
            e instanceof Error ? e.message : "Connection update unavailable.",
          );
      } finally {
        running = false;
        if (!abort.signal.aborted) setPolling(false);
      }
    }
    if (ids) void poll();
    const interval = setInterval(() => void poll(), 60000);
    return () => {
      abort.abort();
      clearInterval(interval);
    };
  }, [clientId, ids, router]);
  return (
    <Panel id="connections" title="Connections">
      <div className="flex items-center gap-2 text-xs text-muted">
        <RefreshCw
          size={13}
          className={polling ? "animate-spin" : ""}
          aria-hidden="true"
        />
        {polling ? "Checking connections…" : "Updates every minute while open"}
      </div>
      {error && (
        <p role="status" className="text-sm text-warning">
          {error}
        </p>
      )}
      {!channels.length && (
        <p className="text-sm text-muted">No account connected.</p>
      )}
      {channels.map((channel) => {
        const fresh =
          channel.last_health_check_at &&
          now - new Date(channel.last_health_check_at).getTime() < 120000;
        const operational =
          channel.last_health_status === "healthy" &&
          fresh &&
          channel.connection_state === "connected";
        const status = operational
          ? "Connected"
          : !fresh
            ? "Awaiting check"
            : channel.last_health_status === "healthy"
              ? "Setup needed"
              : "Needs attention";
        return (
          <article
            id={`channel-${channel.id}`}
            key={channel.id}
            className="scroll-mt-6 rounded-xl border border-line p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {channel.kind === "instagram" ? (
                  <Image
                    src="/channel-icons/instagram.png"
                    width={36}
                    height={36}
                    alt="Instagram"
                  />
                ) : (
                  <Radio size={24} aria-hidden="true" />
                )}
                <div>
                  <h3 className="font-semibold">{channel.name}</h3>
                  <p className="text-xs text-muted">
                    {channel.external_id ?? "No account selected"}
                  </p>
                </div>
              </div>
              <Badge warning={!operational}>{status}</Badge>
            </div>
            <dl className="mt-4 grid gap-4 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-muted">Last checked</dt>
                <dd className="mt-1">
                  {dateLabel(channel.last_health_check_at)}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Last incoming message</dt>
                <dd className="mt-1">
                  {dateLabel(channel.last_inbound_at ?? null)}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Last reply delivered</dt>
                <dd className="mt-1">
                  {dateLabel(channel.last_outbound_at ?? null)}
                </dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-muted">
              Replies{" "}
              {channel.status === "active" ? "activated" : "not activated"}
            </p>
          </article>
        );
      })}
    </Panel>
  );
}
