import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { disposablePostgres } from "./test-fixtures/postgres";

if (process.env.DATABASE_URL || process.env.PRONTO_TEST_DATABASE_URL) throw new Error("Unset existing database URLs; this preview owns a new disposable fixture.");
const adminPreview = process.env.PRONTO_PILOT_PREVIEW_ADMIN === "1";
const port = Number(process.env.PRONTO_PILOT_PREVIEW_PORT ?? 3091);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Choose an unprivileged preview port.");
const fixture = await disposablePostgres();
const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "development", DATABASE_URL: fixture.connectionString, PRONTO_TEST_DATABASE_URL: fixture.connectionString,
  APP_BASE_URL: `http://localhost:${port}`, AUTH_SECRET: "local-pilot-preview-auth-secret-over-32-characters",
  PRONTO_SECRETS_KEY: "local-pilot-preview-secret-key-over-32-characters", PRONTO_ENFORCE_TENANT_SQL: "1",
  PRONTO_PRIVATE_PILOT_ENABLED: "1", PRONTO_DEPLOYMENT_PROFILE: "standard", PRONTO_PILOT_META_ENABLED: "0",
  PRONTO_PILOT_INFERENCE_APPROVED: "0", PRONTO_CHOPE_LIVE_READS: "0", CHOPE_LIVE_READ_APPROVED: "0", PRONTO_SELF_SERVE_ENABLED: "1", PRONTO_USE_MOCK_AI: "1",
  PRONTO_CUSTOMER_DEMO_ENABLED: "0", PRONTO_CUSTOMER_SIMULATOR_ENABLED: "0", PRONTO_DEMO_INSTAGRAM_ENABLED: "0",
  PRONTO_HOSTED_INSTAGRAM: "0", PRONTO_DEMO_ONLY_DELIVERY: "1", PRONTO_PREFLIGHT_IGNORE_DOTENV: "1",
  GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", AZURE_OPENAI_API_KEY: "", GEMINI_API_KEY: "",
  META_APP_SECRET: "", META_APP_ID: "", META_INSTAGRAM_CONFIG_ID: "", META_WEBHOOK_VERIFY_TOKEN: "" };
Object.assign(process.env, env);
let server: ReturnType<typeof spawn> | undefined;
let closing = false;
let cleanupPromise: Promise<void> | undefined;
function cleanup(): Promise<void> {
  if (cleanupPromise) return cleanupPromise;
  closing = true;
  cleanupPromise = (async () => {
  if (server?.pid && server.exitCode === null) {
    process.kill(-server.pid, "SIGTERM");
    await new Promise<void>(done => { server!.once("exit", () => done()); });
  }
  const { getPool } = await import("../src/lib/db"); await getPool().end();
  await fixture.close();
  })();
  return cleanupPromise;
}
try {
  await promisify(execFile)("pnpm", ["migrate:test"], { env, maxBuffer: 2000000 });
  const operatorId = randomUUID(), clientId = randomUUID();
  const operatorPassword = adminPreview ? "Local admin preview only!2026" : null;
  const { hashPassword } = await import("../src/lib/password");
  await fixture.pool.query("insert into users(id,email,name,role,password_hash) values($1,'operator@pilot-preview.invalid','Preview Operator','operator',$2)", [operatorId, operatorPassword ? await hashPassword(operatorPassword) : "!"]);
  await fixture.pool.query("insert into clients(id,name,slug,vertical,brand_voice) values($1,'Private Pilot Preview','pilot-preview','fnb','Clear and helpful')", [clientId]);
  await fixture.pool.query("insert into agent_configs(client_id,prompt_preamble) values($1,'Use only approved business knowledge.')", [clientId]);
  await fixture.pool.query("insert into onboarding_stages(client_id,stage) select $1,stage from (values ('profile'),('communications'),('knowledge'),('testing'),('activation')) s(stage)", [clientId]);
  const { configurePrivatePilot } = await import("../src/lib/private-pilot");
  const { inviteWorkspaceOwner } = await import("../src/lib/workspace-invitations");
  const actor = { userId: operatorId, role: "operator" as const, clientId: null, name: "Preview Operator", email: "operator@pilot-preview.invalid" };
  await configurePrivatePilot(actor, { clientId, dailyCallLimit: 100, dailyTokenLimit: 100000 });
  const invitation = await inviteWorkspaceOwner(actor, { clientId, email: "owner@pilot-preview.invalid", name: "Preview Owner" });
  if (adminPreview) {
    const secondClient = randomUUID(), channelId = randomUUID(), conversationId = randomUUID();
    await fixture.pool.query("insert into clients(id,name,slug,vertical,brand_voice) values($1,'Second Preview Business','second-preview','fnb','Formal')", [secondClient]);
    await fixture.pool.query("insert into channels(id,client_id,kind,name,settings) values($1,$2,'instagram','Offline Instagram preview','{\"connectionState\":\"subscription_check_required\"}')", [channelId, clientId]);
    await fixture.pool.query("insert into conversations(id,client_id,channel_id,external_thread_id,customer_name) values($1,$2,$3,'offline-preview','Private customer canary')", [conversationId, clientId, channelId]);
    await fixture.pool.query("insert into messages(client_id,channel_id,conversation_id,external_message_id,sender_role,body) values($1,$2,$3,'offline-preview','customer','Synthetic support message: what are your opening hours?')", [clientId, channelId, conversationId]);
    await fixture.pool.query("insert into outbound_messages(client_id,channel_id,conversation_id,external_thread_id,body,status,idempotency_key,last_error) values($1,$2,$3,'offline-preview','Offline reply canary','uncertain','offline-preview','Private provider error canary')", [clientId, channelId, conversationId]);
  }
  const directory = resolve("output/pilot-preview"); await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(resolve(directory, "session.json"), JSON.stringify({ kind: "disposable-offline-preview", origin: env.APP_BASE_URL,
    invitation: `${env.APP_BASE_URL}/invite#token=${invitation.token}`, email: "owner@pilot-preview.invalid", ...(adminPreview ? { operatorEmail: actor.email, operatorPassword, clientId } : {}) }), { mode: 0o600 });
  server = spawn("pnpm", ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", String(port)], { env, stdio: "inherit", detached: true });
  process.once("SIGINT", () => { void cleanup(); }); process.once("SIGTERM", () => { void cleanup(); });
  console.log(`Disposable pilot preview: ${env.APP_BASE_URL}. Private invitation: output/pilot-preview/session.json. No live provider keys or worker enabled.`);
  await new Promise<void>((done, fail) => { server!.once("exit", code => code && !closing ? fail(new Error("Preview server stopped unexpectedly.")) : done()); server!.once("error", fail); });
} finally { await cleanup(); }
