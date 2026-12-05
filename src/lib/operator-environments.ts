import "server-only";
import { isIP } from "node:net";
import { z } from "zod";

const environments = ["staging", "production"] as const;
const revision = z.string().regex(/^[a-f0-9]{40}$/i);
const serviceReport = z.object({
  status: z.enum(["operational", "degraded", "unavailable"]),
  revision: revision.nullable(),
  checks: z.array(z.object({ id: z.string(), state: z.enum(["ok", "warning", "error", "unknown"]) })),
  pilot: z.object({ environment: z.enum(environments), setupMode: z.boolean() }).optional(),
});
const renderDeploys = z.array(z.object({
  deploy: z.object({
    status: z.string(),
    createdAt: z.iso.datetime({ offset: true }),
    commit: z.object({ id: revision }).optional(),
  }),
}));
const deployLabels = new Map([
  ["created", "Queued"], ["queued", "Queued"], ["build_in_progress", "Building"],
  ["pre_deploy_in_progress", "Running pre-deploy checks"], ["update_in_progress", "Deploying"],
  ["live", "Live"], ["deactivated", "Inactive"], ["canceled", "Cancelled"],
  ["build_failed", "Build failed"], ["pre_deploy_failed", "Pre-deploy failed"],
  ["update_failed", "Deploy failed"],
]);

function readOrigin(value: string): string | null {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port ||
      url.pathname !== "/" || url.search || url.hash || !url.hostname.includes(".") ||
      isIP(url.hostname) || /(?:^|\.)(?:localhost|local|internal)\.?$/i.test(url.hostname)) return null;
  return url.origin;
}

async function checkRuntime(environment: typeof environments[number], origin: string | null | undefined) {
  if (origin === undefined) return { state: "no_origin" } as const;
  if (origin === null) return { state: "invalid_origin" } as const;
  const options = { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) } as const;
  try {
    const response = await fetch(`${origin}/api/status`, options);
    if (response.status !== 200 && response.status !== 503) return { state: "no_response" } as const;
    const report = serviceReport.safeParse(await response.json());
    if (!report.success) return { state: "no_response" } as const;
    if (report.data.pilot?.environment !== environment) return { state: "wrong_environment" } as const;
    const database = report.data.checks.find((check) => check.id === "database")?.state;
    const processing = report.data.pilot.setupMode ? "Setup mode" : await fetch(`${origin}/api/readiness`, options)
      .then(async (response) => {
        const body = await response.json();
        if (response.ok && body?.status === "ready") return "Ready";
        if (response.status === 503 && body?.status === "not_ready") return "Needs attention";
        return "Unknown";
      }).catch(() => "Unknown" as const);
    return {
      state: "checked",
      application: report.data.status === "degraded" ? "Degraded" : "Responding",
      database: database === "ok" ? "Connected" : database === "error" ? "Unavailable" : "Unknown",
      processing,
      revision: report.data.revision,
      adminUrl: `${origin}/admin#services`,
    } as const;
  } catch {
    return { state: "no_response" } as const;
  }
}

async function checkDeploy(serviceId: string | undefined) {
  const key = process.env.PRONTO_RENDER_DEPLOYS_READ_KEY?.trim();
  if (!key || !serviceId) return { state: "not_configured" } as const;
  if (!/^srv-[a-z0-9]+$/.test(serviceId)) return { state: "unavailable" } as const;
  try {
    const response = await fetch(`https://api.render.com/v1/services/${serviceId}/deploys?limit=10`, {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5_000),
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    });
    if (!response.ok) return { state: "unavailable" } as const;
    const deploys = renderDeploys.parse(await response.json());
    const latest = deploys.map(({ deploy }) => deploy)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    if (!latest) return { state: "none" } as const;
    return {
      state: "checked",
      label: deployLabels.get(latest.status) ?? "Unknown",
      warning: latest.status.endsWith("_failed"),
      revision: latest.commit?.id ?? null,
      createdAt: latest.createdAt,
    } as const;
  } catch {
    return { state: "unavailable" } as const;
  }
}

export async function getEnvironmentStatus() {
  const results = await Promise.all(environments.map(async (environment) => {
    const current = process.env.PRONTO_ENVIRONMENT === environment;
    const prefix = `PRONTO_ADMIN_${environment.toUpperCase()}`;
    const currentOrigin = current && readOrigin(process.env.APP_BASE_URL ?? "");
    const configuredOrigin = process.env[`${prefix}_ORIGIN`];
    const origin = configuredOrigin ? readOrigin(configuredOrigin) : currentOrigin || undefined;
    const serviceId = process.env[`${prefix}_RENDER_SERVICE_ID`] || (current && process.env.RENDER_SERVICE_ID) || undefined;
    const [runtime, deployment] = await Promise.all([checkRuntime(environment, origin), checkDeploy(serviceId)]);
    return { environment, origin: runtime.state === "wrong_environment" ? null : origin ?? null, runtime, deployment };
  }));
  return { environments: results, checkedAt: new Date().toISOString() };
}

export type EnvironmentStatus = Awaited<ReturnType<typeof getEnvironmentStatus>>;
