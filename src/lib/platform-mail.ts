import { z } from "zod";
import { query } from "@/lib/db";
import { sendResendEmail } from "@/lib/channels/email";
import { AmbiguousProviderAcceptanceError, ProviderSendError } from "@/lib/channels/provider-error";
import { protectedDemoDeployment } from "@/lib/deployment-profile";
import { logWarn } from "@/lib/logger";

// Alert email sent from Pronto itself through the platform Resend account.
// Business channels are never used, so Instagram-only workspaces still get
// alerts. Message bodies must never be passed to this module.

export type PlatformAlertKind =
  | "owner_handover"
  | "owner_reminder"
  | "operator_stuck_handover"
  | "operator_health";

export type PlatformAlertStatus = "sent" | "failed" | "uncertain" | "skipped" | "sending";

export type PlatformAlertResult = {
  status: PlatformAlertStatus;
  detail: string;
  // True when this call did not attempt a send because the step already ran.
  duplicate?: boolean;
  providerMessageId?: string;
};

export const MAX_PLATFORM_ALERT_ATTEMPTS = 5;
const LEASE_MINUTES = 2;

export function platformMailConfig(): { apiKey: string; from: string } | { unavailable: string } {
  if (protectedDemoDeployment())
    return { unavailable: "Platform alert email is disabled in the protected demo." };
  if (process.env.PRONTO_CUSTOMER_DEMO_ENABLED === "1" || process.env.PRONTO_DEMO_ONLY_DELIVERY === "1")
    return { unavailable: "Platform alert email is disabled in the local customer sandbox." };
  const apiKey = process.env.PRONTO_ALERT_RESEND_API_KEY?.trim();
  const from = process.env.PRONTO_ALERT_FROM_ADDRESS?.trim();
  if (!apiKey || !from)
    return { unavailable: "Platform alert email is not configured (PRONTO_ALERT_RESEND_API_KEY and PRONTO_ALERT_FROM_ADDRESS)." };
  if (!validSender(from))
    return { unavailable: "PRONTO_ALERT_FROM_ADDRESS must be an email address, optionally as Name <address>." };
  return { apiKey, from };
}

export function platformMailConfigured(): boolean {
  return "apiKey" in platformMailConfig();
}

export function parseAlertRecipients(value: string | undefined): string[] {
  return [...new Set((value ?? "").split(",").map((item) => item.trim().toLowerCase())
    .filter((item) => validAddress(item)))];
}

function validAddress(value: string): boolean {
  return value.length <= 254 && !/[\r\n<>]/.test(value) && z.email().safeParse(value).success;
}

function validSender(value: string): boolean {
  if (/[\r\n]/.test(value) || value.length > 320) return false;
  const named = /^[^<>"]{1,64}<([^<>]+)>$/.exec(value);
  return validAddress(named ? named[1].trim() : value);
}

export function alertLine(value: string, max = 100): string {
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

export type PlatformAlertInput = {
  dedupeKey: string;
  kind: PlatformAlertKind;
  recipient: string;
  subject: string;
  text: string;
  clientId?: string | null;
  escalationId?: string | null;
  // Record the step as skipped with this reason instead of sending.
  skipReason?: string;
  fetchFn?: typeof fetch;
};

// Durable, idempotent delivery. Each dedupe key is sent at most once: a sent,
// sending or uncertain row is never re-sent; failed rows retry with backoff up
// to MAX_PLATFORM_ALERT_ATTEMPTS; skipped rows are retried once configured.
export async function deliverPlatformAlert(input: PlatformAlertInput): Promise<PlatformAlertResult> {
  const recipient = input.recipient.trim().toLowerCase();
  if (!input.dedupeKey || input.dedupeKey.length > 400) throw new Error("Invalid platform alert key.");
  if (/[\r\n]/.test(input.subject)) throw new Error("Alert subject must be one line.");
  const config = platformMailConfig();
  if (input.skipReason || "unavailable" in config || !validAddress(recipient)) {
    const detail = input.skipReason ?? ("unavailable" in config ? config.unavailable : "Alert recipient is not a valid email address.");
    const recorded = await query<{ status: string }>(
      `insert into platform_alert_deliveries(dedupe_key,kind,client_id,escalation_id,recipient,status,error)
       values($1,$2,$3,$4,$5,'skipped',$6)
       on conflict(dedupe_key) do update set error=excluded.error,updated_at=now()
         where platform_alert_deliveries.status='skipped'
       returning status`,
      [input.dedupeKey, input.kind, input.clientId ?? null, input.escalationId ?? null, recipient.slice(0, 254) || "unconfigured", detail]);
    if (!recorded.rowCount) return existingResult(input.dedupeKey);
    return { status: "skipped", detail };
  }
  const claim = await query<{ id: string; attempt_count: number }>(
    `insert into platform_alert_deliveries(dedupe_key,kind,client_id,escalation_id,recipient,status,attempt_count,lease_expires_at)
     values($1,$2,$3,$4,$5,'sending',1,now()+make_interval(mins=>$6))
     on conflict(dedupe_key) do update set status='sending',attempt_count=platform_alert_deliveries.attempt_count+1,
       lease_expires_at=excluded.lease_expires_at,error=null,updated_at=now()
     where platform_alert_deliveries.status='skipped' or (platform_alert_deliveries.status='failed'
       and platform_alert_deliveries.attempt_count<$7
       and platform_alert_deliveries.updated_at<=now()-make_interval(secs=>30*power(2,platform_alert_deliveries.attempt_count)::int))
     returning id,attempt_count`,
    [input.dedupeKey, input.kind, input.clientId ?? null, input.escalationId ?? null, recipient, LEASE_MINUTES,
      MAX_PLATFORM_ALERT_ATTEMPTS]);
  const row = claim.rows[0];
  if (!row) return existingResult(input.dedupeKey);
  try {
    const sent = await sendResendEmail({
      apiKey: config.apiKey,
      from: config.from,
      to: recipient,
      subject: input.subject,
      text: input.text,
      headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" },
      idempotencyKey: `pronto-alert/${row.id}`,
      fetchFn: input.fetchFn,
    });
    await query(
      `update platform_alert_deliveries set status='sent',sent_at=now(),provider_message_id=$2,lease_expires_at=null,
       error=null,updated_at=now() where id=$1 and status='sending'`, [row.id, sent.providerMessageId ?? null]);
    return { status: "sent", detail: "Alert email sent.", providerMessageId: sent.providerMessageId };
  } catch (error) {
    const ambiguous = error instanceof AmbiguousProviderAcceptanceError ||
      (error instanceof ProviderSendError && error.ambiguous) ||
      !(error instanceof ProviderSendError);
    const status = ambiguous ? "uncertain" : "failed";
    const detail = ambiguous
      ? "Alert email acceptance is uncertain; reconcile in Resend before retrying."
      : `Alert email was rejected (${error instanceof Error ? error.message : "provider error"}).`;
    await query(
      `update platform_alert_deliveries set status=$2,error=$3,lease_expires_at=null,updated_at=now()
       where id=$1 and status='sending'`, [row.id, status, detail]);
    logWarn("platform_alert.delivery_" + status, { kind: input.kind, deliveryId: row.id,
      attempt: row.attempt_count, error });
    return { status, detail };
  }
}

async function existingResult(dedupeKey: string): Promise<PlatformAlertResult> {
  const row = (await query<{ status: PlatformAlertStatus; error: string | null; attempt_count: number }>(
    "select status,error,attempt_count from platform_alert_deliveries where dedupe_key=$1", [dedupeKey])).rows[0];
  if (!row) return { status: "failed", detail: "Alert delivery record is missing.", duplicate: true };
  const detail = row.status === "sent" ? "Alert email already sent."
    : row.status === "sending" ? "Alert email is being sent by another worker."
      : row.error ?? `Alert email is ${row.status}.`;
  return { status: row.status, detail, duplicate: true };
}

// Mirrors the outbox lease convention: a send that never finished may have
// been accepted, so it becomes uncertain rather than being retried.
export async function markStalePlatformAlertsUncertain(): Promise<number> {
  const result = await query(
    `update platform_alert_deliveries set status='uncertain',lease_expires_at=null,
       error='Send lease expired; reconcile in Resend before retrying.',updated_at=now()
     where status='sending' and lease_expires_at<now()`, []);
  return result.rowCount ?? 0;
}
