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
});
