# Pronto

Pronto answers Instagram DMs for Singapore restaurants. Each business sets its
rules, knowledge and brand voice in the business site. An AI agent replies to
customers, and quietly hands a chat to the owner when it shouldn't answer.
Owners also get **Pronto AI**, an assistant that can change their setup for them.

- **Staging:** https://pronto-staging.onrender.com (private pilot, sign-in required)
- **Working on the code?** Read [CLAUDE.md](CLAUDE.md) first. Every other doc is listed in [docs/README.md](docs/README.md).

## How it fits together

![Pronto architecture](docs/diagrams/architecture.svg)

One Next.js app and one worker run in the same Render container, on one
Postgres database. Customers reach Pronto through Instagram. Owners use the
business site at `/client`, and the Pronto team uses `/admin`. Every AI call,
from both agents, goes through the **agent harness** to Groq.

## Customer agent

![Customer agent flow](docs/diagrams/customer-agent.svg)

The customer agent never changes a business's setup. When it shouldn't reply,
because the owner is already in the chat, a business rule says to hand over, the
knowledge doesn't cover the question, or a check fails, the chat is handed over
silently. It then waits in Conversations with the reason why.

## Owner agent (Pronto AI)

![Owner agent flow](docs/diagrams/owner-agent.svg)

Pronto AI can look things up straight away. Any change it suggests is only a
proposal until the owner presses Confirm. Every confirmed change is listed, and
most can be undone.

The diagrams are Excalidraw files in [docs/diagrams/](docs/diagrams/): open a
`.excalidraw` file at [excalidraw.com](https://excalidraw.com) to edit it, then
export it as SVG over the old one. `source.js` is the script that first laid
them out.

## Run it locally

Requirements: **Node 24.21.0**, **pnpm 10.33.0**, and Docker for a local database.

```sh
pnpm install --frozen-lockfile
pnpm pilot:preview      # business site on a throwaway local database with mock AI, no keys needed
                        # (PRONTO_PILOT_PREVIEW_ADMIN=1 opens the admin console instead)
```

For the full app with a database and real AI, follow the
[local setup guide](docs/testing/local-live-evaluations.md#local-configuration).
Put your own keys in `.env.local`, and never commit or share it. Then run:

```sh
pnpm dev                # app on http://127.0.0.1:3000
pnpm worker             # second terminal: processes customer messages
```

## Checks

```sh
pnpm typecheck && pnpm lint && pnpm test
pnpm test:live          # optional: real Groq check of the customer agent (GROQ_API_KEY in .env.local)
```

CI runs the database and evaluation suites on every push. Staging is deployed by
hand from the `feat/pilot-admin-console` branch.
