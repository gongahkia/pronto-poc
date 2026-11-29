import { assertPrivatePilotEnvironment, privatePilotOperationalStatus } from "../src/lib/private-pilot-health";
import { getPool } from "../src/lib/db";

try {
  await assertPrivatePilotEnvironment();
  const status = await privatePilotOperationalStatus();
  console.log(JSON.stringify({ event: "pilot.preflight", configuration: "passed", ...status,
    acceptance: "Meta approval, genuine delivery, merchant agreements and hosted restore remain separate evidence." }));
  if (status.stopped || status.connection_issues || status.allowances_reached) process.exitCode = 1;
} catch {
  console.error("Private pilot preflight failed. Check the private environment runbook; no provider requests were made.");
  process.exitCode = 1;
} finally { await getPool().end(); }
