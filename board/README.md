# Team board

The Pronto team's internal kanban board. It's a small Next.js app of its own.
It lives in this repo and shares its `node_modules`, but it doesn't import
Pronto's code. It also has its own database, its own Telegram bot and its own
Render service. Pronto's staging and production don't contain it.

Cards have a number, title, description, assignee, due date and a column
(To do, Doing, Done). There is no customer data here.

## Who can use it

**Members of the team's Telegram group can use the board.** You sign in with
Telegram:

- **In a browser:** Telegram's Login Widget.
- **Inside Telegram:** open the bot's **Board** menu button (a Mini App) and
  you're signed in automatically.

Leaving the group removes access within the hour. There are no passwords and
no user admin.

## Four ways in

All four go through `lib/store.ts`.

| Way | Where |
| --- | --- |
| Web page (also the Telegram Mini App) | `/` |
| Telegram bot | `/task`, `/mine`, `/board`, `/card 12`, `/assign 12 @who`, `/due 12 2026-12-20`, `/move 12 doing`, `/done 12`, `/help` in the team group or a private chat with the bot |
| JSON API | `GET/POST /api/cards`, `GET/PATCH/DELETE /api/cards/<number>`, `GET /api/people` |
| MCP | `POST /api/mcp`, with the tools `list_cards`, `get_card`, `create_card`, `update_card`, `delete_card` and `list_people` |

To give an agent (Claude Code, Codex…) access:

1. Press **Agent keys** in the board's header and make a key (`pbk_…`). It's
   shown once and only its hash is stored.
2. Add it as an HTTP MCP server:

   ```sh
   claude mcp add --scope user --transport http pronto-board https://<board-host>/api/mcp --header "Authorization: Bearer pbk_..."
   ```

The key acts as you. Keys stop working if you leave the group.

## Code

- `lib/`: the database and schema, cards, Telegram sign-in checks, group
  membership, the bot and the MCP server.
- `app/`: the page and the API routes.
- `components/`: the board UI. `team-board.tsx` is the kanban.
- Tests: `tests/unit/board-*.test.ts` and `tests/integration/board-app.test.ts`.

The schema is `lib/schema.ts`. It's applied automatically the first time the
app touches its database, so a fresh database needs no migration step.

## Run it locally

```sh
DATABASE_URL=postgres://...local.../pronto_board_local \
BOARD_SESSION_SECRET=any-local-string-of-32-or-more-characters \
pnpm board:dev          # http://127.0.0.1:3100
```

Without a bot token, the page says the bot isn't connected and nobody can
sign in. Telegram sign-in needs a public https address, so for UI work set a
session cookie for a fictional local person.

## Deploy (Render Free + Neon Free)

1. **Database.** Create a new Neon project, e.g. `pronto-board`. Copy its
   connection string.
2. **Service.** Create a new Render web service from this repo:
   - Runtime: Docker. Dockerfile path: `deploy/render-board.Dockerfile`.
   - Plan: Free. Health check path: `/api/health`.
   - Branch: `main`.
3. **Environment.** Set these variables:
   - `DATABASE_URL`: the Neon connection string.
   - `BOARD_SESSION_SECRET`: 32+ random characters (`openssl rand -base64 48`).
   - `BOARD_TELEGRAM_BOT_TOKEN`: the bot's token from @BotFather. You can
     reuse the old board bot; the new app takes its webhook over on start.
   - `BOARD_SETUP_CODE`: any one-off phrase. It's used once, in step 6.
   - `BOARD_PUBLIC_URL`: optional; Render's own URL is used otherwise.
4. **Login Widget domain.** In @BotFather, send `/setdomain`, pick the bot and
   give it the Render host (e.g. `pronto-board.onrender.com`). Browser sign-in
   needs this.
5. **First start.** Deploy. On start the app:
   - checks the bot;
   - points Telegram's webhook at `/api/telegram`;
   - sets the command list and the **Board** menu button.
6. **Set the team group.** In the team's Telegram group, send
   `/setup <BOARD_SETUP_CODE>`. That group is now the board's group.
7. **Optional: a direct Mini App link.** In @BotFather, send `/newapp`, pick
   the bot and use the Render URL. This gives a `t.me/<bot>/<app>` link that
   opens the board inside Telegram from anywhere, including the group.

The free instance sleeps when idle. The first visit or command after a quiet
spell can take 30–60 seconds. Telegram retries the webhook, and each update
is handled once.
