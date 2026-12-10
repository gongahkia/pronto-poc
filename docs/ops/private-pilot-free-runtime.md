# Sleeping private pilot runtime

The private pilot can now package its web server and existing durable worker in
one web-service container. This implements dashboard-independent processing
while the container is running. It is prepared for the strict S$0 pilot budget;
no hosting resource, paid plan or merchant activation is created by this change.
The public demo retains its existing image and processing profile.

## Start and stop

Use `deploy/render-pilot.Dockerfile`; the proposed Free web-service configuration
is `deploy/render-pilot-free.blueprint.yaml.example`. Supply all private settings
from `deploy/private-pilot.env.example`, with a separate verified database, the
nonowner runtime role, TLS and approved real inference. The blueprint deliberately
leaves credentials and approvals unset. Do not use it until spend controls and
remaining shared quotas have been verified. Apply migrations through 068, plus
073 for the capacity controls below, and bootstrap the operator separately
before starting the container.

The image runs `scripts/pilot-web-runtime.ts` (also available as `pnpm pilot:serve`
inside the prepared image). In normal mode, before listening or running the worker, it validates
the complete private production environment and database identity. The supervisor
starts the standalone web server in `/app/web` and `scripts/worker.ts` in `/app`,
with separate processes and two-connection pools. Either process exiting causes
the other to stop and the container to exit with failure. Platform SIGTERM/SIGINT
stops both; a process that has not stopped after 20 seconds receives SIGKILL.
No automatic migration, seed, workspace creation or model call is part of startup.
The worker may make approved model calls once it starts draining saved jobs.

### HTTPS staging while Meta is pending

Create a separate Docker web service on Render Free after checking the account
quotas and overage settings described below. Use the same Dockerfile and
`/api/health` service health check. Select the reviewed branch and disable
automatic deploys. Leave the existing public demo and Instagram test service
in place. Use the verified staging database listed in the
[environment inventory](environments.md). Follow the [database and operator
setup runbook](private-instagram-pilot.md#environment-separation) to verify its
current migrations and bootstrap the first operator. Use the assigned HTTPS
staging origin for `APP_BASE_URL`.

Override these values in the private Render service using the other private
settings from `deploy/private-pilot.env.example`:

```dotenv
PRONTO_ENVIRONMENT=staging
PRONTO_PILOT_STAGING_SETUP=1
PRONTO_PILOT_META_ENABLED=0
PRONTO_PILOT_INFERENCE_APPROVED=0
```

Leave provider credentials unset. Setup mode starts just the web process and
still requires the staging database marker, verified TLS and restricted role.
Check that `/api/health` returns 200, `/login` loads, `/admin` requires operator
sign-in and the Instagram webhook returns 404. Expect 503 from
`/api/readiness`, which still checks the full processing requirements. Use
synthetic setup data until the external prerequisites are met.

On 5 December 2026, the Free Singapore staging service went live at
`https://pronto-staging.onrender.com` on revision `ffebe1a`. The workspace
Billing page showed Hobby with no payment method and sufficient included usage
for the initial build. The hosted setup checks passed. See the
[environment inventory](environments.md) for the verified login and endpoint
results.

After the first founder signs in, create the second operator through
`pnpm admin request /api/operator/console --json-file <private-json-path>`.
The private JSON contains `action: "create_operator"`, `name`, `email` and a
unique 16–128 character `password`. Use private credentials and verify each
founder's sign-in separately.

Once the Meta staging configuration and provider are ready for an agreed
tester run, set `PRONTO_PILOT_STAGING_SETUP=0`, supply the staging credentials
and enable the two provider flags. Redeploy and check `/api/readiness` and
worker health. Keep the existing Instagram test app's callback on its current
service. The new staging callbacks are for the separate staging Meta
configuration. See the [Meta setup checklist](private-instagram-pilot.md#meta-setup-and-owner-connection).

The existing worker owns inbound generation, outbox retries, knowledge jobs,
connection expiry, staff notifications and lease maintenance. No new anonymous
queue-drain endpoint, dashboard polling requirement, public-demo permission
exception or automatic uncertain-send replay is introduced. The runtime changes
how the established worker is packaged, not its authorization or delivery rules.

## Capacity controls

One worker, one Groq Free account and one daily allowance per workspace serve both
owner setup work and customer replies. Migration 073 adds these controls so owner
work cannot starve customers:

| Setting | Default | Effect |
| --- | --- | --- |
| `PRONTO_PILOT_OWNER_WORK_SHARE` | `0.4` | Owner work (rule imports, voice previews, Insights) may use at most this fraction of the daily call and token limits. Customer replies may use the full limit, so at least 60% is always left for them. Values outside (0, 1] fall back to 0.4. |
| `PRONTO_WORKER_OWNER_WORK_BUDGET_MS` | `20000` | Per-pass time budget for owner self-serve steps. `0` turns owner work off. |
| `PRONTO_INBOUND_DEBOUNCE_SECONDS` | `8` | A new Instagram pilot DM waits this long before it is answered (max 60; `0` disables). |
| `PRONTO_SENDER_TURNS_PER_HOUR` | `20` | Model turns one sender may trigger per rolling hour. |
| `PRONTO_CONNECTION_EXPIRY_WARNING_DAYS` | `7` | Warn when the Instagram token or data access expires within this many days. |

**Allowance split.** `private_pilot_usage` keeps combined `calls` and
`reserved_tokens` and adds `owner_calls` and `owner_reserved_tokens`. Every model
call reserves with a purpose: customer turns (including triage and handover intake
inside a turn) are `customer_reply`; self-serve jobs, voice previews and Insights
are `owner_work`. Unlabelled turns count as owner work. When owner work reaches
its share, `PilotModelAllowanceError` still carries `resetAt` and the rule import
resumes after the UTC reset; a single owner step larger than the share fails
with `resetAt = null`. The operator console still shows the combined totals.

**Worker priority.** Each pass in `scripts/worker.ts` runs in a fixed order:
customer tasks (connection expiry, inbound replies, outbox, staff notifications),
then periodic maintenance tasks, then owner self-serve steps. Owner steps run only
while no customer job is ready and only until the per-pass budget is used. A step
already in progress is not interrupted, so a long OCR step (up to about 110 seconds)
can overrun the budget once; customers are served first on the next pass. Add new
maintenance as one `{ name, run }` entry in the `periodicTasks` list; each task
is isolated so one failure no longer skips the rest of the pass.

**Burst control.** Every customer DM is stored. A new pilot job is held for the
debounce. Any earlier unclaimed job from the same sender is also held, up to
three debounce periods after it was created. When the worker runs the
earliest job, it answers every later unclaimed plain-text message from that
sender in one model turn (up to ten). The absorbed jobs become `skipped` with
`skip_reason = 'coalesced'` and `coalesced_into` set to the answering job. A
message that arrives after the turn starts gets its own turn. Unsupported
media and messages saved while AI was paused are not absorbed. Once a sender
has used the hourly turn cap, the next message opens a silent
`sender_message_limit` handover without calling the model. The conversation
then stays with the owner, as with other self-serve handovers.

**Expiry warnings and disconnected channels.** Each pass records
`settings.connectionWarning` (`kind`, `expiresAt`) on a pilot channel whose
token or data access expires within the warning window. It writes an
`instagram.expiry_warning` audit entry and does not change the channel
revision. Pronto Admin lists the channel under Needs attention with its expiry
date, and the owner workspace shows a reconnect banner. When a channel is
expired, revoked, disconnected or disabled for reconnection, the webhook still
stores the DM and flags the conversation for owner review. The message is
marked `receivedWhileDisconnected` and labelled in the conversation view. No
inbound job is created, so there is no AI reply, nothing is sent from the
channel, and reconnecting does not replay these messages. A connected draft
that has never started replies still drops DMs. In staging, only the pinned
tester's DMs are stored.

## Sleep and cost behavior

Render documents idle sleep after 15 minutes without inbound traffic and about a
minute to wake for a new request. A Free background-worker service is unavailable;
this proposal uses one Free **web** service containing both processes.
[Render Free limits](https://render.com/docs/free)

Both processes stop on sleep. Once the service starts again, the worker inspects
PostgreSQL jobs without waiting for a dashboard request. Pending work and expired
leases can resume; saved model decisions use the existing recovery path. Sending
leases that become stale retain uncertain-send handling and require reconciliation.
An unanswered old enquiry can also become ineligible under the messaging window.

There is no timer or external service waking a fully sleeping container. Work
interrupted just before suspension waits for a subsequent wake, unless the host
restarts it earlier. Retries progress while awake; the runtime cannot promise
continuous scheduled processing during suspension. A newly arriving webhook must
actually reach the application after startup. Meta delivery during Render's wake
page is unverified and is a release gate, not an assumed successful retry.

The worker polls and emits heartbeats while awake, so Neon may stay active even
when no useful work is pending. The container still sleeps based on Render's
inbound-traffic rule; the worker does not self-ping. Close idle dashboards and
measure compute/instance-hours across the existing demo, private pilot and any
staging service. Stop at quota exhaustion; do not enable paid overages or upgrade.
The example uses 15-second worker polling, one inbound job per round and three
outbound jobs per batch. Do not increase concurrency before measuring memory.

The supervisor/web/worker V8 heap ceilings are 48/240/112 MiB. These are **heap
limits, not total RSS limits**. OCR subprocesses, native buffers, module loading
and model prompts consume additional memory. The combined image now passes the bounded local 512 MiB / 0.1 CPU acceptance
workload described in [the container record](../testing/private-pilot-container.md).
That establishes capacity for those synthetic fixtures, not arbitrary upload
sizes, concurrency or live-provider traffic.

## Local evidence and remaining checks

On 5 December 2026 the production image passed `pnpm pilot:container:check`
at 512 MiB and 0.1 CPU. Staging setup served the admin login and both public
policy pages over fixture HTTPS with the worker and providers disabled.
With publication settings unset, both policy URLs returned 404. The normal
runtime then passed offline two-business delivery, restart recovery, PDF/OCR
and pause checks. The build, lint and type checks passed. The default unit
run hit the known PDF timeout at five seconds. A rerun with
`--testTimeout=30000` passed 1,124 tests and skipped 213. The focused private
pilot integration suite passed all six tests on disposable PostgreSQL.

Four supervision tests cover worker failure, shutdown signal propagation, forced
shutdown and spawn failure. Private-pilot integration tests use disposable
PostgreSQL, encrypted synthetic credentials and a real worker subprocess. A saved
agent decision and expired inbound lease are installed before worker startup.
The worker recovers the decision and sends through a network-blocking offline
Meta receipt stub. A second worker start completes a drain cycle; the outbound
row remains unique and its delivery attempt count remains one. No dashboard,
provider account or real model call participates in this test. Existing private
queue tests separately exercise fresh generation with a fixture engine across
two businesses. These checks do not establish live Groq generation or Meta delivery.

The initial restart fixture was rejected by the existing recent-customer-message
policy because it lacked a provider timestamp. Supplying a current fixture
provider timestamp corrected the test; no policy check was relaxed.

Release checks on 29 November 2026:

- `pnpm typecheck`, `pnpm lint` and `pnpm build` passed. The existing dynamic
  filesystem tracing warning at `src/lib/self-serve/files.ts:186` remains.
- `pnpm exec vitest run tests/unit/pilot-processes.test.ts`: four passed.
- `pnpm test:isolated:db --test-file tests/integration/private-pilot.test.ts`:
  six passed; final fixture `3ee939ce-377d-41e2-b272-b1b279ac9a03` cleaned up.
- The full `pnpm test:isolated:db` run passed 1,298 tests, failed two existing
  PDF-related cases at the default five-second deadline, and skipped eight
  opt-in SMTP tests. Its fixture `18a000e6-c074-44c4-904e-be7f78e3e8da` was cleaned
  up. This is not a clean full-suite pass.
- The PDF unit case initially also timed out in isolation. A diagnostic run with
  a 30-second test timeout passed, followed by a rerun at the original default
  timeout: `pnpm exec vitest run tests/unit/source-extract-tranche-c.test.ts
  --maxWorkers=1` passed all six tests. The default-timeout isolated database
  rerun of `tests/integration/tranche-c.test.ts` passed all eight tests (fixture
  `63181219-e4b2-4f47-a327-e9964cb0c606`, cleaned up). No PDF implementation or test
  was edited. Host contention is a possible explanation, not a verified cause;
  preserve the full-run failures as flaky evidence rather than masking them.

Private logs are under ignored `output/isolated-db/<fixture-id>/database.log`.

Initial verification could not access the Docker daemon. The subsequent local
Docker work repaired group access, built the image and ran the actual production
runtime at the resource cap with database TLS and a restricted role. See the
[container verification record](../testing/private-pilot-container.md) for the
new evidence, browser checks and remaining hosted acceptance gates.

Before hosted activation:

1. Repeat the locally established bounded image check on the hosted candidate,
   then exercise larger representative merchant sources. Use `--memory=512m --cpus=0.1`
   against an explicitly owned private staging database. Measure combined RSS,
   model execution, knowledge/OCR processing and shutdown behavior. Stop if it
   cannot fit; do not substitute a paid instance without authorization.
2. Validate marked database/TLS preflight rejection and actual web-plus-worker
   health on the hosted revision; verify no credentials are in image layers.
3. Close all dashboards and leave web/database idle beyond both sleep thresholds.
   Send a genuine authorized Instagram DM and verify receipt, generation,
   delivery and idempotent handling of Meta retries. Repeat across two businesses.
4. Interrupt after ingestion, after decision persistence and during delivery.
   Verify recovery, bounded retries and uncertain-send reconciliation. Exercise
   quota/provider failures without fallback spending.
5. Verify shared free quotas and provider billing controls, hosted backups and
   restore, then complete the existing merchant/Meta approvals before activation.

Genuine Instagram cold-start acceptance and private production deployment
remain pending.
