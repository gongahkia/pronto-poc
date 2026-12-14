# Team board

An internal kanban board for the Pronto operators, inside the private pilot
admin at `/admin/board`. Cards have a number, title, description, assignee
(any admin operator), due date and a column: To do, Doing or Done. It is not
business data and has no `client_id`. Migration **077** is required.

You can edit it from four places. All four go through `src/lib/board/store.ts`:

- **Admin page:** drag cards between columns, or click one to edit it.
- **Telegram bot:** slash commands in the team group chat.
- **JSON API:** `GET/POST /api/board/cards`, `GET/PATCH/DELETE /api/board/cards/<number>`
  and `GET /api/board/people`.
- **MCP:** `POST /api/board/mcp` (Streamable HTTP, stateless, JSON responses).
  Its tools are `list_cards`, `get_card`, `create_card`, `update_card`,
  `delete_card` and `list_people`.

## Agent access

On **Security** (`/admin/security`), under **Telegram bot and agent access**, create a
personal access token. The token is shown once, and the database stores only
its SHA-256 hash. An agent using it acts as you. Revoke a token there when
you're done with it. Then connect your agent, for example Claude Code:

```bash
claude mcp add --transport http pronto-board https://<host>/api/board/mcp --header "Authorization: Bearer pbt_..."
```

The API takes the same `Authorization: Bearer` header. The claude.ai and
ChatGPT websites need OAuth for remote connectors, which this doesn't
implement yet.

## Telegram bot

1. Create a bot with @BotFather and copy its token.
2. Set these on the server (Render environment):
   - `TELEGRAM_BOARD_BOT_TOKEN`: the bot token.
   - `TELEGRAM_BOARD_WEBHOOK_SECRET`: 16 or more letters, numbers, `_` or `-`.
3. Redeploy. On `/admin/security`, press **Connect bot**. This registers the
   webhook (`/api/telegram/board`) and the slash-command menu.
4. Add the bot to the group and send `/chatid`. Set
   `TELEGRAM_BOARD_CHAT_ID` to the number it replies with, then redeploy.
   Until that's set, the bot answers only `/chatid`. After that, it answers
   only in that chat.
5. Each operator saves their Telegram username on the Security page. The bot
   acts as whoever sends a command.

The commands are:

- `/task Title @who due 2026-12-20 | details`
- `/mine` and `/board`
- `/card 12`
- `/assign 12 @who`
- `/due 12 2026-12-20` (or `none`)
- `/move 12 doing`
- `/done 12`
- `/help`

The bot only reacts to commands. It doesn't read or store other chat
messages. Free Render instances sleep, so the first command after a quiet
spell can take 30 to 60 seconds to answer.
