# Down alert

Pronto can't report its own outage, so a check outside it does. A GitHub
Actions job ([down-alert.yml](../../.github/workflows/down-alert.yml)) opens
`/api/readiness` once an hour. That address answers 200 only while the site, the
database and the customer worker are all working. It does not cover the owner
worker, or Groq running out of requests.

**It is off.** Until it is turned on, the job is skipped.

## Turning it on
In the GitHub repository, under Settings → Secrets and variables → Actions:

1. Add the variable `PRONTO_DOWN_ALERT_URL`: the full address, ending in `/api/readiness`.
2. For Telegram, add the secrets `PRONTO_DOWN_ALERT_TELEGRAM_TOKEN` (a bot's token) and
   `PRONTO_DOWN_ALERT_TELEGRAM_CHAT` (the chat to message). Don't put them anywhere else.
3. Add the variable `PRONTO_DOWN_ALERT` with the value `on`.
4. Run the "Down alert" workflow once by hand to check it.

You get one message when Pronto goes down and one when it is back. The run also
fails while Pronto is down, which GitHub can email about even without Telegram.

## Limits
- **It can take over an hour to notice.** On free hosting, each check wakes the
  server and database for at least 15 minutes. Hourly checks use about a quarter
  of the month; checking every few minutes would keep both awake all month and
  use up the free hours. Shorten the schedule once hosting is always on.
- A sleeping server gets about five minutes to start before it counts as down.
- GitHub may run scheduled jobs late, and turns them off in a public repository
  after 60 days without activity.
- The repository is public, so anyone can see the runs and whether they failed.
