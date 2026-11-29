import { z } from "zod";
import { transaction } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { requirePrivatePilot } from "@/lib/pilot-policy";
import { recordAuditLog } from "@/lib/audit";

export async function bootstrapPrivatePilotOperator(input: unknown) {
  requirePrivatePilot();
  const data = z.object({ name: z.string().trim().min(1).max(100), email: z.email().max(254).transform(v => v.toLowerCase()),
    password: z.string().min(16).max(128) }).strict().parse(input);
  const marker = process.env.PRONTO_PILOT_DATABASE_MARKER;
  if (!marker || !/^pronto:private-pilot:(staging|production):[0-9a-f-]{36}$/.test(marker)) throw new Error("Identify a new private database first.");
  const hash = await hashPassword(data.password);
  await transaction(async db => {
    await db.query("select pg_advisory_xact_lock(179392513)");
    const identity = (await db.query<{ safe: boolean }>("select shobj_description(oid,'pg_database')=$1 as safe from pg_database where datname=current_database()", [marker])).rows[0];
    if (!identity?.safe) throw new Error("Private database identity mismatch.");
    const existing = await db.query("select id from users union all select id from clients limit 1");
    if (existing.rowCount) throw new Error("Bootstrap requires a new empty private workspace database.");
    const operator = (await db.query<{ id: string }>("insert into users(name,email,role,password_hash) values($1,$2,'operator',$3) returning id", [data.name, data.email, hash])).rows[0];
    await recordAuditLog({ clientId: null, actorUserId: operator.id, action: "pilot.operator_bootstrapped", targetType: "user", targetId: operator.id }, db);
  });
}
