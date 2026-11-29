import { resolve } from "node:path";
import { assertPrivatePilotEnvironment } from "../src/lib/private-pilot-health";
import { getPool } from "../src/lib/db";
import { supervisePilotProcesses } from "./pilot-processes";

try {
  // validate the private database identity before starting any processing loop.
  await assertPrivatePilotEnvironment();
  await getPool().end();
  process.exitCode = await supervisePilotProcesses([
    {
      name: "web",
      args: ["--max-old-space-size=240", resolve("web/server.js")],
      cwd: resolve("web"),
    },
    {
      name: "worker",
      args: [
        "--max-old-space-size=112",
        "--conditions=react-server",
        "--import",
        "tsx",
        "scripts/worker.ts",
      ],
    },
  ]);
} catch {
  console.error(
    "Private pilot startup rejected. Check the marked private environment and runtime configuration.",
  );
  await getPool()
    .end()
    .catch(() => {});
  process.exitCode = 1;
}
