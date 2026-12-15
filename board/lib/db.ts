import { Pool, type QueryResult, type QueryResultRow } from "pg";
import { requiredEnv } from "./env";
import { logWarn } from "./log";
import { SCHEMA } from "./schema";

// The board's own Postgres (a Neon free project when hosted). DATABASE_URL here
// is the board's database, never Pronto's.

const g = globalThis as typeof globalThis & { boardPool?: Pool; boardSchema?: Promise<void> };

function pool(): Pool {
  if (!g.boardPool) {
    g.boardPool = new Pool({
      connectionString: requiredEnv("DATABASE_URL"),
      max: 5,
      // A suspended Neon compute takes a few seconds to wake.
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 15_000,
    });
    g.boardPool.on("error", (error) => logWarn("db.idle_client_error", { error }));
  }
  return g.boardPool;
}

/** Creates the tables once per process. */
export function ensureSchema(): Promise<void> {
  g.boardSchema ??= pool().query(SCHEMA).then(
    () => undefined,
    (error) => {
      g.boardSchema = undefined;
      throw error;
    },
  );
  return g.boardSchema;
}

export async function query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<T>> {
  await ensureSchema();
  return pool().query<T>(text, values);
}

/** For tests and scripts. */
export async function closeDb() {
  const current = g.boardPool;
  g.boardPool = undefined;
  g.boardSchema = undefined;
  await current?.end();
}
