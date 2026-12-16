import { spawn, type ChildProcess } from "node:child_process";

// Fail the container if a supervised service exits, unless it is marked
// restart (the workers), which comes back on its own.
export type SupervisedCommand = {
  name: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Restart this process when it exits instead of stopping the container. */
  restart?: boolean;
};

export function supervisePilotProcesses(
  commands: SupervisedCommand[],
  graceMs = 20_000,
) {
  return new Promise<number>((resolve) => {
    const children: ChildProcess[] = [];
    let stopping = false,
      exitCode = 0,
      remaining = commands.length;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopRestarts = () => {};
    let finished = false;
    const term = () => stop(0);
    function done() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      process.off("SIGTERM", term);
      process.off("SIGINT", term);
      resolve(exitCode);
    }
    function stop(code: number) {
      if (stopping) return;
      stopping = true;
      exitCode = code;
      stopRestarts();
      for (const child of children)
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGTERM");
      timer = setTimeout(() => {
        for (const child of children)
          if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGKILL");
      }, graceMs);
    }
    process.on("SIGTERM", term);
    process.on("SIGINT", term);
    if (!commands.length) {
      done();
      return;
    }
    const restartTimers = new Set<ReturnType<typeof setTimeout>>();
    const start = (command: SupervisedCommand, attempt = 0) => {
      const startedAt = Date.now();
      const child = spawn(process.execPath, command.args, {
        cwd: command.cwd,
        env: command.env ? { ...process.env, ...command.env } : process.env,
        stdio: "inherit",
      });
      children.push(child);
      child.on("error", () => {
        console.error(
          JSON.stringify({
            event: "pilot.process_start_failed",
            name: command.name,
          }),
        );
        if (!command.restart) stop(1);
      });
      child.once("close", (code) => {
        children.splice(children.indexOf(child), 1);
        if (!stopping && command.restart) {
          // A restartable process (a worker) comes back on its own, with a
          // growing wait, so its crash never takes the other processes down.
          const next = Date.now() - startedAt > 60_000 ? 1 : attempt + 1;
          const delayMs = Math.min(60_000, 1_000 * 2 ** (next - 1));
          console.error(
            JSON.stringify({
              event: "pilot.process_restarting",
              name: command.name,
              code,
              attempt: next,
              delayMs,
            }),
          );
          const timer = setTimeout(() => {
            restartTimers.delete(timer);
            if (!stopping) start(command, next);
            else if (!--remaining) done();
          }, delayMs);
          restartTimers.add(timer);
          return;
        }
        if (!stopping) {
          console.error(
            JSON.stringify({
              event: "pilot.process_stopped",
              name: command.name,
              code,
            }),
          );
          stop(1);
        }
        remaining--;
        if (!remaining) done();
      });
    };
    stopRestarts = () => {
      for (const timer of restartTimers) {
        clearTimeout(timer);
        remaining--;
      }
      restartTimers.clear();
      if (!remaining) done();
    };
    for (const command of commands) start(command);
  });
}
