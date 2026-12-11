import { OnboardBusinessButton } from "@/components/admin/admin-tools";
import Link from "next/link";
import { requireConsoleOperator } from "@/lib/operator-console-auth";
import {
  consoleBusinesses,
  consoleOperations,
  consoleWork,
  consoleConnections,
  consoleInference,
} from "@/lib/operator-console";
import { Badge, Metric, Panel, dateLabel } from "@/components/admin/primitives";
import { ServiceLog } from "@/components/admin/service-log";
import { EnvironmentStatusDialog } from "@/components/admin/environment-status";
import { WorkList } from "@/components/admin/work-list";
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
  const [businesses, operations, work, connections, inference] =
    await Promise.all([
      consoleBusinesses(actor, q, page),
      consoleOperations(actor),
      consoleWork(actor),
      consoleConnections(actor),
      consoleInference(actor),
    ]);
  const queues = [
    ...operations.inbound,
    ...operations.outbound,
    ...operations.staff,
    ...operations.sources,
  ];
  const queued = queues
    .filter((row) => ["pending", "processing", "sending"].includes(row.status))
    .reduce((sum, row) => sum + Number(row.count), 0);
  const stopped = queues
    .filter((row) => ["failed", "uncertain", "dead"].includes(row.status))
    .reduce((sum, row) => sum + Number(row.count), 0);
  const stagingSetup = process.env.PRONTO_ENVIRONMENT === "staging" &&
    process.env.PRONTO_PILOT_STAGING_SETUP === "1";
  const workerNeedsAttention = !stagingSetup && !operations.workerFresh;
  return (
    <>
      <AutoRefresh />
      {(stopped > 0 ||
        operations.unacknowledgedErrors > 0 ||
        operations.stalledInbound > 0 ||
        workerNeedsAttention ||
        connections.some(
          (c) =>
            (c.last_health_status !== null &&
              c.last_health_status !== "healthy") ||
            c.connection_state === "revoked" ||
            c.connection_state === "expired" ||
            c.connection_state === "subscription_check_required" ||
            c.connection_state === "disconnected" ||
            c.connection_warning_expires_at !== null,
        ) ||
        inference.some((i) => i.status === "failed") ||
        work.some((w) => w.status === "failed")) && (
        <section
          id="attention"
          className="ui-panel space-y-4 border-warning p-5"
        >
          <h1 className="text-lg font-semibold">Needs attention</h1>
          <div className="flex flex-wrap gap-4 text-sm text-accent">
            {workerNeedsAttention && (
              <a href="#services">Check processing</a>
            )}
            {stopped > 0 && <a href="#stopped">{stopped} stopped jobs</a>}
            {operations.stalledInbound > 0 && (
              <a href="#work">{operations.stalledInbound} stalled jobs</a>
            )}
            {operations.unacknowledgedErrors > 0 && (
              <a href="#errors">
                {operations.unacknowledgedErrors >= 25
                  ? "25+"
                  : operations.unacknowledgedErrors}{" "}
                errors
              </a>
            )}
            {work.some((w) => w.kind === "source" && w.status === "failed") && (
              <a href="#work">Failed uploads</a>
            )}
            {connections
              .filter(
                (c) =>
                  (c.last_health_status !== null &&
                    c.last_health_status !== "healthy") ||
                  [
                    "revoked",
                    "expired",
                    "subscription_check_required",
                    "disconnected",
                  ].includes(c.connection_state ?? "") ||
                  c.connection_warning_expires_at !== null,
              )
              .map((c) => (
                <Link
                  key={c.id}
                  href={`/admin/businesses/${c.client_id}#channel-${c.id}`}
                >
                  {c.client_name} · Instagram
                  {c.connection_warning_expires_at &&
                    ` expires ${dateLabel(c.connection_warning_expires_at)}`}
                </Link>
              ))}
            {inference
              .filter((i) => i.status === "failed")
              .map((i) => (
                <Link
                  key={i.client_id}
                  href={`/admin/businesses/${i.client_id}#work`}
                >
                  {i.client_name} · AI replies
                </Link>
              ))}
          </div>
        </section>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <a href="#queued">
          <Metric label="Queued work" value={queued} />
        </a>
        <a href="#stopped">
          <Metric label="Stopped work" value={stopped} />
        </a>
        <a href={operations.errors.length ? "#errors" : "#services"}>
          <Metric
            label="Unacknowledged errors"
            value={
              operations.unacknowledgedErrors >= 25
                ? "25+"
                : operations.unacknowledgedErrors
            }
          />
        </a>
      </div>
      <section id="services" className="scroll-mt-6">
        <Panel title="Services" actions={
          <div className="flex flex-wrap gap-2">
            <EnvironmentStatusDialog />
            <ServiceLog />
          </div>
        }>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line">
                  <th className="py-3">Service</th>
                  <th>Status</th>
                  <th>Last observation</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-line">
                  <td className="py-3">Application</td>
                  <td>
                    <Badge>Responding</Badge>
                  </td>
                  <td>Now</td>
                </tr>
                <tr className="border-b border-line">
                  <td className="py-3">Database</td>
                  <td>
                    <Badge>Connected</Badge>
                  </td>
                  <td>Now</td>
                </tr>
                <tr className="border-b border-line">
                  <td className="py-3">
                    <a className="text-accent" href="#work">
                      Message processing
                    </a>
                  </td>
                  <td>
                    <Badge warning={workerNeedsAttention}>
                      {stagingSetup ? "Disabled for staging" : operations.workerFresh ? "Active" : "Check worker"}
                    </Badge>
                  </td>
                  <td>{stagingSetup ? "—" : dateLabel(operations.heartbeatAt)}</td>
                </tr>
                {inference.length === 0 && (
                  <tr className="border-b border-line">
                    <td className="py-3">AI replies</td>
                    <td>Not observed</td>
                    <td>—</td>
                  </tr>
                )}
                {inference.map((i) => (
                  <tr key={i.client_id} className="border-b border-line">
                    <td className="py-3">
                      <Link
                        className="text-accent"
                        href={`/admin/businesses/${i.client_id}#usage`}
                      >
                        AI · {i.client_name}
                      </Link>
                    </td>
                    <td>
                      <Badge warning={i.status === "failed"}>
                        {i.status === "answered"
                          ? "Last reply succeeded"
                          : "Last reply failed"}
                      </Badge>
                    </td>
                    <td>{dateLabel(i.created_at)}</td>
                  </tr>
                ))}
                {connections.length === 0 && (
                  <tr>
                    <td className="py-3">Instagram</td>
                    <td>Not connected</td>
                    <td>—</td>
                  </tr>
                )}
                {connections.map((c) => (
                  <tr key={c.id} className="border-b border-line">
                    <td className="py-3">
                      <Link
                        className="text-accent"
                        href={`/admin/businesses/${c.client_id}#channel-${c.id}`}
                      >
                        Instagram · {c.client_name}
                      </Link>
                    </td>
                    <td>
                      <Badge
                        warning={
                          (c.last_health_status !== null &&
                            c.last_health_status !== "healthy") ||
                          [
                            "expired",
                            "revoked",
                            "subscription_check_required",
                            "disconnected",
                          ].includes(c.connection_state ?? "") ||
                          c.connection_warning_expires_at !== null
                        }
                      >
                        {c.connection_state ?? c.status} ·{" "}
                        {c.last_health_status ?? "Not checked"}
                        {c.connection_warning_expires_at &&
                          ` · expires ${dateLabel(c.connection_warning_expires_at)}`}
                      </Badge>
                    </td>
                    <td>{dateLabel(c.last_health_check_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </section>
      <Panel title="Businesses" actions={<OnboardBusinessButton/>}>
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
          <p className="py-5 text-sm text-muted">No businesses found.</p>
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
      <section id="work" className="scroll-mt-6">
        <Panel title="Work">
          <div id="stopped" className="scroll-mt-6">
            <h3 className="mb-3 font-medium">Stopped work</h3>
            <WorkList
              items={work.filter((w) =>
                ["failed", "dead", "uncertain"].includes(w.status),
              )}
            />
          </div>
          <div id="queued" className="scroll-mt-6">
            <h3 className="mb-3 font-medium">Queued work</h3>
            <WorkList
              items={work.filter(
                (w) => !["failed", "dead", "uncertain"].includes(w.status),
              )}
            />
          </div>
          {!work.length && (
            <p className="text-sm text-muted">No queued or stopped work.</p>
          )}
          {work.length === 100 && (
            <p className="text-xs text-muted">
              Latest 100 jobs. Open a business for its work.
            </p>
          )}
        </Panel>
      </section>
      {operations.errors.length > 0 && (
        <section id="errors" className="scroll-mt-6">
          <Panel title="Errors">
            {operations.errors.map((error) => (
              <div
                id={`error-${error.id}`}
                key={error.id}
                className="border-b border-line py-3 text-sm"
              >
                <p>
                  {error.eventName} · {error.source}
                </p>
                <p className="text-xs text-muted">
                  {dateLabel(error.occurredAt)}
                </p>
                {error.clientId && (
                  <Link
                    className="text-accent"
                    href={`/admin/businesses/${error.clientId}#work`}
                  >
                    Affected business
                  </Link>
                )}
                <p className="font-mono text-xs text-muted">{error.id}</p>
              </div>
            ))}
          </Panel>
        </section>
      )}
    </>
  );
}
