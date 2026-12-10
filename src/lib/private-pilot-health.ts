import { query } from "@/lib/db";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { inspectPilotMetaConfig } from "@/lib/channels/instagram-unified";

// Only controlled configuration messages of this type are safe for deploy logs.
export class PrivatePilotStartupError extends Error {}

export async function assertPrivatePilotEnvironment() {
  const invalidSettings = [...inspectPilotMetaConfig().invalidSettings];
  if (process.env.PRONTO_PILOT_STAGING_SETUP === "1") invalidSettings.push("PRONTO_PILOT_STAGING_SETUP");
  if (process.env.PRONTO_PILOT_INFERENCE_APPROVED !== "1") invalidSettings.push("PRONTO_PILOT_INFERENCE_APPROVED");
  if (!process.env.GROQ_API_KEY?.trim()) invalidSettings.push("GROQ_API_KEY");
  if (invalidSettings.length)
    throw new PrivatePilotStartupError(`Private pilot live processing configuration is incomplete. Check ${invalidSettings.join(", ")}.`);
  await assertPrivatePilotIsolation();
}

export async function assertPrivatePilotStagingSetup() {
  if (process.env.PRONTO_PILOT_STAGING_SETUP !== "1" || process.env.PRONTO_ENVIRONMENT !== "staging" ||
      process.env.PRONTO_PILOT_META_ENABLED !== "0" || process.env.PRONTO_PILOT_INFERENCE_APPROVED !== "0")
    throw new PrivatePilotStartupError("Setup mode requires PRONTO_ENVIRONMENT=staging, PRONTO_PILOT_META_ENABLED=0 and PRONTO_PILOT_INFERENCE_APPROVED=0.");
  await assertPrivatePilotIsolation();
}

async function assertPrivatePilotIsolation() {
  if (!privatePilotEnabled() || process.env.PRONTO_DEPLOYMENT_PROFILE !== "standard" ||
      process.env.PRONTO_SELF_SERVE_ENABLED !== "1" || process.env.PRONTO_CUSTOMER_SIMULATOR_ENABLED !== "0" ||
      process.env.PRONTO_CUSTOMER_DEMO_ENABLED !== "0" || process.env.PRONTO_DEMO_ONLY_DELIVERY !== "0" ||
      process.env.PRONTO_HOSTED_INSTAGRAM === "1" || process.env.PRONTO_DEMO_INSTAGRAM_ENABLED === "1" ||
      process.env.PRONTO_USE_MOCK_AI !== "0" || process.env.PRONTO_DISABLE_TENANT_SQL_GATE === "1")
    throw new PrivatePilotStartupError("Private pilot runtime flags are incomplete or mixed with a demo profile. Compare them with deploy/private-pilot.env.example.");
  for (const name of ["AUTH_SECRET", "PRONTO_SECRETS_KEY"]) {
    const value = process.env[name] ?? "";
    if (value.length < 32 || new Set(value).size < 12 || /placeholder|change-me|replace-with/i.test(value))
      throw new PrivatePilotStartupError(`Check that ${name} is a strong, non-placeholder secret.`);
  }
  const origin = URL.parse(process.env.APP_BASE_URL ?? "");
  const database = URL.parse(process.env.DATABASE_URL ?? "");
  if (origin?.protocol !== "https:")
    throw new PrivatePilotStartupError("APP_BASE_URL must be the HTTPS origin of this deployment.");
  if (database?.searchParams.get("sslmode") !== "verify-full")
    throw new PrivatePilotStartupError("DATABASE_URL must use verified database TLS (sslmode=verify-full).");
  const environment = process.env.PRONTO_ENVIRONMENT;
  const marker = process.env.PRONTO_PILOT_DATABASE_MARKER ?? "";
  if (!["staging", "production"].includes(environment ?? "") ||
      !new RegExp(`^pronto:private-pilot:${environment}:[0-9a-f-]{36}$`).test(marker))
    throw new PrivatePilotStartupError("PRONTO_PILOT_DATABASE_MARKER must match PRONTO_ENVIRONMENT and its private database.");
  const row = (await query<{ matches: boolean; privileged: boolean }>(`select
    shobj_description(d.oid,'pg_database')=$1 as matches,
    (r.rolsuper or r.rolbypassrls or exists(select 1 from pg_tables where schemaname='public' and pg_has_role(current_user,tableowner,'MEMBER'))) as privileged
    from pg_database d join pg_roles r on r.rolname=current_user where d.datname=current_database()`, [marker]).catch(() => {
    throw new PrivatePilotStartupError("Database identity check could not connect or run. Check the private DATABASE_URL and runtime role.");
  })).rows[0];
  if (!row?.matches || row.privileged) throw new PrivatePilotStartupError("Database identity or least-privilege runtime role check failed.");
}

// Shared predicates for the admin status counts and operator alert emails.
const deadInbound = "from inbound_jobs j join private_pilot_settings p on p.client_id=j.client_id where j.status='dead'";
const stoppedOutbound = "from outbound_messages o join private_pilot_settings p on p.client_id=o.client_id where o.status in ('dead','uncertain')";
const connectionIssues = `from channels c join private_pilot_settings p on p.client_id=c.client_id
      where c.settings->>'privatePilot'='true' and c.settings->>'connectionState' in ('expired','revoked','subscription_check_required')`;
const allowancesReached = `from private_pilot_usage u join private_pilot_settings p on p.client_id=u.client_id
      where u.day=(now() at time zone 'UTC')::date and (u.calls>=p.daily_call_limit or u.reserved_tokens>=p.daily_token_limit)`;

export async function privatePilotOperationalStatus() {
  const counts = (await query<{ stopped: number; connection_issues: number; allowances_reached: number }>(`select
    ((select count(*) ${deadInbound})+
     (select count(*) ${stoppedOutbound}))::int stopped,
    (select count(*) ${connectionIssues})::int connection_issues,
    (select count(*) ${allowancesReached})::int allowances_reached`)).rows[0];
  return counts;
}

export type PrivatePilotAlertCondition =
  | "inbound_dead" | "outbound_stopped" | "inbound_queue_age" | "connection_issue" | "allowance_reached";

// Per-workspace counts for operator alert emails. Returns business names and
// counts only: never message bodies or customer identifiers.
export async function privatePilotAlertBreakdown(queueAgeMinutes: number) {
  return (await query<{ condition: PrivatePilotAlertCondition; client_id: string; client_name: string; count: number }>(
    `select a.condition,a.client_id,cl.name client_name,a.count::int count from (
       select 'inbound_dead' condition,j.client_id,count(*) count ${deadInbound} group by j.client_id
       union all select 'outbound_stopped',o.client_id,count(*) ${stoppedOutbound} group by o.client_id
       union all select 'inbound_queue_age',j.client_id,count(*) from inbound_jobs j join private_pilot_settings p on p.client_id=j.client_id
         where j.status='pending' and j.created_at<now()-make_interval(mins=>$1) group by j.client_id
       union all select 'connection_issue',c.client_id,count(*) ${connectionIssues} group by c.client_id
       union all select 'allowance_reached',u.client_id,count(*) ${allowancesReached} group by u.client_id
     ) a join clients cl on cl.id=a.client_id order by a.condition,cl.name,a.client_id`, [queueAgeMinutes])).rows;
}
