import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { parseArgs } from "node:util";
import { bootstrapPrivatePilotOperator } from "../src/lib/private-pilot-bootstrap";
import { getPool } from "../src/lib/db";

try {
  const { values } = parseArgs({ options: { "credentials-file": { type: "string" } } });
  if (!values["credentials-file"] || !process.env.DATABASE_URL) throw new Error("Provide a private credentials file and explicit private database connection.");
  const file = await open(values["credentials-file"], constants.O_RDONLY | constants.O_NOFOLLOW);
  let input: unknown;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || stat.size > 16384) throw new Error("Credentials must be in an owned private regular file under 16 KiB.");
    input = JSON.parse(await file.readFile("utf8"));
  } finally { await file.close(); }
  await bootstrapPrivatePilotOperator(input);
  console.log(JSON.stringify({ event: "pilot.operator_bootstrapped", status: "passed" }));
} catch {
  console.error("Operator bootstrap failed. Verify private input permissions, database marker and an empty new private database. Existing accounts are never overwritten."); process.exitCode = 1;
} finally { await getPool().end(); }
