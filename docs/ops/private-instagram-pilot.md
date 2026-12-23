# Private pilot operations

Read [the agreed product scope](../product/private-instagram-pilot.md) first.
This runbook prepares separate staging and private production deployments. It
does not authorise altering the existing shared Render/Neon demo or activating
real merchant traffic without recorded acceptance.

## Local development and verification

Use Node 24.21.0 and pnpm 10.33.0. On a machine managed by mise, prefix commands
with `mise exec node@24.21.0 pnpm@10.33.0 --` rather than changing global versions.

`pnpm pilot:preview` creates and migrates its own marked disposable PostgreSQL,
creates a synthetic business and expiring owner invitation, and starts Next on
127.0.0.1:3091. Read the invitation from private ignored
`output/pilot-preview/session.json`. Accept it with the supplied fixture email
and a new password, prepare the workspace, then open Settings → Set up Pronto.
The preview deliberately has no real provider keys, Meta configuration or worker.
Use the T3 browser for local UI checks. Ctrl+C stops its server and removes only
the fixture it owns. Existing database URL variables are rejected.

Existing preserved local databases and the US$5 evaluation ledger are separate.
Do not run `seed`, reset commands or fixture setup against them.

Verification commands:

```sh
pnpm typecheck
pnpm lint
pnpm test --maxWorkers=2
pnpm test:isolated:db
pnpm pilot:backup-drill
pnpm build
```

`pilot:backup-drill` rejects existing database URLs. It creates a fixture,
applies migrations, backs up with `pg_dump`, restores into a second database,
and verifies a credential canary can be decrypted with the retained key.
It does not prove a hosted provider's backup/restore configuration.

## Environment separation

### Current hosting decision: strict S$0

On 29 November 2026 Gabe set a S$0 hosting budget and accepted delays while the
backend wakes. This supersedes any assumption that a paid or continuously
available worker can be provisioned for this pilot. No automatic paid upgrades,
paid fallback providers or chargeable overages are authorized. The two intended
founder operator emails are kept in an ignored private local setup file rather
than published in repository documentation; hosted accounts have not been created.

Render Free web hosting, a separate Neon Free project and the existing Groq Free
account are candidates, conditional on actual account quotas and spend settings.
Render documents 15-minute idle spin-down, roughly one-minute startup, 750 shared
Free instance hours per workspace/month, and no Free instance for a separate
background worker. Its bandwidth/build overages can be chargeable when a payment
method is present; selecting a Free web instance alone is not a complete S$0
spend control. Check the existing demo's shared usage before adding a private
service or temporary hosted staging. [Render Free limits](https://render.com/docs/free)
Neon documents a Free plan with scale-to-zero after five minutes and finite
compute, storage and transfer quotas. [Neon plans](https://neon.com/docs/introduction/plans)

The current private webhook persists inbound work, and `scripts/worker.ts` drains
inbound, outbound, knowledge and maintenance jobs. The request-driven processing
adapter is restricted to the protected public demo. Turning on that demo profile
for private merchants is not an acceptable workaround. The private sleeping-service
runtime now co-locates the web server and existing worker in `deploy/render-pilot.Dockerfile`; hosted wake/retry and resource
acceptance remain outstanding. The existing web-only demo image cannot run this
private processing loop.

Before selecting the runtime, verify that a genuine Instagram DM after both web
and database idle thresholds is durably ingested and answered with every Pronto
dashboard closed. Also exercise duplicates, process interruption after ingest,
deferred retries, knowledge jobs and quota exhaustion. Browser startup delay is
accepted; lost events, dashboard-dependent queues and unintended charges are not.
The exact behavior of Meta requests arriving during Render startup is unverified.
See [the sleeping-runtime runbook](private-pilot-free-runtime.md) for process
supervision, local evidence and outstanding hosted checks. The separate worker
architecture below remains available for continuously operated infrastructure. Do not provision a paid replacement
if the S$0 acceptance checks fail.

Start from `deploy/private-pilot.env.example` outside Git with permissions 600.
Staging and production must have different databases, authentication/encryption
secrets, origins and Meta apps/configurations. Preserve the existing public demo.
Production merchants connect the Pronto production Meta app, not a developer app
they create themselves.

Use the existing Dockerfile's `runner` and `worker` targets on continuously
operated infrastructure. No paid resources are provisioned by these changes.
The worker needs the same tenant configuration, encryption key and provider
credentials as the web app. The runtime includes the established document/OCR
tools. Database-backed inbound/outbound and self-serve jobs progress without an
open browser. The separate 15-second heartbeat continues during model work.

Apply migrations through **070**, using the migration/owner connection before
starting the new app. Do not use the `migration` Docker target: it is tied to
the protected demo. Run `pnpm migrate` explicitly against the verified private
database through its migration connection. Never seed a hosted database.

With the migration identity, set a unique database comment:
`pronto:private-pilot:staging:<environment-uuid>` or
`pronto:private-pilot:production:<environment-uuid>`. Set the matching
`PRONTO_PILOT_DATABASE_MARKER` and `PRONTO_ENVIRONMENT` in that deployment.
An existing public-demo marker is not a private-pilot marker; create separate
private databases rather than relabelling the demo.

Create a dedicated nonowner runtime role with only the application permissions
it needs. On Neon, create it through SQL on the staging project. Roles created
through the Neon Console or API inherit `neon_superuser` privileges.
[Neon role management](https://neon.com/docs/manage/roles)
The pilot preflight rejects superusers, BYPASSRLS and owners of public
tables. Give the runtime role CONNECT/USAGE plus SELECT/INSERT/UPDATE/DELETE on
application tables and USAGE/SELECT on sequences. Reapply grants for new tables
or set appropriate default privileges under the migration owner. Keep migration
credentials out of the web and worker. Require `sslmode=verify-full` and HTTPS.
Application tenant enforcement remains required; database RLS is not introduced.

Bootstrap the initial operator with `pnpm pilot:bootstrap --credentials-file
<private-json-path>` using the migration identity and the new database marker.
The private JSON contains `name`, `email` and a unique 16–128 character `password`.
Bootstrap rejects an existing business/user database and never overwrites an
account. Switch back to the nonowner runtime connection afterwards. Review
`docs/ops/operator-cli.md` for authenticated operations and private input/output
files. User/session/provider secrets stay outside Git and logs.

Set `PRONTO_PILOT_INFERENCE_APPROVED=1` only after agreeing the provider account,
data controls, overseas processing and spend budget. In this version private
pilots use Groq `openai/gpt-oss-20b` with checked self-serve text rules and no
embedding call. Demo/free-tier approval flags do not authorise customer inference.

Run `pnpm pilot:preflight` with the private environment already loaded. It does
not load `.env.local`, call Meta or invoke a model. It checks configuration,
database marker, runtime role and safe operational counts. `/api/readiness`
adds these prerequisites to the existing worker/health checks. A successful
preflight is not evidence of Meta approval or genuine delivery.

To establish the private staging origin before Meta credentials are available,
use the [HTTPS staging setup mode](private-pilot-free-runtime.md#https-staging-while-meta-is-pending).

## Create and invite a business

Use the existing authenticated `pnpm admin` CLI. Use private JSON files as
`--json-file`/`--form-file` and save responses with `--output-file`; avoid printing
invitation URLs into a shared terminal/log. API operations:

The private [admin console](pilot-admin-console.md) has an **Onboard business**
button that combines business creation, limits, workspace preparation and owner
invitation. Evidence and activation remain protected API/CLI operations. The
individual APIs below remain available for existing tooling.

1. `/api/operator/clients` creates a draft business and its existing agent,
   triage, voice and onboarding records. Use the documented form fields. Omit
   the initial user's password fields when using an owner invitation.
2. POST JSON to `/api/operator/private-pilot` with `clientId`, integer
   `dailyCallLimit` and `dailyTokenLimit`. Choose agreed limits; replies start
   paused. Provision before attaching an active customer channel.
3. POST JSON to `/api/operator/workspace-invitations` with `clientId`, owner
   `email` and `name`. The response contains a 48-hour invitation URL. Deliver
   it privately to that authorised owner. No email is automatically sent.
4. To revoke an unused invitation, use the same endpoint with `action: revoke`,
   `clientId` and invitation `id`. Issuing a replacement revokes older unused
   invitations for the same business/email. Existing accounts use the established
   staff-permission workflow; invitations never overwrite another account.

Owner acceptance creates a tenant-scoped staff account with the six explicit
owner capabilities. The raw invitation token is stored only as a SHA-256 hash
in PostgreSQL. The URL fragment is removed after the browser captures it; GET
does not accept an invitation or establish a session.

## Meta setup and owner connection

In the correct environment's Meta app, configure a minimal Instagram-compatible
Unified Login configuration. Request `instagram_basic` and
`instagram_manage_messages`, plus only genuinely required additional permissions.
Do not mix Instagram User tokens and the `instagram_business_*` permission family
with Unified Login's business integration system-user tokens.

Configure these exact public HTTPS destinations:

- OAuth redirect: `/api/client/instagram-unified/callback`
- App-level Instagram webhook: `/api/webhooks/instagram`
- Deauthorisation callback: `/api/webhooks/meta/deauthorize`
- Data deletion request callback: `/api/webhooks/meta/data-deletion` (migration **074**)

Set the app's Privacy Policy URL to `/privacy`. Under User Data Deletion,
select **Data Deletion Request URL** and use `/api/webhooks/meta/data-deletion`.
If you cannot use the callback, select **Data Deletion Instructions URL** and use
`/data-deletion`. Use the full public HTTPS URLs and confirm they load in a
signed-out session. These pages require a private pilot deployment and two
configured values: `PRONTO_PRIVACY_OPERATOR_NAME` (the approved operating
identity) and `PRONTO_PRIVACY_CONTACT_EMAIL` (a monitored, public privacy
contact). Confirm the copy and process below before setting these values.

Both callbacks verify Meta's `signed_request` (HMAC-SHA256 with
`META_APP_SECRET`). Matching private-pilot Instagram connections are revoked and
their stored tokens erased. The deletion callback also records a
`meta_data_deletion_requests` row: a hashed Meta user id and the matched
businesses and channels. It returns Meta's documented JSON,
`{"url":"<APP_BASE_URL>/data-deletion?code=<code>","confirmation_code":"<code>"}`.
The page shows that request's status. Operators complete any remaining deletion
and set `status` to `completed`.

Meta sends the app-scoped id of the person who removed the app or asked for
deletion. The connect flow stores the ids it can observe for the token,
`settings.metaUserIds` (debug_token `user_id` and `/me` `id`), alongside the older
`settings.metaSystemUserId`. Matching accepts any of these or the connected
Instagram account id. For business-integration system-user tokens, these may be
the system user rather than the person, so a **live staging test is still
required**. Remove the app from a tester's Business Integrations settings and
request deletion. Confirm that each callback revoked the staging channel. If it
did not, record the `user_id` Meta sent.
[Meta data deletion settings](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback)

The authorised owner prepares the self-serve workspace and opens Set up Pronto.
They connect one professional Instagram account, select its business portfolio
and grant message access. Multiple selected accounts are rejected with a retry
instruction; this pilot supports one connected Instagram account per business.

The callback validates session/state/one-time attempt, token/app, permissions,
expiry and assigned account, then confirms the `messages` subscription while
preserving existing fields. A failed/uncertain subscription leaves a visible draft;
the owner can explicitly inspect/check it. Reconnection preserves account identity
and always returns to a paused draft. Switching the receiving account requires
operator review. Tokens and app secrets stay in encrypted channel credentials.

The shared callback verifies the raw signature and routes each account entry
through the existing tenant/channel checks and durable ingestion. Unknown and
inactive accounts are ignored. Repeated events reuse existing identities.
The existing channel-specific public-demo callback remains unchanged.

### Prepare App Review evidence

Use a synthetic staging workspace and authorised Instagram tester accounts.
Give the reviewer reproducible sign-in and setup instructions and show each
requested permission in use. Show Connect Instagram, Meta authorisation and
the connected professional account for `instagram_basic`. For
`instagram_manage_messages`, show a tester-initiated DM entering Pronto and the
reply arriving in the native Instagram thread. Use a staging-only reviewer
account if requested and share credentials through Meta's review form.
Keep customer data and app credentials out of the recordings.
[Meta App Review](https://developers.facebook.com/documentation/instagram-platform/app-review),
[Unified Login permissions](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions)

Run the separate hosted cold-start check after the applicable access and
merchant approvals, with the dashboards closed and approved channels only.

## Automatic activation

This is the normal path for a new business. An operator sends the invitation;
nothing else needs an operator unless a check fails.

1. The operator creates the business in the admin. That also prepares its
   workspace and allowance and returns the invitation link.
2. The owner accepts, then presses Connect Instagram and approves on Meta's
   screens. Connecting is the owner's approval of the account.
3. Pronto checks the account with Meta (owned by the person connecting, exactly
   one professional account, messaging permission, message delivery confirmed),
   that the workspace is ready and that its rules don't all conflict. If so, it
   switches the channel on.
4. Replies stay off. The owner adds at least one business rule of their own and
   presses Start customer replies.

If a check couldn't pass when connecting, Check message subscription and Start
customer replies both check with Meta again and switch the channel on. The
worker also retries by itself (`retryBlockedActivations`): within a minute or
so of conflicting rules being resolved, and hourly, 24 times at most, when Meta
hadn't confirmed message delivery. Any other block needs a person.

Automatic activation never claims that a test message was delivered, because
none has been sent. It is audited as `channel.activated_automatically` with the
checks that passed. Failures appear as warnings in the admin service log
(`instagram.connection_failed`, `instagram.activation_blocked`). No alert is sent.

On staging, a channel only switches on automatically if an operator has already
activated it once with a named tester; it then keeps answering only that tester.

After Meta's screens, the owner returns to `/client/setup` with `connection`
(`connected`, `subscription-check` or `failed`) and, if something went wrong,
`reason`. The `check_subscription` action returns `activated`, `reason` and
`message`. The text for each reason is in
`src/lib/channels/instagram-connection-result.ts`.

## Review and activate by hand

Operators can still use this path, for example for the first staging test.

Prepare factual sources with the merchant, let extraction/conflict checks finish,
and have the owner review rules, voice and handovers. Use the existing onboarding
stage API to save/submit profile, communications, knowledge and testing details
with actual evidence; the owner reviews each pending revision on Set up Pronto.
Stages retain their original ordering and permission requirements.

The owner approves the exact channel revision with an explicit note. Record the
existing ownership, permissions, local-test, provider-acceptance and observed-
delivery evidence through `/api/operator/channels/activation`. Reuse authorised
test/probe tooling or staging evidence; do not fabricate evidence to unlock a
production channel. Activate with the existing operator action only after its
health, onboarding and exact-revision approval checks pass. Complete the final
onboarding activation stage using the named monitor/rollback contacts.

Once operator activation is complete, the owner selects Start customer replies.
The production record must include each merchant's genuine customer-initiated
DM → grounded model reply → observed Instagram delivery, human handover/native
reply, reconnect and disconnect. Check Meta Conversation Routing and other DM
automations on that account. Non-role customer use also requires the applicable
Live mode, Advanced Access/App Review and verified owning business. Standard
Access/tester success is not acceptance for independent merchants.

## Operations, limits and incidents

Per-business daily UTC model allowances reserve one call and estimated input
plus maximum output tokens before each attempt. Internal source/voice/triage and
analytics work count too. Failed calls retain reservations. These are conservative
application allowances, not provider invoices or a guaranteed monetary cap.
Provider-reported usage remains recorded separately. Increase limits explicitly;
do not reset usage to hide consumption. Configure provider billing alerts too.

The owner can Pause customer replies. Pause/resume invalidates queued work;
answers persisted before the version change remain suppressed, including after
worker recovery. Paused inbound messages are retained but not replayed. Disconnect
also erases saved channel/draft credentials and invalidates pending OAuth attempts.
It does not erase transcripts or a provider's historical copies. Owners can revoke
the integration in Meta. Signed deauthorisation, reported token expiry and outbound
authentication failures disable the connection and require reconnection.

Monitor `/api/readiness`, worker heartbeat, queue age/dead/uncertain rows, failed
self-serve sources, provider errors and expired/revoked subscriptions. The worker
emails the alerts below; uptime of the worker itself still needs an external
monitor, because a stopped worker cannot send email. Existing operator inspection
reports are available through the CLI. Public probes do not expose merchant transcripts.

### Alerting

**Before any alert is delivered, a founder must create a Resend account (free
tier) and verify a sending domain in Resend.** Then set `PRONTO_ALERT_RESEND_API_KEY`,
`PRONTO_ALERT_FROM_ADDRESS` (an address on the verified domain) and
`PRONTO_OPERATOR_ALERT_EMAILS` in the web and worker environments; see
`deploy/private-pilot.env.example`. Until then every alert is recorded as
`skipped` with the reason, and nothing is sent. Pronto sends from its own Resend
account; business channels are not used, so Instagram-only workspaces are covered.
Apply migration **070** and grant the runtime role access to
`platform_alert_deliveries` and `platform_alert_throttles`.

- **Owner handover email.** Handovers stay silent to the customer. When one is
  created, each owner with reply permission whose account email was confirmed by
  accepting the workspace invitation gets an email: customer handle, channel, the
  native Instagram inbox link and the Pronto conversation link, never the message
  text. On by default for private-pilot workspaces; owners can turn it off under
  Handovers. WhatsApp/email channel alert setup remains hidden.
- **Stuck handover.** If a handover is still open with no owner reply after
  `PRONTO_HANDOVER_OWNER_REMINDER_MINUTES` (60), owners get one reminder (if
  their email is on). After `PRONTO_HANDOVER_OPERATOR_ALERT_MINUTES` (180) the
  operator addresses get one alert naming the business and linking `/admin`. The AI
  stays paused until a verified owner reply, except after an AI outage (see
  "After an AI outage" below). Handovers
  older than seven days are not alerted retroactively.
- **Operator health.** For private-pilot workspaces, at most one email per
  condition per `PRONTO_OPERATOR_ALERT_THROTTLE_MINUTES` (60): dead inbound jobs,
  dead/uncertain outbound messages, a pending inbound job older than
  `PRONTO_QUEUE_AGE_ALERT_MINUTES` (15), expired/revoked/subscription-check
  connections, and reached daily allowances. Emails list counts and business
  names with a link to `/admin`, never message bodies or customer identifiers.

Each alert step is recorded once in `platform_alert_deliveries` (`sending`,
`sent`, `failed`, `uncertain` or `skipped`). Rejected sends retry with backoff up
to five times; `uncertain` rows (network error, provider 5xx or an expired send
lease) are not retried automatically. Check Resend's log before acting on them.

Keep the 24-hour customer-initiated send restriction currently implemented. Do
not expand it to special ad windows without separate behaviour/policy acceptance.
Ambiguous sends remain `uncertain`; reconcile Meta receipts before retrying.
Do not use `outbox:retry` to replay uncertain acceptance.

For rollback: pause pilot replies, stop/reconcile work, retain database and
encryption-key backups, deploy the last tested compatible image, then verify
readiness and a scoped acceptance case before resuming. Migrations 065–067 are
additive; avoid destructive down-migrations. Older images lack pilot checks, so
do not run them with active private channels or pending private outbox work.

Before launch, agree transcript/log/backup retention, privacy contact and request
handling, export/deletion procedure, breach response and the pilot end date.
The existing operator offboarding export includes private-pilot configuration,
self-serve source references/extracted text, rules, conflicts and active voice/
handover settings. It excludes invitation/OAuth secrets and temporary style-upload
samples; it is not a full physical database backup or a promise to erase backups. No automatic retention deadline
is invented here: `PRONTO_RETENTION_DAYS` defaults to 180 days (see below), and the public demo's history/feedback
must remain untouched.

### Privacy and deletion requests

Before publishing the pages, confirm the operating identity, monitored privacy
contact, actual providers and cross-border processing, merchant notices,
retention terms and the person responsible for each request. Review the
[draft DPA](../legal/dpa-draft.md) alongside the public policy. Agree the
handling and retention arrangements with each merchant. Make the designated
privacy contact's business contact details publicly available.
[PDPC guidance on accountability](https://www.pdpc.gov.sg/-/media/Files/PDPC/PDF-Files/Advisory-Guidelines/AG-on-Key-Concepts/Advisory-Guidelines-on-Key-Concepts-in-the-PDPA-17-May-2022.pdf#page=152)

1. Acknowledge the request through the privacy inbox. Confirm the requester's
   control of the relevant account or authority to act, using the minimum
   information needed.
2. Identify the exact merchant and customer or workspace. Confirm with the
   merchant which records are in scope. For workspace offboarding, pause replies
   and disconnect the Instagram integration.
3. Review scoped conversation, profile, stored work and supporting records, plus
   any copies held by providers or in backups. Apply the agreed procedure and
   retention exceptions. The instructions page handles intake by email.
   Disconnect and offboarding export alone do not erase conversation data.
4. Erase the customer with the operator action below: dry run first, then the
   confirmed erase. Record the returned `identifierHash` and counts in the
   private request log; do not copy handles or message text into it.
5. Record the outcome privately and confirm it to the requester, including
   outstanding limits or retained records. Before serving real customers,
   rehearse this workflow on synthetic records in the staging database.

#### Erase one customer

`erase_customer` on `/api/operator/console` (private pilot only, operator
session, refused on the protected public demo) deletes one customer's data in
one business in a single transaction. Identify the business by `clientId`, the
channel by `channelId` **or** `channelKind` (`instagram`, `whatsapp`,
`messenger`, `telegram`, `email`, `console`; a kind covers every channel of that
kind in the business), and the customer by exactly one of:

- `externalThreadId` – the provider thread/sender ID stored on the conversation
  (Instagram-scoped user ID for Instagram; the conversation view shows it), or
- `customerHandle` – the stored handle or cached Instagram username,
  case-insensitive, with or without `@` (what the requester usually provides).

```sh
umask 077; mkdir -p /tmp/my-pronto-admin
# preview.json: {"action":"erase_customer","clientId":"BUSINESS_UUID",
#   "channelKind":"instagram","customerHandle":"@their.handle","dryRun":true}
pnpm admin request /api/operator/console --json-file /tmp/my-pronto-admin/preview.json
# erase.json: same fields without dryRun, plus "confirm":"ERASE @their.handle"
#   and "mfaCode":"123456" (a fresh code from your authenticator app)
pnpm admin request /api/operator/console --json-file /tmp/my-pronto-admin/erase.json \
  --output-file /tmp/my-pronto-admin/erase-result.json
```

`confirm` must be exactly `ERASE ` followed by the identifier as submitted. A dry
run returns the exact counts from a rolled-back transaction and records only
`customer.erase_previewed`. Delete the JSON files afterwards. Validation errors
return HTTP 422 with a safe message; repeating an erase is harmless (zero counts).

What is removed for the matched conversations (all of them, including
soft-deleted ones): `conversations` (with the cached `instagram_profile`, name
and handle), `messages`, `inbound_jobs`, `outbound_messages` (including
conversation-less rows on the same thread), `escalations`,
`staff_notification_jobs`, `selfserve_alert_deliveries`, `agent_traces`,
`csat_responses`, `knowledge_review_items`, `business_support_notes`,
`customer_demo_sessions`, `selfserve_owner_replies` for the thread,
`metric_events` and `error_events` that reference the conversation, its
messages, escalations, jobs or deliveries, `client_insight_snapshots` whose
payload cites the conversation (regenerated on next Insights visit) and, for
email, matching `email_suppressions`. `agent_usage_events` survive for usage and
billing but are detached (conversation/message IDs cleared; `customerMessageId`,
`providerResponseId` and `requestId` removed from metadata). Existing
`audit_logs` about the erased records keep action, actor and time; their
metadata (for example support reasons) is replaced with
`{"redacted":"customer_erased"}`.

The only new record is an audit entry `customer.erased` (target type
`customer_erasure`): operator, time, business, channel IDs/kind, identifier kind,
row counts and `identifierHash`, an HMAC-SHA256 of the business, identifier kind
and normalised identifier keyed with `AUTH_SECRET`. It lets you show later that a
given identifier was erased without storing it; rotating `AUTH_SECRET` breaks
that comparison. Not covered: provider copies (Meta, model providers), the
business's own exports, application/hosting logs and database backups. Backups
expire on their own schedule; after any restore, repeat outstanding erasures. A
late provider redelivery of an erased message can create a new conversation.

#### Retention

Pronto deletes chats 180 days after their last message by default.
`PRONTO_RETENTION_DAYS` changes that default; `0` switches deletion off everywhere.
Each business can choose 30 to 730 days: owners with the escalation policy
permission through `GET`/`PATCH /api/self-serve/chat-retention` (`{"days": 90}`), and operators through
`/api/operator/chat-retention` or the `chat_retention` and `set_chat_retention` ops
tools. Operators can lock the period so the business can't change it. A change
starts deleting 24 hours later. The privacy policy and merchant terms must say
the same; the
`/data-deletion` page states it automatically when set. Optional
`PRONTO_PRIVACY_DELETION_TIMEFRAME` (free text such as `30 days`) is shown on
that page as the committed request timeframe; leave it unset until agreed.

When enabled, `runRetentionSweep` runs at most once per hour across all worker
processes (claimed through the `privacy-retention-sweep` row in
`worker_heartbeats`). It erases conversations whose `last_message_at` and
`created_at` are older than the period using the same erase logic, in batches of
50 (up to 20 batches per run, each its own transaction), skipping conversations
with pending/processing inbound jobs or pending/sending deliveries until a later
run. Each batch writes one `customer.retention_erased` audit entry per business
with the period, cutoff and counts (no identifiers). Owner-reply markers and
conversation-less deliveries are only removed when older than the cutoff. It is
disabled on the protected public demo profile. The sweep logs
`privacy.retention_swept` / `privacy.retention_failed` and never stops the
worker loop. Test a new period on a staging copy first: erased data cannot be
recovered except from backups.

#### Unsent messages

When a customer unsends an Instagram message, Pronto deletes its copy of the
content and shows "[Message unsent by the customer]" instead. A reply that
hasn't gone out is cancelled; if it also covered messages the customer kept,
those are answered again. Replies already sent and open handovers stay. This
relies on Meta sending `is_deleted: true` for the message, which developers
report doesn't always happen when a message is unsent from a computer.

#### Edited messages

When a customer edits an Instagram message, Pronto updates its copy and rewrites
a reply that hasn't gone out; the new text is checked against the owner's
handover rules like any message. A reply already sent stays, and the edit isn't
answered or flagged. Meta sends edits in their own webhook field,
`message_edit`, so add that field in the Meta app's Instagram webhook settings.
New connections subscribe to it; an account connected before this change must be
reconnected. Meta doesn't say whether an edit keeps the message's ID: watch for
`inbox.edit_unknown_message` in the worker log when testing.

#### After an AI outage

A message Pronto couldn't process because the AI provider was down or out of
requests goes to the owner. Once the provider works again, the worker
(`src/lib/channels/outage-recovery.ts`) retries it, with anything else the
customer sent meanwhile. Each one runs from the start, so the owner's handover
rules are checked before any answer. Pronto leaves the chat with the owner when:

- any other handover is open in the chat, or someone has claimed this one;
- the owner has replied, or replies were paused, since the message;
- the message is older than `PRONTO_OUTAGE_RESUME_MINUTES` (default 120, at most
  720, `0` turns this off); or
- three retries have failed.

#### Operator reads

Operator transcript and knowledge reads require a stated reason: console support
reads (`support.transcript_viewed`) and the CLI/API inspect views
`conversations`, `conversation`, `knowledge` and `source`
(`operator.inspect_read`, with `--reason`). The audit entry stores the view,
reason and target only. Keep personal data out of reasons; they are redacted if
the customer is later erased.

## Remaining external acceptance

Registration/contracting identity, executed merchant agreements, published legal
pages, Meta configuration/approval, infrastructure budget/provisioning, monitor
destinations, hosted backup restoration and each genuine native-channel acceptance
are operator/owner rollout work. Local fixture checks do not establish these.
