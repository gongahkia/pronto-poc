import { pilotSettings } from "@/lib/private-pilot";
import { query, transaction } from "@/lib/db";
import { decryptChannelCredentials } from "@/lib/channels/credentials";
import type { Channel, Client, Conversation, Escalation, Message } from "@/lib/types";

const SECRET_KEY_PATTERN = /(secret|token|password|key|credential)/i;

export type OffboardingExport = {
  privatePilot?: { configuration: unknown; businessRules: unknown[]; sources: unknown[]; conflicts: unknown[]; voice: unknown };
  exportedAt: string;
  client: Client;
  channels: Array<Omit<Channel, "credentials"> & { credentials: Record<string, unknown> }>;
  knowledgeSources: unknown[];
  conversations: Array<Conversation & { messages: Message[] }>;
  escalations: Escalation[];
  agentConfig: unknown | null;
  brandVoiceDocument: unknown | null;
  brandVoiceExamples: unknown[];
  csatResponses: unknown[];
  agentUsageEvents: unknown[];
};

export async function buildClientOffboardingExport(
  clientId: string,
): Promise<OffboardingExport> {
  const [
    clientResult,
    channelResult,
    sourceResult,
    conversationResult,
    escalationResult,
    configResult,
    brandVoiceDocumentResult,
    brandVoiceExampleResult,
    csatResult,
    usageResult,
  ] = await Promise.all([
    query<Client>("select * from clients where id = $1", [clientId]),
    query<Channel>("select * from channels where client_id = $1 order by kind", [
      clientId,
    ]),
    query("select * from knowledge_sources where client_id = $1 order by created_at", [
      clientId,
    ]),
    query<Conversation>(
      "select * from conversations where client_id = $1 order by created_at",
      [clientId],
    ),
    query<Escalation>("select * from escalations where client_id = $1 order by created_at", [
      clientId,
    ]),
    query("select * from agent_configs where client_id = $1", [clientId]),
    query("select * from brand_voice_documents where client_id = $1", [clientId]),
    query("select * from brand_voice_examples where client_id = $1 order by created_at", [clientId]),
    query("select * from csat_responses where client_id = $1 order by created_at", [clientId]),
    query("select * from agent_usage_events where client_id = $1 order by created_at", [clientId]),
  ]);

  const client = clientResult.rows[0];
  if (!client) {
    throw new Error(`Client not found: ${clientId}`);
  }

  const conversations = await Promise.all(
    conversationResult.rows.map(async (conversation) => {
      const messages = await query<Message>(
        "select * from messages where conversation_id = $1 order by created_at",
        [conversation.id],
      );
      return { ...conversation, messages: messages.rows };
    }),
  );

  const pilot = await pilotSettings(clientId);
  const privateData = pilot ? {
    configuration: pilot,
    sources: (await query("select id,client_id,type,label,status,revision,url,raw_text,extracted_text,segments,file_meta,error,deleted_at,created_at from selfserve_sources where client_id=$1 order by created_at,id", [clientId])).rows,
    businessRules: (await query("select * from selfserve_rules where client_id=$1 order by source_id,position,id", [clientId])).rows,
    conflicts: (await query("select * from selfserve_conflicts where client_id=$1 order by id", [clientId])).rows,
    voice: (await query("select voice,dos_and_donts from selfserve_settings where client_id=$1", [clientId])).rows[0] ?? null,
  } : undefined;
  return {
    ...(privateData ? {privatePilot:privateData} : {}),
    exportedAt: new Date().toISOString(),
    client,
    channels: channelResult.rows.map(redactChannel),
    knowledgeSources: sourceResult.rows,
    conversations,
    escalations: escalationResult.rows,
    agentConfig: configResult.rows[0] ?? null,
    brandVoiceDocument: brandVoiceDocumentResult.rows[0] ?? null,
    brandVoiceExamples: brandVoiceExampleResult.rows,
    csatResponses: csatResult.rows,
    agentUsageEvents: usageResult.rows,
  };
}

export async function deleteClientForOffboarding(input: {
  clientId: string;
  confirmSlug: string;
  actorUserId: string;
}): Promise<{ slug: string; name: string }> {
  const clientResult = await query<Client>("select * from clients where id = $1", [
    input.clientId,
  ]);
  const client = clientResult.rows[0];
  if (!client) {
    throw new Error(`Client not found: ${input.clientId}`);
  }
  if (input.confirmSlug !== client.slug) {
    throw new Error(`Confirmation slug must be exactly ${client.slug}.`);
  }

  await transaction(async (db) => {
    await db.query(
      "update channels set status = 'disabled', updated_at = now() where client_id = $1",
      [client.id],
    );
    await db.query(
      "insert into audit_logs (client_id, actor_user_id, action, target_type, target_id, metadata) values (null, $1, 'client.offboarded_deleted', 'client', $2, $3)",
      [
        input.actorUserId,
        client.id,
        {
          slug: client.slug,
          name: client.name,
          deletedAt: new Date().toISOString(),
        },
      ],
    );
    await db.query("delete from clients where id = $1", [client.id]);
  });

  return { slug: client.slug, name: client.name };
}

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactSecrets);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      SECRET_KEY_PATTERN.test(key) ? "[redacted]" : redactSecrets(entry),
    ]),
  );
}

function redactChannel(
  channel: Channel,
): Omit<Channel, "credentials"> & { credentials: Record<string, unknown> } {
  const decrypted = decryptChannelCredentials(channel);
  const safeChannel = { ...decrypted };
  delete safeChannel.encrypted_credentials;
  delete safeChannel.credentials_encryption_nonce;
  delete safeChannel.credentials_encryption_tag;
  return {
    ...safeChannel,
    credentials: redactSecrets(decrypted.credentials) as Record<string, unknown>,
  };
}
