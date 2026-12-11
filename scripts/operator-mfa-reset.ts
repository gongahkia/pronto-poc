// Break-glass: remove an operator's authenticator and recovery codes and sign them out everywhere.
// Run from a trusted shell with an explicit DATABASE_URL (migration identity), never from the web app.
import { parseArgs } from "node:util";
import { getPool, query } from "../src/lib/db";
import { resetUserMfa } from "../src/lib/mfa";

try {
  const { values } = parseArgs({ options: { email: { type: "string" }, reason: { type: "string" } } });
  const email = values.email?.trim().toLowerCase();
  const reason = values.reason?.trim();
  if (!email || !reason || reason.length < 5 || !process.env.DATABASE_URL)
    throw new Error("Usage: pnpm auth:mfa-reset --email <operator email> --reason <why> with an explicit DATABASE_URL.");
  const marker = process.env.PRONTO_PILOT_DATABASE_MARKER;
  if (marker) {
    const identity = (await query<{ safe: boolean }>(
      "select shobj_description(oid,'pg_database')=$1 as safe from pg_database where datname=current_database()", [marker])).rows[0];
    if (!identity?.safe) throw new Error("Private database identity mismatch; check PRONTO_PILOT_DATABASE_MARKER.");
  }
  const user = (await query<{ id: string; role: string }>("select id, role from users where email=$1", [email])).rows[0];
  if (!user || user.role !== "operator") throw new Error("No operator account uses that email.");
  await resetUserMfa({ userId: user.id, actorUserId: null, reason: `break-glass script: ${reason}` });
  console.log(JSON.stringify({ event: "auth.mfa_reset", status: "passed", userId: user.id }));
  console.log("The operator must sign in again and set up a new authenticator.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Authenticator reset failed."); process.exitCode = 1;
} finally { await getPool().end(); }
