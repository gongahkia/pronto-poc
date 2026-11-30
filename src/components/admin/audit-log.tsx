"use client";
import { useState } from "react";
import { Search, ShieldCheck } from "lucide-react";
import { Panel, dateLabel } from "./primitives";
type Event = {
  id: string;
  action: string;
  target_type: string;
  actor_name: string | null;
  created_at: Date | string;
};
export function AuditLog({ events }: { events: Event[] }) {
  const [search, setSearch] = useState("");
  const [action, setAction] = useState("");
  const filtered = events.filter(
    (e) =>
      (!action || e.action === action) &&
      `${e.action} ${e.actor_name ?? "System"} ${e.target_type}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  return (
    <Panel id="audit" title="Audit log">
      <div className="flex flex-wrap gap-3">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-line px-3">
          <Search size={16} className="text-muted" aria-hidden="true" />
          <input
            aria-label="Search audit log"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search actions or people"
            className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none"
          />
        </label>
        <select
          aria-label="Filter audit action"
          value={action}
          onChange={(e) => setAction(e.target.value)}
          className="rounded-lg border border-line bg-input px-3 py-2 text-sm"
        >
          <option value="">All actions</option>
          {[...new Set(events.map((e) => e.action))].map((a) => (
            <option key={a} value={a}>
              {a.replace(/[._]/g, " ")}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-muted">
        {filtered.length} of {events.length} recent events
      </p>
      <ol className="divide-y divide-line">
        {filtered.map((event) => (
          <li key={event.id} className="flex items-start gap-3 py-4">
            <span className="rounded-full bg-surface p-2 text-muted">
              <ShieldCheck size={16} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap justify-between gap-2">
                <p className="text-sm font-medium capitalize">
                  {event.action.replace(/[._]/g, " ")}
                </p>
                <time className="text-xs text-muted">
                  {dateLabel(event.created_at)}
                </time>
              </div>
              <p className="mt-1 text-xs text-muted">
                {event.actor_name ?? "System"} · {event.target_type}
              </p>
              <details className="mt-2 text-xs text-muted">
                <summary className="cursor-pointer">Event details</summary>
                <p className="mt-2 break-all font-mono">
                  {event.action}
                  <br />
                  {event.id}
                </p>
              </details>
            </div>
          </li>
        ))}
      </ol>
      {!filtered.length && (
        <p className="py-4 text-sm text-muted">No matching activity.</p>
      )}
    </Panel>
  );
}
