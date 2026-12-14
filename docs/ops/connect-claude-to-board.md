# Connect Claude to the team board

About two minutes. You need a Pronto admin login.

1. Sign in at https://pronto-staging.onrender.com/admin and open **Security**.
2. Under **Agent access**, press **Connect an agent** (rename it first, e.g.
   "Keith laptop", if you like).
3. Copy the block for the Claude you use. It's shown only once.

**Claude Code:** paste the command into a terminal and run it. Then start
`claude` and ask, for example, "what's on the team board?" Check it with
`claude mcp list`: `pronto-board` should show as connected.

**Claude desktop app:** open Settings › Developer › Edit Config. This opens
`claude_desktop_config.json`. Paste the block in (if the file already has
`mcpServers`, add just the `pronto-board` entry inside it), save, and restart
Claude. It needs Node.js installed (`node -v`).

Claude can then list, add, edit, move, assign and delete cards, and list the
team. It acts as you, so cards show you as the author.

Lost or leaked the token? Press **Revoke** next to it on Security and connect
again.

## Admin access (triage from Claude)

Tick **Admin access** before pressing **Connect an agent** to let Claude work in
the Pronto admin as you, on the same connection. It then also has:

- `admin_overview`: stopped and queued work everywhere (with why each job
  stopped), queue counts, worker freshness and unacknowledged errors. Start here.
- `list_businesses`, `get_business`: a business's settings, usage, connections,
  staff and work.
- `service_log`, `connections`, `ai_usage`: service events, Instagram
  connection health, AI calls and failures.
- `read_conversation`: one customer conversation. It holds real customer
  messages, so Claude must give a reason and every read is audited under your
  name.
- `work_action`: retry a reply or staff alert, reconcile an uncertain reply,
  dismiss a stopped job, retry an upload, pause a business, switch owner-chat-first.
- `admin_api`: any other `/api/operator/...` route, as you.

Everything Claude changes is recorded under your name, like your own clicks.
Two things stay with you because they need your authenticator code: erasing a
customer's data and creating operator accounts. An admin key can't open admin
pages, make more keys or change your account.

Staging and production each need their own key (make one on each site's
Security page). Admin keys show an **Admin** tag; revoke one the moment it may
have leaked.

Try: "Anything stopped on Pronto? Diagnose it and tell me what you'd do."
