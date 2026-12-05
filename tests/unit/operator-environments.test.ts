import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEnvironmentStatus } from "@/lib/operator-environments";

const preprod = "https://pronto-preprod.example.com";
const prod = "https://pronto-prod.example.com";
const running = "a".repeat(40);
const attempted = "b".repeat(40);
const status = (environment: string, options = { setupMode: false, databaseUp: true }) => Response.json({
  status: options.databaseUp ? "operational" : "unavailable",
  revision: running,
  pilot: { environment, setupMode: options.setupMode },
  checks: [{ id: "database", state: options.databaseUp ? "ok" : "error" }],
}, { status: options.databaseUp ? 200 : 503 });

beforeEach(() => {
  for (const name of ["PRONTO_ADMIN_STAGING_ORIGIN", "PRONTO_ADMIN_PRODUCTION_ORIGIN",
    "PRONTO_ADMIN_STAGING_RENDER_SERVICE_ID", "PRONTO_ADMIN_PRODUCTION_RENDER_SERVICE_ID", "PRONTO_RENDER_DEPLOYS_READ_KEY"])
    vi.stubEnv(name, "");
  vi.stubEnv("PRONTO_ENVIRONMENT", "staging");
  vi.stubEnv("APP_BASE_URL", preprod);
  vi.stubEnv("RENDER_SERVICE_ID", "srv-preprod");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("pilot environment monitoring", () => {
  it("detects setup mode and an unconfigured production without a Render credential", async () => {
    const fetcher = vi.fn().mockResolvedValue(status("staging", { setupMode: true, databaseUp: true }));
    vi.stubGlobal("fetch", fetcher);
    expect((await getEnvironmentStatus()).environments).toEqual([
      { environment: "staging", origin: preprod, runtime: { state: "checked", application: "Responding", database: "Connected", processing: "Setup mode", revision: running, adminUrl: `${preprod}/admin#services` }, deployment: { state: "not_configured" } },
      { environment: "production", origin: null, runtime: { state: "no_origin" }, deployment: { state: "not_configured" } },
    ]);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${preprod}/api/status`, expect.objectContaining({ cache: "no-store", redirect: "error" }));
  });

  it("distinguishes an unsuccessful deploy from the running app and keeps the key on Render requests", async () => {
    vi.stubEnv("PRONTO_ADMIN_PRODUCTION_ORIGIN", prod);
    vi.stubEnv("PRONTO_RENDER_DEPLOYS_READ_KEY", "deploy-read-secret");
    const renderDeployUrl = "https://api.render.com/v1/services/srv-preprod/deploys?limit=10";
    const fetcher = vi.fn(async (url: string) => {
      if (url === `${preprod}/api/status`) return status("staging");
      if (url === `${preprod}/api/readiness`) return Response.json({ status: "ready" });
      if (url === `${prod}/api/status`) return status("production", { setupMode: false, databaseUp: false });
      if (url === `${prod}/api/readiness`) return Response.json({ status: "not_ready" }, { status: 503 });
      if (url === renderDeployUrl) return Response.json([
        { deploy: { status: "live", commit: { id: running }, createdAt: "2026-12-04T00:00:00Z" } },
        { deploy: { status: "build_failed", commit: { id: attempted, message: "PRIVATE" }, createdAt: "2026-12-05T00:00:00Z" } },
      ]);
      throw new Error("Unexpected request");
    });
    vi.stubGlobal("fetch", fetcher);
    const report = await getEnvironmentStatus();
    expect(report.environments).toMatchObject([
      { runtime: { application: "Responding", database: "Connected", processing: "Ready", revision: running }, deployment: { label: "Build failed", warning: true, revision: attempted } },
      { runtime: { application: "Responding", database: "Unavailable", processing: "Needs attention" }, deployment: { state: "not_configured" } },
    ]);
    const renderCalls = fetcher.mock.calls.filter(([url]) => url === renderDeployUrl);
    expect(renderCalls).toEqual([[renderDeployUrl, expect.objectContaining({ headers: { Authorization: "Bearer deploy-read-secret", Accept: "application/json" }, redirect: "error" })]]);
    for (const call of fetcher.mock.calls.filter(([url]) => url !== renderDeployUrl))
      expect(JSON.stringify(call)).not.toContain("deploy-read-secret");
    expect(JSON.stringify(report)).not.toMatch(/PRIVATE|deploy-read-secret/);
  });

  it("rejects a non-pilot app and never contacts an invalid origin", async () => {
    vi.stubEnv("PRONTO_ADMIN_PRODUCTION_ORIGIN", "https://127.0.0.1/");
    const fetcher = vi.fn().mockResolvedValue(Response.json({ status: "operational", checks: [], revision: null }));
    vi.stubGlobal("fetch", fetcher);
    expect((await getEnvironmentStatus()).environments).toMatchObject([
      { origin: null, runtime: { state: "wrong_environment" } },
      { origin: null, runtime: { state: "invalid_origin" } },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reports an unreachable app separately from an active build", async () => {
    vi.stubEnv("PRONTO_RENDER_DEPLOYS_READ_KEY", "deploy-read-secret");
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith(preprod)) throw new DOMException("Probe timed out", "TimeoutError");
      return Response.json([{ deploy: { status: "build_in_progress", createdAt: "2026-12-05T00:00:00Z" } }]);
    });
    vi.stubGlobal("fetch", fetcher);
    expect((await getEnvironmentStatus()).environments[0]).toMatchObject({
      origin: preprod, runtime: { state: "no_response" }, deployment: { state: "checked", label: "Building" },
    });
  });
});
