# Private Instagram pilot implementation evidence

Local verification on 29 November 2026. Implementation revision:
`feb9a73e60b09d5aa9c9b916ac678f521c1ae8c8` on
`feat/private-instagram-pilot`. The later documentation commit records this
evidence without changing executable code.

## Scope verified

Private invitations, per-business execution profiles and UTC daily model
reservations, owner pause controls, Unified Login connection, app-level
multi-business webhook dispatch, subscription read-back, disconnect,
expiry/authentication failure and signed deauthorisation are implemented.
Existing tenant, permission, approval, queue and encrypted channel stores are
reused. Migrations 065–067 are additive. Feature flags are off by default;
the public demo has not been reconfigured.

The two-business fixtures check different answers to the same knowledge enquiry,
shared provider message/sender IDs on different accounts, concurrent private job
execution without browser processing, profile separation, queued reply scoping,
and independent pause effects. Generation in the queue fixture is stubbed; it
does not establish genuine model quality or Meta delivery.

Activation retains exact-revision business approval and operator evidence gates,
and additionally requires a connected private account, configured inference and
checked self-serve rules. Local tests do not supply real merchant activation
evidence.

## Checks and results

All commands used Node 24.21.0 and pnpm 10.33.0 through mise; the machine's
default Node was different and its pnpm shim had no selected version.

- `pnpm typecheck`: passed.
- `pnpm lint`: passed.
- Initial baseline `pnpm test --maxWorkers=2`: 1,079 passed, 186 opt-in skipped.
- Final `pnpm test:isolated:db`: 178 files / 1,282 tests passed; one file / eight
  local SMTP tests skipped by their existing opt-in flags. This suite also runs
  the unit tests. Migration application and repeat application passed on its
  newly owned fixture. The fixture was removed after completion.
- `pnpm pilot:backup-drill`: passed. A new marked database accepted one operator
  bootstrap, rejected a repeat bootstrap, restored all 67 migration records into
  a second database and recovered an encrypted credential canary using the
  retained key. Both databases and the private archive/input file were removed
  with the owned fixture.
- `pnpm build`: passed. The existing warning at
  `src/lib/self-serve/files.ts:186` remains: dynamic temporary-document filesystem
  access makes Turbopack trace the project. This change does not suppress it.
- `git diff --check`: passed.

The final database evidence is private/ignored at
`output/isolated-db/90bb6ad5-dfc7-4744-b3aa-fd2d5ee6c13c`; it is not included in
Git and requires the local evidence archive. Routine command logs were written
under `/tmp/pronto-pilot-*` and are not durable repository artifacts.

## T3 browser acceptance

Used the T3 browser against `pnpm pilot:preview` on port 3091 and its own marked
PostgreSQL fixture, with no real provider keys, Meta configuration or worker.
Verified invitation acceptance/session creation, workspace preparation, private
setup and Settings access, visible missing-configuration state, disabled customer
reply activation and absence of demo-navigation links. Checked 1280px desktop
and 390px mobile layouts; the mobile document did not overflow horizontally.

The browser pass caught repeated-effect invitation handling and a missing setup
stylesheet. Both were corrected; the Strict Mode invitation regression passed.
The fixture preview and agent-owned T3 tab were stopped/closed afterwards.

Private browser artifacts are local T3 files, not committed evidence:

- `/home/gongahkia/.t3/userdata/browser-artifacts/browser-screenshot-localhost-mx1bxrbw-ded533d3.png`
- `/home/gongahkia/.t3/userdata/browser-artifacts/browser-screenshot-localhost-mx1byf88-1d6e469e.png`

## External acceptance still required

No hosted environment/database, Meta app configuration or public demo was changed.
No real DM was sent, no genuine model evaluation was run and the existing paid
evaluation ledger was not reset. No container image build, remote CI, hosted
load/capacity test or hosted backup restoration was performed in this work.

Gabe and Keith still need to settle the registered contracting identity, merchant
agreements, privacy/contact/retention terms and published Meta policy/request
URLs; configure separate staging/production resources and secrets; complete the
app's applicable Live mode/Advanced Access, App Review and business verification;
and record genuine connection, reply delivery, handover/native reply and recovery
acceptance for each pilot account. Separate Tech Provider Access Verification is
retired in Meta's current dedicated documentation.

The pilot currently supports one Instagram account per business, one business
membership per staff account, assisted operator approvals and the selected Groq
model. Automatic retention expiry and provider-side data deletion are not claimed;
the agreed retention/request process must be established before launch. The
existing offboarding export includes new pilot/rule/voice records while omitting
temporary style samples and invitation/OAuth secrets. Database RLS and broad
production capacity remain outside this acceptance.

Use [the operations runbook](../ops/private-instagram-pilot.md) for rollout.
