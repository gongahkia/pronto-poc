import { resolve } from "node:path";
import { assertPrivatePilotEnvironment, assertPrivatePilotStagingSetup, PrivatePilotStartupError } from "../src/lib/private-pilot-health";
import { getPool } from "../src/lib/db";
import { supervisePilotProcesses } from "./pilot-processes";

try {
  const setup = process.env.PRONTO_PILOT_STAGING_SETUP === "1";
  if (setup) await assertPrivatePilotStagingSetup();
  else await assertPrivatePilotEnvironment();
  await getPool().end();
  const worker = {
    name: "worker",
    args: [
      "--max-old-space-size=112",
      "--conditions=react-server",
      "--import",
      "tsx",
      "scripts/worker.ts",
    ],
  };
  process.exitCode = await supervisePilotProcesses([
    {
      name: "web",
      args: ["--max-old-space-size=240", resolve("web/server.js")],
      cwd: resolve("web"),
    },
    ...(setup ? [] : [worker]),
  ]);
} catch (error) {
  console.error(
    "Private pilot startup rejected.",
    error instanceof PrivatePilotStartupError ? error.message : "Check the marked private environment and runtime configuration.",
  );
  await Promise.resolve().then(() => getPool().end()).catch(() => {});
  process.exitCode = 1;
}
