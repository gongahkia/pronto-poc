// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
import { supervisePilotProcesses } from "../../scripts/pilot-processes";
function child() {
  const c = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null as string | null,
    kill: vi.fn(),
  });
  c.kill.mockImplementation((signal: string) => {
    c.signalCode = signal;
    queueMicrotask(() => c.emit("close", null));
    return true;
  });
  return c;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  mocks.spawn.mockReset();
});
describe("private pilot process supervision", () => {
  it("starts both processes and terminates the web server if the worker crashes", async () => {
    const web = child(),
      worker = child();
    mocks.spawn.mockReturnValueOnce(web).mockReturnValueOnce(worker);
    const result = supervisePilotProcesses([
      { name: "web", args: ["web/server.js"] },
      { name: "worker", args: ["scripts/worker.ts"] },
    ]);
    worker.exitCode = 1;
    worker.emit("close", 1);
    expect(await result).toBe(1);
    expect(web.kill).toHaveBeenCalledWith("SIGTERM");
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
  });
  it("propagates platform shutdown to both services and removes signal handlers", async () => {
    const baseline = process.listenerCount("SIGTERM"),
      web = child(),
      worker = child();
    mocks.spawn.mockReturnValueOnce(web).mockReturnValueOnce(worker);
    const result = supervisePilotProcesses([
      { name: "web", args: [] },
      { name: "worker", args: [] },
    ]);
    const handler = process.listeners("SIGTERM").at(-1)!;
    handler("SIGTERM");
    expect(await result).toBe(0);
    expect(web.kill).toHaveBeenCalledWith("SIGTERM");
    expect(worker.kill).toHaveBeenCalledWith("SIGTERM");
    expect(process.listenerCount("SIGTERM")).toBe(baseline);
  });
  it("kills a stalled service after the shutdown deadline", async () => {
    vi.useFakeTimers();
    const web = child(),
      worker = child();
    web.kill.mockImplementation((signal) => {
      if (signal === "SIGKILL") {
        web.signalCode = signal;
        web.emit("close", null);
      }
      return true;
    });
    mocks.spawn.mockReturnValueOnce(web).mockReturnValueOnce(worker);
    const result = supervisePilotProcesses(
      [
        { name: "web", args: [] },
        { name: "worker", args: [] },
      ],
      100,
    );
    worker.exitCode = 0;
    worker.emit("close", 0);
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBe(1);
    expect(web.kill).toHaveBeenCalledWith("SIGKILL");
  });
  it("tears down the other process when spawning fails", async () => {
    const web = child(),
      worker = child();
    mocks.spawn.mockReturnValueOnce(web).mockReturnValueOnce(worker);
    const result = supervisePilotProcesses([
      { name: "web", args: [] },
      { name: "worker", args: [] },
    ]);
    worker.emit("error", new Error("missing executable"));
    worker.emit("close", -2);
    expect(await result).toBe(1);
    expect(web.kill).toHaveBeenCalledWith("SIGTERM");
  });
  it("restarts a crashed worker with a growing wait and keeps the other processes running", async () => {
    vi.useFakeTimers();
    const web = child(), customer = child(), owner = child(), ownerAgain = child(), ownerThird = child();
    mocks.spawn.mockReturnValueOnce(web).mockReturnValueOnce(customer).mockReturnValueOnce(owner)
      .mockReturnValueOnce(ownerAgain).mockReturnValueOnce(ownerThird);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = supervisePilotProcesses([
      { name: "web", args: [] },
      { name: "worker-customer", args: [], env: { PRONTO_WORKER_ROLE: "customer" }, restart: true },
      { name: "worker-owner", args: [], env: { PRONTO_WORKER_ROLE: "owner" }, restart: true },
    ]);
    expect(mocks.spawn.mock.calls[2][2].env.PRONTO_WORKER_ROLE).toBe("owner");
    owner.exitCode = 1;
    owner.emit("close", 1);
    expect(web.kill).not.toHaveBeenCalled();
    expect(customer.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(999);
    expect(mocks.spawn).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.spawn).toHaveBeenCalledTimes(4);
    ownerAgain.exitCode = 1;
    ownerAgain.emit("close", 1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(mocks.spawn).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.spawn).toHaveBeenCalledTimes(5);
    // The web server exiting still stops everything.
    web.exitCode = 1;
    web.emit("close", 1);
    expect(await result).toBe(1);
    expect(customer.kill).toHaveBeenCalledWith("SIGTERM");
    expect(ownerThird.kill).toHaveBeenCalledWith("SIGTERM");
  });
  it("cancels a pending restart on shutdown", async () => {
    vi.useFakeTimers();
    const web = child(), worker = child();
    mocks.spawn.mockReturnValueOnce(web).mockReturnValueOnce(worker);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = supervisePilotProcesses([
      { name: "web", args: [] },
      { name: "worker-owner", args: [], restart: true },
    ]);
    worker.exitCode = 1;
    worker.emit("close", 1);
    process.listeners("SIGTERM").at(-1)!("SIGTERM");
    expect(await result).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
  });
});
