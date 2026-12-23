# Private pilot administration

Gabe and Keith can use `/admin` to operate multiple private pilot businesses.
Sign in with an individual operator account to go directly to `/admin`. The
private operator entry no longer shows an account chooser or business-inbox
option. Existing `/account` and access-error URLs redirect private operators to
the dashboard. Ordinary business accounts cannot open it.
The old `/operator` frontend remains retired; the authenticated CLI remains
available for advanced operations.

The console requires `PRONTO_PRIVATE_PILOT_ENABLED=1` and is unavailable when
public-demo guest access is enabled. Keep the existing shared demo separate.
This feature does not provision hosting, enable inference, submit Meta review,
configure external alerts or activate real merchant traffic.

## Prepare the private deployment

Follow [the private pilot runbook](private-instagram-pilot.md) for a separate
database, runtime identity, TLS, worker, provider approval and migrations through
068 plus 072. Migration 068 is required for the private support-note feature. Bootstrap the first operator
through the existing `pnpm pilot:bootstrap --credentials-file <private-json-path>`
procedure on a newly marked empty private database. Never use documented local
fixture accounts on a hosted deployment.

Founder/operator creation is API-only through the protected console endpoint
(`action: create_operator`). Business setup is available through **Onboard
business** on the dashboard Businesses card; the existing business API/CLI remains supported.
Founder creation has no screen. Operator creation is audited and passwords are hashed; keep individual founder accounts.
`create_operator` also needs the creating founder's current authenticator code
(`mfaCode`); see [Operator sign-in security](#operator-sign-in-security-migration-072).

## Operator sign-in security (migration 072)

Migration **072** adds operator authenticator (TOTP) secrets, hashed one-time
recovery codes and per-account login delays. Apply it through the guarded
migration process, then grant the nonowner runtime role SELECT/INSERT/UPDATE/DELETE
on `user_mfa_totp`, `user_mfa_recovery_codes` and `auth_login_delays`. Apply it
**before** deploying this version: every session check reads `user_mfa_totp`, so
without the migration all sign-ins fail closed with an error.

**Authenticator sign-in is required for operators** when
`PRONTO_OPERATOR_MFA_REQUIRED=1`, and by default whenever `PRONTO_ENVIRONMENT` is
`staging` or `production`. An operator without an authenticator can then sign in
only to a 15-minute setup page (`/account/mfa`); `/admin`, the APIs and the CLI stay
closed until setup finishes. Once an operator has enrolled, a code is always
checked, even where MFA is optional. Business owners and staff are unaffected.
The setup key is generated on the server and stored encrypted with
`PRONTO_SECRETS_KEY`, so that key must be set and must not change afterwards.

### Founder steps after the deploy (each founder, once)

1. Install an authenticator app on your phone or password manager (1Password,
   Google Authenticator, Authy, Microsoft Authenticator…).
2. Sign in at `<APP_BASE_URL>/login` with your own operator email and password.
   You land on **Authenticator sign-in** instead of `/admin`.
3. Select **Set up authenticator**. On a phone, tap **open in authenticator app**;
   otherwise add an account manually in the app and type the **setup key** shown
   (time-based, 6 digits, 30 seconds). No QR code is shown; no external QR service
   is used.
4. Enter the 6-digit code the app shows and select **Confirm and show recovery codes**.
5. Save the ten recovery codes in your password manager (not chat or email),
   then select **I saved them — continue**. You are now in `/admin`.
6. Sign out and back in once to check the code step. Each code works once; if it
   is rejected, wait for the next one.

The second founder repeats the steps with their own account. Do not share an
authenticator between founders. Set up both founders right after the deploy: until an
operator enrols, anyone holding that operator's password could enrol their own
authenticator. Check the audit log for one `auth.mfa_enrolled` event per founder.

**Admin → Security** (shield icon, `/admin/security`) shows how many recovery
codes remain and offers **Replace authenticator** (needs a current code or a
recovery code; the old app keeps working until the new one is confirmed),
**Generate new recovery codes**, **Change password**, **Sign out of all devices**
and **Sign another user out**.

### Sign-in, sessions and sensitive actions

- Enrolled operators enter a code after their password on `/login/mfa`; the step
  expires after 5 minutes. A recovery code works in the same field and is then
  spent; you are taken to Security to replace the authenticator.
- Operator sessions last `PRONTO_OPERATOR_SESSION_HOURS` (default **12**, 1–168);
  business sessions keep 7 days.
- **Log out** ends that session on the server: a copied cookie stops working. It
  increments the account's session version, so it also ends your other browser
  and CLI sessions. **Sign out of all devices** does the same explicitly.
  Changing a password keeps only the current device signed in.
- `create_operator` and `revoke_sessions` on `POST /api/operator/console` need a
  fresh 6-digit `mfaCode` in the JSON body (recovery codes are not accepted). A
  missing or reused code returns HTTP 403 with `mfa: "required"`/`"invalid"`.
  Other features can call `requireRecentOperatorMfa(user, code)` from
  `src/lib/mfa.ts` for the same check.
- **Sign another user out** (`action: revoke_sessions`, with `email`, a 3–300
  character `reason` and `mfaCode`) ends every session of a business user or
  operator, for example after a lost phone. It is audited against the user's business.

### Login throttling

Attempts are limited per account (keyed hash of the normalised email): five
free attempts, then a doubling delay (2 s, 4 s … capped at 5 minutes) with
`Retry-After`; a correct password clears it, and it never locks the account
permanently. Each client address may make 50 failed attempts per 15 minutes.
A global valve only adds 1.5 s per attempt above 300 attempts a minute; it never
blocks. The address is the first `X-Forwarded-For` entry (Render); set
`PRONTO_TRUSTED_PROXY_HOPS` to the number of trusted proxies to use the
proxy-appended entry instead. Unknown accounts take the same password-hash time
as real ones, and failed-login audit rows store a keyed hash of the attempted
email (`emailHash`), not the address.

### Lost authenticator and lock-out recovery

- Lost phone, recovery codes available: sign in with a recovery code, then
  **Replace authenticator** on Security.
- Lost phone and codes, other founder available: the other founder uses
  **Sign another user out** on the affected account, then runs the reset below.
- Both founders locked out, or the reset is needed: from a trusted shell with the
  migration database identity (same procedure as bootstrap), run
  `DATABASE_URL=<private migration URL> PRONTO_PILOT_DATABASE_MARKER=<marker> pnpm auth:mfa-reset --email <founder email> --reason "<why>"`.
  It removes that operator's authenticator and recovery codes, signs them out
  everywhere and writes an `auth.mfa_reset` audit row. The founder then signs in
  and sets up a new authenticator.
- Last resort if no database shell is available: set
  `PRONTO_OPERATOR_MFA_REQUIRED=0` and redeploy. This only lets operators **without**
  an authenticator into `/admin`; enrolled operators still need a code. Restore
  the setting immediately afterwards.
- If `PRONTO_SECRETS_KEY` is lost or changed, stored authenticators cannot be
  read: run the reset for each founder after restoring a key.

## Screens and workflow

- `/admin`: business search, **Onboard business**, a command palette, three linked
  work/error cards and a services table.
  Needs attention appears only for stopped work, errors, stalled processing,
  a missing worker heartbeat, a recorded AI failure or an Instagram connection
  issue. Services show application/database access, worker heartbeat and saved
  AI/Instagram observations, without provider probes. Refresh is every 20 seconds
  while visible and not editing. In staging setup mode the worker shows
  **Disabled for staging**. Open **Logs** in Services for the latest saved
  errors, deliveries and selected setup changes, refreshed every 20 seconds while
  the log is visible. **Copy logs** copies the displayed entries as JSON lines.
  Raw message text and provider details stay out of the log. The same queries
  run locally and when hosted.
  **Environments** checks preprod and production on open and on **Refresh**.
  It shows application response, database reachability, processing readiness,
  the running commit, and the latest Render deploy when configured.
- `/admin/businesses/<UUID>`: four icon metrics, scoped work, automatically
  checked connections, usage, chat/owner-note support and searchable audit rows.
- `/admin/businesses/<UUID>/settings`: reply pause/allowances, owner invitations
  and staff access. Overview links to Settings in the top right. Onboarding and
  evidence forms are removed from this UI; the backend approval and activation
  gates remain mandatory through their existing APIs/CLI.
- `/admin/attention` redirects to the dashboard. Team and legacy business-creation
  pages are removed; the onboarding dialog replaces the latter. Protected APIs
  remain available.

The offline container businesses are synthetic local fixtures representing future
merchant workspaces. They are not enrolled real businesses. Saved AI/Instagram
observations are not proof of current upstream availability; local offline
acceptance uses provider stubs and remains separate from genuine acceptance.

Business creation and pilot configuration are explicit separate steps. A draft
can exist before configuration; revisit it if setup is interrupted. New pilot
configuration starts paused. Limits can be configured only with inactive
channels, as required by the existing service. Daily reservations include failed
calls and are not equivalent to provider-reported tokens or delivered replies.
Monthly usage reads saved records without running a model. Reasoning tokens are
included in reported output tokens; no monetary billing rate is assumed.

Owner invitations are private links generated once, expire after 48 hours, and
can be revoked before acceptance. The console does not send invitation emails or
recover old raw invitation tokens. Create another invitation when needed. Do not
paste private links into shared chats, recordings or issue trackers.

When a business user forgets their password, an operator signed in to the admin
can create a one-time reset link: `POST /api/operator/password-resets` with
`{"clientId", "email"}`. First make sure who is asking, then share the link
privately. It works once, expires after 24 hours and replaces earlier links.
Agent keys can't create one. The person sets a new password through
`POST /api/auth/password-reset` with `{"token", "email", "password"}`, is signed
out everywhere and signs in as usual, two-step verification included. The
`/reset-password` page and the admin button are not built yet, so the link
doesn't open a page until they are.

Use the existing operator APIs/CLI to prepare onboarding details, evidence and
blockers, then submit each stage for business approval. Saving changes resets that stage's approval. The console
cannot approve as the business. Channel activation uses the existing exact
revision, owner approval, health, evidence, onboarding, inference and knowledge
gates. Evidence entry is a human attestation; record actual observed results.
After operator activation, the business owner explicitly starts customer replies
in their own workspace.

**Pause customer replies** uses the existing business pause service and suppresses
pending/failed queued work. The console offers no resume shortcut. Pausing cannot
recall a send already accepted by an external provider.

## Environment monitoring

Each private deployment serves `/admin` for operators and `/client` for
business staff. Preprod (`PRONTO_ENVIRONMENT=staging`) and production use
their own application services, databases and sign-ins.

The dialog takes the current environment's HTTPS origin from `APP_BASE_URL`.
Set `PRONTO_ADMIN_STAGING_ORIGIN` or `PRONTO_ADMIN_PRODUCTION_ORIGIN` on the
other deployment to check it too. A local admin can set both to check the hosted
environments. Each configured origin supplies **Admin** and **Client app**
links, including during a cold start. Each target must run the version that identifies its private
environment in `/api/status`. The checks use `/api/status` and `/api/readiness`.
Staging setup mode shows **Setup mode** while the worker and providers are off.
A check can wake a sleeping service. Retry if it takes longer than the probe
timeout. Checks run on demand and make no calls to Meta or the AI provider.

To see the latest build or deploy attempt, set `PRONTO_RENDER_DEPLOYS_READ_KEY`
in the Render service's **Environment** tab. Create the key in Render Account
Settings for the workspace with only **Deploys → Read** permission. Save and
deploy the service to load the new setting. Render supplies
`RENDER_SERVICE_ID` for the current service. Set
`PRONTO_ADMIN_STAGING_RENDER_SERVICE_ID` or
`PRONTO_ADMIN_PRODUCTION_RENDER_SERVICE_ID` for the other service. The newest
attempt can fail while a previous commit keeps serving requests, so the dialog
shows the two separately. Runtime checks still work without a Render key.
[Render API key permissions](https://render.com/docs/api-keys#deploys)

## Support and recovery boundaries

Operational screens select metadata explicitly: channel credentials, raw provider
errors, customer names/profiles and message bodies are excluded. Conversations
are listed by ID, status and activity time. Opening a support transcript requires
a 10–500 character reason; its business/conversation scope is checked and the
operator identity and reason are audited in the same transaction as the read.
Only the latest 100 messages are returned, with a truncation notice. Close the
support view to clear its displayed content. Every reopen requires a fresh
reason. These audit guarantees apply to the new console support endpoint; the
retained CLI inspection API has its existing behavior.

An exhausted inbound job can be requeued with its business scope. A failed source
can be retried through the existing versioned source queue, with an audit event;
files whose temporary originals are gone must be uploaded again by the business.
Only outbound rows currently marked `failed` can enter the ordinary delivery
retry action. Dispatch enforces its configured attempt cap and current status,
ownership, configuration, pause and messaging-window checks. A retry can be
skipped or fail again; inspect its result before further action.

Uncertain/dead sends and staff notification failures require reconciliation in
the native app and the [authenticated CLI procedure](operator-cli.md). They have
no ordinary resend button. Permission changes, offboarding, raw log inspection,
error acknowledgement and uncertain-send reconciliation remain CLI/runbook tasks.
The console is a live operational view, not an external alert delivery service.

Lists are intentionally bounded: 50 businesses per search page, 50 channels,
invitations, staff, conversations and audit events per business, 100 attention
items and 100 operator accounts. The pilot scope is two or three businesses;
longer history can be inspected with existing scoped CLI tools.

## Disposable preview

```sh
PRONTO_PILOT_PREVIEW_ADMIN=1 pnpm pilot:preview
```

This optional mode creates only a newly owned disposable PostgreSQL fixture,
adds two synthetic businesses and an uncertain-delivery example, and enables a
local fixture operator password. Its login details and owner invitation are in
ignored, mode-600 `output/pilot-preview/session.json`. No live keys or worker are
enabled. The default preview without this flag retains its invitation-only flow.
Stop with Ctrl+C to stop the server and remove the owned fixture. Never supply an
existing database URL to the preview.

See the verification record for tested
boundaries and remaining acceptance work.

## Lean dashboard verification (29 November)

The local Docker image builds, type checking and lint pass. The focused UI/API
checks pass, as do seven operator-console checks against a newly owned disposable
PostgreSQL database. T3 browser checks cover the healthy dashboard (attention
hidden), removed creation/team screens, valid section links, business usage and
account-health controls. No hosted rollout or genuine Meta/provider test is
included. The broad suite still encounters the existing PDF-extraction five-second
timeout; do not describe the full release checks as green. During bounded local
startup, an early dashboard request hit a database connection timeout; it loaded
after readiness completed and retry. Keep that limitation separate from UI
acceptance and hosted cold-start acceptance.

## Business diagnostics and private notes

Migration **068** adds `business_support_notes`, bound to its business and
conversation by a composite foreign key. Apply it through the existing guarded
migration process and grant the nonowner runtime role access to the new table.
It was applied only to the marked local fixture during development.

Private business staff with `conversation.respond` can leave a note from their
conversation detail page. The API uses the signed-in business identity, CSRF
checks, permission checks and a 2,000-character limit. Notes are separate from
messages, never enter the delivery queue, and cascade with conversation deletion.
Note creation audits the identifier without duplicating its text in the audit.
Pronto sees up to 50 notes beside the latest 100 chat messages only after an
operator submits an audited support reason. Closing or cancelling the native
modal clears displayed content and invalidates late responses.

Connection polling runs once a minute while the page is visible, pauses while a
support modal is open, and stops on navigation. PostgreSQL advisory locking and
a 60-second freshness check share the bound across tabs/processes. It uses the
existing account health adapter; timeouts record a degraded result. No model
calls are made. A successful account check does not prove webhook subscription,
messaging permission or delivery; connection state and last incoming/delivered
activity are displayed separately. This is dashboard polling, not an external
uptime monitor or a continuously running hosted probe.

The audit layout uses action/actor/time rows with search and an action filter,
informed by [GitHub's audit-log model](https://docs.github.com/en/organizations/keeping-your-organization-secure/managing-security-settings-for-your-organization/reviewing-the-audit-log-for-your-organization).
Filters cover the latest 50 saved events. Connection status uses the familiar
service/state/last-observed pattern seen on [Cloudflare Status](https://www.cloudflarestatus.com/services), without inventing uptime history.

The business-detail revision passed 24 focused UI/API/boundary checks, nine
operator-console database checks (including two-tab poll contention and owner-note
isolation), type checking, lint and the production container build. T3 checks
cover overview icons/Instagram asset, Settings navigation, automatic health
observations, support modal reads and clearing on close. The full suite recorded
1,110 passing tests, 211 opt-in skips and the same PDF timeout failure; release
checks remain red and no push or hosted update was performed.

## Dashboard onboarding and command palette (30 November)

Use **Onboard business** at the top right of the dashboard Businesses card,
or select it from the command palette on any admin page. Enter the business name and the
owner's name/email; daily limits have editable defaults. One request creates the
canonical draft business, private pilot configuration, prepared self-serve
workspace and owner invitation in one transaction. Replies remain paused. No
model call, channel activation, email delivery or Meta authorisation occurs.
**Open email draft** puts the recipient, personal note, private invitation and
Keith and Gabriel’s AdPronto sign-off into the operator’s email app. Use
**Customize email** to edit the subject and note first, or copy the link alone.
Acceptance lands on `/client/setup` with a short welcome guide. Newly created
workspaces need no separate Prepare click.
The owner still supplies facts, reviews behaviour, consents in Meta and explicitly
starts replies after real acceptance/activation. These steps are not preapproved.

`POST /api/operator/onboarding-business` requires an authenticated private-pilot
operator, same-origin POST and validated fields. A UUID request id doubles as the
new business id. Transaction advisory locking and an audited input fingerprint
allow retrying the same request without another business. A successful retry
replaces the previous unused invitation; share the latest link. Mismatched retry
details are rejected. An invitation failure rolls the whole creation back. The
browser retains only the request UUID in session storage; it never persists the
invitation URL or owner details there. Existing API/CLI creation behaviour is
preserved through the same extracted creation service.

Open the command palette with **Cmd/Ctrl+K**. The visible header search trigger
is removed; logout uses an accessible icon button at the top right. Type to
filter actions and find businesses; use Up/Down, Enter and Escape. It includes
contextual Settings/limits, invitations, connections, usage, support and audit
navigation. It does not execute pause, activation, retries or other destructive
actions directly. It does not open over another support/invitation dialog.
`GET /api/operator/business-search` returns only id/name for up to 20 businesses,
with operator/private-pilot checks and private no-store caching. The layout uses
the [Linear command-menu convention](https://linear.app/docs/editor).

Verification: focused keyboard/recovery/auth tests, canonical business creation,
private-pilot and invitation database regressions passed. The full ordinary suite
passed **1,117 tests**, with **213 opt-in skips**; the previously reported PDF
timeout did not recur in this run. It was not changed or given a larger timeout.
Typecheck, lint and the production Docker build passed. T3 snapshot attempts
failed twice with “The browser is not producing screenshot frames”; local
headless Chromium then verified admin onboarding, keyboard navigation, business
search, responsive layouts, owner setup landing, paused replies and role denial.
Evidence is in ignored `output/admin-onboarding/`. The fresh synthetic preview is
`http://localhost:3091`, managed by `pronto-pilot-admin-preview.service`.
No push, hosted deployment or genuine Meta/model acceptance is included.
