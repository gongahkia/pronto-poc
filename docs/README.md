# Pronto docs

New here? Start with [CLAUDE.md](../CLAUDE.md), then the diagrams in the
[README](../README.md).

## How it works
- [Architecture](architecture.md): request flow, worker, outbox, handovers, the agent harness
- [Owner self-serve workspace](product/self-serve.md): the business site (home, rules, voice, conversations)
- [Agent behaviour and quality checks](testing/agent-engineering.md): grounding, limits, the synthetic eval suite

## Running and shipping
- [Environments](ops/environments.md): local, staging, production
- [Private pilot operations](ops/private-instagram-pilot.md) and [pilot scope](product/private-instagram-pilot.md)
- [Admin console](ops/pilot-admin-console.md) and [operator CLI](ops/operator-cli.md)
- [Sleeping free runtime](ops/private-pilot-free-runtime.md) and [staging env checklist](setup/staging-env.md)
- [Groq free-tier limits](ops/groq-free-tier.md): 100 requests a day, shared by staging and local live runs
- [Down alert](ops/down-alert.md): an outside check that Pronto is up (off by default)
- [Database backups](ops/backups.md): encrypted daily copies and how to restore one
- [Team board](../board/README.md) (a separate app in `board/`) and [connecting Claude to the Pronto admin](ops/connect-claude-to-pronto-admin.md)
- [Incident response](ops/incident-response.md) and [postmortem template](ops/postmortem-template.md)

## Testing
- [Safe regression baseline](testing/safe-regression-baseline.md): what `pnpm test`, `pnpm test:db` and `pnpm eval` cover
- [Live evaluations](testing/local-live-evaluations.md): real-model runs, including `pnpm test:live` against Groq

## Instagram and channels
- [Webhook setup](channels/webhook-setup.md), [Meta sandbox activation](channels/meta-sandbox-verification.md), [customer profiles](channels/instagram-customer-profiles.md)

## Features and internals
- [Managed operations (onboarding, approvals)](ops/managed-operations.md), [business experience](ops/business-experience.md), [source review and reminders](ops/knowledge-and-reminders.md)
- [Chope availability](integrations/chope-live-read.md), [integration playbook](setup/integration-playbook.md), [prompt caching](costing/prompt-caching.md)

## Demos (shared public demo and local fixtures)
- [Guest demo access](ops/guest-demo-access.md), [customer simulator](demos/customer-simulator.md), [local MVP](demos/local-mvp.md), [saved demo businesses](demos/saved-businesses.md)

## Security, compliance and legal
- [Encryption checklist](security/encryption-checklist.md), [secret key rotation](security/secret-key-rotation.md)
- [AI policy](compliance/ai-policy.md), [data protection policy](compliance/internal-data-protection-policy.md), [DPO record](compliance/dpo-record.md), [OpenAI data residency](compliance/openai-data-residency.md)
- Drafts: [client contract](legal/client-contract-draft.md), [DPA](legal/dpa-draft.md)

## Later plans (not being built yet)
- [Rollout to private businesses](product/customer-rollout-boundaries.md), [outcome pricing](product/outcome-pricing-plan.md), [SEA regionalisation](product/sea-regionalisation-plan.md)

Older records (tranche verifications, the evaluation campaign, Huddle, the
public-demo POC plans) were removed on 14 December 2026 and are in git history.
