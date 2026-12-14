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

On **Security** (`/admin/security`), press **Connect an agent**. The page then
shows, once, a ready-to-run Claude Code command, a Claude desktop config block
and the bare token, each with a copy button. The token acts as you; the
database stores only its SHA-256 hash. Revoke it from the same list.
Step-by-step for a teammate: [connect-claude-to-board.md](connect-claude-to-board.md).

The JSON API takes the same `Authorization: Bearer` header. The claude.ai and
ChatGPT websites need OAuth for remote connectors, which this doesn't
implement yet.

## Telegram bot

No server settings are needed (migration **078**):

1. In Telegram, message @BotFather, send `/newbot`, and copy the token it gives you.
2. On **Security**, paste it into **Bot token** and press **Connect**. Pronto
   checks the token, registers the webhook with a fresh secret and the
   slash-command menu, and stores the token encrypted.
3. Press **Add to group**. Telegram opens; pick the team group. The bot joins,
   links your account and makes that group the board chat.
4. Everyone else presses **Link my Telegram** on their own Security page and
   taps **Start** in the chat that opens. (If a link doesn't open, send the
   `/start CODE` line shown under the buttons to the bot.)

The bot answers linked operators in that group and in private chats with it.
**Change** next to the group lets the next **Add to group** pick a new one;
**Disconnect** removes the webhook and the stored token.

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

## Admin access for agents

A key created with **Admin access** ticked (migration 080) also acts as its
operator in the admin: the MCP server lists admin tools for it (see
`docs/ops/connect-claude-to-board.md`), and it is accepted as a signed-in
operator on `/api/operator/*` and `/api/escalations*`. The proxy marks only those
routes (`x-pronto-agent-admin`, stripped from incoming requests); everywhere else
an agent key signs nobody in, and the cookie is never used alongside a key.
MFA-confirmed actions still need a code the agent doesn't have.

