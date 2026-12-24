# Connect Claude to the Pronto admin

An **agent key** lets Claude (or Codex, Cursor…) work in the Pronto admin as
you, through Pronto's ops MCP server. You need a Pronto operator login.
Setup takes about two minutes. (The team board is a separate app with its own
keys: see [board/README.md](../../board/README.md).)

1. Sign in at https://pronto-staging.onrender.com/admin and open **Security**.
2. Under **Agent keys**, press **New agent key**. You can name it first, e.g.
   "Keith laptop".
3. Copy the Claude Code command and run it in a terminal. It's shown only once
   and adds `https://<site>/api/operator/mcp` with your key (`pbt_…`).
4. Start `claude` and check it with `claude mcp list`: `pronto-ops` should
   show as connected.

Claude then has these tools:

- `admin_overview`: start here. It shows:
  - stopped and queued work everywhere, with why each job stopped;
  - queue counts and worker freshness;
  - unacknowledged errors.
- `list_businesses`, `get_business`: a business's settings, usage,
  connections, staff and work.
- `service_log`, `connections`, `ai_usage`: service events, Instagram
  connection health, AI calls and failures.
- `read_conversation`: one customer conversation. It holds real customer
  messages, so Claude must give a reason, and every read is audited under your
  name.
- `work_action`: retry a reply or staff alert, reconcile an uncertain reply,
  dismiss a stopped job, retry an upload, pause a business, or switch
  owner-chat-first.
- `business_rules`: a business's sources and rules (live or still being
  checked) and open conflicts between rules.
- `handover_reasons`, `uncovered_questions`, `ai_usage_history`: why chats
  were handed over, the gaps in a business's rules that Pronto AI found, and AI
  calls and tokens per day. None of these show customer text.
- `change_setup`: add or remove a rule, dismiss a gap, change the brand voice,
  or add, remove or retry a source, for one business. Claude previews it first
  and makes it once you agree. `list_setup_changes` and `undo_setup_change`
  list and undo these changes, once each.
- `admin_api`: any other `/api/operator/...` route, as you.

Everything Claude changes is recorded under your name, like your own clicks.
Two things stay with you because they need your authenticator code: erasing a
customer's data and creating operator accounts.

A key also can't add, invite or remove people, change staff permissions, or
create password reset links: access given with a key would outlast the key. Do those
yourself, signed in as an operator. The one exception is setting up a new
business, which returns the invitation link for its owner. Deleting a business is
off limits to keys too, because it can't be undone.

A key also can't open admin pages, make more keys or change your account.
Only `/api/operator/*` and `/api/escalations*` accept it. The proxy marks
those requests with `x-pronto-agent-admin` and strips that header from anything
a caller sends. Everywhere else a key signs nobody in.

Staging and production each need their own key: make one on each site's
Security page. Lost or leaked a key? Press **Revoke** next to it.

Try: "Anything stopped on Pronto? Diagnose it and tell me what you'd do."
