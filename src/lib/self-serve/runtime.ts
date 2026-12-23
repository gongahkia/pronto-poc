import { AsyncLocalStorage } from "node:async_hooks";
import { query, transaction } from "@/lib/db";
import type { KnowledgeChunk } from "@/lib/types";
import { selfServeUIEnabled } from "./settings";
import { getSettings, type Settings } from "./store";
import { voiceInstruction } from "./catalog";
type Runtime = {
  settings: Settings;
  rules: KnowledgeChunk[];
  conflicts: Array<{ topic: string; texts: string[] }>;
};
const context = new AsyncLocalStorage<{
  clientId: string;
  config: Runtime | null;
}>();
export async function runtimeConfig(clientId: string): Promise<Runtime | null> {
  if (!selfServeUIEnabled()) return null;
  const stored = context.getStore();
  if (stored?.clientId === clientId) return stored.config;
  return transaction(
    async (db) => {
      const settings = await getSettings(clientId, db);
      if (!settings?.enabled) return null;
      const rules = (
        await db.query<KnowledgeChunk>(
          `select r.id,r.client_id,r.source_id,r.position chunk_index,r.text content,
    ceil(length(r.text)/3.0)::int token_estimate,
    jsonb_build_object('sourceTitle',s.label,'sourceReference',r.ref,'sourceUrl',coalesce(s.url,legacy.metadata->>'sourceUrl',legacy.metadata->>'sourceReference'),'sourceVersion',r.revision,'approvalEvidence','owner_selfserve','configVersion',$2::text,'topic',r.topic) metadata
   from selfserve_rules r join selfserve_sources s on s.id=r.source_id and s.client_id=r.client_id
   left join knowledge_sources legacy on legacy.id=s.legacy_source_id and legacy.client_id=s.client_id
   where r.client_id=$1 and r.deleted_at is null and s.deleted_at is null and r.checked=true
    and not exists(select 1 from selfserve_conflicts c where c.client_id=$1 and c.status='open' and (c.rule_a=r.id or c.rule_b=r.id))
   order by s.created_at desc,r.position,r.id`,
          [clientId, settings.version],
        )
      ).rows;
      const conflicts = (
        await db.query<{ topic: string; texts: string[] }>(
          `select coalesce(c.topic,'unresolved_policy') topic,array_agg(distinct r.text) texts
    from selfserve_conflicts c join selfserve_rules r on r.client_id=c.client_id and (r.id=c.rule_a or r.id=c.rule_b)
    where c.client_id=$1 and c.status='open' group by c.topic`,
          [clientId],
        )
      ).rows;
      return { settings, rules, conflicts };
    },
    { isolationLevel: "repeatable read" },
  );
}
export async function withSelfServeConfig<T>(
  clientId: string,
  run: () => Promise<T>,
) {
  return context.run({ clientId, config: await runtimeConfig(clientId) }, run);
}
export async function selfServeKnowledge(
  clientId: string,
  searchQuery: string,
  limit: number,
): Promise<KnowledgeChunk[] | null> {
  const config = await runtimeConfig(clientId);
  if (!config) return null;
  // PostgreSQL's simple token matching and the existing normalized query keep
  // retrieval inspectable; no old source chunks bypass the atomic rule set.
  const ids = config.rules.map((r) => r.id);
  if (!ids.length) return [];
  const ranked = (
    await query<{ id: string; rank: number }>(
      `select id,ts_rank_cd(to_tsvector('simple',text),websearch_to_tsquery('simple',$2)) rank
   from selfserve_rules where client_id=$1 and id=any($3::uuid[]) and to_tsvector('simple',text) @@ websearch_to_tsquery('simple',$2)
   order by rank desc,id limit $4`,
      [clientId, searchQuery, ids, Math.max(1, Math.min(20, limit))],
    )
  ).rows;
  return ranked.map((r) => ({
    ...config.rules.find((rule) => rule.id === r.id)!,
    score: Math.min(Number(r.rank) * 8, 1),
  }));
}
export function runtimeVoice(config: Runtime) {
  return {
    document: {
      id: config.settings.client_id,
      client_id: config.settings.client_id,
      title: "Active brand voice",
      content: voiceInstruction(config.settings.voice),
      attributes: {
        mode: config.settings.voice.mode,
        configVersion: config.settings.version,
      },
      source_notes: null,
      created_at: new Date(0),
      updated_at: new Date(0),
    },
    examples: [],
  };
}
// The most rule text triage reads per message. Past this, the rules most
// relevant to the message go first and the rest wait for the reply step.
const TRIAGE_RULE_CHARACTERS = 8000;

/** The business rules triage reads for one message, most relevant first. */
export async function triageRules(clientId: string, rules: KnowledgeChunk[], message: string) {
  const total = rules.reduce((n, r) => n + r.content.length, 0);
  if (total <= TRIAGE_RULE_CHARACTERS) return rules;
  const ranked = await selfServeKnowledge(clientId, message, 20).catch(() => []);
  const order = [...(ranked ?? []).map((r) => r.id), ...rules.map((r) => r.id)];
  const picked: KnowledgeChunk[] = [];
  let used = 0;
  for (const id of new Set(order)) {
    const rule = rules.find((r) => r.id === id)!;
    if (used + rule.content.length > TRIAGE_RULE_CHARACTERS) continue;
    picked.push(rule);
    used += rule.content.length;
  }
  return picked;
}
export async function selfServeTriage(
  clientId: string,
  message: string,
  history: unknown,
) {
  const config = await runtimeConfig(clientId);
  if (!config) return null;
  const rules = await triageRules(clientId, config.rules, message);
  // Nothing to match: skip the model call. Uncovered questions still hand
  // over later, when the reply step finds no supporting rule.
  if (!rules.length && !config.conflicts.length) return null;
  // Loaded lazily: the harness imports the provider adapters, which import this module.
  const [{ runStructuredAgent }, { triageAgent, readTriageMatch, isInformationOnly }] = await Promise.all([import("@/lib/harness/run"), import("./triage-agent")]);
  const output = await runStructuredAgent(triageAgent, { clientId }, {
    message,
    history,
    businessRules: rules.map((rule, index) => ({ number: index + 1, text: rule.content })),
    conflictedTopics: config.conflicts,
  });
  // The harness returns a schema-valid value; these checks keep the answer
  // inside the owner's actual rules and conflicts.
  const match = readTriageMatch(output.value.match);
  if (match === undefined) throw new Error("Invalid handover classification.");
  if (match === null) return null;
  if (match === "conflict") {
    if (!config.conflicts.length)
      throw new Error("Invalid handover classification.");
    return {
      reasonCode: "knowledge_conflict",
      reasonDetail: `Unresolved rules: ${output.value.reason}`,
    };
  }
  const rule = rules[match - 1];
  if (!rule) throw new Error("Invalid handover classification.");
  if (isInformationOnly(output.value.ruleAsksForHandover, rule.content)) return null;
  return {
    reasonCode: "selfserve_handover",
    reasonDetail: `Business rule ${match} (${rule.content.slice(0, 160)}): ${output.value.reason}`,
  };
}
