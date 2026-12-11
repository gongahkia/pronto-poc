# Pronto AI

A restaurant customer-support demo with AI chat, a shared business inbox and
approved business knowledge. The sample outlet is **Sample Bistro**.

## Try the hosted demo

Open **https://pronto-ai-poc.onrender.com** to enter the shared business workspace.
When the customer simulator is enabled, choose **Guest / customer** or
**Client / business** and use **Switch demo view** to change sides. The demo
creates a guest session without a password. Anyone with the link can access the
shared demo data. The free host may take about a minute to wake up.

Check **[Service status](https://pronto-ai-poc.onrender.com/status)** when replies
fail. It shows app/database health and the last saved AI result without using AI credits.

## Run locally

Requirements: **Node 24.21.0**, **pnpm 10.33.0** and **Docker**.

For a fresh machine, run `pnpm install --frozen-lockfile`, then follow the
[local setup guide](docs/testing/local-live-evaluations.md#local-configuration)
to create your private `.env.local`, configure your own API key and initialize
the disposable demo database. Never share or commit `.env.local`.

If this machine is already configured, start the preserved database and app:

```sh
docker compose -f deploy/local-eval.compose.yml up -d --build --wait
pnpm dev
```

In a second terminal, start the worker for local customer replies:

```sh
pnpm local:worker:bounded
```

Open **http://localhost:3000**. Stop the app and worker with **Ctrl+C**;
stop the database with `docker compose -f deploy/local-eval.compose.yml stop`.
Do not rerun fixture setup on a database whose conversations you want to keep.

## Local logins

| Account | Email | Password |
| --- | --- | --- |
| Sample Bistro responder | `responder@sample-bistro-demo.test` | `pronto-ps-demo` |
| Generic seeded operator | `operator@pronto.sg` | `pronto-operator` |
| Generic seeded business owner | `owner@sample-kopitiam.test` | `pronto-client` |

These are **local fixture accounts**, available after the corresponding setup
or seed. Use the Sample Bistro responder for `/demo/customer` and `/client/inbox`.
These are for local account-based testing; ordinary non-demo deployments retain
`/login`. Hosted reviewers choose a demo view directly and need no credentials.

## Handoff

[Evaluation results and restart notes](docs/testing/evaluation-handoff.md)
cover the 200-scenario campaign and English, Chinese, Bahasa Melayu and Tamil.
Local evaluation uses OpenAI Luna; the hosted demo uses Groq. Paid local testing
is stopped at about **US$1.76 of the original US$5 total limit**. The bounded
worker shares that limit, so keep the existing budget ledger.

Render auto-deploy is enabled for `main`. After pushing, wait for the deployment
to finish in Render before checking the updated site.

Technical guidance, checks and architecture references are in [AGENTS.md](AGENTS.md).

The optional private Instagram pilot has separate authenticated merchant
workspaces, owner invitations and Unified Login onboarding. Read the
[agreed pilot scope](docs/product/private-instagram-pilot.md) and
[private environment runbook](docs/ops/private-instagram-pilot.md).
It requires migrations 065–067 and explicit private configuration; it does not
convert the shared public demo into a private deployment. `pnpm pilot:preview`
opens an isolated offline fixture for local UI checks.

Huddle has been detached from Pronto: its widget, routes and SDK dependencies are removed. Existing feedback stays in PostgreSQL, with a complete private export retained. See [the removal record and tooling gap](docs/integrations/huddle-detachment.md).

For a newly owned disposable regression database, use `pnpm fixtures:postgres`, then `pnpm test:isolated:db` or `pnpm test:isolated:db --eval`. These commands refuse existing database URLs and never reset hosted data.

Demo business profiles and non-destructive switching: [saved demo businesses](docs/demos/saved-businesses.md). Each business retains its own history; activation uses configuration and a process restart.

Private pilot operators can manage businesses at `/admin`. See the
[admin console runbook](docs/ops/pilot-admin-console.md) for setup and access.

Current environment setup and remaining hosted rollout work: [environment inventory](docs/ops/environments.md) and [production rollout checklist](BRING-TO-PROD.md).
For disposable Docker verification, run `pnpm pilot:container:check` after building the private image.
