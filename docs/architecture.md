# Pronto current architecture

Pronto is one Next.js 16 application backed by PostgreSQL and pgvector, plus
two Node worker processes using the same code and database: the customer
worker (`PRONTO_WORKER_ROLE=customer`: incoming messages, replies, alerts) and
the owner worker (`owner`: rule checking, uploads, Pronto AI's gap finder). They
share one Groq key; a rate-limited call waits for the provider's retry-after,
and the pilot supervisor restarts a worker that crashes, with a growing wait. There is no Redis,
message broker, or separate agent service.

```text
Meta / Telegram / email webhook
  -> Next.js route: authenticate, bind provider account to channel, normalize
  -> inbox transaction: conversation + customer message + inbound_jobs row
  -> 200 acknowledgment

Node worker
  -> claim oldest eligible inbound job per conversation
  -> channel and human-ownership checks
  -> existing agent: guardrails, tenant RAG, brand voice, integration tools
  -> agent message or escalation + persistent outbound_messages row
  -> mark inbound job completed, failed with bounded backoff, or skipped
  -> drain outbound queue through channel adapter
  -> worker_heartbeats row

Operator/client dashboards
  -> operator overview, businesses, inbox, knowledge/connections, operations
  -> four-destination tenant-scoped business portal, handoff and settings
  -> revisioned assistant/channel approval before publication or activation
  -> durable staff notification job for each escalation
  -> local-only authenticated staff proposals and explicit confirmations
```

`src/lib/channels/inbox.ts` commits the customer message and its job atomically.
Provider redelivery returns the same message and job. The worker claims with
`FOR UPDATE SKIP LOCKED`, blocks a later job while an earlier one in the same
conversation is unfinished, and reclaims expired leases up to five attempts.
Claims are fair across businesses: the next job comes from the business served
least recently (`inbound_client_turns`, migration 069), then the oldest job.
Agent messages and escalation records are keyed to the customer message; a
worker restart reuses the recorded outcome and outbox idempotency key.

A job that goes `dead` (five attempts, a non-retryable quota/configuration or
turn-budget failure, a provider cooldown past 15 minutes, or an expired final
lease) opens a silent `operational_failure` handover in the same transaction:
the conversation becomes human-owned, staff are notified and no holding reply
is sent. A dead job no longer blocks later jobs; those messages are stored and
skipped under the normal human-ownership rules. An operator retry of the dead
job resolves only that unclaimed operational handover before running.
After an AI outage the worker does the same by itself for recent messages
(`outage-recovery.ts`), unless a person or another handover has the chat.
Customer-simulator (`console`) sessions keep their explicit retry controls and
get no staff handover.

The turn shares one deadline/call/token budget across extraction, answer and handoff. Retrieval history is bounded by the current job sequence. Factual values and links must match cited evidence included in the packed prompt. Provider outages retry as processing errors and preserve AI ownership; once a job is dead (including exhausted quota/configuration and budget failures) a silent operational handover flags staff. See [agent behavior and quality checks](testing/agent-engineering.md) for limits, recovery and the synthetic evaluation runner.

The outbox is persistent but external providers cannot generally promise
exactly-once delivery. A stale `sending` row becomes `uncertain` and is never
resent automatically. An operator reconciles it from the admin console
(`resolve_uncertain`: `sent` if it arrived, `dead` if not; audited as
`outbound.uncertain_resolved`). After `PRONTO_UNCERTAIN_BLOCK_MINUTES` (default
30) an uncertain row stops blocking later replies in its thread but stays
uncertain. Retryable send failures (HTTP 429 and Meta rate-limit codes 4, 17,
32, 613, Business Use Case 80001–80014, transient 1/2, WhatsApp 130429/131056,
even when returned as HTTP 400) wait with jittered backoff via `available_at`
(about 30 s, 2 min, 8 min, 30 min, capped). Instagram/Messenger replies are
marked `dead` with a clear reason when the 24-hour messaging window has closed
or would close before the next retry. A successful provider response ID is
stored in outbound metadata when available. WhatsApp delivery webhooks update
that row; they are never passed to the agent.

A queued AI answer generated under an older private-pilot or self-serve
settings/rules revision is not dropped silently: the customer's inbound job is
re-queued once for regeneration under the current revision. If that is not
safe (already regenerated, a later turn already handled), the reply is withheld
and a silent `configuration_changed` handover is opened instead.

Human handoff sets the conversation to `escalated`. Later inbound jobs are
stored and skipped while human-owned. AI outbound sends recheck ownership while
holding a conversation row lock. Resolution closes the conversation; an
authorized `release` action restores AI ownership for future messages. In
self-serve mode any verified native owner reply (Instagram echo or WhatsApp
coexistence echo) pauses AI for that conversation, including AI-owned ones;
AI answers again only for customer messages arriving after the owner has been
quiet for `PRONTO_OWNER_QUIET_RESUME_MINUTES` (default 30).

Tranche A retains these workers and adds a five-stage, separately persisted
onboarding workflow, independent business approval capabilities, revision-bound
assistant and channel review, and retriable staff-notification jobs. See the
[managed operations runbook](ops/managed-operations.md) for routes, permissions
and activation gates. The public readiness probe exposes only aggregate status;
operator-only Operations shows queue and worker detail.

Tranche B reuses the same tenant, assistant draft, RAG, approval and escalation
tables. Business correction proposals remain outside active knowledge until
business review, private assistant testing, revision-bound approval and Pronto
publication. The local staff command service reads authenticated business
identity, checks an independent policy capability and stores expiring
confirmation requests in PostgreSQL. No real provider routes feed staff
commands. See [business experience](ops/business-experience.md) for the
portal, role matrix and supported local requests.

Tranche C adds reviewed source submissions for text, PDF and bounded public URL
extraction; they stay outside active RAG until exact-revision business review,
private assistant testing, separate assistant approval and operator publication.
The inbound worker also records knowledge-gap/conflict review items and the
existing staff notification worker executes version-bound timed reminders and
backups. See [source review and timed notifications](ops/knowledge-and-reminders.md).

## Agent harness

Every model call goes through one thin in-house harness in `src/lib/harness/`.
An agent is instructions plus a tool set; the harness owns everything else.
We chose this over the Claude Agent SDK or OpenAI Agents SDK because the
hosted model is Groq `openai/gpt-oss-20b`, the container has 512 MB, and
metering, tenant checks, confirm-before-write, audit and grounding checks are
Pronto's own anyway.

```text
runAgent(agent, { clientId, user }, messages)      src/lib/harness/run.ts
  -> withAgentTurn: deadline, call and token budget (src/lib/agent/turn-budget.ts)
  -> per step: callModel                            src/lib/harness/model.ts
       -> workspace model: private pilot, synthetic demo or configured
       -> runTurnModelCall: reserves the private pilot allowance
          (customer_reply or the owner_work share) before the call
       -> Groq native tools / tool_calls; flat structured step for
          providers without native tools
       -> usage row in agent_usage_events; model identity check
  -> tool calls: schema check, per-tool permission, tenant from the session
       read  -> runs, result goes back to the model (bounded count)
       write -> becomes a proposal; only confirmProposal applies it,
                re-checking permission and leaving an audit record
  -> result: ok | busy (rate limit) | allowance | budget | unavailable
runStructured / runStructuredAgent: one tool-less, schema-validated step
```

One malformed response (Groq HTTP 400 `json_validate_failed` or
`tool_use_failed`) is retried per run when the agent allows it. Structured
logs are `harness.run`, `harness.malformed_retry`, `harness.tool_failed`,
`harness.proposal_invalid` and `harness.write_confirmed`; they carry ids,
counts and outcomes, never message text.

Each business has two agents, both defined once and run per business with
that business's rules, knowledge, voice and model, scoped to its own data:

- **Customer agent**: talks to the business's customers on Instagram.
  Triage decides whether to hand over, then the reply agent answers. It has
  read-only lookups and sends the reply; it never holds setup tools.
- **Owner agent** (Pronto AI): talks to the business's owner and staff in the
  business site. It reads, and proposes setup changes the owner confirms.

The registry in `src/lib/harness/agents.ts` lists every agent, its side and
its tools; a unit test keeps write tools off the customer side, and `runAgent`
refuses any run that carries write tools without a signed-in owner. Call them
"customer agent" and "owner agent": "client" in the code means the business.

| Agent | Where | Shape | Allowance |
| --- | --- | --- | --- |
| Pronto AI (owner chat) | `src/lib/pronto-ai/assistant.ts`, `tools.ts` | 7 read tools (incl. sources, Instagram status, its own change list), 8 proposed writes (rules, voice, sources, pause replies); confirmed changes record an undo, listed at `GET /api/pronto-ai/changes` and undone at `POST /api/pronto-ai/changes/:id/undo`; 4 steps, 2 lookups, 1 malformed retry | owner_work |
| Self-serve triage | `src/lib/self-serve/triage-agent.ts` | structured: the business rule that says to hand over, or a conflict | joins the customer turn |
| Owner configuration jobs | `selfServeModel` in `src/lib/self-serve/model.ts` | structured (rules, faithfulness, conflicts, voice) | owner_work |
| Analytics synthesis | `src/lib/analytics/synthesis.ts` | structured, one call through `callModel`, usage tagged with the snapshot | owner_work |
| Customer reply | `src/lib/agent/reply-agent.ts` | structured grounded decision, same wire format as the Groq adapter | joins the customer turn |

Groq and Gemini customer replies always take their model step on the harness
(the reply agent in `src/lib/agent/reply-agent.ts`, reached through
`getGenerationProvider().generateGroundedAnswer`): the packed prompt, schema,
finish-reason and model-identity checks and per-tenant provider cooldowns. The
citation gate runs inside the metered call, and every engine check after it
(grounding, citations, factual values, handover, guardrails, self-check) runs
unchanged on the result; none is skippable. The engine still records reply
usage with its message links. The old direct Groq/Gemini adapter and the
`PRONTO_HARNESS_REPLIES` switch were removed on 2026-12-14.

Not yet on the harness: embeddings (`getEmbeddingProvider`, already metered through the turn budget)
and the OpenAI, Azure and Anthropic grounded-answer adapters. Triage and the
reply are still two separate calls in the engine rather than one orchestrated
harness run with sub-agents.

## Implemented and externally blocked

- WhatsApp, Instagram and Messenger webhook and send paths have local fixture
  tests and fake Graph transports. Neither account permission nor live
  delivery has been verified in this MVP tranche.
- Instagram supports both the existing **Facebook Login / linked Page** path
  and a separate **Instagram Login / professional account** path. OAuth state,
  encrypted tokens and direct Graph endpoint use have local tests; actual
  permissions and delivery remain an external activation gate.
- Customer support email reuses the same inbox, worker, RAG and outbox. A
  guarded RFC822 injector and loopback Mailpit transport provide the local
  demo; no external mailbox is verified. See [local MVP](demos/local-mvp.md).
- The default Chope connector advertises no API capabilities because no
  authorized endpoint contract or credentials are present. A separate,
  explicitly enabled read-only browser connector can observe demo availability
  under the user's stated Chope permission. It never submits a reservation;
  see [the reader guide](integrations/chope-live-read.md). F&B booking requests
  otherwise receive an operator-verified outlet link or human handoff.
- Shopify, WooCommerce, and delivery adapters remain read-only. Private order
  and tracking lookups are withheld from the agent until customer ownership
  can be verified.
