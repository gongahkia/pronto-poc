import { query } from "@/lib/db";
import { redactErrorMessage } from "@/lib/logger";

/**
 * One worker pass, in priority order:
 *
 * 1. `customer` tasks: inbound replies, outbox delivery and other work a waiting
 *    customer depends on. These always run first.
 * 2. `periodic` tasks: cheap maintenance (connection expiry, availability
 *    refresh, alert checks, retention sweeps…). Add a new `{ name, run }` entry
 *    rather than another inline call; each task is isolated so one failure does
 *    not stop the others.
 * 3. Owner work (self-serve imports, voice previews): one step at a time, only
 *    while no customer job is waiting and only within `budgetMs`. A step that
 *    has already started is not interrupted, so one long step (for example OCR)
 *    can overrun the budget once; the next pass serves customers first.
 */
export type WorkerTask = { name: string; run: (pass: WorkerPassContext) => Promise<unknown> };
export type WorkerPassContext = { requestId: string; startedAt: number; stopping: () => boolean };
export type OwnerWork = {
  budgetMs: number;
  /** Runs one owner job step; resolves false when there was nothing to do. */
  step: () => Promise<boolean>;
  customerWaiting: () => Promise<boolean>;
};
export type WorkerPassInput = {
  customer: WorkerTask[];
  periodic: WorkerTask[];
  owner?: OwnerWork;
  stopping?: () => boolean;
  now?: () => number;
  log?: (event: Record<string, unknown>) => void;
};
export type OwnerStop = "disabled" | "idle" | "customer_waiting" | "budget" | "stopping" | "failed";
export type WorkerPassReport = { failedTasks: string[]; ownerSteps: number; ownerStop: OwnerStop; ownerMs: number };

export async function runWorkerPass(input: WorkerPassInput): Promise<WorkerPassReport> {
  const now = input.now ?? Date.now;
  const stopping = input.stopping ?? (() => false);
  const log = input.log ?? ((event) => console.error(JSON.stringify(event)));
  const startedAt = now();
  const context: WorkerPassContext = { requestId: `worker-${startedAt}`, startedAt, stopping };
  const failedTasks: string[] = [];
  for (const task of [...input.customer, ...input.periodic]) {
    if (stopping()) break;
    try {
      await task.run(context);
    } catch (error) {
      failedTasks.push(task.name);
      log({ event: "worker.task_failed", task: task.name, error: redactErrorMessage(error) });
    }
  }

  let ownerSteps = 0, ownerStop: OwnerStop = "disabled";
  const ownerStarted = now();
  if (input.owner) {
    const budgetMs = Math.max(0, input.owner.budgetMs);
    for (;;) {
      if (stopping()) { ownerStop = "stopping"; break; }
      if (now() - ownerStarted >= budgetMs) { ownerStop = "budget"; break; }
      try {
        if (await input.owner.customerWaiting()) { ownerStop = "customer_waiting"; break; }
        if (!await input.owner.step()) { ownerStop = "idle"; break; }
        ownerSteps += 1;
      } catch (error) {
        ownerStop = "failed";
        failedTasks.push("owner_work");
        log({ event: "worker.task_failed", task: "owner_work", error: redactErrorMessage(error) });
        break;
      }
    }
  }
  return { failedTasks, ownerSteps, ownerStop, ownerMs: input.owner ? now() - ownerStarted : 0 };
}

/** Drains up to `limit` inbound jobs; a failed job is logged and the drain continues. */
export function inboundDrainTask(limit: number,
  processOne: (requestId: string) => Promise<unknown | null>,
  log: (event: Record<string, unknown>) => void = (event) => console.error(JSON.stringify(event))): WorkerTask {
  return {
    name: "inbound",
    run: async (pass) => {
      for (let index = 0; index < limit && !pass.stopping(); index += 1) {
        try {
          if (!await processOne(pass.requestId)) break;
        } catch (error) {
          log({ event: "worker.inbound_failed", error: redactErrorMessage(error) });
        }
      }
    },
  };
}

/**
 * True when an inbound customer job could be claimed right now. This mirrors the
 * claim conditions, so debounced jobs and jobs stuck behind an unfinished earlier
 * job in their conversation (for example a dead one) cannot starve owner work.
 * Outbound replies are not checked: they are only created by inbound work, and
 * the outbox is flushed earlier in every pass.
 */
export async function customerWorkWaiting(): Promise<boolean> {
  const result = await query<{ waiting: boolean }>(`select exists(
    select 1 from inbound_jobs j where j.attempt_count < 5 and (
      (j.status in ('pending','failed') and j.available_at <= now())
      or (j.status = 'processing' and j.lease_expires_at <= now()))
      and not exists (select 1 from inbound_jobs earlier where earlier.conversation_id = j.conversation_id
        and earlier.sequence < j.sequence and earlier.status not in ('completed', 'skipped', 'dead'))
  ) as waiting`);
  return result.rows[0]?.waiting === true;
}

export function ownerWorkBudgetMs(): number {
  const value = Number(process.env.PRONTO_WORKER_OWNER_WORK_BUDGET_MS);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 20_000;
}
