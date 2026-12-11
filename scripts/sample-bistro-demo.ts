import { getPool } from "../src/lib/db";
import { removeSampleBistroDemo, setupSampleBistroDemo } from "./demo/sample-bistro";

async function main() {
  if (process.argv[2] === "setup") await setupSampleBistroDemo();
  else if (process.argv[2] === "remove") await removeSampleBistroDemo();
  else throw new Error("Use setup or remove.");
  console.log(`Sample Bistro demo ${process.argv[2]} completed in the verified test database.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}).finally(async () => { await getPool().end(); });
