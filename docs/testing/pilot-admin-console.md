# Private pilot admin console verification

Verified locally on 29 November 2026 with Node 24.21.0 and pnpm 10.33.0.
The implementation is on `feat/pilot-admin-console`, based on the existing
private-pilot implementation at `3778666`. No hosted database, Meta configuration,
provider credentials, paid worker, hosting plan or deployed demo was changed.

## Automated checks

- `pnpm typecheck`: passed.
- `pnpm lint`: passed.
- `pnpm build`: passed. The existing dynamic filesystem tracing warning at
  `src/lib/self-serve/files.ts:186` remains; it is unrelated to these changes.
- `pnpm test:isolated:db`: passed 181 files / 1,295 tests. One file / eight
  opt-in local SMTP tests were skipped. The final owned fixture was
  `ac81fd1f-db36-4997-81b5-782e437b42ce` and was cleaned up. Private evidence is
  in `output/isolated-db/<fixture-id>/database.log`. An earlier full run passed
  1,293 tests before the two support-reader regression tests were added.
- `pnpm test:isolated:db --test-file tests/integration/operator-console.test.ts`:
  six tests passed, including the final configured retry-limit correction.
- `pnpm exec vitest run tests/unit/admin-support-reader.test.tsx`: two tests
  passed for delayed responses after close, clearing transcripts and Singapore
  timestamps.

New service tests use two isolated businesses and canaries in message bodies,
customer identities, provider errors, channel settings and credentials. They
check safe operational projections, reservations, cross-business transcript
rejection, reason validation, bounded reads, persisted support auditing, merchant
and public-demo denial, scoped pausing, uncertain-send rejection, cross-business
retry rejection, exhausted retry handling, and hashed operator creation without
passwords in audit metadata. Route tests check same-origin enforcement, actual
session identity, status codes, no-store responses and sanitized failures.

Initial verification failures were corrected: a route-pattern escape, a
render-time expiry check, a TypeScript target-incompatible string helper and
fixture parameter casts. Support regression assertions were adapted to the
repository's Vitest matchers. Final results refer to corrected code.

## Browser checks

`PRONTO_PILOT_PREVIEW_ADMIN=1 pnpm pilot:preview` created a newly owned disposable
PostgreSQL fixture with synthetic records, no provider keys, no worker and no
live delivery. T3 browser checks confirmed:

- An anonymous `/admin` request redirects to sign-in and retains the destination.
- An operator signs in and sees separate business summaries and saved usage.
- Saving a daily call allowance updates the business view.
- A draft business can be created and configured, its owner invited, and profile
  onboarding submitted for business review at the next revision.
- An incomplete channel cannot be activated from its disabled action.
- Default conversation HTML excludes the synthetic message body. Support access
  requires a reason, displays the message and records `support.transcript_viewed`.
  Closing clears the message from the displayed view.
- An uncertain outbound entry has no retry action and exposes no raw error.
- Owner invitation acceptance opens the merchant workspace. That merchant gets
  HTTP 403 from the admin mutation endpoint and an operator-role denial when
  navigating to `/admin`, without admin business data.

T3 snapshot calls failed twice with “The browser is not producing screenshot
frames.” Its resize call also failed because the desktop did not draw the new
size. DOM reads and form submission through the T3 browser continued to work.
Visual/responsive checks therefore used the installed headless Chromium through
Playwright against the same disposable preview, with ordinary operator login.
All five screens (overview, detail, attention, team and business creation) passed
at 1440px and 390px, ten page/viewport combinations, with no horizontal overflow
or browser page errors. Desktop overview and mobile business-detail screenshots
were inspected. Private screenshots and geometry evidence are in ignored
`output/admin-console/`; they are not part of Git.

The T3 tab was closed and the preview server and its owned database were stopped
and cleaned up. The private session file is local fixture material, not a hosted
credential.

## Remaining acceptance boundaries

This verifies repository behavior with disposable fixtures. Genuine Meta OAuth,
advanced-access approval, live Groq inference, native-app delivery reconciliation,
production worker monitoring and private-host rollout remain separate acceptance
work under the [pilot runbook](../ops/private-instagram-pilot.md). No real pilot
business was invented or activated. CLI-only administrative functions retain
their existing behavior; the new transcript audit applies to the console support
endpoint. External monitoring notifications and monetary billing are not added.
