# Private pilot Docker verification

29 November 2026, Node 24.21.0 / pnpm 10.33.0. No push, hosted deployment, paid
resource or live merchant activation was performed.

## Docker setup

Docker Engine 29.9.2 was already installed and running. The local user lacked
Docker socket access. Adding `gongahkia` to the existing `docker` group resolved
access; no reinstall or daemon restart was needed. An existing shell can enter
its new group with `newgrp docker`; a new login also picks up the membership.
The test command checks daemon access before allocating a database. On this
Linux machine it can also use noninteractive `sudo -u` to refresh the same user's
supplementary groups. It never prompts for a password inside a test run.

## Reproduce the container check

```sh
docker build -f deploy/render-pilot.Dockerfile -t pronto-pilot-local:verified .
pnpm pilot:container:check
```

The Linux check rejects inherited database URLs and creates a new owned
PostgreSQL fixture. It applies all migrations, enables TLS using a generated
local certificate, sets a unique private staging marker, and creates a nonowner
runtime role. The production-mode container uses verified TLS and runs its real
startup preflight, web server and durable worker at **512 MiB / 0.1 CPU**. A
localhost HTTPS proxy uses the fixture certificate; the HTTP client explicitly
trusts that certificate instead of disabling certificate checks.

The provider adapter is mounted from
`tests/fixtures/pilot-container-providers.mjs` only in this disposable test. It
blocks other provider traffic and supplies structured triage/grounded-answer
responses plus synthetic Meta send receipts. It is not a production fallback or
part of the deployed app configuration. No real Groq/Meta keys are required.

The check covers:

- Database TLS, nonowner identity and private-environment readiness.
- Worker heartbeat with no open dashboard.
- Anonymous admin redirection and authenticated operator login/rendering.
- Rejected invalid signatures and accepted signed Instagram webhook batches.
- Two businesses with deliberately different rules: fresh triage, generation,
  saved usage, grounded replies and tenant-scoped delivery through the ordinary
  execution path. No browser/dashboard executes during this work.
- Duplicate webhook delivery and container restart without duplicate outbound
  records or additional send attempts.
- Real `pdftotext` and Tesseract extraction of small synthetic PDF/image fixtures.
- Operator pause through the protected API, followed by a webhook without an
  extra reply for that business.

Reports include startup duration, image ID, enforced limits, pre-restart and
post-restart memory peaks, memory events and container status. A sampled workload
is not a guarantee for maximum uploads, long prompts or concurrency. The default
CPU cap is 0.1; `PRONTO_CONTAINER_CPUS=1` is a separate diagnostic mode and its
results must not be reported as free-instance resource acceptance.

All data is synthetic. Fixture channels are installed as active test records to
exercise runtime processing; this does not establish the merchant approval or
Meta review workflow. Existing activation tests remain separate.

To inspect a fixture after the check passes:

```sh
PRONTO_CONTAINER_KEEP_RUNNING=1 pnpm pilot:container:check
```

The command prints the private output directory. Its mode-600 `preview.json`
contains the localhost URL, fixture operator credentials, container name and
controller PID. Ctrl+C, or SIGTERM to that controller, removes the owned container
and database. Default mode cleans up on completion. No hosted database is reset.

## Results and evidence

The first infrastructure run passed on fixture
`180cb34e-3066-443e-b620-cf8c7abfb993`. The expanded constrained workload passed on
`10ab4d49-6a28-47aa-ba02-78d792f2b5c2`: readiness in 38,898 ms, recorded
post-restart peak 210,935,808 bytes (about 201 MiB), and zero OOM events in that
recorded phase. That earlier report did not retain the pre-restart peak; the
current harness records both phases and their maximum.

Early expanded-fixture failures were corrected in the test setup: required
handover defaults were initially missing, and the provider stub initially lacked
the self-serve triage response schema. No application approval, grounding,
authorization, messaging-window or delivery check was relaxed.

Browser checks against the actual HTTPS Docker fixture passed five screens at
1440px and 390px: overview, business detail, attention, operators and creation.
All ten page/viewport combinations had no horizontal overflow or page errors.
Desktop overview and mobile business-detail screenshots were inspected. The
separate browser context ignored certificate errors solely for this owned
localhost fixture; the scripted HTTPS/database checks validated its CA. T3
preview navigation was attempted twice at the correct URL and timed out with
“Preview automation open timed out after 660000ms”; headless Chromium was the
fallback. Screenshots and machine-readable checks stay in ignored local output.

The initial full regression run passed 1,299 tests, skipped eight opt-in SMTP
tests, and timed out in the existing source-review PDF integration test. An
isolated rerun also timed out. A direct Node PDF parse completed in about two
seconds. The integration file had been running under the default jsdom runtime;
adding its Node environment declaration made all eight tests pass in 2.49 seconds
at the unchanged timeout. Assertions and application parser code are unchanged.
The rebuilt current image also passed the constrained workload on fixture
`f6d52a85-39c2-4f03-b03d-3dbf76b372e0`. Its image ID is
`sha256:61fd7100f2b728fd098834f66887a4332d05bd989c10b51bd919ad20d5b2a1bc`.
Readiness took 45,792 ms. Pre-restart peak was 310,575,104 bytes (about 296 MiB),
and post-restart peak was 280,555,520 bytes (about 268 MiB). The recorded memory
event counters were zero. Test polling was one second; the proposed hosted
blueprint uses 15 seconds to reduce idle database traffic. Browser checks also
ran against this current-image HTTPS preview.

`pnpm typecheck` and `pnpm lint` passed. Both Docker builds completed the Next.js
production build; no migration or seed ran inside the application image.
The final `pnpm test:isolated:db` run passed all 1,300 tests in 182 files;
one file/eight opt-in SMTP tests were skipped. Fixture
`75b9ddd6-ead1-4fce-8937-a312bfd865f3` was cleaned up. The environment correction
retains all PDF/source-review assertions and the original five-second timeout.
The current-image browser run again passed all ten page/viewport combinations.

At handoff the offline preview is intentionally kept running at
`https://localhost:43951`. Its fixture login, container name and controller PID
are in ignored mode-600
`output/pilot-container/f6d52a85-39c2-4f03-b03d-3dbf76b372e0/preview.json`.
It uses a generated local certificate. This is a disposable synthetic preview,
not a hosted merchant environment. Stop its controller to clean up. Earlier
failed and superseded fixture containers/databases were removed.

## Remaining external acceptance

Local Docker results do not establish Render's real sleep/wake response to Meta,
actual provider availability, account quotas, billing/overage settings, production
monitoring, hosted backup restore, or genuine Instagram delivery. Those remain
release gates under [the runtime runbook](../ops/private-pilot-free-runtime.md).
See [the environment inventory](../ops/environments.md) for what actually exists.
