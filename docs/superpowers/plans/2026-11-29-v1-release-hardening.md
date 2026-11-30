# v1 release hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the POC fit to release: you hear about errors, slowness, downtime, failed backups and full disks by email; requests are traced; every PR gets an OWASP ZAP scan; and the leftovers that block release are closed (clean shutdown, sign-in hardening, a profile page, and containers kept away from the server's AWS credentials).

**Architecture:** Containers on the server log to CloudWatch Logs through Docker's `awslogs` driver. Metric filters on the API's request log feed a 5xx alarm and a p95 latency alarm. The CloudWatch agent reports disk use, a nightly restore of the new backup into a scratch database publishes a `BackupVerified` metric, and a Route 53 health check watches the site from outside. Every alarm emails one SNS address. A new `packages/telemetry` package starts OpenTelemetry in the API, worker and PDF service. They send to an OpenTelemetry collector container, which prints spans in CI and sends them to X-Ray on the server. A host firewall rule lets only the API, the worker and the collector reach the instance metadata service. CI's `deploy-smoke` job gains a ZAP baseline scan, a trace check and a metadata-guard check.

**Tech Stack:** OpenTelemetry JS (`@opentelemetry/sdk-node`, `-sdk-trace-base`, `-exporter-trace-otlp-proto`, `-instrumentation-http`, `-instrumentation-mongodb`, `-instrumentation-aws-sdk`, `-instrumentation-undici`, `@opentelemetry/api`), the AWS Distro for OpenTelemetry collector image, the Amazon CloudWatch agent (AL2023 package), Terraform (`aws_cloudwatch_log_group`, `aws_cloudwatch_log_metric_filter`, `aws_cloudwatch_metric_alarm`, `aws_sns_topic`, `aws_route53_health_check`), iptables `DOCKER-USER`, bats-core, the ZAP baseline scan (`ghcr.io/zaproxy/zaproxy`), a typed ESLint rule with `@typescript-eslint/utils` and its `RuleTester`.

**Spec:** `docs/prd.md`: "Security and non-functional requirements" (Authentication, Application security, Non-functional targets: availability, p95, backups, recovery), "Architecture and tech stack" (Observability: "CloudWatch logs and metrics, OpenTelemetry tracing, alerts on errors and latency"), and "Quality and testing" (Security: "Automated scan of the running app (DAST) before each release | OWASP ZAP baseline scan"). The items this plan owes from earlier plans are in `docs/superpowers/plans/2026-11-25-v1-poc-infrastructure-followups.md` ("Needs your decision", "Next plans") and `2026-11-18-v1-foundation-followups.md` ("Security hardening", "Operations").

## Decisions taken before writing

The user chose these on 2026-11-29:

- **Tracing now:** OpenTelemetry in the API, worker and PDF service, through a collector container, to X-Ray.
- **Alarms, all emailed:** server errors (5xx); slow API (p95 over 500 ms); site down (a Route 53 health check); backup missed or a disk over 80%.
- **ZAP:** in CI on every PR, against the stack `deploy-smoke` already starts. Medium or higher blocks, with a reviewed allow-list.
- **Carried items, all four:** a profile page (name and time zone); the API stops cleanly on SIGTERM; the Foundation's sign-in hardening fixes; the firewall rule that keeps other containers away from the server's AWS credentials.

Decided here, where the PRD and the user were silent:

- **H1. Every nightly backup is restored and checked.** Right after `backup-mongo`, `verify-backup` restores that night's dump into a scratch database `restore_check` and checks it, drops it, and publishes `BackupVerified = 1`. The "backup missed" alarm fires when no verified backup has been published in 26 hours. This more than covers "restore tested every quarter" for the dump itself. The quarterly part becomes a drill (H2).
- **H2. A quarterly restore drill, opened as a GitHub issue.** A scheduled workflow opens an issue with the drill's checklist on the 1st of January, April, July and October. The drill restores the data volume from a DLM snapshot by the runbook and records the time taken against the PRD's 4-hour RTO.
- **H3. Logs go to CloudWatch through Docker's `awslogs` driver**, set only in the AWS Compose override. There is one log group per service, `/roadmap-poc/<service>`, kept 30 days (the audit log's period) and encrypted with the project's KMS key. Terraform creates the groups, and the server's role can't create them.
- **H4. The two API alarms come from metric filters on the API's request log** (Fastify's `request completed` line, which carries `res.statusCode` and `responseTime`). AWS documents percentiles for custom metrics published as raw values, and metric-filter values are raw values, so p95 works by that rule. AWS doesn't say so for metric filters in so many words, so the first-deploy check confirms it.
- **H5. The site-down alarm lives in us-east-1**, because Route 53 publishes health-check metrics only there. When `var.region` is us-east-1 it uses the main alerts topic. Otherwise it gets its own topic and KMS key in us-east-1.
- **H6. The metadata guard works by fixed source addresses.** The `default` network gets a fixed subnet `10.254.253.0/24`, handing out dynamic addresses only from `10.254.253.128/25`. `proxy_api` hands out dynamic addresses only from `10.254.254.128/25`. The API is `10.254.253.10` and `10.254.254.10`, the worker `10.254.253.11` and the collector `10.254.253.12`. A `ROADMAP-IMDS` chain, jumped to from `DOCKER-USER` for traffic to `169.254.169.254`, returns for those four addresses and drops everything else. Host processes (Docker, the CloudWatch and SSM agents) aren't forwarded traffic, so the rule doesn't touch them.
- **H7. Step-up failures count toward the sign-in lock.** A wrong code from a signed-in session counts like a wrong sign-in code. On the 5th, the account locks for 15 minutes, for sign-in and step-up alike. While locked, step-up answers `422 invalid_code`, the same as a wrong code.
- **H8. The collector is always in the stack.** `deploy/poc/otel/debug.yaml` prints spans to the collector's log: in CI and with the plain Compose file. The AWS override mounts `deploy/poc/otel/xray.yaml` at the same path instead. CI therefore exercises the whole path from the built images to a collector.
- **H9. Traces get the same redaction as logs.** A redacting exporter passes every URL attribute through the app's `redactUrl` before export. MongoDB spans keep the instrumentation's default of no query values.
- **H10. The health route is not logged** (`logLevel: 'silent'` on `/api/health`). It is called every 5 s by Docker and every 30 s by Route 53, and it would also skew p95.
- **H11. The alert address is a Terraform variable, `alert_email`, set in `terraform.tfvars`, which is not committed.** AWS sends a confirmation email that you must click once.

## Global Constraints

- Nothing in this plan calls AWS or runs `terraform apply`, or `plan` against AWS. Terraform is proven by `terraform validate`, tflint, the Trivy config scan and plan-only `terraform test` with a mocked provider, as in the infrastructure plan.
- Every AWS resource is tagged by the provider's `default_tags`, and its name starts with `roadmap-poc`. Region is `var.region`, default `us-east-1`.
- "Data is encrypted at rest … using keys managed by AWS KMS": the new log groups and SNS topics use the customer-managed key `aws_kms_key.main`, or for H5's us-east-1 topic its own key. No AWS-managed key.
- Pinned versions: GitHub Actions to a full commit SHA with the tag in a comment; container images to a tag plus `@sha256:` digest; npm packages to an exact version. Each is a release at least 14 days old, which the implementer looks up (`npm view <pkg> time`, `gh release view`, the registry's tag list). All `@opentelemetry/*` packages come from one compatible release set.
- Every new image that runs on the server (the collector) gets the same blocking Trivy scan in `deploy-smoke` as the other images: `CRITICAL,HIGH`, `ignore-unfixed`, `exit-code: 1`. If no qualifying collector release passes, stop and report BLOCKED.
- Container hardening as for the existing services: `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, a `mem_limit`, and no published port.
- Logs, traces and metrics never carry: invite, reset, unsubscribe or calendar tokens; full snapshot link ids; passwords; TOTP or recovery codes; note text; email addresses.
- Existing CI checks stay green. `deploy-smoke` still runs the base Compose file plus the smoke override.
- Tests carry what they prove in the name: `NFR` plus the PRD line (`NFR observability`, `NFR backups`, `NFR availability`), `Auth` plus the PRD line for sign-in fixes, `Profile` for the profile page.
- UI copy is exactly as in the copy table below and follows the plain-writing rules of the earlier plans.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- The devbox (`DOCKER_HOST=tcp://127.0.0.1:23750`) may be used for Docker checks. Touch only `roadmap-*` resources there, never prune, never use ports 80 or 443, never mount the Docker socket, and clean up afterwards.

### Copy

| Where | Text |
| --- | --- |
| Settings tab (first in the row) | "Profile" |
| Profile page heading | "Profile" |
| Email (read-only line) | label "Email", then the address |
| Name field | label "Name" |
| Name empty | "Enter your name." |
| Name too long | "Use 120 characters or fewer." |
| Time zone field | label "Time zone", hint "Dates, reminders and the daily digest use this time zone." |
| Button, when this device's zone differs from the saved one | "Use this device's time zone ({zone})" |
| Save button | "Save" |
| Saved (role status) | "Profile saved." |
| Unknown time zone from the API | "Choose a time zone from the list." |
| Save failed (role alert) | "Couldn't save your profile. Try again." |
| Audit sentence for `user.profile_updated` | "{actor} updated their profile." |

## Review Focus

1. **A secret in a trace.** A request to `/api/invites/<token>`, `/api/calendar/<token>.ics`, `/api/snapshots/<linkId>/…` or `/api/email/unsubscribe?t=<token>` must export spans whose URL attributes are redacted exactly as the log line is. A MongoDB span must not carry the email address of the user it looks up. Tests: Task 5's redacting-exporter test, and Task 6's smoke check that greps the collector log for the smoke run's own snapshot link id and email.
2. **A deploy or patch reboot while a PDF or upload is in flight.** The API stops taking new connections, finishes the requests it has, then closes MongoDB and exits 0. A second signal, or 60 s passing, exits at once. Test: Task 1's shutdown tests.
3. **A Docker restart, or the guard run twice.** After `systemctl restart docker` (a package update, the patch reboot), the metadata rules must be back. Running `imds-guard` a second time must leave exactly one jump and one set of rules, not two. Tests: Task 7's bats tests (idempotence, the unit's `PartOf=docker.service`).
4. **A backup that restores badly.** If the restore errors, restores no documents, reports failed documents, or misses a collection the live database has, no metric is published and the unit fails. `restore_check` is dropped whatever happens. Test: Task 8's bats tests with a failing restore stub.
5. **A saved time zone the browser doesn't list.** The owner created by bootstrap has `UTC`, which some browsers leave out of `Intl.supportedValuesOf('timeZone')`. The profile page must still show it selected, and saving only the name must not change it. Tests: Task 4's page test with `UTC` and the PATCH test that sends `{ name }` alone.

---

## File structure

```
packages/telemetry/                 NEW workspace package (TypeScript source, compiled into each bundle like @roadmap/shared)
  src/index.ts                      startTracing, shutdownTracing, RedactingExporter, nameSpansByRoute
apps/api/src/
  server.ts                         graceful shutdown on SIGTERM/SIGINT
  shutdown.ts                       NEW: gracefulShutdown
  tracing.ts                        NEW: --import entry; starts tracing for roadmap-api / roadmap-worker
  worker.ts                         a root span per pass; shuts tracing down on stop
  app.ts                            /api/health not logged; route names on spans; PATCH /api/me registered
  auth/sessions.ts                  upgrade clears a pending passkey challenge
  auth/step-up.ts                   failures count toward the lock
  auth/routes.ts                    recovery-code step re-checks the lock; PATCH /api/me
apps/api/Dockerfile                 builds dist/tracing.js; CMD with --import
apps/pdf/src/tracing.ts, Dockerfile the same for roadmap-pdf
packages/shared/src/schemas.ts      updateProfileRequestSchema; 'user.profile_updated'
apps/web/src/settings/ProfilePage.tsx   NEW
tools/eslint-rules/no-raw-db.js     NEW: typed lint rule; wired in eslint.config.js
deploy/poc/
  docker-compose.yml                otel-collector service; fixed addresses (H6); OTEL_* settings
  docker-compose.aws.yml            awslogs logging; X-Ray collector config
  docker-compose.smoke.yml          TRACE_SAMPLE_RATIO=1
  otel/debug.yaml, otel/xray.yaml   NEW collector configs
  cloudwatch-agent.json             NEW: disk metrics
  zap-allow.json                    NEW: reviewed ZAP exceptions
  restore-drill.md                  NEW: the quarterly drill checklist
  host/imds-guard, host/verify-backup   NEW
  host/systemd/roadmap-imds-guard.service   NEW; roadmap-backup.service runs verify-backup
  host/deploy                       installs the new scripts, unit and agent config
  terraform/logs.tf, alarms.tf      NEW; iam.tf, kms.tf, variables.tf, user-data.sh.tftpl, tests/*
  README.md                         runbook additions
scripts/zap-gate.mjs                NEW: fails on Medium+ findings not in the allow-list
.github/workflows/ci.yml            collector scan, trace check, guard check, ZAP
.github/workflows/restore-drill.yml NEW: quarterly issue
```

---

### Task 1: The API stops cleanly, and the health route isn't logged

Closes "The API does not handle SIGTERM" and "The health check logs a request about every 5 seconds" (Foundation follow-ups, Operations).

**Files:**
- Create: `apps/api/src/shutdown.ts`, `apps/api/test/shutdown.test.ts`
- Modify: `apps/api/src/server.ts`, `apps/api/src/app.ts` (the `/api/health` route), `deploy/poc/docker-compose.yml` (api `stop_grace_period`)

**Interfaces:**
- Produces: `gracefulShutdown(o: { app: FastifyInstance; closers: Array<() => Promise<void>>; timeoutMs: number; exit: (code: number) => void; log: (msg: string) => void }): (signal: string) => void`. It returns the signal handler. On the first call it awaits `app.close()`, then each closer in order, then calls `exit(0)`. If any of them throws it calls `exit(1)`. If `timeoutMs` passes first, or a second signal arrives, it calls `exit(1)` at once.
- Produces: `shutdownTracing(): Promise<void>` is a closer Task 5 adds to the list. Until then the list is `[() => client.close()]`.

- [ ] **Step 1: Write the failing tests in `apps/api/test/shutdown.test.ts`**
  - `NFR availability: an in-flight request finishes before exit`. Build a Fastify app with a route that waits on a promise the test controls, and listen on port 0. Start a `fetch` to it, call the handler with `'SIGTERM'`, then release the route. The fetch gets 200, the closers then run, and `exit` is called with 0 only after that.
  - `NFR availability: new connections are refused once stopping`. After the handler is called, a new `fetch` to the port rejects.
  - `NFR availability: closers run in order after the app closes`. Two recording closers: the order is `app.close`, then closer 1, then closer 2.
  - `NFR availability: a second signal exits at once with 1`.
  - `NFR availability: the timeout exits with 1`. Use fake timers, a route that never finishes, and `timeoutMs: 60_000`.
  - `NFR availability: a closer that throws exits with 1`.
- [ ] **Step 2: Run them and see them fail.** Run: `pnpm --filter ./apps/api exec vitest run test/shutdown.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `gracefulShutdown` in `shutdown.ts`**, and register it in `server.ts` for `SIGTERM` and `SIGINT` with `timeoutMs: 60_000`, `exit: process.exit`, and `app.log.info` as `log`. `connectDb` returns `{ client, db }`, so keep `client`.
- [ ] **Step 4: Run them and see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Stop logging the health route.** Give `/api/health` the route option `logLevel: 'silent'`. Add a test to the existing health test file, `NFR observability: health checks are not logged`. With a production logger writing to a stream the test reads, `GET /api/health` writes no `request completed` line, while `GET /api/me` (401) does.
- [ ] **Step 6: Give the API container time to stop.** In `docker-compose.yml`, set `stop_grace_period: 70s` on `api`, with a comment: it is above the 60 s shutdown timeout, which is above the longest request (a PDF waits up to `PDF_TIMEOUT_MS`, 60 s).
- [ ] **Step 7: Run lint, typecheck and the API tests.** Run: `pnpm lint && pnpm typecheck && pnpm --filter ./apps/api exec vitest run`. Expected: all pass.
- [ ] **Step 8: Commit.** `feat(api): stop cleanly on SIGTERM; stop logging health checks`

---

### Task 2: Sign-in hardening

Closes three of the Foundation follow-ups under "Security hardening". The fourth, the lint rule, is Task 3.

**Files:**
- Modify: `apps/api/src/auth/sessions.ts` (`upgrade`), `apps/api/src/auth/step-up.ts`, `apps/api/src/auth/routes.ts` (the recovery-code second step, about line 228)
- Test: `apps/api/test/auth/` (add to the existing sessions, step-up and second-step test files)

**Interfaces:**
- Consumes: `recordFailure`, `assertNotLocked` and `LOCK_MS` from `auth/lockout.ts` (unchanged).
- `requireStepUp`'s signature doesn't change. Its callers don't change.

- [ ] **Step 1: Write the failing tests**
  - `Auth sessions: upgrading a session clears its pending passkey challenge`. Put `webauthnChallenge` and `webauthnChallengeExpiresAt` on a pending session, call `sessions.upgrade(..., 'full')`, and read the document: neither field is present.
  - `Auth sessions: a passkey challenge set during sign-in can't be used after the session is full`. Ask for passkey options as the second factor, finish sign-in with a TOTP code instead, then post the passkey response to the second-factor passkey route with the full session. It is refused (the route's existing invalid response), and no audit `auth.login.success` is added by it.
  - `Auth step-up: five wrong codes lock the account for 15 minutes`. From a full session, five step-up requests with wrong six-digit codes each get `422 invalid_code`. A 6th with a valid TOTP code also gets `422 invalid_code`. A password sign-in for that user is then refused as locked (the existing locked response). With `now` moved by `LOCK_MS` plus one second, a valid step-up code works.
  - `Auth step-up: a wrong recovery-code step-up counts too`. Five wrong non-numeric codes lock the account in the same way.
  - `Auth second step: a recovery code is refused if the account locked while it was being checked`. Mock `consumeRecoveryCode` partially with `vi.mock`, so it sets `lockedUntil` on the user to the future and then returns true. The route answers as for a wrong code, no full session cookie is set, and the session is still pending.
- [ ] **Step 2: Run them and see them fail.** Run: `pnpm --filter ./apps/api exec vitest run test/auth`. Expected: the five new tests FAIL. The rest pass.
- [ ] **Step 3: Implement the three fixes**
  - `upgrade` adds `$unset: { webauthnChallenge: '', webauthnChallengeExpiresAt: '' }` to its update.
  - `requireStepUp` first checks `assertNotLocked(db, user._id, opts.now)` and throws `invalid()` when locked. On every failure it calls `recordFailure(db, user._id, opts.now)` before throwing. Its doc comment changes from "counts nothing toward lockout" to H7.
  - The recovery-code second step re-checks `assertNotLocked` after `consumeRecoveryCode` succeeds, and on a lock answers as the authenticator step does after its own re-check (the `// Failures from concurrent guesses may have locked the account while we verified.` branch in the same file).
- [ ] **Step 4: Run them and see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Check the web copy still fits.** The step-up prompt shows its existing invalid-code message for a locked account. Nothing changes in the web app. Say so in the report.
- [ ] **Step 6: Run lint, typecheck and the API tests.** Run: `pnpm lint && pnpm typecheck && pnpm --filter ./apps/api exec vitest run`. Expected: all pass.
- [ ] **Step 7: Commit.** `fix(auth): clear passkey challenges on upgrade, count step-up failures, re-check the lock after a recovery code`

---

### Task 3: A lint rule against the raw database handle

Closes "Nothing in lint stops a route from using the raw database handle" (Foundation follow-ups).

**Files:**
- Create: `tools/eslint-rules/no-raw-db.js`, `tools/eslint-rules/no-raw-db.test.js`
- Modify: `eslint.config.js`, root `package.json` (`@typescript-eslint/utils` and `@typescript-eslint/rule-tester` as dev dependencies, at the version `typescript-eslint` already uses; a `test:lint-rules` script), `.github/workflows/ci.yml` (`lint-and-typecheck` runs `pnpm test:lint-rules`)

**Interfaces:**
- Produces: the rule `local/no-raw-db`. It reports a call `x.collection(...)` when the type of `x` is the `Db` class declared in the `mongodb` package, with message id `rawDb` and message "Use scoped(db, tenantId) or unscoped(db) from apps/api/src/db, not the raw Db." It applies to `apps/api/src/**/*.ts` except `apps/api/src/db/**`, like the existing `no-restricted-imports` block.

- [ ] **Step 1: Write the failing RuleTester tests in `no-raw-db.test.js`** (run with `node --test`, typed linting with a tiny `tsconfig` fixture under `tools/eslint-rules/fixtures/`):
  - invalid: `import type { Db } from 'mongodb'; declare const db: Db; db.collection('users');` reports `rawDb`.
  - invalid: the same through a property, `declare const deps: { db: Db }; deps.db.collection('x');`.
  - valid: `declare const s: { collection(n: string): unknown }; s.collection('users');` (a ScopedDb-like object).
  - valid: `declare const db: Db; db.command({ ping: 1 });` (only `.collection` is reported).
- [ ] **Step 2: Run them and see them fail.** Run: `node --test tools/eslint-rules/`. Expected: FAIL, rule file not found.
- [ ] **Step 3: Implement the rule.** Use `ESLintUtils.getParserServices`, and the checker's type of the callee object. Match the symbol name `Db` and a declaration in a file under `node_modules/mongodb/`. Wire it in `eslint.config.js` as plugin `local`, in the existing `apps/api/src/**/*.ts` block.
- [ ] **Step 4: Run them and see them pass,** then run `pnpm lint`. Expected: PASS, and no reports in the current code (the routes call `.collection` only on scoped handles). If `pnpm lint` reports a real use, fix it with `scoped` or `unscoped` in this task, and list each one in the report.
- [ ] **Step 5: Commit.** `build(lint): forbid collection() on the raw MongoDB handle outside apps/api/src/db`

---

### Task 4: Profile page — name and time zone

Closes "changing one's own time zone" (carried since the notifications plan) and the profile page in "Next plans".

**Files:**
- Modify: `packages/shared/src/schemas.ts` (`updateProfileRequestSchema`; `'user.profile_updated'` in `AUDIT_ACTIONS`), `apps/api/src/auth/routes.ts` (`PATCH /api/me`), the audit sentence function in the web app (`apps/web/src/audit/`), `apps/web/src/settings/SettingsTabs.tsx`, `apps/web/src/App.tsx`
- Create: `apps/web/src/settings/ProfilePage.tsx`, `apps/web/src/settings/ProfilePage.test.tsx`, `apps/api/test/auth/profile.test.ts`, `apps/web/e2e/profile.spec.ts`
- Test: `apps/api/test/worker/digest.test.ts` (one test added)

**Interfaces:**
- Produces: `updateProfileRequestSchema = z.object({ name: <same rule as acceptInviteRequestSchema.name>.optional(), timezone: <same rule as acceptInviteRequestSchema.timezone> }).refine(at least one key present)`. Reuse the two field schemas: don't copy them.
- Produces: `PATCH /api/me`, with auth level `full` and CSRF as for other writes. It returns `200` with the same `user` object `GET /api/me` returns, or `422` with the usual validation error. It audits `user.profile_updated` with actor and target the user, and adds no audit entry when nothing changed.
- Produces: the `SettingsTab` value `'profile'`, at route `/settings/profile`.

- [ ] **Step 1: Write the failing API tests in `profile.test.ts`**
  - `Profile: PATCH /api/me changes name and time zone`. It returns the new values, and `GET /api/me` shows them.
  - `Profile: sending only the name leaves the time zone alone`. Start with `UTC`, send `{ name: 'New' }`, and the time zone is still `UTC`.
  - `Profile: rejects an unknown time zone, an empty name, a 121-character name and an empty body` with 422.
  - `Profile: trims the name`. `'  Ann  '` is stored as `'Ann'`, and `'   '` is rejected.
  - `Profile: audits user.profile_updated once, and nothing when the values are unchanged`.
  - `Profile: a pending session can't change the profile` (401 or the existing pending-session refusal), and a request without the CSRF token is refused.
- [ ] **Step 2: Add the digest test** `FR-5 digest: changing time zone doesn't send a second digest for the same local date`. A user in `America/Los_Angeles` got the digest for 2026-12-01 at 08:00 local. At 18:00Z they switch to `Pacific/Honolulu`, where it is still 2026-12-01: a pass at 18:05Z sends nothing. If this already passes with today's code, keep it as a guard and say so.
- [ ] **Step 3: Run them and see them fail.** Run: `pnpm --filter ./apps/api exec vitest run test/auth/profile.test.ts test/worker/digest.test.ts`. Expected: the profile tests FAIL (404).
- [ ] **Step 4: Implement the schema, the route and the audit action.** The route updates only the fields sent and leaves `lastDigestDate` alone.
- [ ] **Step 5: Run them and see them pass.** Same command. Expected: PASS.
- [ ] **Step 6: Write the failing page tests in `ProfilePage.test.tsx`**, following the other settings pages' tests:
  - `Profile: shows the email, the name and the saved time zone selected`.
  - `Profile: a saved UTC is selected even when Intl doesn't list it`. Stub `Intl.supportedValuesOf` to leave `UTC` out.
  - `Profile: the device button appears only when the device's zone differs, and fills the field`. Stub `Intl.DateTimeFormat().resolvedOptions().timeZone`.
  - `Profile: an empty name shows "Enter your name." and sends nothing`, and a 121-character name shows "Use 120 characters or fewer.".
  - `Profile: saving shows "Profile saved." and refreshes the signed-in user` (the `useMe` query is invalidated).
  - `Profile: a 422 for the time zone shows "Choose a time zone from the list."`, and any other failure shows "Couldn't save your profile. Try again.".
  - `Profile: passes axe`.
- [ ] **Step 7: Run them and see them fail.** Run: `pnpm --filter ./apps/web exec vitest run src/settings/ProfilePage.test.tsx`. Expected: FAIL.
- [ ] **Step 8: Implement `ProfilePage.tsx`,** add "Profile" as the first settings tab, and route `/settings/profile` as the other settings routes are. The time zone is a native `<select>` of `Intl.supportedValuesOf('timeZone')`, with the saved zone added when missing. Copy is exactly as in the table.
- [ ] **Step 9: Run them and see them pass.** Same command. Expected: PASS. Then update `SettingsTabs.test.tsx` for the fourth tab.
- [ ] **Step 10: Write `apps/web/e2e/profile.spec.ts`** with the signed-in fixture: change the name and time zone, save, reload, and both persist. The header or members list shows the new name. axe passes. At the mobile size there is no horizontal scroll.
- [ ] **Step 11: Run lint, typecheck, all unit tests and the new E2E spec.** Run: `pnpm lint && pnpm typecheck && pnpm -r test && pnpm --filter ./apps/web exec playwright test e2e/profile.spec.ts`. Expected: all pass.
- [ ] **Step 12: Commit.** `feat: profile page for your name and time zone`

---

### Task 5: OpenTelemetry in the API, worker and PDF service

**Files:**
- Create: `packages/telemetry/package.json` (`@roadmap/telemetry`, private, `exports` its TypeScript source like `packages/shared`), `packages/telemetry/src/index.ts`, `packages/telemetry/test/telemetry.test.ts`, `apps/api/src/tracing.ts`, `apps/pdf/src/tracing.ts`
- Modify: `apps/api/package.json` and `apps/pdf/package.json` (dependencies; a `build:tracing` esbuild step with the same alias style as `build:worker`), `apps/api/Dockerfile` and `apps/pdf/Dockerfile` (CMD), `apps/api/src/app.ts` and the PDF app's builder (register `nameSpansByRoute`), `apps/api/src/server.ts` (adds `shutdownTracing` to the closers), `apps/api/src/worker.ts` (a root span per pass; `shutdownTracing` on stop), `apps/pdf/src/server.ts` (`shutdownTracing` before exit), `pnpm-workspace.yaml` if needed, `vitest` workspace config if packages are listed there

**Interfaces:**
- Produces (from `@roadmap/telemetry`):
  - `startTracing(o: { serviceName: string; redactUrl: (url: string) => string; env: NodeJS.ProcessEnv }): boolean`. It does nothing and returns false when `env.OTEL_EXPORTER_OTLP_ENDPOINT` is empty. Otherwise it starts a `NodeSDK` and returns true. The SDK has:
    - resource `service.name`;
    - the HTTP, undici, MongoDB and AWS SDK instrumentations;
    - the HTTP instrumentation's `ignoreIncomingRequestHook` dropping `/api/health` and `/health`;
    - the MongoDB instrumentation with `enhancedDatabaseReporting: false`;
    - the sampler from `OTEL_TRACES_SAMPLER` and `OTEL_TRACES_SAMPLER_ARG`, which the SDK reads itself;
    - a batch processor over `new RedactingExporter(new OTLPTraceExporter(), o.redactUrl)`.
    It stores its shutdown function at `globalThis[Symbol.for('roadmap.tracing.shutdown')]`.
  - `shutdownTracing(): Promise<void>`: calls the stored function if there is one, with a 5 s cap. Otherwise it resolves.
  - `class RedactingExporter implements SpanExporter`: `export(spans, cb)` hands the inner exporter copies of the spans whose `url.full`, `url.path`, `http.target` and `http.url` attributes went through `redactUrl`. For `url.query` it redacts `` `${urlPath}?${query}` `` (the span's own `url.path`, or `''`) and keeps the part after the first `?`, because the API's patterns match on the path. It passes `shutdown` and `forceFlush` through.
  - `nameSpansByRoute: FastifyPluginCallback`, registered with `fastify-plugin` so it applies app-wide. Its `onRequest` hook sets `http.route` to `req.routeOptions.url` on the active span and renames it `${method} ${route}`. It does nothing without an active span, or when the route is unknown (404).
- Produces: `dist/tracing.js` in both images. The API runs `node --import ./dist/tracing.js dist/server.js`, the worker `node --import ./dist/tracing.js dist/worker.js` (the Compose `command`), and the PDF service `node --import ./dist/tracing.js dist/server.js`. `tracing.ts` picks `roadmap-worker` when `process.argv[1]` ends in `worker.js`, else `roadmap-api`. The PDF service uses `roadmap-pdf`.
- Produces: the environment Task 6 sets: `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_TRACES_SAMPLER=parentbased_traceidratio`, `OTEL_TRACES_SAMPLER_ARG`.

- [ ] **Step 1: Write the failing tests in `packages/telemetry/test/telemetry.test.ts`**
  - `NFR observability: the exporter redacts every URL attribute`. Use an in-memory inner exporter, and spans with `url.path = '/api/invites/abc123token'`, `http.target = '/api/calendar/abcdefghijkl.ics'`, `url.full = 'https://x/api/snapshots/abcdefghijkl/unlock'`, and a second span with `url.path = '/api/email/unsubscribe'` and `url.query = 't=secret&x=1'`, with the API's real `redactUrl`. The exported values are `'/api/invites/[redacted]'`, `'/api/calendar/abcdef….ics'`, `'https://x/api/snapshots/abcdef…/unlock'` and `'t=[redacted]&x=1'`. If `url.full` holds an origin and the API's patterns are anchored at `^/api/`, the exporter redacts the path part of a full URL and keeps the origin. The original span objects are unchanged.
  - `NFR observability: other attributes pass through untouched`.
  - `NFR observability: startTracing does nothing without an endpoint`. It returns false, and `shutdownTracing()` resolves.
  - `NFR observability: spans are named by route`. Use a `BasicTracerProvider` with an in-memory exporter and the async-hooks context manager registered, and a Fastify app with `nameSpansByRoute` and `GET /api/roadmaps/:roadmapId`. Run `app.inject` inside `tracer.startActiveSpan`. The span's name is `GET /api/roadmaps/:roadmapId`, and its `http.route` is the pattern.
  - `NFR observability: an unknown route leaves the span name alone`.
- [ ] **Step 2: Run them and see them fail.** Run: `pnpm --filter @roadmap/telemetry exec vitest run`. Expected: FAIL.
- [ ] **Step 3: Implement `@roadmap/telemetry`, and the two `tracing.ts` entries.** The API's passes the API's `redactUrl`. The PDF service's passes the PDF service's own redaction: read its routes (`apps/pdf/src/app.ts`). If none carries a secret in its URL, pass the identity function, and say so in the comment and the report. Each entry registers the ESM loader hook the OpenTelemetry docs give for `--import` (`module.register` of `@opentelemetry/instrumentation/hook.mjs`) before starting the SDK.
- [ ] **Step 4: Run them and see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Wire it in.**
  - Register `nameSpansByRoute` in the API's `buildApp` and the PDF app's builder.
  - Add `shutdownTracing` as the last closer in `server.ts` (Task 1).
  - In `worker.ts`, wrap each pass in `tracer.startActiveSpan('worker.pass', …)`, ending the span in `finally`, and call `await shutdownTracing()` after the loop ends.
  - In the PDF server, call `shutdownTracing()` before `process.exit` in `closeBrowserAndExit`, inside its existing 5 s cap.
  - Update both Dockerfiles' build to produce `dist/tracing.js`, and their CMD as above.
  - Change the worker's `command` in `docker-compose.yml` to `["node", "--import", "./dist/tracing.js", "dist/worker.js"]`.
- [ ] **Step 6: Prove the images start without a collector.** Build the two images on the devbox (`docker build -t roadmap-api:hardening-check …`), and run each with no `OTEL_EXPORTER_OTLP_ENDPOINT` and `--entrypoint node … -e "import('./dist/tracing.js')"`. It exits 0 with no output. Remove the images afterwards.
- [ ] **Step 7: Run lint, typecheck and every unit test.** Run: `pnpm lint && pnpm typecheck && pnpm -r test`. Expected: all pass.
- [ ] **Step 8: Commit.** `feat(observability): OpenTelemetry tracing in the API, worker and PDF service`

---

### Task 6: The collector in the stack, fixed addresses, and CI proof of traces

**Files:**
- Create: `deploy/poc/otel/debug.yaml`, `deploy/poc/otel/xray.yaml`
- Modify: `deploy/poc/docker-compose.yml`, `deploy/poc/docker-compose.aws.yml`, `deploy/poc/docker-compose.smoke.yml`, `.github/workflows/ci.yml` (deploy-smoke), `scripts/smoke.sh` (writes the secrets it used to a file)

**Interfaces:**
- Consumes: Task 5's environment variables and images.
- Produces: the Compose service `otel-collector`, listening on OTLP/HTTP `4318` on `default` and `pdf_api`, not published. Its config is mounted at `/etc/otelcol/config.yaml`.
- Produces: H6's fixed addresses and ranges, which Task 7's guard relies on. Write them in the Compose file as literals, not variables, so the guard and the Compose file can be compared in a test.
- Produces: `scripts/smoke.sh` writes the snapshot link id and the email it used, one per line, to `$SMOKE_SECRETS_FILE` when that is set.

- [ ] **Step 1: Write the collector configs.** Both have the `otlp` receiver (HTTP only, `0.0.0.0:4318`), the `memory_limiter` processor (limit 200 MiB) and `batch`, plus the `health_check` extension.
  - `debug.yaml` exports with `debug` at `verbosity: detailed`.
  - `xray.yaml` exports with `awsxray`. Its region comes from the instance metadata, which the guard allows for the collector.
- [ ] **Step 2: Add the service to `docker-compose.yml`.**
  - The image is the ADOT collector, pinned by tag and digest (Global Constraints). `command: ["--config=/etc/otelcol/config.yaml"]`, mounting `./otel/debug.yaml` read-only.
  - Networks `default` (address `10.254.253.12`) and `pdf_api`.
  - `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, `mem_limit: 256m`, and a health check on the extension if the image has a binary that can make the request. If it has none, use no health check and say so in a comment.
  - Add it to the memory table in the header comment once measured in Step 6.
- [ ] **Step 3: Give the app containers tracing settings and the fixed addresses.**
  - `api`, `worker` and `pdf` get `OTEL_EXPORTER_OTLP_ENDPOINT: http://otel-collector:4318`, `OTEL_TRACES_SAMPLER: parentbased_traceidratio` and `OTEL_TRACES_SAMPLER_ARG: ${TRACE_SAMPLE_RATIO:-0.05}`, plus `depends_on: otel-collector: condition: service_started`.
  - The `default` network gets the subnet `10.254.253.0/24` with `ip_range: 10.254.253.128/25`. `proxy_api` keeps its `PROXY_SUBNET` default and gains `ip_range: 10.254.254.128/25`.
  - `api` is `10.254.253.10` on `default` and `10.254.254.10` on `proxy_api`, and `worker` is `10.254.253.11`.
  - A comment says the guard (`host/imds-guard`) allows exactly these addresses, and that a changed `PROXY_SUBNET` must keep `.10` and the upper half free.
- [ ] **Step 4: Point the server at X-Ray.** In `docker-compose.aws.yml`, `otel-collector` mounts `./otel/xray.yaml` at the same target, so it replaces the base mount.
- [ ] **Step 5: Prove the trace path in `deploy-smoke`.**
  - The smoke `.env` sets `TRACE_SAMPLE_RATIO=1`.
  - Add the collector image to the Trivy scans.
  - After the smoke test, add a step `NFR observability: traces reach the collector, with no secrets`. The collector's logs (`$COMPOSE logs otel-collector`) contain `roadmap-api`, `roadmap-worker` and a span named `GET /api/me`. They contain none of the lines in `$SMOKE_SECRETS_FILE`.
  - Then add the step `NFR observability: only the API, worker and collector hold the fixed addresses`. `docker inspect` lists the addresses of every container in the project and checks them against H6. No other container has an address below `.128` on `default` or `proxy_api`.
- [ ] **Step 6: Run the smoke flow on the devbox** with the CI steps, using unpublished-port overrides as the infrastructure plan's Task 5 did. Expected: every step passes. Record the collector's `memory.peak` for the memory table. Remove every `roadmap-*` container, volume, network and image you created.
- [ ] **Step 7: Commit.** `feat(observability): OpenTelemetry collector in the stack; CI proves traces arrive redacted`

---

### Task 7: Keep other containers away from the server's AWS credentials

Closes "Containers can reach the server's AWS role" (infrastructure follow-ups, "Needs your decision"; the user chose to do it).

**Files:**
- Create: `deploy/poc/host/imds-guard`, `deploy/poc/host/systemd/roadmap-imds-guard.service`, `deploy/poc/host/test/imds-guard.bats` (an `iptables` stub under `test/stubs/`)
- Modify: `deploy/poc/host/deploy` (install and enable the unit), `deploy/poc/host/test/deploy.bats`, `deploy/poc/host/test/systemd.bats`, `.github/workflows/ci.yml` (deploy-smoke), `deploy/poc/README.md` (first-deploy check)

**Interfaces:**
- Produces: `imds-guard`, idempotent, needs root. It takes no arguments.
  - It ensures a chain `ROADMAP-IMDS` exists and flushes it.
  - It appends `-s 10.254.253.10 -j RETURN`, `-s 10.254.254.10 -j RETURN`, `-s 10.254.253.11 -j RETURN`, `-s 10.254.253.12 -j RETURN`, then `-j DROP`.
  - It ensures `DOCKER-USER` holds exactly one `-d 169.254.169.254/32 -j ROADMAP-IMDS`, inserted at position 1 if missing (checked with `iptables -C`).
  - The allowed list is one array at the top of the script.
- Produces: `roadmap-imds-guard.service`, `Type=oneshot`, `RemainAfterExit=yes`, `After=docker.service`, `PartOf=docker.service`, `Requires=docker.service`, `WantedBy=docker.service`, `ExecStart=/opt/roadmap/bin/imds-guard`.

- [ ] **Step 1: Write the failing bats tests in `imds-guard.bats`**
  - `NFR IMDS guard: allows exactly the four app addresses, then drops`. The stub's recorded calls show the four `RETURN` rules in order, then `DROP`.
  - `NFR IMDS guard: a second run leaves one jump`. The stub reports the jump as present on the second `-C`, so no second `-I` is recorded, and the chain is flushed before its rules are added again.
  - `NFR IMDS guard: an iptables failure fails the script` (non-zero exit).
  - `NFR IMDS guard: the allowed addresses match the Compose file`. Read every `ipv4_address` from `deploy/poc/docker-compose.yml` (grep, no Docker) and compare with the script's array.
  - In `systemd.bats`: the unit has `PartOf=docker.service` and `WantedBy=docker.service`.
  - In `deploy.bats`: a deploy installs `imds-guard` into `/opt/roadmap/bin` and the unit into the systemd folder, and enables and starts it.
- [ ] **Step 2: Run them and see them fail.** Run: `npx --yes bats@1.13.0 deploy/poc/host/test`. Expected: the new tests FAIL. The rest pass.
- [ ] **Step 3: Implement the script and the unit, and the deploy step,** next to the existing unit installs. Then run shellcheck as the `host-scripts` job does.
- [ ] **Step 4: Run them and see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Prove it on the CI runner.** GitHub's runners are Azure VMs, whose metadata service is also at `169.254.169.254`. Add a `deploy-smoke` step `NFR IMDS guard: other containers can't reach the metadata service`.
  - **Before the guard:** a throwaway container on the project's `default` network gets a response from `http://169.254.169.254/metadata/instance?api-version=2021-02-01` with header `Metadata: true` (busybox pinned by digest, `wget -T 5`). If it gets none, the step fails with "the runner's metadata service isn't reachable from containers, so this check proves nothing".
  - **Then:** run `sudo deploy/poc/host/imds-guard`.
  - **After:** the throwaway container times out, while `$COMPOSE exec -T api node -e "fetch(…, { headers: { Metadata: 'true' } })"` still gets a response.
  - **Finally:** run the guard again and `sudo iptables -S DOCKER-USER` shows the jump once.
- [ ] **Step 6: Add the first-deploy check to the runbook.** On the server, from a container on `roadmap-poc_default`, `curl -m 5 http://169.254.169.254/latest/api/token -X PUT …` times out, while the same from `api` gets a token. After `sudo systemctl restart docker`, the rules are back (`sudo iptables -S ROADMAP-IMDS`).
- [ ] **Step 7: Commit.** `feat(host): only the API, worker and collector can reach the instance metadata service`

---

### Task 8: Every nightly backup restored and checked, and the quarterly drill

**Files:**
- Create: `deploy/poc/host/verify-backup`, `deploy/poc/host/test/verify-backup.bats`, `deploy/poc/restore-drill.md`, `.github/workflows/restore-drill.yml`
- Modify: `deploy/poc/host/systemd/roadmap-backup.service` (a second `ExecStart`), `deploy/poc/host/deploy` (installs `verify-backup`), `deploy/poc/host/test/deploy.bats`, `.github/workflows/ci.yml` (deploy-smoke's backup step also runs `verify-backup`), `deploy/poc/README.md`

**Interfaces:**
- Consumes: `restore-mongo <date> --to <database>` (unchanged), and the same settings and Compose discovery as `backup-mongo`.
- Produces: `verify-backup [<YYYY-MM-DD>]`, defaulting to today in UTC.
  1. It runs `restore-mongo <date> --to restore_check` and keeps its output.
  2. It fails unless mongorestore's summary says at least 1 document restored and `0 document(s) failed to restore`.
  3. It fails unless every collection in `$MONGO_DB` also exists in `restore_check` (checked with `mongosh` in the mongo container, as root).
  4. It always drops `restore_check`, in an `EXIT` trap.
  5. Only when every check passed, it runs `aws cloudwatch put-metric-data --namespace Roadmap/POC --metric-name BackupVerified --value 1 --unit Count`.
  `ROADMAP_METRICS=off` skips that last step (for CI). Its messages go to stderr with the prefix `verify-backup:`.
- Produces: the metric `Roadmap/POC` / `BackupVerified`, which Task 10's alarm watches.

- [ ] **Step 1: Write the failing bats tests in `verify-backup.bats`**, with the existing stubs style:
  - `NFR backups: a good restore publishes BackupVerified`. Check the exact `aws cloudwatch put-metric-data` arguments.
  - `NFR backups: a failed restore publishes nothing, fails, and still drops restore_check`.
  - `NFR backups: zero documents restored fails`.
  - `NFR backups: failed documents fail`.
  - `NFR backups: a collection missing from restore_check fails`.
  - `NFR backups: ROADMAP_METRICS=off skips the metric`.
  - `NFR backups: a bad date is a usage error (exit 2)`.
  - In `systemd.bats`: `roadmap-backup.service` runs `backup-mongo` and then `verify-backup`, as two `ExecStart` lines of a oneshot unit.
- [ ] **Step 2: Run them and see them fail.** Run: `npx --yes bats@1.13.0 deploy/poc/host/test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement `verify-backup`, the unit change and the deploy install.** Then run shellcheck.
- [ ] **Step 4: Run them and see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Run it in `deploy-smoke`.** After the existing backup-and-compare step, run `verify-backup` against the smoke stack with `ROADMAP_METRICS=off` and the same MinIO settings. It exits 0, and `restore_check` is gone afterwards.
- [ ] **Step 6: Write the drill.** `restore-drill.md` is the issue body. It holds a checklist:
  - note the newest backup's date and the newest snapshot's time (RPO: under 24 h);
  - restore the data volume from the newest DLM snapshot by the runbook's restore section, timing it;
  - check sign-in and one roadmap;
  - record the time against the 4-hour RTO;
  - note anything in the runbook that was wrong and fix it.
  `restore-drill.yml` runs on `schedule: cron '0 14 1 1,4,7,10 *'` and `workflow_dispatch`, with `permissions: issues: write, contents: read`. It runs `gh issue create --title "Quarterly restore drill" --body-file deploy/poc/restore-drill.md`. A comment says scheduled workflows run only from the default branch.
- [ ] **Step 7: Update the runbook.** Add a backups section: what `verify-backup` checks, where its failures show (`systemctl status roadmap-backup`, the alarm), and the drill.
- [ ] **Step 8: Commit.** `feat(backups): restore and check every nightly backup; quarterly restore drill`

---

### Task 9: CloudWatch logs and the CloudWatch agent

**Files:**
- Create: `deploy/poc/terraform/logs.tf`, `deploy/poc/cloudwatch-agent.json`, `deploy/poc/terraform/tests/observability.tftest.hcl`
- Modify: `deploy/poc/docker-compose.aws.yml` (logging for every service), `deploy/poc/terraform/iam.tf`, `deploy/poc/terraform/kms.tf`, `deploy/poc/terraform/user-data.sh.tftpl` (installs `amazon-cloudwatch-agent`), `deploy/poc/host/deploy` (installs the agent config and starts the agent), `deploy/poc/host/test/deploy.bats`

**Interfaces:**
- Produces: the log groups `/roadmap-poc/{api,worker,pdf,caddy,clamav,mongo,otel-collector}` (`aws_cloudwatch_log_group.service[<name>]`, `for_each` over one local list), each with `retention_in_days = 30` and `kms_key_id = aws_kms_key.main.arn`.
- Produces: in the AWS override, every service gets `logging: { driver: awslogs, options: { awslogs-group: /roadmap-poc/<service>, awslogs-stream: <service>, awslogs-create-group: "false" } }`. The region comes from the instance, as the driver's docs allow.
- Produces: agent metrics `CWAgent` / `disk_used_percent` with exactly the dimensions `path` and `fstype`, for `path` `/` and `/srv/mongo`. The config sets `"omit_hostname": true` and `"drop_device": true`, with `resources: ["/", "/srv/mongo"]`, every 60 s. Task 10's alarms use those dimensions.
- Produces: new statements on the server's role:
  - `logs:CreateLogStream`, `logs:PutLogEvents` on the seven groups' ARNs and their `:log-stream:*`;
  - `xray:PutTraceSegments`, `xray:PutTelemetryRecords`, `xray:GetSamplingRules`, `xray:GetSamplingTargets`, `xray:GetSamplingStatisticSummaries` on `*`;
  - `cloudwatch:PutMetricData` on `*`, with condition `StringEquals cloudwatch:namespace` in `["CWAgent", "Roadmap/POC"]`.
- Produces: a key-policy statement letting `logs.${var.region}.amazonaws.com` use the key (`kms:Encrypt*`, `kms:Decrypt*`, `kms:ReEncrypt*`, `kms:GenerateDataKey*`, `kms:Describe*`), with condition `ArnLike kms:EncryptionContext:aws:logs:arn` = `arn:aws:logs:${var.region}:${account}:log-group:/roadmap-poc/*`.

- [ ] **Step 1: Write the failing plan-only tests in `observability.tftest.hcl`** (same mocks as `server.tftest.hcl`):
  - `NFR observability: seven log groups, 30 days, the project key`.
  - `NFR observability: the server can write only to its own log groups`. Decode the policy JSON and check the log statement's resources are exactly the seven groups and their streams, with no `logs:CreateLogGroup`.
  - `NFR observability: PutMetricData is limited to the two namespaces`.
  - `NFR observability: the key lets CloudWatch Logs use it only for /roadmap-poc/* groups`.
  - `NFR observability: user data installs the CloudWatch agent`. The rendered user data contains `dnf install -y docker amazon-cloudwatch-agent` (the existing install line, extended).
- [ ] **Step 2: Run them and see them fail.** Run: `cd deploy/poc/terraform && terraform init -backend=false && terraform test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement `logs.tf`, the IAM and key-policy statements, and the user-data line.** Run tflint and the Trivy config scan as CI does. Fix every finding, or add a `.trivyignore` entry with a reason a reviewer can check.
- [ ] **Step 4: Run them and see them pass.** Same command. Expected: PASS, with all 30 earlier tests still passing.
- [ ] **Step 5: Ship the logs and the agent config.**
  - Add the `logging` blocks to the AWS override, and write `cloudwatch-agent.json`.
  - In `host/deploy`'s install step, install `amazon-cloudwatch-agent` with `dnf install -y` if `amazon-cloudwatch-agent-ctl` is missing. Then copy the config to `/opt/aws/amazon-cloudwatch-agent/etc/roadmap.json` and run `amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:/opt/aws/amazon-cloudwatch-agent/etc/roadmap.json`.
  - Add bats tests with a stub `amazon-cloudwatch-agent-ctl`: `NFR observability: deploy loads the agent config`, and `NFR observability: deploy installs the agent when it's missing`.
- [ ] **Step 6: Check the override still renders.** Run `docker compose -f deploy/poc/docker-compose.yml -f deploy/poc/docker-compose.aws.yml --env-file <a throwaway compose.env with REGISTRY and RELEASE> config` on the devbox. Every service shows the `awslogs` driver with its own group. Expected: exit 0.
- [ ] **Step 7: Run every host-script test and the Terraform checks.** Expected: all pass.
- [ ] **Step 8: Commit.** `feat(observability): container logs to CloudWatch; disk metrics from the CloudWatch agent`

---

### Task 10: Alarms, the alert topic and the site-down health check

**Files:**
- Create: `deploy/poc/terraform/alarms.tf`
- Modify: `deploy/poc/terraform/providers.tf` (provider alias `aws.us_east_1`), `deploy/poc/terraform/variables.tf` (`alert_email`), `deploy/poc/terraform/kms.tf` (CloudWatch may use the key for the topic), `deploy/poc/terraform/outputs.tf`, `deploy/poc/terraform/tests/observability.tftest.hcl`, every existing test file's `variables` block (it needs `alert_email`), and the runbook's list of `terraform.tfvars` values in `deploy/poc/README.md`

**Interfaces:**
- Produces: `variable "alert_email"` (string, no default), validated to contain one `@` and no spaces.
- Produces:
  - SNS topic `roadmap-poc-alerts` in `var.region`, encrypted with the main key, with an `email` subscription to `var.alert_email`. The main key's policy gains `cloudwatch.amazonaws.com` in its service statement.
  - When `var.region != "us-east-1"`, a second topic `roadmap-poc-alerts-health` in us-east-1, with its own KMS key (rotation on, the same CloudWatch and SNS grants) and its own email subscription.
  - `local.health_alarm_topic_arn` picks between the two.
- Produces the metric filters (namespace `Roadmap/POC`, on `/roadmap-poc/api`):
  - `ApiServerErrors`: pattern `{ $.res.statusCode >= 500 }`, value `1`, unit `Count`;
  - `ApiResponseTime`: pattern `{ $.msg = "request completed" }`, value `$.responseTime`, unit `Milliseconds`.
- Produces the alarms. Each has `alarm_actions` and `ok_actions` set to its topic:

  | Name | Metric | Statistic, period | Condition | Missing data |
  | --- | --- | --- | --- | --- |
  | `roadmap-poc-api-5xx` | `ApiServerErrors` | Sum, 300 s, 1 period | ≥ 5 | notBreaching |
  | `roadmap-poc-api-p95` | `ApiResponseTime` | p95, 300 s, 3 of 3 | > 500 | notBreaching |
  | `roadmap-poc-site-down` (us-east-1 provider) | `AWS/Route53` `HealthCheckStatus`, dimension `HealthCheckId` | Minimum, 60 s, 2 of 2 | < 1 | breaching |
  | `roadmap-poc-backup-missing` | `Roadmap/POC` `BackupVerified` | Sum, 3600 s, 26 of 26 | < 1 | breaching |
  | `roadmap-poc-disk-root` | `CWAgent` `disk_used_percent`, `path=/`, `fstype=xfs` | Maximum, 300 s, 2 of 2 | > 80 | breaching |
  | `roadmap-poc-disk-data` | the same with `path=/srv/mongo` | Maximum, 300 s, 2 of 2 | > 80 | breaching |
- Produces: `aws_route53_health_check.site`: `type = "HTTPS"`, `fqdn = var.domain`, `port = 443`, `resource_path = "/api/health"`, `request_interval = 30`, `failure_threshold = 3`, `enable_sni = true`.
- Produces: the output `alerts_topic_arn`.

- [ ] **Step 1: Write the failing tests in `observability.tftest.hcl`**
  - `NFR observability: errors and latency alarms match the PRD`. Check the 5xx threshold and period, the p95 statistic (`extended_statistic = "p95"`) and the 500 ms threshold, and that both filters target `/roadmap-poc/api`.
  - `NFR availability: the site-down alarm watches the health check from us-east-1`. Its provider region is us-east-1, its dimension is the health check's id, and missing data breaches.
  - `NFR backups: no verified backup for 26 hours alarms`.
  - `NFR observability: both disks alarm over 80%`.
  - `NFR observability: every alarm notifies on alarm and on recovery`. For each alarm, `alarm_actions == ok_actions`, and both are non-empty.
  - `NFR observability: us-east-1 uses one topic`. With `region = "us-east-1"` there is no `roadmap-poc-alerts-health`.
  - `NFR observability: another region gets its own encrypted us-east-1 topic`. With `region = "eu-west-1"` the health topic and its key exist, and the site-down alarm uses that topic.
  - `NFR observability: a bad alert_email is rejected` (`expect_failures`).
- [ ] **Step 2: Run them and see them fail.** Run: `terraform test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement `alarms.tf`, the alias, the variable, the key-policy change and the output.** Run tflint and the Trivy config scan, and fix or justify findings as in Task 9.
- [ ] **Step 4: Run them and see them pass.** Expected: PASS, with all earlier tests still passing.
- [ ] **Step 5: Update the runbook.**
  - Set `alert_email` in `terraform.tfvars`.
  - Click the SNS confirmation email, twice outside us-east-1.
  - First-deploy checks:
    - `aws cloudwatch list-metrics --namespace CWAgent` shows the two `disk_used_percent` metrics with exactly `path` and `fstype`;
    - after a few requests, the `roadmap-poc-api-p95` alarm shows a p95 value, not "insufficient data" for lack of percentile support (H4);
    - the site-down alarm is OK;
    - the backup alarm turns OK after the first night.
  - What each alarm means, and the first thing to check for each.
  - Correct the PRD's cost note in the runbook: about $1 a month more for the health check, alarms and logs.
- [ ] **Step 6: Commit.** `feat(observability): alarms for errors, latency, downtime, backups and disks`

---

### Task 11: The OWASP ZAP baseline scan in CI

**Files:**
- Create: `scripts/zap-gate.mjs`, `scripts/zap-gate.test.mjs`, `deploy/poc/zap-allow.json`
- Modify: `.github/workflows/ci.yml` (deploy-smoke's last steps), root `package.json` (the gate test joins `test:lint-rules`' `node --test` run, or gets its own script that CI runs)

**Interfaces:**
- Produces: `node scripts/zap-gate.mjs <report.json> <allow.json>`.
  - It exits 1 and prints each failing alert as `<riskdesc> <pluginid> <name>: <first instance URI>`, for every alert in the ZAP JSON report with `riskcode >= 2` (Medium or High) whose `pluginid` is not in the allow-list.
  - It exits 0 otherwise.
  - It also exits 1 when an allow-list entry has an empty `reason`, or matches no alert in the report, which keeps the list honest.
- Produces: `zap-allow.json`, an array of `{ "pluginid": string, "reason": string }`.

- [ ] **Step 1: Write the failing tests in `zap-gate.test.mjs`** (`node --test`, with small report fixtures inline):
  - `ZAP gate: a Medium alert fails`.
  - `ZAP gate: a Low alert passes`.
  - `ZAP gate: an allowed Medium passes`.
  - `ZAP gate: an allow-list entry without a reason fails`.
  - `ZAP gate: an allow-list entry that matches nothing fails`.
  - `ZAP gate: an empty report passes`.
- [ ] **Step 2: Run them and see them fail.** Run: `node --test scripts/zap-gate.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `zap-gate.mjs`.**
- [ ] **Step 4: Run them and see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Add the scan to `deploy-smoke`,** after the smoke, trace, guard and backup steps, so its requests don't eat the smoke script's sign-in budget.
  - Create a `zap` folder writable by the image's user.
  - Run the pinned ZAP image with `--network host` and `zap-baseline.py -t https://localhost -J zap.json -I`. `-I` keeps ZAP's own exit code from deciding, so the gate decides.
  - Run `node scripts/zap-gate.mjs zap/zap.json deploy/poc/zap-allow.json`.
  - Upload `zap/` as an artifact with `if: always()`.
- [ ] **Step 6: Run the scan against the smoke stack on the devbox**, with the target set to the devbox stack's HTTPS port. Expected: the gate either passes, or names Medium+ findings.
  - Fix each finding in the app or Caddy where that is the right answer: a missing header, a cookie flag.
  - Add an allow-list entry only for a finding that is wrong for this app, with a reason a reviewer can check. An example is a rule that flags the CSP's `style-src 'self'`.
  - List every fix and every allow-list entry in the report. Clean up the devbox afterwards.
- [ ] **Step 7: Commit.** `ci: OWASP ZAP baseline scan; Medium or higher blocks the merge`

---

## Not in this plan

- AWS WAF. The PRD leaves it out of the POC, and it comes with the move to Fargate.
- Replacing `AmazonSSMManagedInstanceCore`. The user hasn't decided, and it stays under the dedicated-account rule (I16).
- Shortening the PRD's $33 cost figure. It is a PRD edit for you, and the runbook carries the real figure.
- Load testing against the p95 target. The p95 alarm watches real use instead.
- An account-level activity screen (sign-ins and password changes), archived-item editing, and what unarchive restores. These are carried product decisions.
- The other Foundation follow-ups not named in "Sign-in hardening fixes": the passkey-id lockout, reset-link races, and transfer/delete concurrency. They stay listed.
- Applying any of this to AWS. You do that by the runbook, as with the infrastructure plan.
