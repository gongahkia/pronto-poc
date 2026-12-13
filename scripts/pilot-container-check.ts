import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes, randomUUID, scryptSync, createHmac } from "node:crypto";
import { readFile, writeFile, chmod, mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createServer } from "node:net";
import {
  createServer as createHttpsServer,
  request as httpsRequest,
} from "node:https";
import { request as httpRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { disposablePostgres } from "./test-fixtures/postgres";

if (process.env.DATABASE_URL || process.env.PRONTO_TEST_DATABASE_URL)
  throw new Error(
    "Unset database URLs. This check owns a new disposable database.",
  );
const exec = promisify(execFile);
if (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith("unix://"))
  throw new Error("Use a local Unix-socket Docker daemon for this fixture.");
const endpoint = (
  await exec("docker", [
    "context",
    "inspect",
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]).then((result) => result.stdout)
).trim();
if (!endpoint.startsWith("unix://"))
  throw new Error("Remote Docker contexts cannot run this local fixture.");
let dockerPrefix: string[] = [];
try {
  await exec("docker", ["info", "--format", "{{.ServerVersion}}"]);
} catch {
  dockerPrefix = ["-n", "-u", `#${process.getuid?.()}`, "docker"];
  await exec("sudo", [
    ...dockerPrefix,
    "info",
    "--format",
    "{{.ServerVersion}}",
  ]);
}
const docker = (...args: string[]) =>
  exec(dockerPrefix.length ? "sudo" : "docker", [...dockerPrefix, ...args], {
    maxBuffer: 8 * 1024 * 1024,
  });
const fixture = await disposablePostgres();
const runId = randomUUID(),
  name = `pronto-pilot-check-${runId}`,
  output = resolve("output/pilot-container", runId);
await mkdir(output, { recursive: true, mode: 0o700 });
const cpus = process.env.PRONTO_CONTAINER_CPUS ?? "0.1";
if (!["0.1", "1"].includes(cpus))
  throw new Error("Choose 0.1 CPU acceptance or 1 CPU diagnostics.");
const image =
  process.env.PRONTO_CONTAINER_IMAGE ?? "pronto-pilot-local:verified";
async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const address = s.address();
  if (!address || typeof address === "string") throw new Error("No local port");
  await new Promise<void>((r) => s.close(() => r()));
  return address.port;
}
const port = await freePort(),
  publicPort = await freePort();
let proxy: ReturnType<typeof createHttpsServer> | undefined;
let started = false,
  interrupted = false;
const interrupt = () => {
  interrupted = true;
};
process.on("SIGTERM", interrupt);
process.on("SIGINT", interrupt);
const hash = (password: string) => {
  const salt = randomBytes(16).toString("base64url");
  return `scrypt$${salt}$${scryptSync(password, salt, 64).toString("base64url")}`;
};
try {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: fixture.connectionString,
    PRONTO_TEST_DATABASE_URL: fixture.connectionString,
    PRONTO_PREFLIGHT_IGNORE_DOTENV: "1",
  };
  await exec("pnpm", ["migrate:test"], { env, maxBuffer: 2 * 1024 * 1024 });
  const cert = join(fixture.directory, "server.crt"),
    key = join(fixture.directory, "server.key");
  await exec("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    key,
    "-out",
    cert,
    "-days",
    "2",
    "-subj",
    "/CN=localhost",
    "-addext",
    "subjectAltName=DNS:localhost,IP:127.0.0.1",
  ]);
  await chmod(key, 0o600);
  await chmod(cert, 0o644);
  for (const [setting, value] of [
    ["ssl_cert_file", cert],
    ["ssl_key_file", key],
    ["ssl", "on"],
  ]) {
    const statement = (
      await fixture.pool.query(
        "select format('alter system set %I = %L',$1::text,$2::text) statement",
        [setting, value],
      )
    ).rows[0].statement;
    await fixture.pool.query(statement);
  }
  await fixture.pool.query("select pg_reload_conf()");
  await delay(300);
  const marker = `pronto:private-pilot:staging:${runId}`;
  const comment = (
    await fixture.pool.query(
      "select format('comment on database %I is %L',current_database(),$1::text) statement",
      [marker],
    )
  ).rows[0].statement;
  await fixture.pool.query(comment);
  const password = randomBytes(24).toString("hex");
  await fixture.pool.query(
    `create role pilot_runtime login password '${password}' nosuperuser nobypassrls`,
  );
  await fixture.pool.query("grant usage on schema public to pilot_runtime");
  await fixture.pool.query(
    "grant select,insert,update,delete on all tables in schema public to pilot_runtime",
  );
  await fixture.pool.query(
    "grant usage,select on all sequences in schema public to pilot_runtime",
  );
  const operator = randomUUID(),
    operatorPassword = "Local container fixture only!2026";
  await fixture.pool.query(
    "insert into users(id,name,email,role,password_hash) values($1,'Container Operator','operator@container.invalid','operator',$2)",
    [operator, hash(operatorPassword)],
  );
  const database = new URL(fixture.connectionString);
  database.username = "pilot_runtime";
  database.password = password;
  database.searchParams.set("sslmode", "verify-full");
  database.searchParams.set("sslrootcert", "/fixtures/server.crt");
  const runtime: Record<string, string> = {
    NODE_ENV: "production",
    HOSTNAME: "127.0.0.1",
    PORT: String(port),
    DATABASE_URL: database.href,
    AUTH_SECRET: randomBytes(32).toString("hex"),
    PRONTO_SECRETS_KEY: randomBytes(32).toString("hex"),
    APP_BASE_URL: `https://localhost:${publicPort}`,
    NODE_EXTRA_CA_CERTS: "/fixtures/server.crt",
    PRONTO_ENVIRONMENT: "staging",
    PRONTO_PILOT_DATABASE_MARKER: marker,
    PRONTO_DEPLOYMENT_PROFILE: "standard",
    PRONTO_PRIVATE_PILOT_ENABLED: "1",
    PRONTO_PILOT_META_ENABLED: "1",
    PRONTO_SELF_SERVE_ENABLED: "1",
    PRONTO_CUSTOMER_SIMULATOR_ENABLED: "0",
    PRONTO_CUSTOMER_DEMO_ENABLED: "0",
    PRONTO_DEMO_ONLY_DELIVERY: "0",
    PRONTO_HOSTED_INSTAGRAM: "0",
    PRONTO_DEMO_INSTAGRAM_ENABLED: "0",
    PRONTO_USE_MOCK_AI: "0",
    PRONTO_PILOT_INFERENCE_APPROVED: "1",
    PRONTO_ENFORCE_TENANT_SQL: "1",
    PRONTO_CHOPE_LIVE_READS: "0",
    CHOPE_LIVE_READ_APPROVED: "0",
    GROQ_API_KEY: "offline-container-fixture",
    META_APP_ID: "123456",
    META_APP_SECRET: randomBytes(24).toString("hex"),
    META_INSTAGRAM_CONFIG_ID: "789012",
    META_WEBHOOK_VERIFY_TOKEN: randomBytes(32).toString("hex"),
    PRONTO_DB_POOL_MAX: "2",
    PRONTO_WORKER_OUTBOX_INTERVAL_MS: "1000",
    PRONTO_WORKER_INBOUND_LIMIT: "1",
    PRONTO_WORKER_OUTBOX_LIMIT: "3",
    NODE_OPTIONS: "--import=/fixtures/offline-fetch.mjs",
  };
  const envfile = join(output, "runtime.env");
  const stub = join(output, "offline-fetch.mjs");
  await writeFile(
    stub,
    await readFile(resolve("tests/fixtures/pilot-container-providers.mjs")),
    { mode: 0o644 },
  );
  async function startContainer(configuration: Record<string, string>) {
    await writeFile(
      envfile,
      Object.entries(configuration).map(([key, value]) => `${key}=${value}`).join("\n") + "\n",
      { mode: 0o600 },
    );
    await docker(
      "run",
      "-d",
      "--name",
      name,
      "--network",
      "host",
      "--memory",
      "512m",
      "--memory-swap",
      "512m",
      "--cpus",
      cpus,
      "--env-file",
      envfile,
      "--mount",
      `type=bind,src=${cert},dst=/fixtures/server.crt,readonly`,
      "--mount",
      `type=bind,src=${stub},dst=/fixtures/offline-fetch.mjs,readonly`,
      image,
    );
    started = true;
  }
  const ca = await readFile(cert);
  proxy = createHttpsServer(
    { cert: ca, key: await readFile(key) },
    (req, res) => {
      const backend = httpRequest(
        {
          hostname: "127.0.0.1",
          port,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, "x-forwarded-proto": "https" },
        },
        (response) => {
          res.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(res);
        },
      );
      backend.on("error", () => {
        res.writeHead(502);
        res.end("Local container is starting.");
      });
      req.pipe(backend);
    },
  );
  await new Promise<void>((done) =>
    proxy!.listen(publicPort, "127.0.0.1", done),
  );
  const origin = `https://localhost:${publicPort}`;
  const request = (path: string, init?: RequestInit) =>
    new Promise<Response>((done, fail) => {
      const req = httpsRequest(
        origin + path,
        {
          method: init?.method,
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          ca,
          signal: AbortSignal.timeout(60000),
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
          response.on("error", fail);
          response.on("end", () => {
            const headers = new Headers();
            for (let n = 0; n < response.rawHeaders.length; n += 2)
              headers.append(
                response.rawHeaders[n],
                response.rawHeaders[n + 1],
              );
            done(
              new Response(Buffer.concat(chunks), {
                status: response.statusCode ?? 500,
                headers,
              }),
            );
          });
        },
      );
      req.on("error", fail);
      req.end(init?.body ? String(init.body) : undefined);
    });
  async function ready(path: string) {
    for (let i = 0; i < 120; i++) {
      if (interrupted) throw new Error("Container check interrupted");
      try {
        const r = await request(path);
        if (r.ok) return;
      } catch {}
      const state = JSON.parse(
        (await docker("inspect", "--format", "{{json .State}}", name)).stdout,
      );
      if (!state.Running)
        throw new Error(
          `Container exited: code ${state.ExitCode}, OOM ${state.OOMKilled}`,
        );
      await delay(1000);
    }
    throw new Error("Container readiness timed out");
  }
  await startContainer({
    ...runtime,
    PRONTO_PILOT_STAGING_SETUP: "1",
    PRONTO_PILOT_META_ENABLED: "0",
    PRONTO_PILOT_INFERENCE_APPROVED: "0",
    GROQ_API_KEY: "",
    META_APP_ID: "",
    META_APP_SECRET: "",
    META_INSTAGRAM_CONFIG_ID: "",
    META_WEBHOOK_VERIFY_TOKEN: "",
    PRONTO_PRIVACY_CONTACT_EMAIL: "privacy@container.invalid",
    PRONTO_PRIVACY_OPERATOR_NAME: "Container Fixture",
  });
  await ready("/api/health");
  const setupLogin = await request("/login");
  if (!setupLogin.ok || !(await setupLogin.text()).includes("Pronto Admin"))
    throw new Error("Staging admin login failed");
  for (const [path, heading] of [
    ["/privacy", "Pronto Pilot Privacy Policy"],
    ["/data-deletion", "Request deletion of your data"],
  ]) {
    const page = await request(path);
    const html = await page.text();
    if (!page.ok || !html.includes(heading) || !html.includes('href="mailto:privacy@container.invalid"'))
      throw new Error(`Public staging policy failed: ${path}`);
  }
  if ((await request("/api/readiness")).status !== 503 ||
      (await request("/api/webhooks/instagram")).status !== 404 ||
      (await fixture.pool.query("select 1 from worker_heartbeats")).rowCount)
    throw new Error("Staging setup unexpectedly enabled live processing");

  await docker("rm", "-f", name);
  started = false;
  const startupStarted = Date.now();
  await startContainer(runtime);
  await ready("/api/readiness");
  const startupMs = Date.now() - startupStarted;
  const anonymous = await request("/admin", { redirect: "manual" });
  if (anonymous.status !== 307)
    throw new Error(`Anonymous admin status ${anonymous.status}`);
  // Staging requires operator MFA: enrol the fixture operator, then sign in with
  // password and a current authenticator code, as founders do.
  process.env.PRONTO_SECRETS_KEY = runtime.PRONTO_SECRETS_KEY;
  const { sealMfaSecret } = await import("../src/lib/mfa");
  const { generateTotp, generateTotpSecret } = await import("../src/lib/totp");
  const operatorTotpSecret = generateTotpSecret();
  await fixture.pool.query(
    "insert into user_mfa_totp(user_id,secret_encrypted,confirmed_at) values($1,$2,now())",
    [operator, sealMfaSecret(operatorTotpSecret, operator)],
  );
  const form = new URLSearchParams({
    email: "operator@container.invalid",
    password: operatorPassword,
    next: "/admin",
  });
  const login = await request("/api/auth/login", {
    method: "POST",
    headers: {
      origin: runtime.APP_BASE_URL,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
    redirect: "manual",
  });
  const cookie = login.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
  if (login.status !== 303 || !cookie ||
      !new URL(login.headers.get("location") ?? "", origin).pathname.startsWith("/login/mfa"))
    throw new Error(`Operator sign-in failed: ${login.status}`);
  const verified = await request("/api/auth/mfa/verify", {
    method: "POST",
    headers: {
      origin: runtime.APP_BASE_URL,
      cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ code: generateTotp(operatorTotpSecret), next: "/admin" }),
    redirect: "manual",
  });
  const session = new Map(cookie.split("; ").map((pair) => [pair.split("=")[0], pair] as const));
  for (const value of verified.headers.getSetCookie()) {
    const pair = value.split(";")[0];
    session.set(pair.split("=")[0], pair);
  }
  if (verified.status !== 303 ||
      new URL(verified.headers.get("location") ?? "", origin).pathname !== "/admin")
    throw new Error(`Operator authenticator step failed: ${verified.status}`);
  const sessionCookie = [...session.values()].join("; ");
  const admin = await request("/admin", { headers: { cookie: sessionCookie } });
  if (!admin.ok || !(await admin.text()).includes("Pronto Admin"))
    throw new Error("Admin render failed");
  for (const path of ["/privacy", "/data-deletion"]) {
    const unpublished = await request(path);
    if (unpublished.status !== 404)
      throw new Error(`Unconfigured ${path} returned HTTP ${unpublished.status}`);
  }
  const invalid = await request("/api/webhooks/instagram", {
    method: "POST",
    body: "{}",
  });
  if (invalid.status !== 401)
    throw new Error("Invalid webhook signature accepted");
  const payload = JSON.stringify({ object: "instagram", entry: [] });
  const signature =
    "sha256=" +
    createHmac("sha256", runtime.META_APP_SECRET).update(payload).digest("hex");
  if (
    !(
      await request("/api/webhooks/instagram", {
        method: "POST",
        headers: { "x-hub-signature-256": signature },
        body: payload,
      })
    ).ok
  )
    throw new Error("Signed webhook failed");
  const heartbeat = (
    await fixture.pool.query(
      "select updated_at from worker_heartbeats where name='inbound-outbound'",
    )
  ).rows[0];
  if (!heartbeat) throw new Error("No independent worker heartbeat");
  process.env.PRONTO_SECRETS_KEY = runtime.PRONTO_SECRETS_KEY;
  const { encryptedChannelCredentialValues } = await import(
    "../src/lib/channels/credentials"
  );
  const { defaultDosAndDonts } = await import("../src/lib/self-serve/catalog");
  const clients: Array<{
    client: string;
    channel: string;
    account: string;
    reply: string;
  }> = [];
  for (const [index, reply] of [
    "Opening hours are 10 am to 6 pm.",
    "Opening hours are 11 am to 7 pm.",
  ].entries()) {
    const client = randomUUID(),
      channel = randomUUID(),
      source = randomUUID(),
      rule = randomUUID(),
      account = String(100000 + index);
    await fixture.pool.query(
      "insert into clients(id,name,slug,vertical,brand_voice) values($1::uuid,$2,$1::text,'restaurant','Clear')",
      [client, `Offline Container ${index}`],
    );
    await fixture.pool.query(
      "insert into agent_configs(client_id,prompt_preamble) values($1,'Use approved business information.')",
      [client],
    );
    await fixture.pool.query(
      "insert into private_pilot_settings(client_id,paused,daily_call_limit,daily_token_limit) values($1,false,100,1000000)",
      [client],
    );
    await fixture.pool.query(
      "insert into selfserve_settings(client_id,enabled,dos_and_donts) values($1,true,$2)",
      [client, defaultDosAndDonts],
    );
    await fixture.pool.query(
      "insert into selfserve_sources(id,client_id,type,label,status,raw_text) values($1,$2,'text','Opening hours','ready',$3)",
      [source, client, reply],
    );
    await fixture.pool.query(
      "insert into selfserve_rules(id,client_id,source_id,text,ref,topic,position,checked) values($1,$2,$3,$4,'line:1','hours',0,true)",
      [rule, client, source, reply],
    );
    const encrypted = encryptedChannelCredentialValues({
      accessToken: "offline-fixture",
      appSecret: runtime.META_APP_SECRET,
      igUserId: account,
    });
    await fixture.pool.query(
      `insert into channels(id,client_id,kind,name,status,external_id,settings,encrypted_credentials,credentials_encryption_nonce,credentials_encryption_tag)
      values($1,$2,'instagram','Offline IG','active',$3,$4,$5,$6,$7)`,
      [
        channel,
        client,
        account,
        {
          privatePilot: true,
          metaAppId: runtime.META_APP_ID,
          authMode: "unified_login",
          connectionState: "connected",
        },
        encrypted.encryptedCredentials,
        encrypted.nonce,
        encrypted.tag,
      ],
    );
    clients.push({ client, channel, account, reply });
  }
  const event = JSON.stringify({
    object: "instagram",
    entry: clients.map((c, index) => ({
      id: c.account,
      messaging: [
        {
          sender: { id: String(200000 + index) },
          recipient: { id: c.account },
          timestamp: Date.now(),
          message: {
            mid: `fixture-${index}`,
            text: "What are your opening hours?",
          },
        },
      ],
    })),
  });
  const eventSignature =
    "sha256=" +
    createHmac("sha256", runtime.META_APP_SECRET).update(event).digest("hex");
  for (let n = 0; n < 2; n++)
    if (
      !(
        await request("/api/webhooks/instagram", {
          method: "POST",
          headers: { "x-hub-signature-256": eventSignature },
          body: event,
        })
      ).ok
    )
      throw new Error("Batched private webhook failed");
  async function delivered() {
    for (let attempt = 0; attempt < 180; attempt++) {
      if (interrupted) throw new Error("Container check interrupted");
      const rows = (
        await fixture.pool.query(
          "select client_id,body,status from outbound_messages where client_id=any($1::uuid[])",
          [clients.map((c) => c.client)],
        )
      ).rows;
      if (rows.length === 2 && rows.every((row) => row.status === "sent")) {
        for (const row of rows)
          if (
            row.body !== clients.find((c) => c.client === row.client_id)?.reply
          )
            throw new Error("Business isolation failed");
        return;
      }
      if (
        (
          await fixture.pool.query(
            "select id from inbound_jobs where client_id=any($1::uuid[]) and status='dead'",
            [clients.map((c) => c.client)],
          )
        ).rowCount
      )
        throw new Error("Offline inbound processing stopped");
      if (rows.some((row) => ["dead", "uncertain"].includes(row.status)))
        throw new Error("Offline delivery stopped");
      await delay(1000);
    }
    throw new Error("Dashboard-independent replies timed out");
  }
  await delivered();
  const processingPeakBytes = Number(
    (
      await docker("exec", name, "cat", "/sys/fs/cgroup/memory.peak")
    ).stdout.trim(),
  );
  await docker("restart", "--time", "25", name);
  await ready("/api/readiness");
  await delay(3000);
  const counts = (
    await fixture.pool.query(
      "select count(*)::int replies,max(attempt_count) attempts from outbound_messages where client_id=any($1::uuid[])",
      [clients.map((c) => c.client)],
    )
  ).rows[0];
  if (counts.replies !== 2 || counts.attempts !== 1)
    throw new Error("Restart duplicated outbound work");
  const { textPdf } = await import("../tests/fixtures/text-pdf");
  const pdf = join(output, "document-fixture.pdf");
  await writeFile(pdf, textPdf("Opening hours are 10 am to 6 pm."));
  await docker("cp", pdf, `${name}:/tmp/document-fixture.pdf`);
  if (
    !(
      await docker("exec", name, "pdftotext", "/tmp/document-fixture.pdf", "-")
    ).stdout.includes("Opening hours")
  )
    throw new Error("PDF extraction failed");
  await docker(
    "exec",
    name,
    "convert",
    "-size",
    "900x160",
    "xc:white",
    "-font",
    "DejaVu-Sans",
    "-pointsize",
    "36",
    "-fill",
    "black",
    "-annotate",
    "+20+90",
    "Opening hours are 10 am to 6 pm.",
    "/tmp/ocr-fixture.png",
  );
  if (
    !(
      await docker(
        "exec",
        name,
        "tesseract",
        "/tmp/ocr-fixture.png",
        "stdout",
        "-l",
        "eng",
      )
    ).stdout.includes("Opening hours")
  )
    throw new Error("OCR extraction failed");
  const pause = await request("/api/operator/console", {
    method: "POST",
    headers: {
      cookie: sessionCookie,
      origin: runtime.APP_BASE_URL,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "pause", clientId: clients[0].client }),
  });
  if (!pause.ok) throw new Error("Operator pause failed");
  const pausedEvent = JSON.stringify({
    object: "instagram",
    entry: [
      {
        id: clients[0].account,
        messaging: [
          {
            sender: { id: "200000" },
            recipient: { id: clients[0].account },
            timestamp: Date.now(),
            message: {
              mid: "paused-fixture",
              text: "What are your opening hours?",
            },
          },
        ],
      },
    ],
  });
  await request("/api/webhooks/instagram", {
    method: "POST",
    headers: {
      "x-hub-signature-256":
        "sha256=" +
        createHmac("sha256", runtime.META_APP_SECRET)
          .update(pausedEvent)
          .digest("hex"),
    },
    body: pausedEvent,
  });
  await delay(3000);
  if (
    (
      await fixture.pool.query(
        "select count(*)::int count from outbound_messages where client_id=$1",
        [clients[0].client],
      )
    ).rows[0].count !== 1
  )
    throw new Error("Paused business produced an extra reply");

  const memoryPeakBytes = Number(
    (
      await docker("exec", name, "cat", "/sys/fs/cgroup/memory.peak")
    ).stdout.trim(),
  );
  const memoryEvents = (
    await docker("exec", name, "cat", "/sys/fs/cgroup/memory.events")
  ).stdout;
  const stats = (
    await docker("stats", "--no-stream", "--format", "{{json .}}", name)
  ).stdout;
  const state = JSON.parse(
    (await docker("inspect", "--format", "{{json .State}}", name)).stdout,
  );
  const report = {
    kind: "disposable-private-production-container-check",
    image,
    origin,
    startupMs,
    resourceLimits: { memoryMiB: 512, cpus: Number(cpus) },
    checks: [
      "verified database TLS and nonowner runtime",
      "staging setup serves public policies with Meta, inference and worker disabled",
      "readiness and independent worker heartbeat",
      "anonymous admin redirect",
      "operator login and admin render",
      "webhook signature rejection and acceptance",
      "two businesses: fresh offline model generation and native replies without dashboard",
      "duplicate webhook and container restart idempotency",
      "PDF and OCR extraction",
      "operator pause respected by webhook worker",
    ],
    memoryPeakBytes: Math.max(processingPeakBytes, memoryPeakBytes),
    processingPeakBytes,
    postRestartPeakBytes: memoryPeakBytes,
    imageId: (
      await docker("inspect", "--format", "{{.Image}}", name)
    ).stdout.trim(),
    memoryEvents,
    stats: JSON.parse(stats),
    state,
  };
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({
      event: "pilot.container_check",
      status: "passed",
      output,
      port: publicPort,
    }),
  );
  if (process.env.PRONTO_CONTAINER_KEEP_RUNNING === "1") {
    await writeFile(
      join(output, "preview.json"),
      JSON.stringify({
        origin,
        name,
        controllerPid: process.pid,
        operatorEmail: "operator@container.invalid",
        operatorPassword,
        // Add this key to an authenticator app to sign in to the preview.
        operatorTotpSecret,
      }),
      { mode: 0o600 },
    );
    console.log(
      "Offline Docker preview remains open until SIGINT/SIGTERM. Fixture login is in the private output directory.",
    );
    await new Promise<void>((done) => {
      process.once("SIGINT", done);
      process.once("SIGTERM", done);
    });
  }
} catch (error) {
  if (started)
    await writeFile(
      join(output, "container.log"),
      (await docker("logs", name)).stdout + (await docker("logs", name)).stderr,
      { mode: 0o600 },
    );
  console.error(
    error instanceof Error ? error.message : "Container check failed",
  );
  process.exitCode = 1;
} finally {
  try {
    if (started) await docker("rm", "-f", name);
  } finally {
    if (proxy)
      await new Promise<void>((done) => {
        proxy!.closeAllConnections();
        proxy!.close(() => done());
      });
    await fixture.close();
    process.off("SIGTERM", interrupt);
    process.off("SIGINT", interrupt);
  }
}
