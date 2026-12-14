import type { SessionUser } from "@/lib/auth";
import { getPool, query } from "@/lib/db";
import { assertConsoleOperator } from "@/lib/operator-console";
import { runReadinessChecks, type ReadinessCheck } from "@/lib/readiness";

// Operator console "Services" card. Every row is measured when the page renders (the page
// refreshes every 20 seconds); nothing here is a fixed label. Operational counts, timings and
// reason codes only: never message bodies, customer identifiers or provider error text.

export type ServiceTone = "ok" | "warn" | "fail" | "idle";
export type ServiceRow = {
  key: string;
  label: string;
  href?: string;
  tone: ServiceTone;
  status: string;
  details: string[];
  observedAt: Date | null;
  /** Set for per-business rows; the Services card groups by it. */
  business?: { id: string; name: string };
};

type QueueRow = { status: string; count: string; oldest_at: Date | null };

export type ServiceHealthInput = {
  now: Date;
  application: { commit: string | null; startedAt: Date; environment: string };
  database: { ok: boolean; latencyMs: number | null; latestMigration: string | null };
  readiness: ReadinessCheck[];
  processing: {
    disabled: boolean;
    heartbeatAt: Date | null;
    queues: QueueRow[];
  };
  ai: Array<{
    client_id: string;
    client_name: string;
    replies_24h: number;
    failed_24h: number;
    median_latency_ms: number | null;
    last_status: string | null;
    last_at: Date | null;
    last_failure_reason: string | null;
    last_failure_at: Date | null;
  }>;
  instagram: Array<{
    id: string;
    client_id: string;
    client_name: string;
    status: string;
    connection_state: string | null;
    last_health_status: string | null;
    last_health_check_at: Date | null;
    connection_warning_expires_at: string | null;
    last_inbound_at: Date | null;
  }>;
};

export const DATABASE_SLOW_MS = 500;
export const QUEUE_STALE_MS = 5 * 60_000;
export const WORKER_STALE_MS = 60_000;
export const INSTAGRAM_QUIET_MS = 3 * 24 * 60 * 60_000;
const QUEUED = ["pending", "processing", "sending"];
const STOPPED = ["failed", "uncertain", "dead"];
const BROKEN_CONNECTIONS = ["expired", "revoked", "disconnected"];

export function relativeAge(from: Date | string | null, now: Date): string {
  if (!from) return "never";
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(from).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function sum(rows: QueueRow[], statuses: string[]) {
  return rows.filter((r) => statuses.includes(r.status)).reduce((n, r) => n + Number(r.count), 0);
}

export function buildServiceRows(input: ServiceHealthInput): ServiceRow[] {
  const { now } = input;
  const rows: ServiceRow[] = [];

  const app = input.application;
  rows.push({
    key: "application",
    label: "Application",
    tone: "ok",
    status: "Responding",
    details: [
      app.commit ? `Commit ${app.commit.slice(0, 7)}` : "Commit not reported",
      `Started ${relativeAge(app.startedAt, now)}`,
      app.environment,
    ],
    observedAt: now,
  });

  const db = input.database;
  rows.push({
    key: "database",
    label: "Database",
    tone: !db.ok ? "fail" : (db.latencyMs ?? 0) > DATABASE_SLOW_MS ? "warn" : "ok",
    status: !db.ok ? "Unavailable" : (db.latencyMs ?? 0) > DATABASE_SLOW_MS ? "Slow" : "Connected",
    details: [
      ...(db.latencyMs !== null ? [`${db.latencyMs} ms round trip`] : []),
      ...(db.latestMigration ? [`Migration ${db.latestMigration.replace(/\.sql$/, "")}`] : []),
    ],
    observedAt: now,
  });

  const failing = input.readiness.filter((c) => c.status === "fail");
  rows.push({
    key: "readiness",
    label: "Readiness",
    tone: failing.length ? "fail" : "ok",
    status: failing.length ? `${failing.length} check${failing.length === 1 ? "" : "s"} failing` : "Ready",
    details: failing.length
      ? failing.map((c) => `${c.name}: ${c.detail}`)
      : [`${input.readiness.length} checks passing`],
    observedAt: now,
  });

  const p = input.processing;
  if (p.disabled) {
    rows.push({ key: "processing", label: "Message processing", href: "#work", tone: "idle",
      status: "Disabled for staging", details: [], observedAt: null });
  } else {
    const heartbeatAge = p.heartbeatAt ? now.getTime() - new Date(p.heartbeatAt).getTime() : Infinity;
    const queued = sum(p.queues, QUEUED);
    const stopped = sum(p.queues, STOPPED);
    const oldest = p.queues
      .filter((r) => QUEUED.includes(r.status) && r.oldest_at)
      .map((r) => new Date(r.oldest_at as Date).getTime())
      .sort((a, b) => a - b)[0];
    const backlog = oldest !== undefined && now.getTime() - oldest > QUEUE_STALE_MS;
    const stale = heartbeatAge >= WORKER_STALE_MS;
    rows.push({
      key: "processing",
      label: "Message processing",
      href: "#work",
      tone: stale ? "fail" : stopped > 0 || backlog ? "warn" : "ok",
      status: stale ? "Worker not responding" : stopped > 0 ? `${stopped} stopped` : backlog ? "Backlog" : "Active",
      details: [
        `Heartbeat ${relativeAge(p.heartbeatAt, now)}`,
        `${queued} queued`,
        ...(oldest !== undefined ? [`oldest ${relativeAge(new Date(oldest), now)}`] : []),
        ...(stopped > 0 ? [`${stopped} stopped`] : []),
      ],
      observedAt: p.heartbeatAt,
    });
  }

  if (input.ai.length === 0) {
    rows.push({ key: "ai", label: "AI replies", tone: "idle", status: "Not observed", details: [], observedAt: null });
  }
  for (const a of input.ai) {
    const lastFailed = a.last_status === "failed";
    const successRate = a.replies_24h ? Math.round(((a.replies_24h - a.failed_24h) / a.replies_24h) * 100) : null;
    rows.push({
      key: `ai-${a.client_id}`,
      label: "AI replies",
      business: { id: a.client_id, name: a.client_name },
      href: `/admin/businesses/${a.client_id}#usage`,
      tone: lastFailed ? "fail" : a.failed_24h > 0 ? "warn" : a.replies_24h === 0 ? "idle" : "ok",
      status: lastFailed ? "Last reply failed" : a.replies_24h === 0 ? "No replies in 24h" : `${successRate}% succeeded`,
      details: [
        `${a.replies_24h} repl${a.replies_24h === 1 ? "y" : "ies"} in 24h`,
        ...(a.median_latency_ms !== null ? [`median ${(a.median_latency_ms / 1000).toFixed(1)}s`] : []),
        ...(a.last_failure_at
          ? [`last failure ${relativeAge(a.last_failure_at, now)}${a.last_failure_reason ? ` (${a.last_failure_reason})` : ""}`]
          : []),
      ],
      observedAt: a.last_at,
    });
  }

  if (input.instagram.length === 0) {
    rows.push({ key: "instagram", label: "Instagram", tone: "idle", status: "Not connected", details: [], observedAt: null });
  }
  for (const c of input.instagram) {
    const state = c.connection_state ?? c.status;
    const broken = BROKEN_CONNECTIONS.includes(state);
    const warned = (c.last_health_status !== null && c.last_health_status !== "healthy") ||
      state === "subscription_check_required" || c.connection_warning_expires_at !== null;
    const quiet = c.last_inbound_at !== null && now.getTime() - new Date(c.last_inbound_at).getTime() > INSTAGRAM_QUIET_MS;
    rows.push({
      key: `instagram-${c.id}`,
      label: "Instagram",
      business: { id: c.client_id, name: c.client_name },
      href: `/admin/businesses/${c.client_id}#channel-${c.id}`,
      tone: broken ? "fail" : warned ? "warn" : quiet || c.last_health_status === null ? "idle" : "ok",
      status: `${state} · ${c.last_health_status ?? "not checked"}`,
      details: [
        `Last message received ${relativeAge(c.last_inbound_at, now)}`,
        `health checked ${relativeAge(c.last_health_check_at, now)}`,
        ...(c.connection_warning_expires_at
          ? [`token expires ${new Date(c.connection_warning_expires_at).toLocaleDateString("en-SG", { timeZone: "Asia/Singapore", dateStyle: "medium" })}`]
          : []),
      ],
      observedAt: c.last_health_check_at,
    });
  }
  return rows;
}

async function measureDatabase(): Promise<ServiceHealthInput["database"]> {
  const started = performance.now();
  try {
    await getPool().query("select 1");
  } catch {
    return { ok: false, latencyMs: null, latestMigration: null };
  }
  const latencyMs = Math.round(performance.now() - started);
  let latestMigration: string | null = null;
  try {
    latestMigration = (await query<{ filename: string }>(
      "select filename from schema_migrations order by filename desc limit 1",
    )).rows[0]?.filename ?? null;
  } catch {
    // The runtime role may not be able to read migration history; latency is still meaningful.
  }
  return { ok: true, latencyMs, latestMigration };
}

export async function consoleServiceHealth(
  actor: SessionUser,
  processing: { heartbeatAt: Date | null; queues: QueueRow[]; disabled: boolean },
): Promise<{ checkedAt: Date; rows: ServiceRow[] }> {
  assertConsoleOperator(actor);
  const [database, readiness, ai, instagram] = await Promise.all([
    measureDatabase(),
    runReadinessChecks(),
    query<ServiceHealthInput["ai"][number]>(
      `select c.id client_id,c.name client_name,
         count(t.id) filter (where t.created_at>now()-interval '24 hours')::int replies_24h,
         count(t.id) filter (where t.created_at>now()-interval '24 hours' and t.status='failed')::int failed_24h,
         (percentile_cont(0.5) within group (order by t.latency_ms) filter (where t.created_at>now()-interval '24 hours'))::int median_latency_ms,
         (array_agg(t.status order by t.created_at desc,t.id desc))[1] last_status,
         max(t.created_at) last_at,
         (array_agg(t.reason_code order by t.created_at desc,t.id desc) filter (where t.status='failed'))[1] last_failure_reason,
         max(t.created_at) filter (where t.status='failed') last_failure_at
       from agent_traces t join clients c on c.id=t.client_id
       where t.status in ('answered','failed') and t.response_provider is not null and t.response_provider<>'mock'
       group by c.id,c.name order by c.name limit 100`,
    ),
    query<ServiceHealthInput["instagram"][number]>(
      `select ch.id,ch.client_id,c.name client_name,ch.status,ch.settings->>'connectionState' connection_state,
         ch.last_health_status,ch.last_health_check_at,
         case when ch.status<>'disabled' then ch.settings->'connectionWarning'->>'expiresAt' end connection_warning_expires_at,
         (select max(j.created_at) from inbound_jobs j where j.client_id=ch.client_id and j.channel_id=ch.id) last_inbound_at
       from channels ch join clients c on c.id=ch.client_id where ch.kind='instagram'
       order by ch.last_health_check_at desc nulls last,ch.id limit 100`,
    ),
  ]);
  const now = new Date();
  return {
    checkedAt: now,
    rows: buildServiceRows({
      now,
      application: {
        commit: process.env.RENDER_GIT_COMMIT ?? null,
        startedAt: new Date(now.getTime() - process.uptime() * 1000),
        environment: process.env.PRONTO_ENVIRONMENT ?? process.env.NODE_ENV ?? "unknown",
      },
      database,
      readiness,
      processing,
      ai: ai.rows,
      instagram: instagram.rows,
    }),
  };
}
