import { resolve } from "node:path";
import { assertPrivatePilotEnvironment, assertPrivatePilotStagingSetup, PrivatePilotStartupError } from "../src/lib/private-pilot-health";
import { getPool } from "../src/lib/db";
import { supervisePilotProcesses } from "./pilot-processes";

try {
  const setup = process.env.PRONTO_PILOT_STAGING_SETUP === "1";
  if (setup) await assertPrivatePilotStagingSetup();
  else await assertPrivatePilotEnvironment();
  await getPool().end();
  // Two worker processes, so a crash, hang or slow job on one side can't stop
  // the other. Memory: web 240 + customer 96 + owner 112 + this supervisor
  // 48 MB of heap fits Render Free's 512 MB with the measured ~300 MB peak.
  const worker = (role: "customer" | "owner", heapMb: number) => ({
    name: `worker-${role}`,
    args: [
      `--max-old-space-size=${heapMb}`,
      "--conditions=react-server",
      "--import",
      "tsx",
      "scripts/worker.ts",
    ],
    env: { PRONTO_WORKER_ROLE: role },
    restart: true,
  });
  process.exitCode = await supervisePilotProcesses([
    {
      name: "web",
      args: ["--max-old-space-size=240", resolve("web/server.js")],
      cwd: resolve("web"),
    },
    ...(setup ? [] : [worker("customer", 96), worker("owner", 112)]),
  ]);
} catch (error) {
  console.error(
    "Private pilot startup rejected.",
    error instanceof PrivatePilotStartupError ? error.message : "Check the marked private environment and runtime configuration.",
  );
  await Promise.resolve().then(() => getPool().end()).catch(() => {});
  process.exitCode = 1;
}
