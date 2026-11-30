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

## URL layout and Vercel clarification

The existing hosted demo is on Render. Vercel has not been provisioned or verified
by this work. A provider change does not require a separate admin frontend.
For either provider, the proposed layout is two independently configured
application environments, each serving merchant and operator routes:

| Purpose | Production | Pre-production |
| --- | --- | --- |
| Sign in | `https://<production-host>/login` | `https://<preprod-host>/login` |
| Pronto administration | `https://<production-host>/admin` | `https://<preprod-host>/admin` |
| Business workspace | `https://<production-host>/client` | `https://<preprod-host>/client` |
| Instagram callback | `https://<production-host>/api/webhooks/instagram` | `https://<preprod-host>/api/webhooks/instagram` |

These are illustrative placeholders, not created domains. Admin is a role and
route within each deployment. Each environment still needs its own database,
secrets, stable origin and Meta configuration; a different URL alone is not data
isolation. The shared public demo remains separate from private merchant data.

Vercel supports Production and Preview deployments in one project, including a
stable preview branch for staging. [Vercel environments](https://vercel.com/docs/deployments/environments)
However, the existing pilot has a continuously polling worker, and Vercel's
current Daemons beta runs only in production environments, with no Preview daemon
support. For a full worker-backed Vercel pre-production environment, the proposed
arrangement is a separate pre-production project with its own production
deployment/daemon, beside the real production project. Our application would mark
that first project's data as `PRONTO_ENVIRONMENT=staging` despite Vercel calling
its deployment Production. Admin remains `/admin` in both projects.
[Vercel Daemons](https://vercel.com/docs/daemons)

This is an architecture proposal only. Vercel daemon configuration, migration of
our current combined web/worker image, account eligibility, quotas and strict S$0
budget feasibility have not been accepted or implemented here. The currently
prepared free-hosting runtime remains the Render container setup. Selecting a
hosting provider does not authorize a paid plan or automatic upgrades.


## 30 November clarification

The intended providers remain Render, Neon and Groq. Admin and merchant routes
share one private application deployment; the command palette/onboarding flow
adds no hosting service or paid dependency. Preserve the existing public demo.
Using the same provider accounts is compatible with separate private services
and databases, subject to actual account limits and spend controls. No such
hosted resource was created by this work. Local staging can continue while the
final genuine hosted DM/cold-start acceptance is pending.

Render's Free hours are shared across the workspace (750 per month), not a
separate allowance per web service. [Render Free](https://render.com/docs/free)
Neon currently advertises multiple Free projects, but their actual compute,
storage and account eligibility must still be checked. [Neon pricing](https://neon.com/pricing)
No complete S$0 guarantee follows from selecting Free plans. The strict S$0
budget, lack of paid upgrades and accepted wake delay are unchanged.

Keith should confirm the exact Meta app and Unified Login configuration,
current mode, `instagram_basic`/`instagram_manage_messages` access levels,
App Review and business-verification/Tech Provider requirements still pending,
and correct OAuth/webhook setup once the private HTTPS origin exists. This is
an app-access review; Meta Verified is a separate paid subscription product.
[Meta App Review](https://developers.facebook.com/documentation/instagram-platform/app-review),
[Meta Verified](https://secure.facebook.com/business/tools/meta-verified-for-business).
We have not verified the complete current pricing/eligibility of Keith's account
or any additional Meta product. Do not buy a badge, agent product, partner service
or hosting upgrade as part of this implementation. Genuine live delivery remains
the final acceptance step, as Gabe requested.
