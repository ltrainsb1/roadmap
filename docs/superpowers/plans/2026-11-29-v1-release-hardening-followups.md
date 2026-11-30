# v1 release hardening: decisions made and work left

This records what was decided while the [release hardening plan](2026-11-29-v1-release-hardening.md) was carried out, and what was found and left on purpose. Each task had its own review. Then came one whole-branch review, one fix wave and a re-review of that wave. Nothing was applied to AWS. You apply it with the runbook in `deploy/poc/README.md`.

## Decisions made during execution

Each of these is a choice the plan or the PRD didn't make, or a place where the plan turned out to be wrong. Change any of them and the code follows.

| # | Decision | Why | Cost if wrong |
| --- | --- | --- | --- |
| R1 | The profile E2E test checks the new name on the members page. | The header shows no name. | None. |
| R2 | The PDF service bundles only its tracing entry (`dist/tracing.js`) and keeps running its own source with type stripping. It doesn't name spans by route, and it calls the tracing shutdown through a small local helper. | The PDF service has no build step, and Node won't strip types inside `node_modules`, so it can't load `@roadmap/telemetry`'s source at run time. | PDF spans keep generic names, and there's a little duplication. |
| R3 | No outgoing HTTP spans are made in any service. Every span loses its error text, keeping only the exception type. The PDF service cuts snapshot link ids short, like the API. | The task review found an email address in the SES "Send emails again" call's URL. It also found full snapshot link ids in Playwright's in-process requests. | Calls to AWS show only as AWS SDK spans, without HTTP detail. |
| R4 | All new npm dependencies are exact versions. | Global Constraint. | None. |
| R5 | The CI check that traces carry no secrets never prints a value or a matching line. It waits for the smoke run's last span, with a 500 ms batch delay. | The repository is public, so CI logs are public. Without the wait, the check could finish before the last spans arrived. | None. |
| R6 | The metadata guard builds its rules in a new chain and switches the jump over before removing the old one. It uses `iptables -w`, and a deploy restarts the guard unit. | A re-run briefly left every container open. `enable --now` doesn't re-run a oneshot unit that is already active. | None. |
| R7 | `verify-backup` drops `restore_check` both before and after the restore. A failed drop fails the run and publishes no metric. | A leftover collection could hide one missing from the backup. | None. |
| R8 | The ZAP gate fails when the report has no site. "An empty report passes" means a reachable site with zero alerts. | A scan that never reached the site would otherwise pass the merge. | None. |
| R9 | MongoDB's log stays on the server (Docker's `local` driver, 5 × 10 MB). There are six CloudWatch log groups, not seven. | MongoDB's slow-query lines can hold query values, including email addresses and note text. These must not leave the server. | MongoDB's log is lost if the server is rebuilt. |
| R10 | CloudWatch gets its own unconditioned statement on both KMS keys. The runbook sends a test alarm to each topic. | AWS documents that statement without a condition. If CloudWatch doesn't send `aws:SourceAccount`, no alarm email would arrive. | None. |
| R11 | X-Ray timestamp validation is skipped with the collector's feature gate `exporter.awsxray.skiptimestampvalidation`, named on the server's collector command. CI starts the collector with both configs. | ADOT v0.51.0 has no `skip_timestamp_validation` key, and random W3C trace ids would otherwise be rejected. | If a later collector drops the gate, the collector won't start, and the CI step catches it. |
| R12 | Caddy strips `traceparent` and `tracestate` from requests to the API. Caddy gets 70 s to stop, and awslogs runs non-blocking with a 4 MB buffer. | Public clients shouldn't be able to force sampling. Caddy was killed after 10 s, before the API had drained. A slow CloudWatch Logs could otherwise stall the apps. | Log lines are dropped if the 4 MB buffer fills. |
| R13 | X-Ray isn't encrypted with the customer-managed key yet. | The writer's KMS rights can't be proven without AWS, and a wrong policy would silently drop every trace. | Traces are stored with X-Ray's default encryption for now. |
| R14 | Parked: CI's collector check could pass by mistake if reading the AWS override's command failed and returned nothing. | The job writes the settings files first, so it works as written. | A broken override could pass that one CI step. The deploy itself would still fail. |
| R15 | CI's metadata guard check counts any HTTP answer as "reached", and only curl's timeout (exit 28) as "blocked". | On GitHub the runner's metadata service answered 401, which the first version read as unreachable. | None. |

## Measured

- **Devbox smoke run:** the stack ran with the collector. `smoke.sh` passed 50 checks. The collector saw 260 spans from `roadmap-api` and `roadmap-worker`, and none held any of the run's 5 secrets.
- **Collector:** ADOT v0.51.0, pinned by digest (multi-arch, with linux/arm64). Trivy found no fixable HIGH or CRITICAL. Its peak memory was 132 MiB, against a 256 MiB limit.
- **Worker:** about 131 MiB with tracing, up from 50 MiB. The limit is still 256 MiB.
- **ZAP baseline:** run against the devbox stack, it found 8 alerts, none Medium or higher. The allow-list is empty. The first run found that a client sending no server name got a TLS error, which Caddy's `default_sni` now fixes.
- **Locally:** lint and typecheck pass. Unit tests: shared 121, telemetry 18, API 754, PDF 20, web 411. Node tests: 14 (lint rule and ZAP gate). Host-script bats: 91. Terraform test: 44. tflint and the Trivy config scan were clean when run in throwaway containers.

## Not verified

- **Anything on real AWS:** log delivery, the alarms, the test emails, the p95 statistic on a metric-filter metric (H4), the Route 53 health check, traces in X-Ray, and the CloudWatch agent's dimensions. The runbook's first-deploy checks cover each of these by hand.
- **The changed CI on GitHub:**
  - the new `deploy-smoke` steps (trace check, address check, metadata guard on the runner, verify-backup, collector config check, ZAP);
  - the new `lint-and-typecheck` step;
  - actionlint on the workflows.
  All of these ran only locally or on the devbox.
- **Upgrading an already-built server:** the first deploy of this release has to follow the runbook's upgrade steps (apply Terraform, then `down` once), because two networks' address settings changed.
- **The quarterly drill workflow:** it only runs from `main`, as with the deploy button.

## Needs your decision

- **Replace `AmazonSSMManagedInstanceCore`,** or keep the rule that the AWS account is used only for this (carried from the infrastructure plan).
- **Update the PRD's cost figure:** the POC is now about $65 a month (the 8 GB server, plus $4–6 for monitoring), not $33.
- **Encrypt X-Ray with the project key** once a live server can prove the permissions (R13).
- **Carried from earlier plans:** an account-level activity screen, archived-item editing, and what unarchive restores.

## Found and left for later

**Tracing**
- The test "a query is redacted even when the span has no path" only proves that `x=1` passes through.
- A failed worker pass doesn't mark its span as an error.
- `/api/files/local?token=` isn't redacted. It exists only in development and CI, and CI uses S3/MinIO.
- `tracing.ts` loads the OpenTelemetry modules even when tracing is off.

**CI checks**
- A `grep` that errors (exit 2) inside the secrets check counts as no match.
- The secrets file doesn't list the run's passwords or TOTP secret. Request bodies aren't traced.
- A High ZAP finding can be put on the allow-list, and no test covers one.
- The stale allow-list check could flake if the spider misses a passive finding.
- A test fixture labels a Low alert "Low (Medium)".
- The ZAP folder is `chmod 777`.

**Host scripts**
- On boot, containers start before the metadata guard runs. H6 accepts this.
- The guard's failure test is weak.
- `verify-backup`'s collection diff is only tested against a stub. CI covers only the case where everything matches.
- `verify-backup` echoes the restore output into the journal every night.
- It skips the first drop when no release is installed.
- It prints the "drop it by hand" message twice.
- A CloudWatch agent config that fails to load only warns. The disk alarms fire on missing data.

**Sign-in and profile**
- A failed step-up isn't written to the audit log.
- A correct recovery code is spent and counted as a failure if the account locks while it's being checked.
- The lint rule misses a nullable `Db` (`db?: Db`).
- The unit test named "passes axe" checks labels only. The real axe check runs in the E2E test.
- The Email line's label isn't tied to its value.

## Next plans

1. Apply the infrastructure with the runbook and run every first-deploy check, including the observability ones.
2. Run the team trial against the PRD's v1 exit criterion: four weeks running a real roadmap instead of the spreadsheet.
