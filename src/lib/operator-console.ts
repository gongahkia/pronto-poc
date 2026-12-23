import { accountState, customerReserve, readAccountLimits } from "@/lib/llm/account-limits";
import { supportNotes } from "@/lib/business-support-notes";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth";
import { query, transaction } from "@/lib/db";
import { recordAuditLog } from "@/lib/audit";
import { requirePrivatePilot } from "@/lib/pilot-policy";
import { hashPassword } from "@/lib/password";
import { requireRecentOperatorMfa } from "@/lib/mfa";
import { getOperationsReport } from "@/lib/operations-report";
import { getWorkspaceUsage } from "@/lib/analytics/usage";
import { pilotSettings, setOwnerChatFirst, setPilotPaused } from "@/lib/private-pilot";
import { listOnboardingStages } from "@/lib/onboarding";
import { getChannelActivationSummary } from "@/lib/managed-approvals";
import { retrySource } from "@/lib/self-serve/settings";
import { retryStaffNotification } from "@/lib/staff-notifications";
import { handoverWhy } from "@/lib/escalation-reasons";
import { flushOutboundMessage } from "@/lib/channels/outbox";
import { eraseCustomer } from "@/lib/privacy-erase";

export function assertConsoleOperator(actor: SessionUser) {
  requirePrivatePilot();
  if (actor.role !== "operator")
    throw new Error("Operator access is required.");
}
export type ConsoleBusiness = {
  id: string;
  name: string;
  slug: string;
  status: string;
  paused: boolean | null;
  daily_call_limit: number | null;
  daily_token_limit: string | null;
  calls: number;
  reserved_tokens: string;
  connections: number;
  active_channels: number;
  attention: number;
};
export async function consoleBusinesses(
  actor: SessionUser,
  search = "",
  page = 1,
) {
  assertConsoleOperator(actor);
  const filter = z.string().trim().max(100).parse(search);
  const offset = (z.number().int().min(1).max(10000).parse(page) - 1) * 50;
  return (
    await query<ConsoleBusiness>(
      `select c.id,c.name,c.slug,c.status,p.paused,p.daily_call_limit,p.daily_token_limit,
    coalesce(u.calls,0)::int calls,coalesce(u.reserved_tokens,0)::text reserved_tokens,
    (select count(*)::int from channels ch where ch.client_id=c.id) connections,
    (select count(*)::int from channels ch where ch.client_id=c.id and ch.status='active') active_channels,
    ((select count(*) from inbound_jobs j where j.client_id=c.id and j.status='dead')+
     (select count(*) from outbound_messages o where o.client_id=c.id and o.status in ('failed','uncertain','dead'))+
     (select count(*) from staff_notification_jobs n where n.client_id=c.id and n.status in ('failed','uncertain','dead'))+
     (select count(*) from selfserve_sources s where s.client_id=c.id and s.status='failed' and s.deleted_at is null))::int attention
    from clients c left join private_pilot_settings p on p.client_id=c.id
    left join private_pilot_usage u on u.client_id=c.id and u.day=(now() at time zone 'UTC')::date
    where position(lower($1) in lower(c.name || ' ' || c.slug))>0 order by c.created_at desc,c.id limit 51 offset $2`,
      [filter, offset],
    )
  ).rows;
}
export async function consoleOperations(actor: SessionUser) {
  assertConsoleOperator(actor);
  const report = await getOperationsReport();
  const sources = await query<{
    status: string;
    count: string;
    oldest_at: Date | null;
  }>(
    "select status,count(*)::text count,min(created_at) oldest_at from selfserve_sources where deleted_at is null and status in ('processing','failed') group by status",
  );
  const aiAccounts = (await readAccountLimits()).map((row) => ({
    ...row,
    state: accountState(row),
    keptForCustomers: row.limit === null ? null : customerReserve(row.limit),
  }));
  return {
    aiAccounts,
    sources: sources.rows,
    inbound: report.inbound,
    outbound: report.outbound,
    staff: report.staff,
    heartbeatAt: report.heartbeatAt,
    workerFresh: report.workerFresh,
    processingMode: report.processingMode,
    stalledInbound: report.stalledInbound,
    unacknowledgedErrors: report.errors.length,
    errors: report.errors.map(
      ({ id, clientId, eventName, source, occurredAt }) => ({
        id,
        clientId,
        eventName,
        source,
        occurredAt,
      }),
    ),
  };
}

export type ServiceLogEntry = {
  id: string;
  client_id: string | null;
  source: string;
  event: string;
  level: "info" | "warning" | "error";
  occurred_at: Date | string;
};

export async function consoleServiceLog(actor: SessionUser) {
  assertConsoleOperator(actor);
  const actions = [
    "pilot.operator_bootstrapped",
    "operator.created",
    "workspace.onboarded",
    "workspace.invitation_accepted",
    "auth.password_reset_link_created",
    "auth.password_reset",
    "pilot.paused",
    "pilot.resumed",
    "instagram.connection_saved",
    "instagram.disconnected",
    "instagram.expired",
    "instagram.revoked",
    "instagram.subscription_check_required",
    "channel.activated_by_operator",
    "channel.activated_automatically",
    "instagram.connection_failed",
    "instagram.activation_blocked",
    "outbound.retry_requested",
    "outbound.uncertain_resolved",
  ];
  // select operational codes and references without loading raw bodies or metadata
  return (await query<ServiceLogEntry>(
    `select * from (
      (select id, client_id, source, event_name as event, severity as level, occurred_at
       from error_events order by occurred_at desc, id desc limit 50)
      union all
      (select id, client_id, 'audit', action,
         case when action in ('instagram.connection_failed', 'instagram.activation_blocked') then 'warning' else 'info' end, created_at
       from audit_logs where action = any($1::text[]) order by created_at desc, id desc limit 50)
      union all
      (select id, client_id, 'outbound', 'outbound.sent', 'info', updated_at
       from outbound_messages where status = 'sent' order by updated_at desc, id desc limit 50)
    ) events order by occurred_at desc, id desc limit 50`,
    [actions],
  )).rows;
}

export type ConsoleAttention = {
  id: string;
  client_id: string;
  client_name: string;
  kind: string;
  status: string;
  created_at: Date;
};
export async function consoleAttention(actor: SessionUser) {
  assertConsoleOperator(actor);
  return (
    await query<ConsoleAttention>(`select * from (
    select j.id,j.client_id,c.name client_name,'inbound' kind,j.status::text,j.created_at from inbound_jobs j join clients c on c.id=j.client_id where j.status='dead'
    union all select o.id,o.client_id,c.name,'outbound',o.status::text,o.created_at from outbound_messages o join clients c on c.id=o.client_id where o.status in ('failed','uncertain','dead')
    union all select n.id,n.client_id,c.name,'staff',n.status,n.created_at from staff_notification_jobs n join clients c on c.id=n.client_id where n.status in ('failed','uncertain','dead')
    union all select s.id,s.client_id,c.name,'source',s.status,s.created_at from selfserve_sources s join clients c on c.id=s.client_id where s.status='failed' and s.deleted_at is null
    ) attention order by created_at desc,id desc limit 100`)
  ).rows;
}
export async function consoleBusiness(actor: SessionUser, clientId: string) {
  assertConsoleOperator(actor);
  z.uuid().parse(clientId);
  const business = (
    await query<{ id: string; name: string; slug: string; status: string }>(
      "select id,name,slug,status from clients where id=$1",
      [clientId],
    )
  ).rows[0];
  if (!business) return null;
  const [
    settings,
    stages,
    channels,
    invitations,
    conversations,
    audit,
    usage,
    reservation,
    staff,
  ] = await Promise.all([
    pilotSettings(clientId),
    listOnboardingStages(clientId),
    query<{
      id: string;
      name: string;
      kind: string;
      status: string;
      external_id: string | null;
      last_health_status: string | null;
      last_health_check_at: Date | null;
      connection_state: string | null;
      last_inbound_at: Date | null;
      last_outbound_at: Date | null;
    }>(
      `select id,name,kind,status,external_id,last_health_status,last_health_check_at,settings->>'connectionState' connection_state,
      (select max(j.created_at) from inbound_jobs j where j.client_id=channels.client_id and j.channel_id=channels.id) last_inbound_at,
      (select max(o.sent_at) from outbound_messages o where o.client_id=channels.client_id and o.channel_id=channels.id and o.status='sent') last_outbound_at from channels where client_id=$1 order by created_at limit 50`,
      [clientId],
    ),
    query<{
      id: string;
      email: string;
      name: string;
      expires_at: Date;
      accepted_at: Date | null;
      revoked_at: Date | null;
      expired: boolean;
    }>(
      "select id,email,name,expires_at,accepted_at,revoked_at,expires_at<=now() expired from workspace_invitations where client_id=$1 order by created_at desc limit 50",
      [clientId],
    ),
    query<{ id: string; status: string; last_message_at: Date; reason_code: string | null; reason_detail: string | null }>(
      `select c.id,c.status,c.last_message_at,e.reason_code,e.reason_detail from conversations c
        left join lateral (select reason_code,reason_detail from escalations e where e.client_id=c.client_id
          and e.conversation_id=c.id and e.status in ('open','claimed') order by e.created_at desc limit 1) e on true
        where c.client_id=$1 order by c.last_message_at desc,c.id desc limit 50`,
      [clientId],
    ),
    query<{
      id: string;
      action: string;
      target_type: string;
      created_at: Date;
      actor_name: string | null;
    }>(
      `select a.id,a.action,a.target_type,a.created_at,u.name actor_name from audit_logs a left join users u on u.id=a.actor_user_id where a.client_id=$1 order by a.created_at desc limit 50`,
      [clientId],
    ),
    getWorkspaceUsage(clientId),
    query<{ calls: number; reserved_tokens: string }>(
      "select calls,reserved_tokens from private_pilot_usage where client_id=$1 and day=(now() at time zone 'UTC')::date",
      [clientId],
    ),
    query<{ id: string; name: string; email: string; permissions: string[] }>(
      `select u.id,u.name,u.email,coalesce(array_agg(g.permission) filter(where g.permission is not null),'{}') permissions
      from users u left join staff_permission_grants g on g.user_id=u.id and g.client_id=u.client_id where u.client_id=$1 and u.role='client' group by u.id order by u.name limit 50`,
      [clientId],
    ),
  ]);
  const connections = await Promise.all(
    channels.rows.map(async (channel) => ({
      ...channel,
      activation: await getChannelActivationSummary(clientId, channel.id),
    })),
  );
  return {
    business,
    settings,
    stages,
    channels: connections,
    invitations: invitations.rows,
    // Open handovers say why, quoting the owner's business rule (never the model's reasoning).
    conversations: conversations.rows.map(({ reason_code, reason_detail, ...row }) => ({
      ...row,
      handover: reason_code ? handoverWhy(reason_code, reason_detail) : null,
    })),
    audit: audit.rows,
    usage,
    reservation: reservation.rows[0] ?? { calls: 0, reserved_tokens: "0" },
    staff: staff.rows,
  };
}
export async function consoleOperators(actor: SessionUser) {
  assertConsoleOperator(actor);
  return (
    await query<{ id: string; name: string; email: string; created_at: Date }>(
      "select id,name,email,created_at from users where role='operator' order by created_at limit 100",
    )
  ).rows;
}
const supportInput = z.object({
  clientId: z.uuid(),
  conversationId: z.uuid(),
  reason: z.string().trim().min(10).max(500),
});
export async function readSupportTranscript(
  actor: SessionUser,
  input: unknown,
) {
  assertConsoleOperator(actor);
  const data = supportInput.parse(input);
  return transaction(async (db) => {
    const conversation = await db.query(
      "select id from conversations where client_id=$1 and id=$2 for share",
      [data.clientId, data.conversationId],
    );
    if (!conversation.rowCount)
      throw new Error("Conversation not found in this business.");
    await recordAuditLog(
      {
        clientId: data.clientId,
        actorUserId: actor.userId,
        action: "support.transcript_viewed",
        targetType: "conversation",
        targetId: data.conversationId,
        metadata: { reason: data.reason, limit: 100, noteLimit: 50 },
      },
      db,
    );
    const messages = await db.query<{
      id: string;
      sender_role: string;
      body: string;
      created_at: Date;
    }>(
      "select id,sender_role,body,created_at from messages where client_id=$1 and conversation_id=$2 order by created_at desc,id desc limit 101",
      [data.clientId, data.conversationId],
    );
    return {
      messages: messages.rows.slice(0, 100).reverse(),
      truncated: messages.rows.length > 100,
      notes: await supportNotes(data.clientId, data.conversationId, db),
    };
  });
}
export async function createConsoleOperator(
  actor: SessionUser,
  input: unknown,
) {
  assertConsoleOperator(actor);
  const data = z
    .object({
      name: z.string().trim().min(1).max(100),
      email: z
        .email()
        .max(254)
        .transform((v) => v.toLowerCase()),
      password: z.string().min(16).max(128),
      mfaCode: z.string().max(16).optional(),
    })
    .parse(input);
  await requireRecentOperatorMfa(actor, data.mfaCode);
  const password = await hashPassword(data.password);
  return transaction(async (db) => {
    const user = await db.query<{ id: string }>(
      "insert into users(name,email,role,password_hash) values($1,$2,'operator',$3) returning id",
      [data.name, data.email, password],
    );
    await recordAuditLog(
      {
        clientId: null,
        actorUserId: actor.userId,
        action: "operator.created",
        targetType: "user",
        targetId: user.rows[0].id,
      },
      db,
    );
    return { id: user.rows[0].id };
  });
}
export async function consoleAction(actor: SessionUser, input: unknown) {
  assertConsoleOperator(actor);
  const data = z
    .object({
      action: z.enum(["pause", "set_owner_chat_first", "retry_source", "retry_outbound", "resolve_uncertain", "retry_staff", "dismiss"]),
      kind: z.enum(["inbound", "outbound", "staff"]).optional(),
      note: z.string().max(500).optional(),
      clientId: z.uuid(),
      enabled: z.boolean().optional(),
      id: z.uuid().optional(),
      resolution: z.enum(["sent", "dead"]).optional(),
    })
    .parse(input);
  if (data.action === "pause") {
    await setPilotPaused(actor, data.clientId, true);
    return;
  }
  if (data.action === "set_owner_chat_first") {
    if (data.enabled === undefined) throw new Error("Choose on or off.");
    await setOwnerChatFirst(actor, data.clientId, data.enabled);
    return;
  }
  if (!data.id) throw new Error("A scoped item is required.");
  if (data.action === "retry_source") {
    await retrySource(data.clientId, actor.userId, data.id);
    return;
  }
  if (data.action === "retry_staff") {
    await retryStaffNotification({ clientId: data.clientId, jobId: data.id, actorUserId: actor.userId, reconciliation: data.note ?? "" });
    return;
  }
  if (data.action === "dismiss") {
    if (!data.kind) throw new Error("Choose what to dismiss.");
    return dismissStoppedWork(actor, data.clientId, data.kind, data.id, data.note);
  }
  if (data.action === "resolve_uncertain") {
    if (!data.resolution) throw new Error("A resolution is required.");
    return resolveUncertainOutbound(actor, data.clientId, data.id, data.resolution);
  }
  const row = await query(
    "select id from outbound_messages where client_id=$1 and id=$2 and status='failed'",
    [data.clientId, data.id],
  );
  if (!row.rowCount) throw new Error("Failed delivery is no longer retryable.");
  await recordAuditLog({
    clientId: data.clientId,
    actorUserId: actor.userId,
    action: "outbound.retry_requested",
    targetType: "outbound_message",
    targetId: data.id,
  });
  const result = await flushOutboundMessage(data.id, {
    clientId: data.clientId,
  });
  return { status: result.status };
}

// Closes a stopped job the operator has dealt with, so it stops counting as
// stopped work. Uses each table's own closed state; nothing is resent.
const DISMISS = {
  inbound: { table: "inbound_jobs", from: ["dead"], to: "skipped" },
  outbound: { table: "outbound_messages", from: ["failed", "dead"], to: "suppressed" },
  staff: { table: "staff_notification_jobs", from: ["failed", "uncertain", "dead"], to: "cancelled" },
} as const;
export async function dismissStoppedWork(
  actor: SessionUser,
  clientId: string,
  kind: keyof typeof DISMISS,
  id: string,
  note?: string,
) {
  assertConsoleOperator(actor);
  const { table, from, to } = DISMISS[kind];
  return transaction(async (db) => {
    const row = await db.query<{ status: string; last_error: string | null }>(
      `update ${table} t set status=$4,last_error=$5,updated_at=now()
       from (select id,status,last_error from ${table} where client_id=$1 and id=$2 and status=any($3::text[]) for update) old
       where t.id=old.id returning old.status,old.last_error`,
      [clientId, id, from, to, `Dismissed by operator${note?.trim() ? `: ${note.trim()}` : "."}`],
    );
    if (!row.rowCount) throw new Error("This job is no longer stopped.");
    await recordAuditLog(
      {
        clientId,
        actorUserId: actor.userId,
        action: "work.dismissed",
        targetType: table,
        targetId: id,
        metadata: { from: row.rows[0].status, to, previousError: row.rows[0].last_error, note: note?.trim() || null },
      },
      db,
    );
    return { status: to };
  });
}

/**
 * Operator reconciliation of a reply whose provider acceptance is unknown.
 * `sent`: the operator confirmed it arrived in the native app. `dead`: it did
 * not arrive. Neither resends; a lost reply needs a fresh human reply.
 */
export async function resolveUncertainOutbound(
  actor: SessionUser,
  clientId: string,
  outboundMessageId: string,
  resolution: "sent" | "dead",
) {
  assertConsoleOperator(actor);
  return transaction(async (db) => {
    const row = await db.query<{ id: string; conversation_id: string | null }>(
      "select id,conversation_id from outbound_messages where client_id=$1 and id=$2 and status='uncertain' for update",
      [clientId, outboundMessageId],
    );
    if (!row.rowCount) throw new Error("Delivery is no longer awaiting reconciliation.");
    await db.query(
      `update outbound_messages set status=$3,
         sent_at=case when $3='sent' then coalesce(sent_at,now()) else sent_at end,
         last_error=case when $3='sent' then null else 'Operator confirmed the reply did not arrive.' end,
         metadata=metadata||jsonb_build_object('operatorReconciliation',jsonb_build_object('resolution',$3::text,'actorUserId',$4::text,'at',now())),
         updated_at=now()
       where client_id=$1 and id=$2`,
      [clientId, outboundMessageId, resolution, actor.userId],
    );
    await recordAuditLog(
      {
        clientId,
        actorUserId: actor.userId,
        action: "outbound.uncertain_resolved",
        targetType: "outbound_message",
        targetId: outboundMessageId,
        metadata: { resolution, conversationId: row.rows[0].conversation_id },
      },
      db,
    );
    return { status: resolution };
  });
}

// Privacy erasure of one customer's data. Requires typed confirmation; see
// docs/ops/private-instagram-pilot.md for the request procedure.
export async function consoleEraseCustomer(actor: SessionUser, input: unknown) {
  assertConsoleOperator(actor);
  // Irreversible: a real erase needs a fresh authenticator code, like create_operator.
  // A dry-run preview only returns counts, so it does not.
  const request = (input ?? {}) as { dryRun?: unknown; mfaCode?: unknown };
  if (request.dryRun !== true) await requireRecentOperatorMfa(actor, request.mfaCode);
  return eraseCustomer({ userId: actor.userId }, input);
}

export type ConsoleWork = ConsoleAttention & { conversation_id: string | null; detail: string | null };
// Staff-alert errors Pronto writes itself. Anything else may be raw provider
// text (which can carry private data), so the console shows a summary instead.
const OWN_STAFF_ERROR =
  /^(Both owner alert channels|No (active |verified )?(owner|staff|timed)[\w -]* configured|Policy revision|Send lease expired|Unexpected send failure|Escalation (not found|resolved)|External staff notifications|Dismissed by operator)/;
function safeDetail(item: ConsoleWork): string | null {
  if (!item.detail) return null;
  if (item.kind === "staff")
    return OWN_STAFF_ERROR.test(item.detail) ? item.detail : "The alert provider refused the message.";
  if (item.kind === "inbound") return `Stopped: ${item.detail.replace(/_/g, " ")}`;
  return item.detail.slice(0, 300);
}
export async function consoleWork(actor: SessionUser, clientId?: string) {
  assertConsoleOperator(actor);
  if (clientId) z.uuid().parse(clientId);
  return (
    await query<ConsoleWork>(
      `select * from (
    select j.id,j.client_id,c.name client_name,'inbound' kind,j.status::text,j.created_at,j.conversation_id,j.failure_code detail from inbound_jobs j join clients c on c.id=j.client_id where j.status in ('pending','processing','failed','dead')
    union all select o.id,o.client_id,c.name,'outbound',o.status::text,o.created_at,o.conversation_id,null::text from outbound_messages o join clients c on c.id=o.client_id where o.status in ('pending','sending','failed','uncertain','dead')
    union all select n.id,n.client_id,c.name,'staff',n.status,n.created_at,e.conversation_id,n.last_error from staff_notification_jobs n join escalations e on e.id=n.escalation_id and e.client_id=n.client_id join clients c on c.id=n.client_id where n.status in ('pending','sending','failed','uncertain','dead')
    union all select s.id,s.client_id,c.name,'source',s.status,s.created_at,null::uuid,s.error from selfserve_sources s join clients c on c.id=s.client_id where s.status in ('pending','processing','failed') and s.deleted_at is null
    ) work where ($1::uuid is null or client_id=$1) order by case when status in ('failed','dead','uncertain') then 0 else 1 end,created_at desc,id desc limit 100`,
      [clientId ?? null],
    )
  ).rows.map((item) => ({ ...item, detail: safeDetail(item) }));
}

export async function consoleConnections(actor: SessionUser) {
  assertConsoleOperator(actor);
  return (
    await query<{
      id: string;
      client_id: string;
      client_name: string;
      name: string;
      status: string;
      last_health_status: string | null;
      last_health_check_at: Date | null;
      connection_state: string | null;
      connection_warning_expires_at: string | null;
    }>(
      `select ch.id,ch.client_id,c.name client_name,ch.name,ch.status,ch.last_health_status,ch.last_health_check_at,ch.settings->>'connectionState' connection_state,
      case when ch.status<>'disabled' then ch.settings->'connectionWarning'->>'expiresAt' end connection_warning_expires_at
    from channels ch join clients c on c.id=ch.client_id where ch.kind='instagram' order by ch.last_health_check_at desc nulls last,ch.id limit 100`,
    )
  ).rows;
}

export async function consoleInference(actor: SessionUser) {
  assertConsoleOperator(actor);
  return (
    await query<{
      client_id: string;
      client_name: string;
      status: string;
      response_provider: string | null;
      created_at: Date;
    }>(
      `select distinct on(t.client_id) t.client_id,c.name client_name,t.status,t.response_provider,t.created_at
    from agent_traces t join clients c on c.id=t.client_id where t.status in ('answered','failed') and t.response_provider is not null and t.response_provider<>'mock'
    order by t.client_id,t.created_at desc,t.id desc limit 100`,
    )
  ).rows;
}
