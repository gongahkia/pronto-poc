import { Pool, type QueryResult, type QueryResultRow } from "pg";
import { databaseUrl } from "@/lib/env";
import { logWarn } from "@/lib/logger";
import { getTenantContext } from "@/lib/tenant-context";
import { attachDatabasePool } from "@vercel/functions";
import { protectedDemoDeployment } from "@/lib/deployment-profile";

type GlobalWithPool = typeof globalThis & {
  prontoPool?: Pool;
};

export type Queryable = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
};

const globalForPool = globalThis as GlobalWithPool;

export function getPool(): Pool {
  if (!globalForPool.prontoPool) {
    globalForPool.prontoPool = new Pool({
      ...databaseConnectionOptions(),
      connectionTimeoutMillis: 5_000,
      statement_timeout: 30_000,
      query_timeout: 35_000,
      idle_in_transaction_session_timeout: 30_000,
    });
    // An idle Neon connection can disappear on compute suspension/restart.
    // pg removes that client; handle the event without terminating the process.
    globalForPool.prontoPool.on('error',error=>logWarn('db.idle_client_error',{error}));
    if (process.env.VERCEL === "1") attachDatabasePool(globalForPool.prontoPool);
  }

  return globalForPool.prontoPool;
}

export function databaseConnectionOptions() {
  const vercel = process.env.VERCEL === "1";
  const requested = Number(process.env.PRONTO_DB_POOL_MAX);
  const max = Number.isInteger(requested) && requested >= 1 && requested <= 20 ? requested : vercel ? 2 : 10;
  let connectionString = databaseUrl();
  let ssl: { rejectUnauthorized: true; ca?: string } | undefined;
  if (protectedDemoDeployment()) {
    const url = new URL(connectionString);
    if (["disable","no-verify","allow","prefer"].includes(url.searchParams.get("sslmode") ?? ""))
      throw new Error("Protected demo database TLS verification cannot be disabled.");
    // pg URL ssl parameters override the SSL object; enforce verification here.
    for (const name of ["sslmode","sslcert","sslkey","sslrootcert"]) url.searchParams.delete(name);
    connectionString = url.toString();
    ssl = { rejectUnauthorized: true, ...(process.env.PRONTO_DATABASE_CA ? { ca: process.env.PRONTO_DATABASE_CA } : {}) };
  }
  return { connectionString, max, min: 0, idleTimeoutMillis: vercel ? 5000 : 30000, ...(ssl ? { ssl } : {}) };
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values: unknown[] = [],
): Promise<QueryResult<T>> {
  assertTenantScopedQuery(text, values);
  return getPool().query<T>(text, values);
}

export async function transaction<T>(
  callback: (client: Queryable) => Promise<T>,
  options: {
    isolationLevel?: "read committed" | "repeatable read" | "serializable";
    retries?: number;
    leakWarningMs?: number;
  } = {},
): Promise<T> {
  const retries = options.retries ?? 0;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await runTransaction(callback, options);
    } catch (error) {
      if (attempt >= retries || !isSerializationFailure(error)) {
        throw error;
      }
      logWarn("db.transaction_retry", { attempt: attempt + 1, error });
    }
  }
}

async function runTransaction<T>(
  callback: (client: Queryable) => Promise<T>,
  options: {
    isolationLevel?: "read committed" | "repeatable read" | "serializable";
    leakWarningMs?: number;
  },
): Promise<T> {
  const pool = getPool();
  const client = await pool.connect();
  const startedAt = Date.now();
  const leakWarningMs = options.leakWarningMs ?? 30_000;
  const timer = setTimeout(() => {
    logWarn("db.transaction_held_too_long", {
      heldMs: Date.now() - startedAt,
      isolationLevel: options.isolationLevel ?? "read committed",
    });
  }, leakWarningMs);
  timer.unref?.();

  try {
    await client.query(beginStatement(options.isolationLevel));
    const guardedClient: Queryable = {
      query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
        assertTenantScopedQuery(text, values ?? []);
        return client.query<T>(text, values);
      },
    };
    const result = await callback(guardedClient);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    clearTimeout(timer);
    client.release();
  }
}

function beginStatement(
  isolationLevel: "read committed" | "repeatable read" | "serializable" | undefined,
): string {
  if (!isolationLevel || isolationLevel === "read committed") {
    return "begin";
  }
  return `begin isolation level ${isolationLevel}`;
}

function isSerializationFailure(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "40001",
  );
}

export function vectorLiteral(values: readonly number[]): string {
  return `[${values.map((value) => Number(value).toFixed(8)).join(",")}]`;
}

// Application-level tenant gate for business-owner sessions (role "client").
// It is a guard rail, not a security boundary: it rejects owner-session SQL that
// touches a tenant table without a client_id predicate bound to the session's
// business on that statement's primary tenant table. PostgreSQL row-level
// security remains future work (see docs/security/tenant-sql-gate.md).
function assertTenantScopedQuery(text: string, values: unknown[]): void {
  if (!tenantSqlGateEnabled()) return;
  const context = getTenantContext();
  if (context?.role !== "client") return;
  const violation = tenantQueryViolation(text, values, context.clientId);
  if (violation) throw new Error(`Client-scoped query must include client_id. ${violation}`);
}

function tenantSqlGateEnabled(): boolean {
  if (process.env.PRONTO_DISABLE_TENANT_SQL_GATE === "1") return false;
  return process.env.PRONTO_ENFORCE_TENANT_SQL === "1" || process.env.NODE_ENV === "production";
}

const tenantTables = [
  "business_support_notes", "instagram_oauth_attempts", "private_pilot_settings", "private_pilot_usage",
  "workspace_invitations", "selfserve_settings", "selfserve_sources", "selfserve_rules", "selfserve_conflicts",
  "selfserve_voice_sessions", "selfserve_jobs", "selfserve_alert_deliveries", "selfserve_owner_replies",
  "messages", "conversations", "escalations", "channels", "knowledge_sources", "knowledge_chunks",
  "knowledge_suggestions", "knowledge_suggestion_revisions", "staff_command_requests", "agent_configs",
  "agent_usage_events", "agent_traces", "audit_logs", "metric_events", "brand_voice_documents",
  "brand_voice_examples", "csat_responses", "outbound_messages", "integration_credentials",
  "knowledge_refresh_requests", "reservation_availability_cache", "reservation_availability_observations",
  "client_insight_snapshots", "demo_feedback_threads", "demo_feedback_comments", "demo_processing_status",
  "provider_cooldowns",
].join("|");

/**
 * Returns why `text` would be rejected for an owner session bound to
 * `clientId`, or null when it is acceptable. Exported for tests and audits.
 *
 * - Inserts into a tenant table must bind the client_id column to the session.
 * - Other statements must have a `client_id = $n` predicate (n bound to the
 *   session's business) in the same query scope as the statement's first tenant
 *   table, either unqualified or qualified by a tenant table alias declared in
 *   that scope. A predicate that only appears in an unrelated subquery or CTE,
 *   or on a non-tenant table, no longer satisfies the gate.
 */
export function tenantQueryViolation(text: string, values: unknown[], clientId: string | null): string | null {
  const sql = text.toLowerCase().replace(/\s+/g, " ");
  if (!mentionsClientScopedTable(sql)) return null;
  if (!clientId) return "The session has no business.";
  if (isTenantInsert(sql)) {
    return hasBoundClientIdInsertValue(sql, values, clientId) ? null : "Bind the inserted client_id to the session business.";
  }
  return hasBoundClientIdPredicate(sql, values, clientId) ? null
    : "Add a client_id = $n predicate for the statement's primary tenant table.";
}

function mentionsClientScopedTable(sql: string): boolean {
  return new RegExp(`\\b(from|join|update|into|delete from)\\s+(${tenantTables})\\b`).test(sql);
}

function isTenantInsert(sql: string): boolean {
  return new RegExp(`\\binsert\\s+into\\s+(${tenantTables})\\b`).test(sql);
}

function hasBoundClientIdInsertValue(
  sql: string,
  values: unknown[],
  clientId: string,
): boolean {
  const match = sql.match(
    new RegExp(`\\binsert\\s+into\\s+(${tenantTables})\\s*\\(([^)]*)\\)\\s*values\\s*`),
  );
  if (!match) {
    return false;
  }
  const valueList = readParenthesizedList(sql, (match.index ?? 0) + match[0].length);
  if (!valueList) {
    return false;
  }

  const columns = splitTopLevelComma(match[2]).map((column) =>
    column.trim().replace(/^"|"$/g, ""),
  );
  const clientIdColumnIndex = columns.indexOf("client_id");
  if (clientIdColumnIndex < 0) {
    return false;
  }

  const insertValues = splitTopLevelComma(valueList);
  const clientIdValue = insertValues[clientIdColumnIndex]?.trim();
  const parameter = clientIdValue?.match(/^\$(\d+)(?:::?[a-z_][a-z0-9_]*)?$/);
  if (!parameter) {
    return false;
  }

  return values[Number(parameter[1]) - 1] === clientId;
}

function readParenthesizedList(value: string, startIndex: number): string | null {
  if (value[startIndex] !== "(") {
    return null;
  }
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let content = "";

  for (let index = startIndex; index < value.length; index += 1) {
    const character = value[index];
    const previous = value[index - 1];

    if (character === "'" && !inDoubleQuote && previous !== "\\") {
      inSingleQuote = !inSingleQuote;
    } else if (character === "\"" && !inSingleQuote && previous !== "\\") {
      inDoubleQuote = !inDoubleQuote;
    }

    if (!inSingleQuote && !inDoubleQuote) {
      if (character === "(") {
        if (depth > 0) {
          content += character;
        }
        depth += 1;
        continue;
      }
      if (character === ")") {
        depth -= 1;
        if (depth === 0) {
          return content;
        }
      }
    }

    if (depth > 0) {
      content += character;
    }
  }

  return null;
}

function splitTopLevelComma(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    const previous = value[index - 1];

    if (character === "'" && !inDoubleQuote && previous !== "\\") {
      inSingleQuote = !inSingleQuote;
    } else if (character === "\"" && !inSingleQuote && previous !== "\\") {
      inDoubleQuote = !inDoubleQuote;
    } else if (!inSingleQuote && !inDoubleQuote) {
      if (character === "(") {
        depth += 1;
      } else if (character === ")") {
        depth = Math.max(0, depth - 1);
      } else if (character === "," && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
    }

    current += character;
  }

  if (current) {
    parts.push(current);
  }

  return parts;
}

const sqlKeywords = new Set([
  "where", "join", "inner", "left", "right", "full", "cross", "natural", "lateral", "on", "using", "set",
  "order", "group", "limit", "offset", "for", "union", "except", "intersect", "returning", "values",
  "select", "having", "window", "fetch", "and", "or", "as", "default", "do", "when", "then", "else", "end",
]);

/**
 * For each character, the start index of the innermost enclosing parenthesis
 * that opens a subquery (`(select …` or `(with …`), or -1 for the top level.
 * Ordinary parentheses (expressions, IN lists, function calls) do not open a
 * new scope. Quoted text is skipped.
 */
function subqueryScopes(sql: string): { scopes: Int32Array; depths: Int32Array; parents: Map<number, number> } {
  const scopes = new Int32Array(sql.length), depths = new Int32Array(sql.length);
  const parents = new Map<number, number>();
  const stack: { scope: number; depth: number }[] = [];
  let current = -1, depth = 0, inSingle = false, inDouble = false;
  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    if (character === "'" && !inDouble) inSingle = !inSingle;
    else if (character === "\"" && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble && character === "(") {
      stack.push({ scope: current, depth });
      if (/^\(\s*(?:select|with)\b/.test(sql.slice(index, index + 12))) {
        parents.set(index, current);
        current = index;
        depth += 1;
      }
    } else if (!inSingle && !inDouble && character === ")") {
      ({ scope: current, depth } = stack.pop() ?? { scope: -1, depth: 0 });
    }
    scopes[index] = current;
    depths[index] = depth;
  }
  return { scopes, depths, parents };
}

function hasBoundClientIdPredicate(
  sql: string,
  values: unknown[],
  clientId: string,
): boolean {
  const { scopes, depths, parents } = subqueryScopes(sql);
  const references = [...sql.matchAll(new RegExp(
    `\\b(?:from|join|update|into)\\s+(?:only\\s+)?(${tenantTables})\\b(?:\\s+(?:as\\s+)?([a-z_][a-z0-9_]*))?`, "g"))]
    .map((match) => ({
      table: match[1],
      alias: match[2] && !sqlKeywords.has(match[2]) ? match[2] : undefined,
      scope: scopes[match.index ?? 0],
      depth: depths[match.index ?? 0],
    }));
  // The primary tenant table is the outermost one (an UPDATE/DELETE target or
  // the main FROM), not one inside a select-list or EXISTS subquery.
  const primary = references.reduce<(typeof references)[number] | undefined>(
    (best, reference) => !best || reference.depth < best.depth ? reference : best, undefined);
  if (!primary) return false;
  // Names that may carry the predicate: tenant tables declared in the primary
  // table's own scope, plus any alias joined to one of them on
  // `a.client_id = b.client_id` in that scope. A predicate elsewhere does not count.
  const names = new Set(references.filter((reference) => reference.scope === primary.scope)
    .flatMap((reference) => reference.alias ? [reference.table, reference.alias] : [reference.table]));
  const ancestors = new Set<number>();
  for (let scope = parents.get(primary.scope); scope !== undefined; scope = parents.get(scope)) ancestors.add(scope);
  const links = [...sql.matchAll(/\b([a-z_][a-z0-9_]*)\.client_id\s*=\s*([a-z_][a-z0-9_]*)\.client_id\b/g)]
    .filter((match) => scopes[match.index ?? 0] === primary.scope);
  for (let changed = true; changed;) {
    changed = false;
    for (const [, left, right] of links) {
      if (names.has(left) !== names.has(right)) {
        names.add(left);
        names.add(right);
        changed = true;
      }
    }
  }

  const patterns = [
    /(?:\b([a-z_][a-z0-9_]*)\.)?\bclient_id\b\s*=\s*\$(\d+)(?:::?[a-z_][a-z0-9_]*)?/g,
    /\$(\d+)(?:::?[a-z_][a-z0-9_]*)?\s*=\s*(?:\b([a-z_][a-z0-9_]*)\.)?\bclient_id\b/g,
  ];
  for (const [patternIndex, pattern] of patterns.entries()) {
    for (const match of sql.matchAll(pattern)) {
      const qualifier = patternIndex === 0 ? match[1] : match[2];
      const parameter = patternIndex === 0 ? match[2] : match[1];
      if (values[Number(parameter) - 1] !== clientId) continue;
      const scope = scopes[match.index ?? 0];
      // Unqualified: only in the primary table's own scope. Qualified by a linked
      // name: also in an enclosing scope (a correlated subquery's outer query).
      if (scope === primary.scope && (!qualifier || names.has(qualifier))) return true;
      if (qualifier && names.has(qualifier) && ancestors.has(scope)) return true;
    }
  }

  return false;
}
