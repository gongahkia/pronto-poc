import { query } from "@/lib/db";
import { appBaseUrl } from "@/lib/env";
import { logWarn } from "@/lib/logger";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import { protectedDemoDeployment } from "@/lib/deployment-profile";
import { privatePilotAlertBreakdown, type PrivatePilotAlertCondition } from "@/lib/private-pilot-health";
import {
  alertLine,
  deliverPlatformAlert,
  markStalePlatformAlertsUncertain,
  MAX_PLATFORM_ALERT_ATTEMPTS,
  parseAlertRecipients,
} from "@/lib/platform-mail";
import { sendOwnerHandoverEmails } from "@/lib/self-serve/alerts";

// Worker-driven alert checks for private-pilot workspaces. They only read
// conversation and escalation state: AI ownership is never changed here, and
// a stuck handover stays paused until a verified owner reply resumes it.

export type AlertCheckOptions = { now?: Date; force?: boolean; fetchFn?: typeof fetch };
export type AlertCheckSummary = {
  ran: boolean;
  ownerReminders: number;
  operatorStuckAlerts: number;
  healthConditions: string[];
};

const CHECK_INTERVAL_MS = 60_000;
const STUCK_LOOKBACK_DAYS = 7;
const BATCH_LIMIT = 25;
let lastRunAt = 0;

export function alertSettings() {
  return {
    ownerReminderMinutes: positiveMinutes("PRONTO_HANDOVER_OWNER_REMINDER_MINUTES", 60),
    operatorAlertMinutes: positiveMinutes("PRONTO_HANDOVER_OPERATOR_ALERT_MINUTES", 180),
    throttleMinutes: positiveMinutes("PRONTO_OPERATOR_ALERT_THROTTLE_MINUTES", 60),
    queueAgeMinutes: positiveMinutes("PRONTO_QUEUE_AGE_ALERT_MINUTES", 15),
    operatorRecipients: parseAlertRecipients(process.env.PRONTO_OPERATOR_ALERT_EMAILS),
  };
}

function positiveMinutes(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 1 && value <= 10080 ? Math.floor(value) : fallback;
}

// Called once per worker loop; does real work at most once a minute.
export async function runAlertChecks(options: AlertCheckOptions = {}): Promise<AlertCheckSummary> {
  const summary: AlertCheckSummary = { ran: false, ownerReminders: 0, operatorStuckAlerts: 0, healthConditions: [] };
  if (!privatePilotEnabled() || protectedDemoDeployment()) return summary;
  const now = options.now ?? new Date();
  if (!options.force && now.getTime() - lastRunAt < CHECK_INTERVAL_MS) return summary;
  lastRunAt = now.getTime();
  summary.ran = true;
  // Each check is isolated so one failure cannot block the others or the worker.
  for (const [name, check] of [
    ["stale", async () => { await markStalePlatformAlertsUncertain(); }],
    ["owner_reminders", async () => { summary.ownerReminders = await sendOwnerReminders(options); }],
    ["operator_stuck", async () => { summary.operatorStuckAlerts = await sendOperatorStuckAlerts(options); }],
    ["operator_health", async () => { summary.healthConditions = await sendOperatorHealthAlerts(options); }],
  ] as const) {
    try { await check(); }
    catch (error) { logWarn("alert_checks.failed", { check: name, error }); }
  }
  return summary;
}

type StuckHandover = {
  id: string;
  client_id: string;
  client_name: string;
  conversation_id: string;
  customer_handle: string;
  channel_kind: string;
  channel_name: string;
  minutes_waiting: number;
};

// Open private-pilot handovers older than the threshold with no owner reply
// since the handover, and no finished (or exhausted) delivery for this step.
async function stuckHandovers(kind: "owner_reminder" | "operator_stuck_handover", minutes: number,
  ownerEmailOnly: boolean): Promise<StuckHandover[]> {
  return (await query<StuckHandover>(
    `select e.id,e.client_id,cl.name client_name,e.conversation_id,c.customer_handle,ch.kind::text channel_kind,ch.name channel_name,
       floor(extract(epoch from now()-e.created_at)/60)::int minutes_waiting
     from escalations e
     join private_pilot_settings p on p.client_id=e.client_id
     join clients cl on cl.id=e.client_id
     join conversations c on c.id=e.conversation_id and c.client_id=e.client_id
     join channels ch on ch.id=c.channel_id and ch.client_id=c.client_id
     left join selfserve_settings s on s.client_id=e.client_id
     where e.status in ('open','claimed') and c.status='escalated'
       and e.created_at<=now()-make_interval(mins=>$1)
       and e.created_at>now()-make_interval(days=>$2)
       and ($3::boolean=false or coalesce((s.alerts->>'owner_email_enabled')::boolean,true))
       and not exists(select 1 from messages m where m.client_id=e.client_id and m.conversation_id=e.conversation_id
         and m.sender_role='operator' and m.created_at>=e.created_at)
       and (not exists(select 1 from platform_alert_deliveries d where d.escalation_id=e.id and d.kind=$4)
         or exists(select 1 from platform_alert_deliveries d where d.escalation_id=e.id and d.kind=$4
           and d.status='failed' and d.attempt_count<$5))
     order by e.created_at,e.id limit $6`,
    [minutes, STUCK_LOOKBACK_DAYS, ownerEmailOnly, kind, MAX_PLATFORM_ALERT_ATTEMPTS, BATCH_LIMIT])).rows;
}

export async function sendOwnerReminders(options: AlertCheckOptions = {}): Promise<number> {
  const { ownerReminderMinutes } = alertSettings();
  let sent = 0;
  for (const handover of await stuckHandovers("owner_reminder", ownerReminderMinutes, true)) {
    const outcome = await sendOwnerHandoverEmails(handover.client_id, handover.id, "owner_reminder", {
      context: handover, minutesWaiting: handover.minutes_waiting, fetchFn: options.fetchFn });
    sent += outcome.sent;
  }
  return sent;
}

export async function sendOperatorStuckAlerts(options: AlertCheckOptions = {}): Promise<number> {
  const { operatorAlertMinutes, operatorRecipients } = alertSettings();
  let sent = 0;
  for (const handover of await stuckHandovers("operator_stuck_handover", operatorAlertMinutes, false)) {
    const business = alertLine(handover.client_name);
    const message = {
      subject: `Pronto operator alert: handover waiting ${handover.minutes_waiting} minutes`,
      text: [
        `A ${handover.channel_kind} handover for ${business} has waited ${handover.minutes_waiting} minutes without an owner reply.`,
        "Pronto remains paused in that conversation; it will not resume by itself.",
        "The owner has been reminded if handover emails are on. Contact the business if needed.",
        `Business: ${appBaseUrl()}/admin/businesses/${handover.client_id}`,
      ].join("\n"),
    };
    const targets = operatorRecipients.length ? operatorRecipients : ["unconfigured"];
    for (const recipient of targets) {
      const result = await deliverPlatformAlert({
        dedupeKey: `operator_stuck_handover:${handover.id}:${recipient}`,
        kind: "operator_stuck_handover",
        clientId: handover.client_id,
        escalationId: handover.id,
        recipient,
        ...message,
        skipReason: operatorRecipients.length ? undefined : "PRONTO_OPERATOR_ALERT_EMAILS is not set.",
        fetchFn: options.fetchFn,
      });
      if (result.status === "sent" && !result.duplicate) sent++;
    }
  }
  return sent;
}

const conditionLabels: Record<PrivatePilotAlertCondition, (minutes: number) => string> = {
  inbound_dead: () => "Inbound customer messages stopped (dead jobs)",
  outbound_stopped: () => "Outbound replies dead or with uncertain delivery",
  inbound_queue_age: (minutes) => `Inbound messages waiting longer than ${minutes} minutes`,
  connection_issue: () => "Instagram connections expired, revoked or needing a subscription check",
  allowance_reached: () => "Daily AI allowance reached",
};

// Atomically take the condition's throttle slot so concurrent workers send at
// most one email per condition per throttle window.
async function claimThrottle(condition: string, throttleMinutes: number): Promise<Date | null> {
  const row = (await query<{ last_attempt_at: Date }>(
    `insert into platform_alert_throttles(condition,last_attempt_at) values($1,now())
     on conflict(condition) do update set last_attempt_at=now()
       where platform_alert_throttles.last_attempt_at<=now()-make_interval(mins=>$2)
     returning last_attempt_at`, [condition, throttleMinutes])).rows[0];
  return row?.last_attempt_at ?? null;
}

export async function sendOperatorHealthAlerts(options: AlertCheckOptions = {}): Promise<string[]> {
  const { throttleMinutes, queueAgeMinutes, operatorRecipients } = alertSettings();
  const rows = await privatePilotAlertBreakdown(queueAgeMinutes);
  const grouped = new Map<PrivatePilotAlertCondition, typeof rows>();
  for (const row of rows) grouped.set(row.condition, [...(grouped.get(row.condition) ?? []), row]);
  const alerted: string[] = [];
  for (const [condition, items] of grouped) {
    const slot = await claimThrottle(condition, throttleMinutes);
    if (!slot) continue;
    alerted.push(condition);
    const label = conditionLabels[condition](queueAgeMinutes);
    const total = items.reduce((sum, item) => sum + item.count, 0);
    const text = [
      `${label}: ${total} across ${items.length} business${items.length === 1 ? "" : "es"}.`,
      "",
      ...items.map((item) => `- ${alertLine(item.client_name)}: ${item.count}`),
      "",
      `Open the admin console: ${appBaseUrl()}/admin`,
      `Repeats at most every ${throttleMinutes} minutes while the condition remains.`,
    ].join("\n");
    const targets = operatorRecipients.length ? operatorRecipients : ["unconfigured"];
    for (const recipient of targets)
      await deliverPlatformAlert({
        dedupeKey: `operator_health:${condition}:${slot.toISOString()}:${recipient}`,
        kind: "operator_health",
        recipient,
        subject: `Pronto operator alert: ${label}`,
        text,
        skipReason: operatorRecipients.length ? undefined : "PRONTO_OPERATOR_ALERT_EMAILS is not set.",
        fetchFn: options.fetchFn,
      });
  }
  return alerted;
}
