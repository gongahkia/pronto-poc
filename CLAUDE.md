# Pronto: start here

Pronto answers Instagram DMs for Singapore restaurants. Each business sets its
rules, knowledge and brand voice in the business site. An AI agent then replies
to customers, and hands a chat to the owner when it shouldn't answer. The owner
also gets **Pronto AI**, a chat assistant that can change their setup for them.

- **Gabe** owns the backend: agents, harness, worker, database, APIs.
- **Keith** owns the front end: pages, components, styling.
- Tasks live on the team board, a separate app in [`board/`](board/README.md)
  with its own database, Telegram bot and Render service. Pronto doesn't contain it.

Diagrams of the whole app and of each agent are in the [README](README.md).
The detailed request flow is in [docs/architecture.md](docs/architecture.md).
Every other doc is listed in [docs/README.md](docs/README.md).

## Stack

- Next.js 16 App Router and React 19. **This Next.js has breaking changes from
  older versions:** read `node_modules/next/dist/docs/` before writing Next code.
- PostgreSQL (Neon when hosted), plain `pg`, no ORM. Migrations are in `db/migrations/` (now up to 085).
- Two Node workers run on the same code and database: `PRONTO_WORKER_ROLE=customer`
  (customer messages and replies) and `owner` (rule checking, uploads, gap finding).
  `pnpm worker` alone runs both roles in one process. There's no Redis or queue service.
- AI: Groq `openai/gpt-oss-20b` (free tier) for everything hosted. The free tier allows
  only 100 requests a day per Groq account, shared by staging and local live runs:
  see [docs/ops/groq-free-tier.md](docs/ops/groq-free-tier.md).
- Hosting: Render Free. Staging is https://pronto-staging.onrender.com (branch
  `feat/pilot-admin-console`, deployed by hand). Production is not live yet.
- Tests: Vitest (`tests/unit`, `tests/integration`), Playwright (`tests/e2e`).

## The two agents (per business)

| Agent | Talks to | Does | Code |
| --- | --- | --- | --- |
| **Customer agent** | the business's customers on Instagram | Triage (hand over or not), then reply from the business's knowledge. Read-only; it can never change setup. | `src/lib/self-serve/triage-agent.ts`, `src/lib/agent/reply-agent.ts`, `src/lib/agent/engine.ts` |
| **Owner agent** (Pronto AI) | the owner and staff, in the business site | Answers questions about their account and proposes changes (business rules, voice, sources, pausing replies). Nothing changes until the owner presses Confirm. Every change can be listed and undone. | `src/lib/pronto-ai/` |

Both run on one **agent harness** in `src/lib/harness/`. Every model call goes
through it, and it handles the turn budget, usage metering, the daily
allowance, model checks, tool permissions and confirm-before-change. The
registry of agents is `src/lib/harness/agents.ts`. Say "customer agent" and
"owner agent". In the code, "client" means the business, not a customer.

## Where the front end lives

| Screen | Route | Main files |
| --- | --- | --- |
| Business home, Business rules, Brand voice | `/client/home`, `/client/rules`, `/client/voice` | `src/app/client/(self-serve)/`, `src/components/self-serve/` (styles in `self-serve.css`) |
| Conversations (inbox and one chat) | `/client/conversations`, `/client/conversations/[id]` | `src/app/client/conversations/`, `src/components/channel-conversation-thread.tsx` |
| Setup (connect Instagram) | `/client/setup` | `src/app/client/setup/` |
| Settings | `/client/settings` | `src/app/client/settings/` |
| Pronto AI chat bubble | on every business page | `src/components/pronto-ai/pronto-ai-widget.tsx` |
| Admin console (operators) | `/admin`, `/admin/businesses/[id]`, `/admin/security` | `src/app/admin/`, `src/components/admin/` |
| Team board (separate app) | its own host | `board/` (see [board/README.md](board/README.md)) |

Backend APIs the front end calls are in `src/app/api/`. Pronto AI's are:

- `POST /api/pronto-ai`: chat.
- `GET /api/pronto-ai/changes`: what it changed, newest first.
- `POST /api/pronto-ai/changes/:id/undo`: undo one change.
- `GET /api/pronto-ai/notices`, `POST` with `{until}`: what Pronto AI raises in
  the chat by itself (new handovers, gaps in the rules), and marking it read.

Agents can work in the admin with an operator agent key through the ops MCP
server at `/api/operator/mcp` (see
[connecting Claude](docs/ops/connect-claude-to-pronto-admin.md)).

## Rules for working here

- Never commit or print `.env*`, keys or tokens. `.env.local` is local only.
- Never run seed, reset or fixture scripts against a hosted database (staging
  or production). They are for local disposable databases only.
- Test data must be fictional (e.g. "Sample Bistro"). Never put a real
  business's name, address or contacts in fixtures, tests or evals.
- No paid hosting or paid AI fallbacks without asking Gabe.
- Owners currently get handover alerts **only in the dashboard**. Email and
  WhatsApp alerts to owners are switched off (`PRONTO_OWNER_EXTERNAL_ALERTS`).
- A new migration has to be applied to staging before code that needs it is deployed.

## Commands

```sh
pnpm install --frozen-lockfile
pnpm dev                 # app on http://127.0.0.1:3000
pnpm pilot:preview       # business site on a throwaway local DB with mock AI, no keys (needs Docker)
pnpm typecheck && pnpm lint && pnpm test   # checks to run before pushing
pnpm test:live           # optional: real Groq check of the customer agent (needs GROQ_API_KEY in .env.local)
pnpm board:dev           # the team board app on http://127.0.0.1:3100 (see board/README.md)
```

Tests that need a database run in CI (`pnpm test:db` locally, with a marked
disposable database). On a low-memory machine run Vitest with
`--pool=forks --maxWorkers=1`.

## Older notes

Earlier phases (the shared public demo, evaluation campaigns, tranche
verification records, Huddle) had their own docs. They were removed on
14 December 2026 and are still in git history, e.g.
`git log --diff-filter=D --name-only -- docs`.
