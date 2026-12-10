# Launch-blocker fixes: handoff (paused 11 Dec 2026)

Delete this file once every branch below is merged.

The work fixes the engineering gaps found in the pre-launch audit. It was split
into six independent workstreams. All are based on `8a1b908` (the tip of
`feat/pilot-admin-console`, which staging runs). Nothing has been deployed;
staging still runs `8a1b908`.

## Branches on GitHub

| Branch | Workstream | State |
| --- | --- | --- |
| `fix/launch-blockers` | Integration branch: stale-test fixes, pilot-image CI job, alerts merged | Merge the others into this |
| `launch-blockers/alerts` | Owner handover email (Resend), stuck-handover reminders, operator health alerts. Migration 070 | **Merged** into `fix/launch-blockers` |
| `launch-blockers/reply-pipeline` | Dead job no longer blocks a conversation (silent handover instead), uncertain-send reconciliation and unblock timeout, Meta 400 rate-limit codes + backoff, AI pauses on native owner reply, no silent reply drops, fair per-business claim. Migration 069 | Code committed; final integration test run was cut off |
| `launch-blockers/privacy` | Audited operator "erase customer", optional retention sweep (`PRONTO_RETENTION_DAYS`), reason + audit on operator transcript reads. No migration | Code committed; final integration rerun was cut off |
| `launch-blockers/auth` | Revocable sessions, sign out everywhere, operator TOTP MFA + recovery codes, 12h operator sessions, per-account/per-IP login throttle, dummy hash. Migration 072 | Last commit is WIP: an unrun extension of `tests/integration/auth-sessions.test.ts` |
| `launch-blockers/capacity` | Customer-reply share of the daily allowance, customer work first in the worker loop, DM burst coalescing + per-sender cap, expiry warnings and storing DMs while disconnected. Migration 073 | Code committed; final report never delivered, verify tests |
| `launch-blockers/security-misc` | Rotatable secrets key with channel-bound ciphertext, Meta deauthorize matching + data-deletion callback, multilingual booking-claim guard, tenant SQL gate. Migration 074 | Last commit is **WIP and untested**: widening the tenant SQL gate to owner routes (ancestor-scope support unfinished) |

## Product decisions already made by the user

- Handovers stay **silent** to the customer (no holding reply).
- Stuck handover: remind the owner, then alert the operator. The AI is never auto-resumed.
- Platform alert email: Resend free tier. Off until a founder sets `PRONTO_ALERT_RESEND_API_KEY` and `PRONTO_ALERT_FROM_ADDRESS`.
- Owner email counts as verified when it matches the accepted workspace invitation.
- Auto-deploy on the suspended `pronto-ai-poc` Render service was turned off on 10 Dec.

## To resume

1. Use Node 24.21.0 and pnpm 10.33.0, then `pnpm install --frozen-lockfile`.
2. For each remaining branch: finish the WIP item if any, run `pnpm typecheck`,
   `pnpm lint`, its unit tests and its integration tests on a disposable
   database (`pnpm fixtures:postgres` then `pnpm test:isolated:db --test-file ...`).
3. Merge into `fix/launch-blockers` in this order to limit conflicts:
   reply-pipeline, capacity (both touch `src/lib/channels/inbox*.ts` and
   `scripts/worker.ts`), auth, privacy, security-misc. Several branches add
   separate actions to `src/lib/operator-console.ts` and single call lines to
   `scripts/worker.ts`; keep all of them.
4. Check migration numbers are unique (069, 070, 072, 073, 074 are used; 071 is free) and
   that the staging runtime role gets grants on new tables.
5. Run the full unit suite and DB suite once on a quiet machine. On the old
   machine six parallel runs pushed load average past 500, so timing-based
   failures there are not meaningful.
6. Open a PR from `fix/launch-blockers` into `feat/pilot-admin-console` so CI
   (including the new `pilot-image` job) runs, then deploy to staging manually.

## Founder actions these fixes depend on

- Create a Resend account, verify a sending domain, set the alert env vars.
- Choose a retention period for `PRONTO_RETENTION_DAYS`.
- Enrol operator MFA after the auth branch is deployed (see `docs/ops/pilot-admin-console.md` on that branch).
- Live staging checks: a real tester DM, cold start, Meta app deauthorize.
