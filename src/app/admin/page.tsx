import Link from "next/link";
import { requireConsoleOperator } from "@/lib/operator-console-auth";
import { consoleBusinesses, consoleOperations } from "@/lib/operator-console";
import { Badge, Metric, Panel, dateLabel } from "@/components/admin/primitives";
import { AutoRefresh } from "@/components/auto-refresh";
export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const actor = await requireConsoleOperator();
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.slice(0, 100) : "";
  const page = Math.max(
    1,
    Math.min(10000, Number.parseInt(params.page ?? "1", 10) || 1),
  );
  const [businesses, operations] = await Promise.all([
    consoleBusinesses(actor, q, page),
    consoleOperations(actor),
  ]);
  const queues = [
    ...operations.inbound,
    ...operations.outbound,
    ...operations.staff,
  ];
  const queued = queues
    .filter((row) => ["pending", "processing", "sending"].includes(row.status))
    .reduce((sum, row) => sum + Number(row.count), 0);
  const stopped = queues
    .filter((row) => ["failed", "uncertain", "dead"].includes(row.status))
    .reduce((sum, row) => sum + Number(row.count), 0);
  return (
    <>
      <AutoRefresh />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Pilot operations</h1>
          <p className="mt-2 text-sm text-muted">
            Business readiness, daily allowances and delivery health.
          </p>
        </div>
        <Link
          href="/admin/businesses/new"
          className="ui-button px-4 py-2 text-sm"
        >
          Add business
        </Link>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label="Worker"
          value={operations.workerFresh ? "Reporting" : "Needs checking"}
          detail={`Last heartbeat: ${dateLabel(operations.heartbeatAt)}`}
        />
        <Metric
          label="Queued work"
          value={queued}
          detail={`${operations.stalledInbound} expired inbound leases`}
        />
        <Metric
          label="Stopped deliveries"
          value={stopped}
          detail="Includes failures, uncertain sends and exhausted jobs"
        />
        <Metric
          label="Unacknowledged errors"
          value={
            operations.unacknowledgedErrors >= 25
              ? "25+"
              : operations.unacknowledgedErrors
          }
          detail="Inspect sanitized logs through the operator CLI"
        />
      </div>
      <Panel
        title="Businesses"
        description="Allowances below are conservative UTC-day reservations, including unsuccessful model calls."
      >
        <form method="get" className="flex gap-2">
          <label className="sr-only" htmlFor="business-search">
            Search businesses
          </label>
          <input
            id="business-search"
            name="q"
            defaultValue={q}
            maxLength={100}
            placeholder="Search by business name"
            className="min-w-0 flex-1 rounded-lg border border-line bg-input px-3 py-2 text-sm"
          />
          <button className="ui-button px-4 py-2 text-sm">Search</button>
        </form>
        <div className="grid gap-3 md:grid-cols-2">
          {businesses.slice(0, 50).map((b) => (
            <Link
              key={b.id}
              href={`/admin/businesses/${b.id}`}
              className="min-w-0 rounded-xl border border-line p-4 hover:bg-surface"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{b.name}</h3>
                <Badge warning={b.attention > 0}>
                  {b.attention
                    ? `${b.attention} need attention`
                    : b.paused === null
                      ? "Setup needed"
                      : b.paused
                        ? "Paused"
                        : "Replies enabled"}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-muted">
                {b.slug} · {b.status} · {b.active_channels}/{b.connections}{" "}
                channels active
              </p>
              <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <p>
                  {b.calls.toLocaleString()} /{" "}
                  {b.daily_call_limit?.toLocaleString() ?? "—"}
                  <span className="block text-xs text-muted">
                    Calls reserved today
                  </span>
                </p>
                <p>
                  {Number(b.reserved_tokens).toLocaleString()} /{" "}
                  {b.daily_token_limit
                    ? Number(b.daily_token_limit).toLocaleString()
                    : "—"}
                  <span className="block text-xs text-muted">
                    Tokens reserved today
                  </span>
                </p>
              </div>
            </Link>
          ))}
        </div>
        {businesses.length === 0 && (
          <p className="py-5 text-sm text-muted">
            No businesses found. Add a confirmed pilot business when ready.
          </p>
        )}
        <div className="flex gap-5 text-sm text-accent">
          {page > 1 && (
            <Link href={`/admin?q=${encodeURIComponent(q)}&page=${page - 1}`}>
              Previous
            </Link>
          )}
          {businesses.length > 50 && (
            <Link href={`/admin?q=${encodeURIComponent(q)}&page=${page + 1}`}>
              Next
            </Link>
          )}
        </div>
      </Panel>
    </>
  );
}
