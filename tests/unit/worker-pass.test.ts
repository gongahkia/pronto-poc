// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { inboundDrainTask, ownerWorkBudgetMs, runWorkerPass, type WorkerTask } from "@/lib/worker/pass";

const task = (name: string, calls: string[], fail = false): WorkerTask => ({
  name, run: async () => { calls.push(name); if (fail) throw new Error(`${name} failed`); },
});

describe("worker pass priority", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("runs customer work, then periodic tasks, then owner work while nothing customer-facing waits", async () => {
    const calls: string[] = [];
    let steps = 2;
    const report = await runWorkerPass({
      customer: [task("inbound", calls), task("outbox", calls)],
      periodic: [task("alerts", calls), task("retention", calls)],
      owner: { budgetMs: 20_000, customerWaiting: async () => false,
        step: async () => { calls.push("owner"); return steps-- > 0; } },
      log: () => {},
    });
    expect(calls).toEqual(["inbound", "outbox", "alerts", "retention", "owner", "owner", "owner"]);
    expect(report).toMatchObject({ ownerSteps: 2, ownerStop: "idle", failedTasks: [] });
  });

  it("skips owner work when a customer job is waiting", async () => {
    const step = vi.fn(async () => true);
    const report = await runWorkerPass({ customer: [], periodic: [], log: () => {},
      owner: { budgetMs: 20_000, customerWaiting: async () => true, step } });
    expect(step).not.toHaveBeenCalled();
    expect(report.ownerStop).toBe("customer_waiting");
  });

  it("stops owner work at the per-pass budget and when a customer message arrives mid-way", async () => {
    let clock = 0;
    const step = vi.fn(async () => { clock += 8_000; return true; });
    const budget = await runWorkerPass({ customer: [], periodic: [], now: () => clock, log: () => {},
      owner: { budgetMs: 20_000, customerWaiting: async () => false, step } });
    expect(step).toHaveBeenCalledTimes(3);
    expect(budget).toMatchObject({ ownerSteps: 3, ownerStop: "budget", ownerMs: 24_000 });

    const waiting = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const interrupted = await runWorkerPass({ customer: [], periodic: [], log: () => {},
      owner: { budgetMs: 20_000, customerWaiting: waiting, step: async () => true } });
    expect(interrupted).toMatchObject({ ownerSteps: 1, ownerStop: "customer_waiting" });
  });

  it("isolates failing tasks so later customer and periodic work still runs", async () => {
    const calls: string[] = [], log = vi.fn();
    const report = await runWorkerPass({ customer: [task("inbound", calls, true), task("outbox", calls)],
      periodic: [task("expiry", calls, true), task("chope", calls)], log,
      owner: { budgetMs: 1_000, customerWaiting: async () => false, step: async () => { throw new Error("ocr"); } } });
    expect(calls).toEqual(["inbound", "outbox", "expiry", "chope"]);
    expect(report).toMatchObject({ failedTasks: ["inbound", "expiry", "owner_work"], ownerStop: "failed" });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "worker.task_failed", task: "inbound" }));
  });

  it("stops between tasks during shutdown and when owner work is disabled", async () => {
    const calls: string[] = [];
    let stopping = false;
    const report = await runWorkerPass({ customer: [{ name: "inbound", run: async () => { calls.push("inbound"); stopping = true; } },
      task("outbox", calls)], periodic: [], stopping: () => stopping, log: () => {} });
    expect(calls).toEqual(["inbound"]);
    expect(report.ownerStop).toBe("disabled");
  });

  it("drains inbound jobs up to the limit and continues after one failure", async () => {
    const processOne = vi.fn().mockRejectedValueOnce(new Error("model")).mockResolvedValueOnce({ jobId: "b" })
      .mockResolvedValueOnce({ jobId: "c" }).mockResolvedValue(null);
    const log = vi.fn();
    await inboundDrainTask(10, processOne, log).run({ requestId: "worker-1", startedAt: 1, stopping: () => false });
    expect(processOne).toHaveBeenCalledTimes(4);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "worker.inbound_failed" }));
    const limited = vi.fn().mockResolvedValue({ jobId: "x" });
    await inboundDrainTask(2, limited).run({ requestId: "worker-2", startedAt: 2, stopping: () => false });
    expect(limited).toHaveBeenCalledTimes(2);
  });

  it("reads the owner-work budget from the environment", () => {
    expect(ownerWorkBudgetMs()).toBe(20_000);
    vi.stubEnv("PRONTO_WORKER_OWNER_WORK_BUDGET_MS", "5000");
    expect(ownerWorkBudgetMs()).toBe(5_000);
    vi.stubEnv("PRONTO_WORKER_OWNER_WORK_BUDGET_MS", "nonsense");
    expect(ownerWorkBudgetMs()).toBe(20_000);
  });
});
