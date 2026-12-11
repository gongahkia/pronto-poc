import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ query: vi.fn(), getPool: vi.fn() }));
vi.mock("@/lib/operator-console", () => ({ assertConsoleOperator: vi.fn() }));
vi.mock("@/lib/readiness", () => ({ runReadinessChecks: vi.fn() }));

import { buildServiceRows, relativeAge, type ServiceHealthInput } from "@/lib/service-health";

const now = new Date("2026-12-11T07:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

function input(overrides: Partial<ServiceHealthInput> = {}): ServiceHealthInput {
  return {
    now,
    application: { commit: "0173cc892c826eb8", startedAt: ago(3_600_000), environment: "staging" },
    database: { ok: true, latencyMs: 12, latestMigration: "074_meta_data_deletion_requests.sql" },
    readiness: [{ name: "Database", status: "pass", detail: "Database is reachable." }],
    processing: { disabled: false, heartbeatAt: ago(8_000), queues: [] },
    ai: [],
    instagram: [],
    ...overrides,
  };
}
const row = (rows: ReturnType<typeof buildServiceRows>, key: string) => rows.find((r) => r.key === key)!;

describe("relativeAge", () => {
  it("formats seconds, minutes, hours and days", () => {
    expect(relativeAge(ago(8_000), now)).toBe("8s ago");
    expect(relativeAge(ago(5 * 60_000), now)).toBe("5m ago");
    expect(relativeAge(ago(3 * 3_600_000), now)).toBe("3h ago");
    expect(relativeAge(ago(5 * 86_400_000), now)).toBe("5d ago");
    expect(relativeAge(null, now)).toBe("never");
  });
});

describe("buildServiceRows", () => {
  it("reports the deployed commit, database latency and latest migration", () => {
    const rows = buildServiceRows(input());
    expect(row(rows, "application").details).toEqual(["Commit 0173cc8", "Started 1h ago", "staging"]);
    expect(row(rows, "database")).toMatchObject({ tone: "ok", status: "Connected",
      details: ["12 ms round trip", "Migration 074_meta_data_deletion_requests"] });
  });

  it("marks a slow or unreachable database", () => {
    expect(row(buildServiceRows(input({ database: { ok: true, latencyMs: 900, latestMigration: null } })), "database"))
      .toMatchObject({ tone: "warn", status: "Slow" });
    expect(row(buildServiceRows(input({ database: { ok: false, latencyMs: null, latestMigration: null } })), "database"))
      .toMatchObject({ tone: "fail", status: "Unavailable" });
  });

  it("names each failing readiness check", () => {
    const r = row(buildServiceRows(input({ readiness: [
      { name: "Database", status: "pass", detail: "ok" },
      { name: "Private pilot", status: "fail", detail: "Stopped work: 2; connection issues: 0; allowances reached: 0." },
    ] })), "readiness");
    expect(r).toMatchObject({ tone: "fail", status: "1 check failing" });
    expect(r.details).toEqual(["Private pilot: Stopped work: 2; connection issues: 0; allowances reached: 0."]);
  });

  it("flags a stale worker, stopped jobs and an old backlog", () => {
    expect(row(buildServiceRows(input({ processing: { disabled: false, heartbeatAt: ago(120_000), queues: [] } })), "processing"))
      .toMatchObject({ tone: "fail", status: "Worker not responding" });
    expect(row(buildServiceRows(input({ processing: { disabled: false, heartbeatAt: ago(5_000),
      queues: [{ status: "dead", count: "2", oldest_at: ago(60_000) }] } })), "processing"))
      .toMatchObject({ tone: "warn", status: "2 stopped" });
    const backlog = row(buildServiceRows(input({ processing: { disabled: false, heartbeatAt: ago(5_000),
      queues: [{ status: "pending", count: "4", oldest_at: ago(10 * 60_000) }] } })), "processing");
    expect(backlog).toMatchObject({ tone: "warn", status: "Backlog" });
    expect(backlog.details).toEqual(["Heartbeat 5s ago", "4 queued", "oldest 10m ago"]);
  });

  it("shows processing as idle when disabled for staging setup", () => {
    expect(row(buildServiceRows(input({ processing: { disabled: true, heartbeatAt: null, queues: [] } })), "processing"))
      .toMatchObject({ tone: "idle", status: "Disabled for staging" });
  });

  it("summarises AI replies over 24 hours", () => {
    const base = { client_id: "c1", client_name: "Cafe", median_latency_ms: 1800, last_at: ago(60_000),
      last_failure_reason: null, last_failure_at: null };
    const healthy = row(buildServiceRows(input({ ai: [{ ...base, replies_24h: 10, failed_24h: 0, last_status: "answered" }] })), "ai-c1");
    expect(healthy).toMatchObject({ tone: "ok", status: "100% succeeded" });
    expect(healthy.details).toEqual(["10 replies in 24h", "median 1.8s"]);
    const flaky = row(buildServiceRows(input({ ai: [{ ...base, replies_24h: 4, failed_24h: 1, last_status: "answered",
      last_failure_reason: "provider_timeout", last_failure_at: ago(2 * 3_600_000) }] })), "ai-c1");
    expect(flaky).toMatchObject({ tone: "warn", status: "75% succeeded" });
    expect(flaky.details).toContain("last failure 2h ago (provider_timeout)");
    expect(row(buildServiceRows(input({ ai: [{ ...base, replies_24h: 1, failed_24h: 1, last_status: "failed" }] })), "ai-c1"))
      .toMatchObject({ tone: "fail", status: "Last reply failed" });
    expect(row(buildServiceRows(input({ ai: [{ ...base, replies_24h: 0, failed_24h: 0, median_latency_ms: null,
      last_status: "answered", last_at: ago(5 * 86_400_000) }] })), "ai-c1"))
      .toMatchObject({ tone: "idle", status: "No replies in 24h" });
  });

  it("shows Instagram connection health, last inbound message and token expiry", () => {
    const base = { id: "ch1", client_id: "c1", client_name: "Cafe", status: "active", connection_state: "connected",
      last_health_status: "healthy", last_health_check_at: ago(30_000), connection_warning_expires_at: null,
      last_inbound_at: ago(2 * 3_600_000) };
    const ok = row(buildServiceRows(input({ instagram: [base] })), "instagram-ch1");
    expect(ok).toMatchObject({ tone: "ok", status: "connected · healthy" });
    expect(ok.details).toEqual(["Last message received 2h ago", "health checked 30s ago"]);
    expect(row(buildServiceRows(input({ instagram: [{ ...base, last_inbound_at: ago(4 * 86_400_000) }] })), "instagram-ch1").tone)
      .toBe("idle");
    expect(row(buildServiceRows(input({ instagram: [{ ...base, connection_warning_expires_at: "2026-12-20T00:00:00Z" }] })), "instagram-ch1"))
      .toMatchObject({ tone: "warn" });
    expect(row(buildServiceRows(input({ instagram: [{ ...base, connection_state: "revoked" }] })), "instagram-ch1").tone)
      .toBe("fail");
  });

  it("shows placeholder rows when nothing is observed", () => {
    const rows = buildServiceRows(input());
    expect(row(rows, "ai")).toMatchObject({ tone: "idle", status: "Not observed" });
    expect(row(rows, "instagram")).toMatchObject({ tone: "idle", status: "Not connected" });
  });
});
