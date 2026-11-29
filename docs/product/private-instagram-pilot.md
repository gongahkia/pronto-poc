# Private Instagram pilot

Agreed with Gabe on 29 November 2026: 2–3 independent businesses, using real
customer DMs. Gabe and Keith own Pronto; no ACRA entity has been registered yet.
Keith's mum's Instagram business account is the existing delivery test account.
Those facts do not establish Meta approval or private production readiness.

## Ownership and architecture

Pronto's Meta app is the application registered in Meta for Developers. It is
different from a merchant's Instagram account and from this Next.js application.
Use one Pronto production Meta app for the pilot businesses, with separate
staging credentials/configuration and test accounts. Merchants authorise Pronto's
app; they do not create developer apps or give Pronto their Instagram passwords.
Gabe and Keith should retain administrative access and agree who owns the app,
domain and infrastructure when registering their business.

Each business retains its own existing `clients` record, staff permissions,
channels, encrypted credentials, rules, voice, jobs and conversation history.
Resolve authenticated workspace access through the user's business membership
and webhook delivery through the receiving Instagram account. Demo identity
switching is not customer onboarding. Keep the shared public demo intact and
keep private customer data out of it.

```mermaid
flowchart LR
  Owner[Business owner] --> Web[Private Pronto web app]
  Web --> Login[Pronto production Meta app / Unified Login]
  Login --> Account[Owner's Instagram account]
  Customer[Instagram customer] --> Account
  Account --> Callback[Signed shared webhook]
  Callback --> DB[(Private PostgreSQL / client_id scope)]
  Web --> DB
  DB --> Worker[Continuous worker / per-business configuration]
  Worker --> Model[Approved Groq model]
  Worker --> Outbox[Durable outbox / ownership and pause checks]
  Outbox --> Account
```

Staging has its own copy of these environment resources and credentials. A
merchant needs an authorised account connection, not a copy of the application
or a developer app. Per-business tokens remain independent even though the
production app ID and webhook are shared.

Default new onboarding to Meta's Unified Login: one Connect Instagram entry
button followed by Meta's login, portfolio/account selection and consent screens.
A Facebook Page is unnecessary; access to the owning business portfolio is
required. Check merchant account readiness before the pilot. Existing Instagram
Login remains a separate supported protocol, not a token/permission substitute.

## Minimum business intake

- Business/outlet name, authorised owner contact and staff access.
- Instagram account authorisation.
- Approved hours, location, FAQs, policies and relevant links.
- Brand voice and situations requiring human attention.
- A named person responsible for checking handovers and agreed coverage.
- Pilot agreement, data-processing terms and an agreed retention period.

Historical DM/CRM imports are unnecessary for this pilot. Start with new inbound
messages and minimal recent context. Optional style examples should be fictional
or reviewed/redacted. Sender IDs, transcripts and optional profiles are personal
data even when the sender's legal identity is unknown. Do not request passwords,
identity documents or payment-card data as onboarding inputs.

## Customer data relationship and agreements

The pilot agreement identifies the people/entity providing Pronto, the business
receiving the service, the supported enquiries, limitations, pilot period,
support arrangements, costs and termination. The processing terms document the
business's instructions to Pronto, permitted access, subprocessors, overseas
processing, retention, deletion/export and incident responsibilities. These are
drafting requirements, not an executed agreement or a determination of legal
status. Gabe and Keith decide and sign; code cannot provide Meta/legal approval.

The business normally decides why its customers' DMs are used for support.
Pronto processes the authorised content to deliver that service. Any independent
reuse, such as product training, requires a separately assessed purpose/basis.
Document privacy notices, a privacy contact, customer requests, provider data
controls and backup retention before activating real traffic. Do not promise
complete anonymisation, Singapore-only processing or physical backup erasure.

## Owner journey

1. Accept an expiring private workspace invitation and set a password.
2. Select Connect Instagram and complete Meta's authorisation.
3. Confirm the connected account and resolve missing permissions/settings.
4. Pronto subscribes the account and checks readiness; replies remain off.
5. Review checked business rules, voice and handover behaviour.
6. Give explicit revision-bound business approval.
7. Operator activation requires recorded live evidence and enables replies.

Reconnection, disconnect and pause must be explicit. Reconnection must not
silently reactivate replies. Old paused/disconnected backlog is not replayed.
Native staff replies remain in Instagram, with tested future-turn resumption.

## Environments

- Local development: marked disposable PostgreSQL, synthetic data and mocked
  inference by default; local browser checks use the T3 browser.
- Restricted staging: separate database, secrets, Meta app/configuration,
  callbacks and approved test accounts. Genuine inference is deliberate.
- Private pilot production: authenticated merchant access, continuous worker,
  real provider configuration, monitoring, backups and controlled releases.
- Existing public demo: its original database, access and scope remain intact.

Never copy production DMs/tokens into fixtures. Never seed/reset a hosted
database. Separate runtime and migration DB roles, keep tenant SQL enforcement,
and verify isolation with two deliberately different businesses. Provisioning
paid hosting, publishing legal terms, Meta submission and live activation are
external rollout steps, not implied by a passing local build.

## Engineering acceptance

- Invitations are single-use, expiring, revocable and scoped to the intended
  email/business; only hashed invitation secrets are stored.
- Customer inference/retrieval has an explicit supported configuration without
  weakening public-demo/free-tier scope checks. Budgets include internal calls.
- OAuth binds session, business, nonce and intended channel; tokens stay encrypted
  server-side. Permission denial, wrong account, replay and stale callbacks fail.
- One signed app callback routes account entries to their correct businesses;
  duplicate events preserve existing message/job/outbox identities.
- Subscription, expiry/revocation, reconnect and disconnect are observable.
- Pausing/disconnecting suppresses queued sends and does not replay old work.
- Worker processing progresses without an open dashboard. Retries preserve
  uncertain-send reconciliation and human ownership.
- Verify tenant boundaries, usage limits, queue/token alerts, backup restoration,
  rollback and owner desktop/mobile flows before activating a merchant.
- Run TypeScript, ESLint, unit/integration tests and a production build. Record
  mocked tests separately from genuine Meta/model acceptance.

## External launch gates and pilot review

Settle the registered provider/contracting identity. Inspect the actual Meta app
mode, permissions and verified business ownership; complete the applicable App
Review/Advanced Access and business verification for independent merchants.
Collect agreements/intake and set an infrastructure/provider budget. Record a
genuine inbound → model → delivered reply, handover/native reply and reconnect
test for each account. Start with one business, review, then add the others.

Measure answer correctness, appropriate handovers, actual delivered replies,
latency/failures, owner effort including corrections, onboarding friction and
provider usage. Agree thresholds with the merchants before launch. No throughput
or availability claim is established by the current demo.

## Primary references checked during planning

- [Meta platform/access requirements](https://developers.facebook.com/documentation/instagram-platform/overview)
- [Unified Login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login)
- [Onboarding screens](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/business-onboarding)
- [Permissions](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions)
- [Authentication/lifecycle](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication)
- [App Review](https://developers.facebook.com/documentation/instagram-platform/app-review)
- [Access Verification retirement](https://developers.facebook.com/documentation/development/release/access-verification): older Tech Provider pages still describe the retired separate review.
- [ACRA registration guidance](https://www.acra.gov.sg/register/business/requirements-eligibility/)
- [PDPC processing agreement guidance](https://www.pdpc.gov.sg/-/media/files/pdpc/pdf-files/resource-for-organisation/guide-on-data-protection-clauses-for-agreements-relating-to-the-processing-of-personal-data-1-feb-2021.pdf)
- [Groq data controls](https://console.groq.com/docs/your-data)
- [Render Free limitations](https://render.com/docs/free)
