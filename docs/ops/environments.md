# Environment inventory

Audited locally on 29 November 2026. Templates and disposable fixtures are not
provisioned hosted environments. No push or hosted deployment was performed.

| Environment | Verified state | Data and access |
| --- | --- | --- |
| Local development | Supported by existing setup/preview commands. No personal `.env` or `.env.local` was present during this audit. | Disposable fixtures and mock/offline providers; not real merchant data. |
| Local private container staging | The actual private image is built locally. `pnpm pilot:container:check` creates its own database, TLS credentials and restricted runtime role, then tests the production runtime. | `NODE_ENV=production`, `PRONTO_ENVIRONMENT=staging`, a unique private staging database marker and synthetic accounts. Fixtures are removed on normal completion; optional preview mode keeps them only until stopped. |
| Hosted shared public demo | The health and status endpoints responded successfully during this audit. Reported revision: `bd73009fe1c72b55d3d713d3f87206e772cc1191`. | Existing protected public-demo configuration and history. It is separate from the private pilot code on the local feature branch. |
| Hosted private staging | Not provisioned or connected by this work. No access to the Render/Neon control planes to verify resources outside this workspace. | Deployment/environment examples exist, but they are not evidence of a running service or database. |
| Hosted private pilot production | Not provisioned or activated by this work. No real pilot business is activated. | Separate production database, secrets, origin and Meta configuration still required. |

Public checks were read-only requests to
[health](https://pronto-ai-poc.onrender.com/api/health) and
[status](https://pronto-ai-poc.onrender.com/api/status). Status reported app and
database health plus saved model outcomes. It explicitly made no fresh provider
probe. These requests do not establish current live Groq or Meta acceptance.

The two founder admin contacts remain in ignored private local setup material.
They have not become hosted accounts simply because their addresses are saved.
Local container accounts use `.invalid` fixture emails instead.

## Required separation before private hosting

Use `deploy/private-pilot.env.example` as a starting point for each private
environment. Staging and production require distinct marked databases, restricted
runtime identities, authentication/encryption secrets, application origins and
Meta app/configuration. Keep migration credentials outside the web/worker.
Apply migrations and bootstrap through the existing guarded procedure; never
seed or reset the hosted public demo.

The strict S$0 budget and accepted cold-start delay remain in force. Verify the
actual shared Render quotas, Neon/Groq Free status and overage controls before
provisioning. No paid worker, automatic paid fallback or plan upgrade is implied
by the container's local acceptance results.

See [the private pilot runbook](private-instagram-pilot.md),
[the sleeping runtime](private-pilot-free-runtime.md) and
[the container verification record](../testing/private-pilot-container.md).
