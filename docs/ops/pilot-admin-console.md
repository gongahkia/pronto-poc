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
067. There is no new admin-console migration. Bootstrap the first operator
through the existing `pnpm pilot:bootstrap --credentials-file <private-json-path>`
procedure on a newly marked empty private database. Never use documented local
fixture accounts on a hosted deployment.

Founder/operator creation is API-only through the protected console endpoint
(`action: create_operator`). Business creation remains API/CLI-only through the
`POST /api/operator/clients` endpoint. Neither has an admin screen. Operator
creation is audited and passwords are hashed; keep individual founder accounts.

## Screens and workflow

- `/admin`: business search, three linked work/error cards and a services table.
  Needs attention appears only for stopped work, errors, stalled processing,
  a missing worker heartbeat, a recorded AI failure or an Instagram connection
  issue. Services show application/database access, worker heartbeat and saved
  AI/Instagram observations, without provider probes. Refresh is every 20 seconds
  while visible and not editing. The same queries run locally and when hosted.
- `/admin/businesses/<UUID>`: invitations, reply controls, onboarding, account
  health checks, activation, staff contacts, model/purpose usage, scoped work,
  audited conversation support and audit activity. Job/account links target
  their exact record; transcript access still requires a support reason.
- `/admin/attention` redirects to the dashboard. Team and business-creation pages
  are removed; their protected APIs remain available.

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

Prepare onboarding details, evidence and blockers, then submit each stage for
business approval. Saving changes resets that stage's approval. The console
cannot approve as the business. Channel activation uses the existing exact
revision, owner approval, health, evidence, onboarding, inference and knowledge
gates. Evidence entry is a human attestation; record actual observed results.
After operator activation, the business owner explicitly starts customer replies
in their own workspace.

**Pause customer replies** uses the existing business pause service and suppresses
pending/failed queued work. The console offers no resume shortcut. Pausing cannot
recall a send already accepted by an external provider.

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

See [the verification record](../testing/pilot-admin-console.md) for tested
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
