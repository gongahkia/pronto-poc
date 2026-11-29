import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { verifyPassword } from "../src/lib/password";
import { Pool } from "pg";
import { disposablePostgres } from "./test-fixtures/postgres";
import { encryptedChannelCredentialValues, decryptChannelCredentials } from "../src/lib/channels/credentials";

if (process.env.DATABASE_URL || process.env.PRONTO_TEST_DATABASE_URL) throw new Error("Backup drill accepts no existing database URL.");
const fixture = await disposablePostgres(), exec = promisify(execFile);
let restored: Pool | undefined;
try {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", DATABASE_URL: fixture.connectionString, PRONTO_TEST_DATABASE_URL: fixture.connectionString, PRONTO_PREFLIGHT_IGNORE_DOTENV: "1" };
  await exec("pnpm", ["migrate:test"], { env, maxBuffer: 2000000 });
  const marker = "pronto:private-pilot:staging:" + randomUUID();
  const comment = (await fixture.pool.query("select format('comment on database %I is %L',current_database(),$1::text) statement", [marker])).rows[0].statement;
  await fixture.pool.query(comment);
  const credentialPath = join(fixture.directory, "operator.json");
  await writeFile(credentialPath, JSON.stringify({ name: "Fixture Operator", email: "operator@backup-drill.invalid", password: "fixture-bootstrap-password-only" }), { mode: 0o600 });
  const bootstrapEnv: NodeJS.ProcessEnv = { ...env, PRONTO_PRIVATE_PILOT_ENABLED: "1", PRONTO_DEPLOYMENT_PROFILE: "standard", PRONTO_CUSTOMER_DEMO_ENABLED: "0", PRONTO_PILOT_DATABASE_MARKER: marker };
  await exec("pnpm", ["pilot:bootstrap", "--credentials-file", credentialPath], { env: bootstrapEnv });
  let repeated = false;
  try { await exec("pnpm", ["pilot:bootstrap", "--credentials-file", credentialPath], { env: bootstrapEnv }); } catch { repeated = true; }
  const operator = (await fixture.pool.query("select password_hash from users where email='operator@backup-drill.invalid'")).rows[0];
  if (!repeated || !operator || !await verifyPassword("fixture-bootstrap-password-only", operator.password_hash)) throw new Error("Private bootstrap or existing-account protection failed.");
  process.env.PRONTO_SECRETS_KEY = "owned-backup-drill-encryption-key-over-32-characters";
  const encrypted = encryptedChannelCredentialValues({ accessToken: "fixture-only-encrypted-canary" });
  const client = (await fixture.pool.query("insert into clients(name,slug,vertical,brand_voice) values('Restore Canary','restore-canary','fnb','Clear') returning id")).rows[0].id;
  await fixture.pool.query("insert into channels(client_id,kind,name,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag) values($1,'instagram','Restore Canary',$2,$3,$4)", [client, encrypted.encryptedCredentials, encrypted.nonce, encrypted.tag]);
  const url = new URL(fixture.connectionString), pgEnv = { ...process.env, PGHOST: url.hostname, PGPORT: url.port,
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password) };
  const archive = join(fixture.directory, "pilot-backup.dump");
  await exec(join(fixture.bin, "pg_dump"), ["--format=custom", "--file", archive, "--dbname=pronto_test"], { env: pgEnv });
  await fixture.pool.query("create database pronto_pilot_restore");
  await exec(join(fixture.bin, "pg_restore"), ["--exit-on-error", "--dbname=pronto_pilot_restore", archive], { env: pgEnv });
  url.pathname = "/pronto_pilot_restore"; restored = new Pool({ connectionString: url.href });
  const row = (await restored.query("select * from channels where client_id=$1", [client])).rows[0];
  if (decryptChannelCredentials(row).credentials.accessToken !== "fixture-only-encrypted-canary") throw new Error("Restored credential canary did not decrypt.");
  const migrations = (await restored.query("select count(*) from schema_migrations")).rows[0].count;
  console.log(JSON.stringify({ event: "pilot.backup_drill", status: "passed", restoredMigrations: Number(migrations), encryptedCredentialRecovered: true, bootstrapVerified: true, scope: "owned disposable PostgreSQL only" }));
} finally { await restored?.end(); await fixture.close(); }
