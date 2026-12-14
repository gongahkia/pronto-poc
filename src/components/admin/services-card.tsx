import Link from "next/link";
import type { ServiceRow, ServiceTone } from "@/lib/service-health";
import { relativeAge } from "@/lib/service-health";

const toneClass: Record<ServiceTone, string> = {
  ok: "bg-success-bg text-success",
  warn: "bg-warning-bg text-warning",
  fail: "bg-danger-bg text-danger",
  idle: "bg-surface text-muted",
};
const toneDot: Record<ServiceTone, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  fail: "bg-danger",
  idle: "bg-muted",
};
const toneLabel: Record<ServiceTone, string> = {
  ok: "Healthy",
  warn: "Needs attention",
  fail: "Failing",
  idle: "No recent activity",
};

export function ServiceBadge({ tone, children }: { tone: ServiceTone; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${toneClass[tone]}`}>
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${toneDot[tone]}`} />
      <span className="sr-only">{toneLabel[tone]}: </span>
      {children}
    </span>
  );
}

function ServiceList({ rows }: { rows: ServiceRow[] }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {rows.map((row) => (
        <li key={row.key} className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-start sm:gap-4"
          data-service={row.key} data-tone={row.tone}>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:w-[22rem] sm:shrink-0">
            <span className="min-w-0 text-sm font-medium">
              {row.href ? (
                row.href.startsWith("#") ? (
                  <a className="text-accent" href={row.href}>{row.label}</a>
                ) : (
                  <Link className="text-accent" href={row.href}>{row.label}</Link>
                )
              ) : (
                row.label
              )}
            </span>
            <ServiceBadge tone={row.tone}>{row.status}</ServiceBadge>
          </div>
          <div className="min-w-0 text-sm text-muted">
            {row.details.length ? (
              row.key === "readiness" && row.tone === "fail" ? (
                <ul className="space-y-0.5">
                  {row.details.map((d) => <li key={d}>{d}</li>)}
                </ul>
              ) : (
                row.details.join(" · ")
              )
            ) : (
              "—"
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

const sectionHeading = "text-xs font-semibold uppercase tracking-wide text-muted";

/** General services first, then one section per business (sorted by name) with its own services. */
export function ServicesTable({ rows, checkedAt }: { rows: ServiceRow[]; checkedAt: Date }) {
  const general = rows.filter((row) => !row.business);
  const businesses = new Map<string, { id: string; name: string; rows: ServiceRow[] }>();
  for (const row of rows) {
    if (!row.business) continue;
    const entry = businesses.get(row.business.id) ?? { ...row.business, rows: [] };
    entry.rows.push(row);
    businesses.set(row.business.id, entry);
  }
  const sorted = [...businesses.values()].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="space-y-5">
      <p className="text-xs text-muted">
        Measured when this page loaded ({relativeAge(checkedAt, new Date())}); refreshes every 20 seconds.
      </p>
      <section aria-label="General services" className="space-y-2">
        <h3 className={sectionHeading}>General</h3>
        <ServiceList rows={general} />
      </section>
      {sorted.map((business) => (
        <section key={business.id} aria-label={business.name} className="space-y-2">
          <h3 className={sectionHeading}>
            <Link className="hover:text-foreground" href={`/admin/businesses/${business.id}`}>{business.name}</Link>
          </h3>
          <ServiceList rows={business.rows} />
        </section>
      ))}
    </div>
  );
}
