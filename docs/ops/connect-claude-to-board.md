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
