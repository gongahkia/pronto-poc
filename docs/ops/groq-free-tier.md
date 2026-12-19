# Groq free-tier limits

Every hosted AI call in Pronto goes to Groq `openai/gpt-oss-20b` on the free
tier: customer replies, triage, Pronto AI, rule checking and voice notes. This
page records the limits we have actually hit, and what they mean for staging.

## What we measured (19 December 2026)

Groq's response headers for `openai/gpt-oss-20b` on staging's Groq account:

| Limit | Value |
| --- | --- |
| Requests per day (RPD) | **100**, counted over a rolling 24 hours |
| Tokens per minute | low enough that back-to-back calls get short 429s (a few seconds' wait) |

- **The limit belongs to the Groq account (organization), not the key.** A
  second key made in the same Groq account shares the same 100 requests.
- **Rolling, not midnight.** Each request frees up exactly 24 hours after it
  was made. When the limit is reached, Groq answers HTTP 429 with a
  `retry-after` that can be many minutes (we saw 864 seconds).
- Groq can change free-tier limits. To check the current ones without spending
  much, look at the `x-ratelimit-*` headers on any response, or at
  https://console.groq.com/settings/limits.

## How much one thing costs

| What | Groq requests |
| --- | --- |
| One customer message (triage + reply, more on a retry) | about 2–3 |
| One Pronto AI chat turn | 1–4 |
| Rule checking, voice notes, gap finding | 1 per step |
| `pnpm test:live`, all live checks | about 40 |
| Brand-voice suite alone (`tests/live/brand-voice-groq.test.ts`) | about 15–20 |

So 100 a day is roughly **30–50 customer messages a day across every business
on staging**, less whatever owners, background jobs and local live runs use.

## What happens when the requests run out

A customer message does **not** wait until Groq is ready again. In
`src/lib/channels/inbox.ts` and `src/lib/llm/recovery.ts`:

1. The 429 is a retryable `rate_limited` failure. The job waits for Groq's
   `retry-after` and records a cooldown for that business, so other messages
   don't hammer Groq meanwhile.
2. A message stuck behind a cooldown for more than 15 minutes, or one that
   fails 5 attempts, becomes `dead`.
3. A dead job opens a silent `operational_failure` handover: the conversation
   is handed to the owner, **no reply goes to the customer**, and the owner
   only sees it in the dashboard (external owner alerts are off).

With a long `retry-after` (minutes, not seconds), that means the customer gets
no automatic reply and waits for the owner to answer by hand.

## Rules for working with the limit

- **Local live runs share staging's allowance** while `.env.local` holds
  staging's Groq key. A full `pnpm test:live` uses about 40% of the day. Prefer
  the brand-voice suite alone, and don't run live checks before a staging demo.
- A separate free Groq **account** (not just another key) gives local evals
  their own 100 a day.
- Before real customers use staging, check the limit against expected volume.
  Moving to Groq's paid tier is a paid AI service: ask Gabe first.
