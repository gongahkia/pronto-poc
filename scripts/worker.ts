import { expirePilotConnections } from "../src/lib/channels/instagram-pilot";
import { flushRetryableOutboundMessages, markStaleOutboundUncertain } from "../src/lib/channels/outbox";
import { expireExhaustedInboundLeases } from "../src/lib/channels/inbox";
import { processInboundJob } from "../src/lib/channels/inbox-worker";
import { getPool } from "../src/lib/db";
import { redactErrorMessage } from "../src/lib/logger";
import { flushStaffNotifications, markExpiredStaffNotificationsUncertain } from "../src/lib/staff-notifications";
import { refreshDueChopeAvailability } from "../src/lib/reservations/availability-cache";
import { customerWorkWaiting, inboundDrainTask, ownerWorkBudgetMs, runWorkerPass, type OwnerWork, type WorkerTask } from "../src/lib/worker/pass";

const intervalMs = positiveNumber("PRONTO_WORKER_OUTBOX_INTERVAL_MS", 15_000);
const batchLimit = positiveNumber("PRONTO_WORKER_OUTBOX_LIMIT", 25);
const inboundLimit = positiveNumber("PRONTO_WORKER_INBOUND_LIMIT", 25);
const ownerBudgetMs = ownerWorkBudgetMs();
let shuttingDown = false;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
const heartbeat = () => getPool().query("insert into worker_heartbeats(name,updated_at) values('inbound-outbound',now()) on conflict(name) do update set updated_at=now()");

// Customer work always runs first. Add maintenance as a `periodic` entry; keep
// slow owner work in `owner` so it never delays customer replies.
const customerTasks: WorkerTask[] = [
  // Expire connections before replying so nothing is queued for a dead channel.
  { name: "pilot_connections", run: () => expirePilotConnections() },
  { name: "inbound_leases", run: () => expireExhaustedInboundLeases() },
  inboundDrainTask(inboundLimit, (requestId) => processInboundJob({ requestId })),
  { name: "outbox_stale", run: () => markStaleOutboundUncertain() },
  { name: "staff_notifications_stale", run: () => markExpiredStaffNotificationsUncertain() },
  { name: "outbox", run: async (pass) => {
    const result = await flushRetryableOutboundMessages({ requestId: pass.requestId, limit: batchLimit });
    if (result.attempted > 0) console.log(JSON.stringify({ event: "worker.outbox_flushed", ...result }));
  } },
  { name: "staff_notifications", run: () => flushStaffNotifications(batchLimit) },
];
const periodicTasks: WorkerTask[] = [
  { name: "chope_availability", run: () => refreshDueChopeAvailability() },
  // PRONTO_RETENTION_DAYS; runs at most hourly; never throws.
  { name: "retention_sweep", run: async () => { await (await import("../src/lib/privacy-erase")).runRetentionSweep(); } },
  { name: "alert_checks", run: async () => { const { runAlertChecks } = await import("../src/lib/alert-checks"); await runAlertChecks(); } },
];
const ownerWork: OwnerWork | undefined = process.env.PRONTO_SELF_SERVE_ENABLED === "1" ? {
  budgetMs: ownerBudgetMs,
  customerWaiting: customerWorkWaiting,
  step: async () => {
    const { processNextSelfServeWorkspace } = await import("../src/lib/self-serve/jobs");
    const result = await processNextSelfServeWorkspace();
    return Boolean(result && "processed" in result && result.processed);
  },
} : undefined;

async function main() {
  console.log(
    JSON.stringify({
      event: "worker.started",
      outboxIntervalMs: intervalMs,
      outboxLimit: batchLimit,
      inboundLimit,
      ownerWorkBudgetMs: ownerWork ? ownerBudgetMs : null,
    }),
  );

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  heartbeatTimer = setInterval(() => { void heartbeat().catch(() => console.error(JSON.stringify({event:"worker.heartbeat_failed"}))); }, 15000);
  await heartbeat();
  while (!shuttingDown) {
    const startedAt = Date.now();
    try {
      const report = await runWorkerPass({ customer: customerTasks, periodic: periodicTasks, owner: ownerWork,
        stopping: () => shuttingDown });
      if (report.ownerSteps > 0 || report.ownerStop === "budget") {
        console.log(JSON.stringify({ event: "worker.owner_work", steps: report.ownerSteps, stop: report.ownerStop, elapsedMs: report.ownerMs }));
      }
      await heartbeat();
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "worker.pass_failed",
          error: redactErrorMessage(error),
        }),
      );
    }
    await sleep(Math.max(1_000, intervalMs - (Date.now() - startedAt)));
  }

  clearInterval(heartbeatTimer);
  await getPool().end();
  console.log(JSON.stringify({ event: "worker.stopped" }));
}

function shutdown() {
  shuttingDown = true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function positiveNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

main().catch(async (error) => {
  console.error(redactErrorMessage(error));
  clearInterval(heartbeatTimer);
  await getPool().end();
  process.exit(1);
});
