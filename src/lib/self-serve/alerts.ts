import { sendEmail } from "@/lib/channels/email";
import { usesLegacyPlaintextCredentials } from "@/lib/channels/credentials";
import { protectedDemoDeployment } from "@/lib/deployment-profile";
import { query } from "@/lib/db";
import { sendChannelText } from "@/lib/channels/dispatch";
import { decryptChannelCredentials } from "@/lib/channels/credentials";
import { AmbiguousProviderAcceptanceError } from "@/lib/channels/provider-error";
import type { Channel } from "@/lib/types";
import type { OwnerNotificationResult } from "@/lib/escalations";
import { appBaseUrl } from "@/lib/env";
import { privatePilotEnabled } from "@/lib/pilot-policy";
import {
  alertLine,
  deliverPlatformAlert,
  platformMailConfigured,
} from "@/lib/platform-mail";
import { handoverWhy } from "@/lib/escalation-reasons";
import { selfServeUIEnabled } from "./settings";
import { getSettings, type Settings } from "./store";

type HandoverAlertContext = {
  conversation_id: string;
  customer_handle: string;
  channel_kind: string;
  channel_name: string;
  reason_code?: string | null;
  reason_detail?: string | null;
};

/**
 * Owner alerts outside the dashboard (handover emails, WhatsApp, Telegram and
 * reminders). Off unless PRONTO_OWNER_EXTERNAL_ALERTS=1: for now triage is
 * silent and handovers wait in the business's dashboard.
 */
export function ownerExternalAlertsEnabled(): boolean {
  return process.env.PRONTO_OWNER_EXTERNAL_ALERTS === "1";
}
export const DASHBOARD_ONLY_DETAIL = "Dashboard only: owner alerts outside the dashboard are off. The handover is waiting in the dashboard.";

// Private-pilot workspaces default owner handover email ON; an explicit owner
// choice stored in selfserve_settings.alerts.owner_email_enabled wins.
export async function privatePilotWorkspace(clientId: string): Promise<boolean> {
  if (!privatePilotEnabled()) return false;
  return Boolean((await query("select 1 from private_pilot_settings where client_id=$1", [clientId])).rowCount);
}
export function ownerEmailAlertsEnabled(
  config: Pick<Settings, "alerts">,
  pilotWorkspace: boolean,
): boolean {
  return config.alerts?.owner_email_enabled ?? pilotWorkspace;
}

// Owners who can reply, at an account email confirmed by accepting the
// operator-issued workspace invitation sent to that same address.
export async function ownerAlertRecipients(
  clientId: string,
): Promise<Array<{ user_id: string; email: string }>> {
  return (
    await query<{ user_id: string; email: string }>(
      `select u.id user_id,lower(u.email) email from users u
       where u.client_id=$1 and u.role='client'
         and exists(select 1 from staff_permission_grants g where g.client_id=$1 and g.user_id=u.id and g.permission='conversation.respond')
         and exists(select 1 from workspace_invitations w where w.client_id=$1 and lower(w.email)=lower(u.email) and w.accepted_at is not null)
       order by u.created_at,u.id`,
      [clientId],
    )
  ).rows;
}

export function handoverAlertText(
  escalation: HandoverAlertContext,
  step: "owner_handover" | "owner_reminder",
  minutesWaiting?: number,
): { subject: string; text: string } {
  const customer = alertLine(escalation.customer_handle || "a customer");
  const channelName = alertLine(escalation.channel_name);
  const native = nativeInboxLink(escalation.channel_kind, customer);
  const lines = [
    step === "owner_reminder"
      ? `Reminder: ${customer} on ${channelName} is still waiting for you${minutesWaiting ? ` (${minutesWaiting} minutes so far)` : ""}.`
      : `Pronto needs your help with ${customer} on ${channelName}.`,
    `Why: ${alertLine(handoverWhy(escalation.reason_code ?? null, escalation.reason_detail ?? null), 220)}`,
    `Reply directly in the original ${escalation.channel_kind} conversation.${escalation.reason_code === "operational_failure" ? "" : " Pronto stays paused in this conversation until you reply."}`,
    ...(native ? [`Open ${escalation.channel_kind === "instagram" ? "Instagram" : escalation.channel_kind}: ${native}`] : []),
    `View in Pronto: ${appBaseUrl()}/client/conversations/${escalation.conversation_id}`,
    "",
    "You can turn these emails off in Pronto under Handovers.",
  ];
  return {
    subject: step === "owner_reminder" ? "Reminder: a customer is waiting for you" : "Pronto handover: a customer needs you",
    text: lines.join("\n"),
  };
}

function nativeInboxLink(kind: string, customer: string): string | null {
  return kind === "instagram"
    ? "https://www.instagram.com/direct/inbox/"
    : kind === "whatsapp" && /^\+?\d{7,15}$/.test(customer)
      ? `https://wa.me/${customer.replace("+", "")}`
      : null;
}

async function handoverAlertContext(clientId: string, escalationId: string) {
  return (
    await query<HandoverAlertContext>(
      "select e.conversation_id,c.customer_handle,ch.kind channel_kind,ch.name channel_name,e.reason_code,e.reason_detail from escalations e join conversations c on c.id=e.conversation_id and c.client_id=e.client_id join channels ch on ch.id=c.channel_id and ch.client_id=c.client_id where e.client_id=$1 and e.id=$2 and e.status in ('open','claimed')",
      [clientId, escalationId],
    )
  ).rows[0];
}

export type OwnerEmailOutcome = {
  sent: number;
  failed: boolean;
  uncertain: boolean;
  skipped: string | null;
};

// One delivery record per escalation, step and owner; repeated calls never
// send the same step to the same owner twice.
export async function sendOwnerHandoverEmails(
  clientId: string,
  escalationId: string,
  step: "owner_handover" | "owner_reminder",
  options: { context?: HandoverAlertContext; minutesWaiting?: number; fetchFn?: typeof fetch } = {},
): Promise<OwnerEmailOutcome> {
  if (!ownerExternalAlertsEnabled()) return { sent: 0, failed: false, uncertain: false, skipped: DASHBOARD_ONLY_DETAIL };
  const context = options.context ?? (await handoverAlertContext(clientId, escalationId));
  if (!context)
    return { sent: 0, failed: false, uncertain: false, skipped: "Handover is no longer open." };
  const recipients = await ownerAlertRecipients(clientId);
  if (!recipients.length) {
    const reason = "No verified owner email with reply permission is available.";
    await deliverPlatformAlert({
      dedupeKey: `${step}:${escalationId}:none`, kind: step, clientId, escalationId,
      recipient: "none", subject: "Pronto handover", text: "", skipReason: reason,
    });
    return { sent: 0, failed: false, uncertain: false, skipped: reason };
  }
  const message = handoverAlertText(context, step, options.minutesWaiting);
  const outcome: OwnerEmailOutcome = { sent: 0, failed: false, uncertain: false, skipped: null };
  for (const recipient of recipients) {
    const result = await deliverPlatformAlert({
      dedupeKey: `${step}:${escalationId}:${recipient.user_id}`,
      kind: step,
      clientId,
      escalationId,
      recipient: recipient.email,
      ...message,
      fetchFn: options.fetchFn,
    });
    if (result.status === "sent") outcome.sent++;
    else if (result.status === "uncertain" || result.status === "sending") outcome.uncertain = true;
    else if (result.status === "failed") outcome.failed = true;
    else outcome.skipped = result.detail;
  }
  return outcome;
}

export async function ownerAlertView(clientId: string, config: Pick<Settings, "alerts"> | null) {
  const pilot = await privatePilotWorkspace(clientId);
  if (!pilot || !config) return null;
  const recipients = await ownerAlertRecipients(clientId);
  return {
    email_enabled: ownerEmailAlertsEnabled(config, pilot),
    recipients: recipients.map((r) => r.email),
    delivery_configured: platformMailConfigured(),
  };
}
export async function selfServeAlert(
  escalationId: string,
  clientId: string,
  notificationKind = "initial",
): Promise<OwnerNotificationResult | null> {
  if (!selfServeUIEnabled()) return null;
  if (protectedDemoDeployment())
    return {
      status: "skipped",
      detail: "External staff alerts remain disabled in the protected demo.",
    };
  const config = await getSettings(clientId);
  if (!config?.enabled) return null;
  if (notificationKind !== "initial")
    return {
      status: "skipped",
      detail: "Self-serve alerts do not use the legacy reminder schedule.",
    };
  const targets = [
    ...(config.alerts.whatsapp_enabled
      ? [{ kind: "whatsapp", destination: config.alerts.whatsapp_number }]
      : []),
    ...(config.alerts.email_enabled
      ? [{ kind: "email", destination: config.alerts.email_address }]
      : []),
  ];
  const ownerEmail = ownerEmailAlertsEnabled(
    config,
    await privatePilotWorkspace(clientId),
  );
  if (!targets.length && !ownerEmail)
    return {
      status: "skipped",
      detail: "Owner alerts are off. The handover remains open.",
    };
  const escalation = await handoverAlertContext(clientId, escalationId);
  if (!escalation)
    return { status: "skipped", detail: "Handover is no longer open." };
  let sent = 0;
  let uncertain = false;
  let failed = false;
  let skipped: string | null = null;
  if (ownerEmail) {
    const owner = await sendOwnerHandoverEmails(clientId, escalationId, "owner_handover", { context: escalation });
    sent += owner.sent;
    uncertain ||= owner.uncertain;
    failed ||= owner.failed;
    skipped = owner.skipped;
  }
  for (const target of targets) {
    const existing = (
      await query<{ status: string }>(
        "select status from selfserve_alert_deliveries where client_id=$1 and escalation_id=$2 and kind=$3",
        [clientId, escalationId, target.kind],
      )
    ).rows[0];
    if (existing?.status === "sent") {
      sent++;
      continue;
    }
    if (existing?.status === "sending" || existing?.status === "uncertain") {
      uncertain = true;
      continue;
    }
    const channel = (
      await query<Channel>(
        `select c.* from channels c join staff_notification_destinations d on d.client_id=c.client_id and d.kind=c.kind::text
    join users u on u.id=d.recipient_user_id and u.client_id=d.client_id and u.role='client'
    where c.client_id=$1 and c.kind::text=$2 and c.status='active' and d.destination=$3 and d.enabled=true and d.verified_at is not null
    and exists(select 1 from staff_permission_grants g where g.client_id=$1 and g.user_id=u.id and g.permission in ('conversation.respond','conversation.release')) limit 1`,
        [clientId, target.kind, target.destination],
      )
    ).rows[0];
    if (!channel) {
      failed = true;
      continue;
    }
    const claim = await query(
      `insert into selfserve_alert_deliveries(client_id,escalation_id,kind,destination,status) values($1,$2,$3,$4,'sending')
   on conflict(client_id,escalation_id,kind) do update set status='sending',destination=excluded.destination,error=null,updated_at=now() where selfserve_alert_deliveries.status='failed' returning id`,
      [clientId, escalationId, target.kind, target.destination],
    );
    if (!claim.rowCount) {
      uncertain = true;
      continue;
    }
    try {
      const customer = (escalation.customer_handle || "a customer")
        .replace(/[\r\n]/g, " ")
        .slice(0, 100);
      const native = nativeInboxLink(escalation.channel_kind, customer);
      const why = handoverWhy(escalation.reason_code ?? null, escalation.reason_detail ?? null).replace(/[\r\n]/g, " ");
      const text = `Pronto needs your help with ${customer} on ${escalation.channel_name.replace(/[\r\n]/g, " ").slice(0, 100)}. Why: ${why} Reply directly in the original ${escalation.channel_kind} conversation.${native ? ` Open: ${native}` : ""}`;
      let delivered: { providerMessageId?: string };
      if (channel.kind === "email") {
        if (usesLegacyPlaintextCredentials(channel))
          throw new Error(
            "Encrypt email channel credentials before sending alerts.",
          );
        const selected = decryptChannelCredentials(channel);
        if (
          (process.env.PRONTO_CUSTOMER_DEMO_ENABLED === "1" ||
            process.env.PRONTO_DEMO_ONLY_DELIVERY === "1") &&
          selected.credentials.provider !== "local_smtp"
        )
          throw new Error(
            "External staff email is disabled in the local customer sandbox.",
          );
        const sent = await sendEmail({
          channel: selected,
          to: target.destination,
          subject: "Pronto handover",
          text,
        });
        delivered = { providerMessageId: sent.messageId };
      } else
        delivered = await sendChannelText({
          channelId: channel.id,
          clientId,
          externalThreadId: target.destination,
          text,
        });
      await query(
        "update selfserve_alert_deliveries set status='sent',provider_message_id=$4,updated_at=now() where client_id=$1 and escalation_id=$2 and kind=$3",
        [
          clientId,
          escalationId,
          target.kind,
          delivered?.providerMessageId ?? null,
        ],
      );
      sent++;
    } catch (error) {
      const ambiguous = error instanceof AmbiguousProviderAcceptanceError;
      uncertain ||= ambiguous;
      failed ||= !ambiguous;
      await query(
        "update selfserve_alert_deliveries set status=$4,error=$5,updated_at=now() where client_id=$1 and escalation_id=$2 and kind=$3",
        [
          clientId,
          escalationId,
          target.kind,
          ambiguous ? "uncertain" : "failed",
          ambiguous
            ? "Delivery is uncertain; reconcile before retrying."
            : "Delivery failed. Check the channel and verified destination.",
        ],
      );
    }
  }
  return uncertain
    ? {
        status: "failed",
        ambiguous: true,
        detail:
          "Some owner alerts have uncertain delivery; reconcile before retrying.",
      }
    : failed
      ? {
          status: "failed",
          detail:
            "An owner alert could not be delivered. Check its verified destination and channel.",
        }
      : sent
        ? { status: "sent", detail: `${sent} owner alert(s) delivered.` }
        : {
            status: "skipped",
            detail: skipped ?? "No owner alert was delivered. The handover remains open.",
          };
}
