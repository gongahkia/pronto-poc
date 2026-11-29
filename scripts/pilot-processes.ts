import { spawn, type ChildProcess } from "node:child_process";

// fail the container if either service exits; never leave a web-only pilot alive.
export function supervisePilotProcesses(
  commands: Array<{ name: string; args: string[]; cwd?: string }>,
  graceMs = 20_000,
) {
  return new Promise<number>((resolve) => {
    const children: ChildProcess[] = [];
    let stopping = false,
      exitCode = 0,
      remaining = commands.length;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const term = () => stop(0);
    function done() {
      clearTimeout(timer);
      process.off("SIGTERM", term);
      process.off("SIGINT", term);
      resolve(exitCode);
    }
    function stop(code: number) {
      if (stopping) return;
      stopping = true;
      exitCode = code;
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
    for (const command of commands) {
      const child = spawn(process.execPath, command.args, {
        cwd: command.cwd,
        env: process.env,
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
        stop(1);
      });
      child.once("close", (code) => {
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
    }
  });
}
