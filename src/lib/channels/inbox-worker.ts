import { privatePilotEnabled } from "@/lib/pilot-policy";
import { pilotSettings, pilotExecutionProfile } from "@/lib/private-pilot";
import {runtimeConfig} from '@/lib/self-serve/runtime';
import { query, transaction } from "@/lib/db";
import { createEscalation, runAgentForMessage } from "@/lib/agent/engine";
import { decryptChannelCredentials, usesLegacyPlaintextCredentials } from "@/lib/channels/credentials";
import { getEscalationHoldingReply } from "@/lib/channels/escalation-handoff";
import { claimInboundJob, failInboundJob, finishInboundJob, type InboundJob } from "@/lib/channels/inbox";
import { enqueueOutboundMessage } from "@/lib/channels/outbox";
import { enqueueStaffNotification, isWithinStaffedHours } from "@/lib/staff-notifications";
import { enqueueKnowledgeReviewItem } from "@/lib/knowledge/review-items";
import { logWarn } from "@/lib/logger";
import type { Channel, Conversation, Escalation, Message } from "@/lib/types";
import type { ReservationConnector } from "@/lib/reservations/types";
import { assertCustomerDemoEnabled, isCustomerDemoChannel } from "@/lib/customer-demo-boundary";
import { requireRealDemoConfiguration, storedDemoProfile } from "@/lib/customer-demo-ai";
import { withAiExecutionProfile, type AiExecutionMode, type AiExecutionProfile } from "@/lib/llm/execution-mode";
import type { DemoAiProfile } from "@/lib/llm/demo-models";
import { LlmConfigurationError } from "@/lib/llm/errors";
import { protectedDemoDeployment } from "@/lib/deployment-profile";
import { recordConversationOutcome } from "@/lib/conversation-actions";
import { generateHandoffIntake } from "@/lib/agent/handoff-intake";
import {handoffFollowupNotice} from '@/lib/agent/handoff-wording';
import { shouldUseMockAi } from "@/lib/env";
import { withAgentTurn, assertTurnActive } from "@/lib/agent/turn-budget";
import { instagramTestAiProfile } from "./instagram-test-ai";
import { isDemoInstagramChannel } from "./instagram-demo";
import { readInboundMedia } from "./inbound-media";
import { stagingInstagramTesterAllows } from "./instagram-staging-test";
import { CONFIGURATION_CHANGED_REASON, OPERATIONAL_FAILURE_REASON } from "./operational-handover";
import { ownerQuietResumeMinutes } from "./reply-timing";
import { prepareCustomerTurn } from "./inbound-coalesce";
import { keptMessagesInTurn, turnChanged } from "./inbound-unsend";

export async function processInboundJob(input: { jobId?: string; requestId?: string; clientId?: string; channelId?: string;
  reservationConnector?: ReservationConnector } = {}): Promise<
  { jobId: string; outcome: "answered" | "escalated" | "skipped" } | null
> {
  const job = await claimInboundJob({ jobId: input.jobId, clientId: input.clientId, channelId: input.channelId });
  if (!job) return null;
  try {
    const outcome = await withAgentTurn(() => execute(job, input.requestId, input.reservationConnector), { clientId: job.client_id, purpose: "customer_reply" });
    await recordConversationOutcome(job.client_id, job.conversation_id, outcome);
    await finishInboundJob(job, outcome === "skipped" ? "skipped" : "completed");
    return { jobId: job.id, outcome };
  } catch (error) {
    await failInboundJob(job, error);
    logWarn("inbox.job_failed", { jobId: job.id, clientId: job.client_id,
      attemptCount: job.attempt_count, error });
    throw error;
  }
}

async function execute(job: InboundJob, requestId?: string,
  reservationConnector?: ReservationConnector): Promise<"answered" | "escalated" | "skipped"> {
  const [channelResult, messageResult, conversationResult] = await Promise.all([
    query<Channel>("select * from channels where id = $1 and client_id = $2", [job.channel_id, job.client_id]),
    query<Message>("select * from messages where id = $1 and client_id = $2", [job.message_id, job.client_id]),
    query<Conversation>("select * from conversations where id = $1 and client_id = $2", [job.conversation_id, job.client_id]),
  ]);
  const channelRow = channelResult.rows[0];
  const message = messageResult.rows[0];
  const conversation = conversationResult.rows[0];
  if (!channelRow || !message || !conversation || message.conversation_id !== conversation.id ||
      channelRow.id !== message.channel_id || conversation.channel_id !== channelRow.id) {
    throw new Error("Inbound job has inconsistent tenant or conversation references.");
  }
  if (channelRow.settings.privatePilot === true && !privatePilotEnabled()) return "skipped";
  if (channelRow.status !== "active" || (await pilotSettings(job.client_id))?.paused) return "skipped";
  if (!stagingInstagramTesterAllows(channelRow, conversation.external_thread_id)) return "skipped";
  if (channelRow.kind === "instagram" && channelRow.settings.authMode === "instagram_login" &&
      process.env.PRONTO_INSTAGRAM_LOGIN_ENABLED !== "1") return "skipped";
  if (["whatsapp", "instagram", "messenger", "email"].includes(channelRow.kind) &&
      usesLegacyPlaintextCredentials(channelRow)) {
    throw new Error("Meta channel credentials must be encrypted before processing.");
  }
  const channel = decryptChannelCredentials(channelRow);
  if (protectedDemoDeployment() && !isCustomerDemoChannel(channel) && !isDemoInstagramChannel(channel)) return "skipped";
  if (channel.kind === "email" && channel.credentials.provider === "local_smtp" &&
      (process.env.NODE_ENV === "production" || process.env.PRONTO_LOCAL_EMAIL_ENABLED !== "1")) return "skipped";

  const profile = await pilotExecutionProfile(job.client_id) ?? await instagramTestAiProfile(channel, conversation.external_thread_id);
  const run = () => executeMessage(job, channel, message, conversation, requestId, reservationConnector);
  return profile ? withAiExecutionProfile(profile, run) : run();
}

async function executeMessage(job: InboundJob, channel: Channel, message: Message, conversation: Conversation,
  requestId?: string, reservationConnector?: ReservationConnector): Promise<"answered" | "escalated" | "skipped"> {

  // Recover a model decision already persisted before a worker crash.
  const answer = await query<Message>(
    `select * from messages where client_id = $1 and conversation_id = $2 and sender_role = 'agent'
       and metadata->>'customerMessageId' = $3 and metadata->>'policy' is distinct from 'escalation_holding_reply'
     order by created_at limit 1`,
    [job.client_id, conversation.id, message.id],
  );
  if (answer.rows[0]) {
    const turn = (await query<{ id: string }>(`select message_id id from inbound_jobs where client_id = $1 and (id = $2 or coalesced_into = $2)`,
      [job.client_id, job.id])).rows.map((row) => row.id);
    // Edited or unsent since: this throws the saved answer away and writes a new one.
    await queueAnswer(job, conversation, answer.rows[0], turn, 0);
    return "answered";
  }
  // Operational handovers record that automation stopped; they are not an
  // agent decision to replay (and must never trigger a holding reply).
  const priorEscalation = await query<Escalation>(
    "select * from escalations where client_id = $1 and message_id = $2 and reason_code <> all($3::text[]) limit 1",
    [job.client_id, message.id, [OPERATIONAL_FAILURE_REASON, CONFIGURATION_CHANGED_REASON]],
  );
  if (priorEscalation.rows[0]) {
    await queueHandoff(job, channel, conversation, priorEscalation.rows[0]);
    return "escalated";
  }

  if(await runtimeConfig(job.client_id)){
    // A native owner reply after this message, or within the quiet period
    // before it, means the owner is handling the conversation.
    const old=await query(`select id from selfserve_owner_replies where client_id=$1 and channel_id=$2 and external_thread_id=$3
      and occurred_at>=coalesce($4::timestamptz,$5::timestamptz)-make_interval(mins=>$6::int) limit 1`,
      [job.client_id,channel.id,conversation.external_thread_id,message.metadata.providerOccurredAt??null,message.created_at,ownerQuietResumeMinutes()]);
    if(old.rowCount)return 'skipped';
  }
  await releaseOwnOperationalHandover(job);
  // A later release applies to future enquiries, not a human-owned backlog.
  if (message.metadata.aiPausedAtIngestion === true) return "skipped";
  const active = await query<{ id: string }>(
    `select c.id from conversations c where c.id = $1 and c.client_id = $2 and c.status = 'active'
      and not exists (select 1 from escalations e where e.conversation_id = c.id and e.client_id = c.client_id
        and (e.status='claimed' or (e.status='open' and not e.allow_ai_followups)))`,
    [conversation.id, job.client_id],
  );
  if (!active.rows[0]) return "skipped";

  if (channel.kind === "instagram" && channel.settings.privatePilot === true && await readInboundMedia(job))
    message = (await query<Message>("select * from messages where id = $1 and client_id = $2", [message.id, job.client_id])).rows[0] ?? message;
  if (message.metadata.unsentAt && !await keptMessagesInTurn(job)) return "skipped";
  const unsupported = typeof message.metadata.unsupportedMediaType === "string"
    ? message.metadata.unsupportedMediaType : null;
  let demoMode: AiExecutionMode | undefined;
  let demoProfile: AiExecutionProfile | undefined;
  if (channel.kind === "console") {
    await assertCustomerDemoEnabled();
    if (!isCustomerDemoChannel(channel)) throw new Error("Unknown customer simulator channel.");
    const session = await query<{ ai_mode: AiExecutionMode; ai_selection: string; ai_configuration: DemoAiProfile | null }>(`select ai_mode,ai_selection,ai_configuration from customer_demo_sessions
      where conversation_id=$1 and client_id=$2`, [conversation.id, job.client_id]);
    if (!session.rows[0]) throw new Error("Customer simulator session is missing.");
    if (process.env.NODE_ENV !== "test" && session.rows[0].ai_mode !== "real")
      throw new Error("Simulated customer replies are disabled. Start a conversation with a real model.");
    demoMode = session.rows[0].ai_mode;
    const configuration = demoMode === "real" ? await requireRealDemoConfiguration(true, storedDemoProfile(session.rows[0]))
      .catch(() => { throw new LlmConfigurationError("demo", "Check the selected provider and published knowledge configuration."); }) : undefined;
    demoProfile = { mode: demoMode, syntheticDemo: true, ...(configuration ? { provider: configuration.provider,
      model: configuration.model, embeddingProvider: configuration.embeddingProvider, embeddingModel: configuration.embeddingModel,
      ...(configuration.retrievalMode ? { retrievalMode: configuration.retrievalMode } : {}) } : {}) };
  }
  // Private-pilot burst control: answer a burst in one turn and hand over
  // silently (no model call) once a sender exceeds the hourly turn cap.
  const burst = !unsupported && channel.settings.privatePilot === true ? await prepareCustomerTurn(job) : null;
  if (burst?.kind === "turn" && !burst.messageIds.length) return "skipped";
  if (burst?.kind === "limited" && !await runtimeConfig(job.client_id)) return "skipped";
  const run = async () => unsupported || burst?.kind === "limited"
    ? await createEscalation({
        clientId: job.client_id, channelId: job.channel_id, conversationId: job.conversation_id,
        customerMessageId: message.id, customerMessage: message.body, confidence: 1, requestId,
        ...(unsupported
          ? { reasonCode: "unsupported_media", reasonDetail: unsupported === "private_document"
            ? "Customer sent a picture of a payment, bank card or identity document. Open it in Instagram."
            : `Customer sent unsupported ${channel.kind} content.` }
          : { reasonCode: "sender_message_limit", reasonDetail: "This customer reached the hourly limit of assistant replies." }),
      })
    : await runAgentForMessage({
        clientId: job.client_id, channelId: job.channel_id, channelKind: channel.kind,
        conversationId: job.conversation_id, customerMessageId: message.id,
        customerMessage: burst?.kind === "turn" && burst.text ? burst.text : message.body, requestId, reservationConnector,
      });

  const result = await (demoProfile ? withAiExecutionProfile(demoProfile, run) : run());
  if (result.action === "answered") {
    const recorded = await query<Message>(
      `select * from messages where client_id = $1 and conversation_id = $2 and sender_role = 'agent'
         and metadata->>'customerMessageId' = $3 order by created_at limit 1`,
      [job.client_id, conversation.id, message.id],
    );
    if (!recorded.rows[0]) throw new Error("Agent answer was not persisted.");
    await queueAnswer(job, conversation, recorded.rows[0], burst?.kind === "turn" ? burst.messageIds : [message.id],
      burst?.kind === "turn" ? burst.edits : Number(message.metadata.edits ?? 0));
    return "answered";
  }
  if (!result.escalationId) throw new Error("Agent escalation was not persisted.");
  const escalation = await query<Escalation>(
    "select * from escalations where id = $1 and client_id = $2", [result.escalationId, job.client_id],
  );
  if (!escalation.rows[0]) throw new Error("Agent escalation record is missing.");
  await queueHandoff(job, channel, conversation, escalation.rows[0]);
  return "escalated";
}

/**
 * An operator retried a dead job after fixing its cause. Its own unclaimed
 * operational handover is resolved so the retry can run; any other open or
 * claimed handover keeps the conversation human-owned.
 */
async function releaseOwnOperationalHandover(job: InboundJob): Promise<void> {
  // One statement: the CTE's resolved rows are excluded explicitly because the
  // outer update still sees the pre-statement snapshot.
  await query(
    `with released as (
       update escalations set status = 'resolved', resolved_at = now()
       where client_id = $2 and message_id = $3 and conversation_id = $1 and reason_code = $4 and status = 'open'
       returning id
     )
     update conversations c set status = 'active', ai_should_respond = true, owner_action_required = false
     where c.id = $1 and c.client_id = $2 and c.status = 'escalated' and exists (select 1 from released)
       and not exists (select 1 from escalations e where e.client_id = c.client_id and e.conversation_id = c.id
         and e.status in ('open', 'claimed') and e.id not in (select id from released))`,
    [job.conversation_id, job.client_id, job.message_id, OPERATIONAL_FAILURE_REASON]);
}

/** `turnMessageIds` are the customer messages this answer was written for, `turnEdits` how often they had been edited. */
async function queueAnswer(job: InboundJob, conversation: Conversation, answer: Message, turnMessageIds: string[], turnEdits: number): Promise<void> {
  assertTurnActive();
  if (process.env.NODE_ENV !== "test" && !shouldUseMockAi() &&
      (answer.metadata.generationMode !== "real" || answer.metadata.responseProvider === "mock"))
    throw new Error("Only genuine model responses can be delivered.");
  const changed = await transaction(async (db) => {
    const owner = await db.query<Conversation>(
      "select * from conversations where id = $1 and client_id = $2 for update",
      [conversation.id, job.client_id],
    );
    if (await turnChanged(db, job.client_id, turnMessageIds, turnEdits)) {
      await db.query("delete from messages where id = $1 and client_id = $2 and sender_role = 'agent'", [answer.id, job.client_id]);
      return true;
    }
    if (owner.rows[0]?.status !== "active") return false;
    const open = await db.query<{ id: string }>(
      "select id from escalations where client_id = $1 and conversation_id = $2 and (status='claimed' or (status='open' and not allow_ai_followups)) limit 1",
      [job.client_id, conversation.id],
    );
    if (open.rows[0]) return false;
    assertTurnActive();
    await enqueueOutboundMessage(db, {
      clientId: job.client_id, channelId: job.channel_id, conversationId: conversation.id,
      externalThreadId: conversation.external_thread_id,
      body: answer.body,
      idempotencyKey: `agent-answer:${job.message_id}`,
      metadata: { purpose: "agent_answer", customerMessageId: job.message_id, turnMessageIds, turnEdits,
        agentMessageId: answer.id, pilotVersion: answer.metadata.pilotVersion ?? null, selfServeVersion:answer.metadata.selfServeVersion??null, reasonCode: answer.metadata.reasonCode },
    });
    return false;
  }, { isolationLevel: "serializable", retries: 2 });
  // The retry answers what the customer's messages say now, or skips when nothing is left.
  if (changed) throw new Error("The customer unsent or edited a message while its reply was being written.");
}

async function queueHandoff(
  job: InboundJob, channel: Channel, conversation: Conversation, escalation: Escalation,
): Promise<void> {
  assertTurnActive();
  if(await runtimeConfig(job.client_id)){
    await transaction(async db=>{await enqueueStaffNotification(db,job.client_id,escalation.id);
      await enqueueKnowledgeReviewItem(db,{clientId:job.client_id,conversationId:conversation.id,messageId:job.message_id,escalationId:escalation.id,reasonCode:escalation.reason_code});});
    return;
  }
  const policy = await query<{ policy: { timezone: string; staffedHours: Record<string, { start: string; end: string }>;
    outOfHoursAcknowledgement: string | null } }>(
    "select policy from escalation_policy_versions where client_id = $1 order by version desc limit 1", [job.client_id]);
  const configured = policy.rows[0]?.policy;
  const requireRealReply = !shouldUseMockAi() || (isCustomerDemoChannel(channel) && process.env.NODE_ENV !== "test");
  const outOfHours = configured?.outOfHoursAcknowledgement &&
    !isWithinStaffedHours(new Date(), configured.timezone, configured.staffedHours)
    ? configured.outOfHoursAcknowledgement : null;
  const existing = await query<Message>(`select * from messages where client_id=$1 and conversation_id=$2
    and channel_id=$3 and external_message_id=$4 limit 1`,
    [job.client_id, conversation.id, channel.id, `agent-handoff-${escalation.id}`]);
  if (requireRealReply && existing.rows[0] && (existing.rows[0].metadata.generationMode !== "real" ||
      existing.rows[0].metadata.responseProvider === "mock")) throw new Error("A legacy simulated response cannot be delivered.");
  const intake = existing.rows[0] || (!requireRealReply && outOfHours) ? null
    : await generateHandoffIntake({ channel, conversation, escalation, customerMessageId: job.message_id });
  const body = existing.rows[0]?.body ?? intake?.body ?? (requireRealReply ? null : outOfHours ?? getEscalationHoldingReply(channel.settings));
  await transaction(async (db) => {
    assertTurnActive();
    if (body) {
      // Serialize with takeover/claim and read the current review policy, not
      // the conversation snapshot taken before inference. This exact body is
      // saved and queued for every channel, including the customer simulator.
      const ownership=await db.query<{status:string;review_status:string;allow_ai_followups:boolean;blocked:boolean}>(
        `select c.status,e.status as review_status,e.allow_ai_followups,
          exists(select 1 from escalations blocked where blocked.client_id=c.client_id and blocked.conversation_id=c.id
            and (blocked.status='claimed' or (blocked.status='open' and not blocked.allow_ai_followups))) as blocked
         from conversations c join escalations e on e.client_id=c.client_id and e.conversation_id=c.id and e.id=$3
         where c.id=$1 and c.client_id=$2 for update of c`,[conversation.id,job.client_id,escalation.id]);
      const owner=ownership.rows[0];
      const previous=await db.query<{body:string}>(`select body from outbound_messages where client_id=$1 and idempotency_key=$2`,
        [job.client_id,`escalation-holding:${escalation.id}`]);
      const notice=!previous.rows[0]&&owner?.status==='active'&&owner.review_status==='open'&&owner.allow_ai_followups&&!owner.blocked
        ? handoffFollowupNotice(body):null;
      // A retry must not rewrite a reply that has already been queued/sent.
      const deliveredBody=previous.rows[0]?.body??(notice&&!body.trimEnd().endsWith(notice)?`${body}\n\n${notice}`:body);
      const recorded = await db.query<Message>(
        `insert into messages (conversation_id, client_id, channel_id, external_message_id, sender_role, body, metadata)
         values ($1, $2, $3, $4, 'agent', $5, $6)
         on conflict (channel_id, external_message_id) do update set body=excluded.body,metadata=messages.metadata||excluded.metadata
         returning *`,
        [conversation.id, job.client_id, channel.id, `agent-handoff-${escalation.id}`, deliveredBody,
          { ...intake?.metadata, escalationId: escalation.id, customerMessageId: job.message_id, policy: "escalation_holding_reply",
            ...(notice?{handoffFollowupNotice:notice,handoffFollowupNoticeSource:'delivery_policy'}:{}) }],
      );
      await enqueueOutboundMessage(db, {
        clientId: job.client_id, channelId: channel.id, conversationId: conversation.id,
        escalationId: escalation.id, externalThreadId: conversation.external_thread_id, body: recorded.rows[0].body,
        idempotencyKey: `escalation-holding:${escalation.id}`,
        metadata: { purpose: "escalation_holding_reply", customerMessageId: job.message_id, agentMessageId: recorded.rows[0].id },
      });
    }
    await enqueueStaffNotification(db, job.client_id, escalation.id);
    await enqueueKnowledgeReviewItem(db, { clientId: job.client_id, conversationId: conversation.id,
      messageId: job.message_id, escalationId: escalation.id, reasonCode: escalation.reason_code });
  }, { isolationLevel: "serializable", retries: 2 });
}
