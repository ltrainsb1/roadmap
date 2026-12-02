# Roadmap POC: how to run it

This is the runbook for the proof-of-concept server on AWS. You follow it once to set everything up. After that you use the later sections when something changes or breaks.

One server runs the whole app with Docker Compose. Terraform builds the AWS side. A GitHub workflow that you start by hand puts new versions on the server. Nothing deploys on its own.

Run every command from the repository root unless a step says otherwise. Replace anything in `<angle brackets>`.

## What you need

- An AWS account used for this POC and nothing else. The server's role has AWS's `AmazonSSMManagedInstanceCore` policy (for Session Manager and Run Command), which lets it read every SSM parameter in the account, not only the POC's own. In an account of its own, those are the only parameters there are.
- A Route 53 hosted zone that holds the domain you want to use.
- The AWS CLI, signed in as an administrator.
- Terraform 1.11 or newer.
- The `gh` CLI, signed in to GitHub with rights to change this repository's settings.

## Set it up

### 1. Create the state bucket

Terraform keeps its record of what it built in an S3 bucket. This step makes that bucket. It uses its own small state file on your machine (ignored by git).

```bash
terraform -chdir=deploy/poc/terraform/bootstrap init
terraform -chdir=deploy/poc/terraform/bootstrap apply
terraform -chdir=deploy/poc/terraform/bootstrap output -raw state_bucket
```

Write down the bucket name. If you use a region other than `us-east-1`, add `-var region=<region>` to the `apply`, and use the same region everywhere below.

### 2. Build the AWS side

Put your settings in a file, so later commands do not need them. The file is ignored by git. The secret version numbers are not in it. They are in `secret-versions.auto.tfvars`, which is committed (step 12).

```bash
cat > deploy/poc/terraform/terraform.tfvars <<'EOF'
domain         = "roadmap.example.com"
hosted_zone_id = "Z0123456789ABCDEFGHIJ"
alert_email    = "you@example.com"
EOF
```

The values in `terraform.tfvars`:

| Name | What it is |
| ---- | ---------- |
| `domain` | The host name the app is served on. |
| `hosted_zone_id` | The Route 53 hosted zone that holds the domain. |
| `alert_email` | Where alarm emails go (see "Alarms" under "Keep it running"). Use an address you read every day. |
| `github_repository` | Optional. Only if the repository is not `ltrainsb1/roadmap`. It is the repository as GitHub names it in the OIDC subject (see below). |
| `region` | Optional. Defaults to `us-east-1`. |
| `create_dmarc` | Optional. Defaults to `true`. |

After the apply, AWS sends a "Subscription Confirmation" email to `alert_email`. Click "Confirm subscription" in it. Until you do, no alarm email arrives. If `region` is not `us-east-1`, you get a second confirmation email, for the topic that carries the site-down alarm (Route 53 reports only in us-east-1). Click both.

If this repository lives under a different GitHub name than `ltrainsb1/roadmap`, set `github_repository` to the repository as GitHub names it in the deploy token's subject. Only that repository can deploy. Read it with:

```bash
gh api repos/<owner>/<name>/actions/oidc/customization/sub
```

If `use_immutable_subject` is `true`, use `sub_claim_prefix` without its leading `repo:`, for example `owner@123/name@456`. Otherwise use `<owner>/<name>`. The default is `ltrainsb1@12500159/roadmap@1463556004`, because this repository sends immutable subjects. With the wrong form, the deploy fails at "configure-aws-credentials" with `Not authorized to perform sts:AssumeRoleWithWebIdentity`.

Then start Terraform and build everything. Read the plan before you type `yes`.

```bash
terraform -chdir=deploy/poc/terraform init -backend-config=bucket=<state bucket> -backend-config=region=us-east-1
terraform -chdir=deploy/poc/terraform apply
```

Terraform points the domain at the server with an A record only. The POC is reached over IPv4 only, on purpose: Docker passes IPv6 connections to Caddy through its own proxy, so every IPv6 visitor would look like one address to Caddy and to the API's rate limits.

The server needs about five minutes after this to install Docker. Wait until AWS can reach it. This prints `Online` when it is ready:

```bash
aws ssm describe-instance-information \
  --filters "Key=InstanceIds,Values=$(terraform -chdir=deploy/poc/terraform output -raw instance_id)" \
  --query 'InstanceInformationList[0].PingStatus' --output text
```

### 3. Ask AWS to let SES send to everyone

A new SES account starts in the sandbox. In the sandbox, SES sends mail only to addresses you have verified, and only a few messages a day. Until AWS approves you, the app's notification emails reach nobody else.

Ask for production access. AWS usually answers in about a day.

```bash
aws sesv2 put-account-details \
  --production-access-enabled \
  --mail-type TRANSACTIONAL \
  --website-url https://roadmap.example.com \
  --use-case-description "Roadmap is a planning tool for teams. It sends notification emails to people who have an account: assignments, invitations and password setup links. Each email has an unsubscribe link, and the one-click unsubscribe header. Bounces and complaints come back to us through an SES configuration set, and we stop sending to those addresses automatically. We do not send marketing mail." \
  --contact-language EN
```

While you wait, you can verify your own address so you can test. Click the link AWS sends to it.

```bash
aws sesv2 create-email-identity --email-identity you@example.com
```

Check the request later:

```bash
aws sesv2 get-account --query ProductionAccessEnabled
```

### 4. Set up GitHub

The deploy workflow runs in a GitHub environment called `poc`. The AWS role you made in step 2 trusts that environment and nothing else. Create it, then set the six variables the workflow reads. They are repository variables, and none of them is secret.

```bash
gh api --method PUT repos/<owner>/<name>/environments/poc
tf="terraform -chdir=deploy/poc/terraform"
gh variable set AWS_REGION --body us-east-1
gh variable set POC_DEPLOY_ROLE_ARN --body "$($tf output -raw deploy_role_arn)"
gh variable set POC_INSTANCE_ID --body "$($tf output -raw instance_id)"
gh variable set POC_REGISTRY --body "$($tf output -raw registry)"
gh variable set POC_RELEASES_BUCKET --body "$($tf output -raw releases_bucket)"
gh variable set POC_DOMAIN --body roadmap.example.com
```

To make people approve each deploy, open the `poc` environment in the repository settings and add required reviewers.

### 5. Deploy

The workflow builds the four images for arm64, scans them with Trivy, pushes them, uploads the release bundle, tells the server to deploy it, and then checks the site from outside.

```bash
gh workflow run deploy-poc.yml --ref <branch>
gh run list --workflow deploy-poc.yml --limit 1
gh run watch
```

The first deploy is slow. ClamAV loads its virus signatures before it is healthy, and that takes about six minutes.

How a deploy ends:

- It passes: the new release is running and healthy.
- It fails and says it rolled back: the server went back to the release before. Read the output the job printed to see why.
- It fails and there was no earlier release (the very first deploy): the broken stack is left running so you can look at it. Fix the cause and run the workflow again.

The deploy waits (`up --wait`) for every service with a health check to be healthy, the trace collector included. A collector that can't start, for example because of a mistake in `deploy/poc/otel/xray.yaml` or a feature gate its release doesn't know, fails the deploy, and the deploy rolls back.

#### Upgrading a server built before the hardening release

A server that was set up before this release needs two things before its first deploy of it:

1. Apply Terraform first (`terraform -chdir=deploy/poc/terraform apply`). It makes the CloudWatch log groups and gives the server's role the rights to write to them, to publish metrics and to send traces. Without them, the containers can't start with the `awslogs` log driver, and the deploy fails.
2. Take the stack down once, by hand. This release gives the `default` and `proxy_api` networks fixed address ranges, and Docker can't change an existing network: Compose stops with an error that the network needs to be recreated. Open a session as in step 6, define `dc`, and run:

   ```bash
   dc down
   ```

   Never add `-v`: that deletes the volumes, Caddy's certificates among them. MongoDB's data is on the data disk and is not touched either way. Then run the deploy workflow. The site is down from `dc down` until the deploy is healthy.

You can run the outside check yourself at any time. It only reads.

```bash
scripts/post-deploy-check.sh https://roadmap.example.com
```

### 6. Create the first account

Open a shell on the server. There is no SSH. You go in through AWS Systems Manager.

```bash
aws ssm start-session --target "$(terraform -chdir=deploy/poc/terraform output -raw instance_id)"
```

Inside the session, become root and define a short helper for Docker Compose. The server runs the stack with exactly these arguments. This helper is used in later steps too.

```bash
sudo -i
release=$(cat /opt/roadmap/current)
cd /opt/roadmap/releases/$release
dc() { RELEASE=$release docker compose -p roadmap-poc -f deploy/poc/docker-compose.yml -f deploy/poc/docker-compose.aws.yml --env-file /run/roadmap/compose.env "$@"; }
```

If `/run/roadmap/compose.env` is missing (this happens after a reboot, until the next deploy), make it first:

```bash
/opt/roadmap/bin/render-env "$release"
```

Now create the first account:

```bash
dc exec -T api node dist/cli/bootstrap.js --tenant "<name>" --email <address> --name "<name>"
```

It prints a setup link. Open it in a browser and choose a password and set up an authenticator app. The link works once. Type `exit` twice to leave the session.

### 7. Check it by hand

The script in step 5 cannot do these. They need a signed-in user. Do all of them once after the first deploy, and after any change to the AWS setup.

1. Sign in with the account from step 6.
2. Upload a file to an item, then download it. The download must open the file from S3. If you see an XML error page from `amazonaws.com`, the server's S3 or KMS rights are wrong. Check the files bucket and the server role in `deploy/poc/terraform/iam.tf`.
3. Make a PDF of a snapshot (share a roadmap, then print it to PDF).
4. Turn on a calendar feed and subscribe to it in a calendar app.
5. Assign an item to a person whose address is verified in SES (see step 3 for the sandbox). One notification email must arrive. Click its "Turn off these emails" link, press the button, and check you see "Emails are off."
6. Check that only the API, worker and collector can reach the server's AWS credentials. On the server, ask for a metadata token from a throwaway container on the stack's network:

   ```
   sudo docker run --rm --network roadmap-poc_default curlimages/curl:8.11.1@sha256:c1fe1679c34d9784c1b0d1e5f62ac0a79fca01fb6377cdd33e90473c6f9f9a69 -m 5 -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60'; echo "curl exit code: $?"
   ```

   The guard works if this ends with `curl exit code: 28` (timed out). Any other result, such as a token or a different exit code (6 or 7 means the container couldn't start the request at all), means the check didn't test the guard. Then ask from the API. It must print `200`, and never the token:

   ```
   sudo docker exec roadmap-poc-api-1 node -e 'fetch("http://169.254.169.254/latest/api/token", { method: "PUT", headers: { "X-aws-ec2-metadata-token-ttl-seconds": "60" } }).then((r) => console.log(r.status))'
   ```

   Then run `sudo systemctl restart docker` and wait for the stack to come back. `sudo iptables -S ROADMAP-IMDS` must show the four allowed addresses and then the drop. If the rules are missing, look at `systemctl status roadmap-imds-guard`.

## Keep it running

### Alarms

Every alarm emails `alert_email` when it fires and again when it recovers. Do these checks once after the first deploy:

1. `aws cloudwatch list-metrics --namespace CWAgent` shows two `disk_used_percent` metrics, one for `/` and one for `/srv/mongo`. Each must have exactly the dimensions `path` and `fstype`. If a metric has more, such as `device`, the disk alarms never see data and stay in "alarm", because they treat missing data as bad.
2. Make a few requests to the site, wait about 15 minutes, then open the `roadmap-poc-api-p95` alarm in the CloudWatch console. It must show a p95 value. If it says "insufficient data" and mentions percentile support, CloudWatch doesn't support percentiles on this metric-filter metric, and the slow-API alarm needs a different design (decision H4 in the hardening plan).
3. `roadmap-poc-site-down` is "OK" (in us-east-1).
4. `roadmap-poc-backup-missing` is in "alarm" until the first verified backup. It turns "OK" after the first night's 03:00 run.
5. Check that an alarm can send its email. The alerts topic is encrypted, and CloudWatch needs the KMS key to publish to it. If it can't, the alarm changes state but no email is sent, and nothing else tells you. After you have confirmed the subscription (or both, outside us-east-1), set two alarms to "alarm" by hand:

   ```bash
   aws cloudwatch set-alarm-state --alarm-name roadmap-poc-api-5xx --state-value ALARM --state-reason test
   aws cloudwatch set-alarm-state --alarm-name roadmap-poc-site-down --state-value ALARM --state-reason test --region us-east-1
   ```

   An alarm email must arrive for each within a few minutes. Each alarm goes back to "OK" by itself at its next evaluation (a few minutes), and an "OK" email follows. If no email comes, open the alarm's history in the CloudWatch console: a failed action shows there with the reason.
6. Check that traces reach X-Ray. Use the site for a minute (only about 1 request in 20 is traced), then:

   ```bash
   aws xray get-trace-summaries --start-time $(date -u -d '-10 min' +%s) --end-time $(date -u +%s) \
     --query 'TraceSummaries[].ServiceIds[].Name' --output text
   ```

   It must list `roadmap-api`. On a Mac, use `$(date -u -v-10M +%s)` for the start time. If it lists nothing, read the collector's log group, `/roadmap-poc/otel-collector`.

| Alarm | It means | Check first |
| ----- | -------- | ----------- |
| `roadmap-poc-api-5xx` | The API answered with a server error 5 or more times in 5 minutes. | The `/roadmap-poc/api` log group in CloudWatch Logs. Search for `{ $.res.statusCode >= 500 }`. Then the traces in X-Ray. |
| `roadmap-poc-api-p95` | The slowest 5% of API requests took over 500 ms, for 15 minutes in a row. | The same log group, looking at `responseTime`. Then memory and CPU on the server, and whether a backup or a PDF job was running. |
| `roadmap-poc-site-down` | Route 53 could not get `/api/health` over HTTPS for 2 minutes. | Open the site yourself. If it fails, connect with SSM, run `sudo docker ps`, and read the `/roadmap-poc/caddy` log group. Check that the Elastic IP is still on the server. |
| `roadmap-poc-backup-missing` | No verified backup in 26 hours. | `journalctl -u roadmap-backup.service -n 100` on the server. It includes the `verify-backup` output (steps 8 and 9). |
| `roadmap-poc-disk-root` | The 30 GB root disk is over 80% full. | `sudo du -xh / --max-depth=2 \| sort -h \| tail`. Look at `/srv/mongo-backup`, Docker's images and `/var/log`. |
| `roadmap-poc-disk-data` | The data disk (`/srv/mongo`) is over 80% full. | The size of MongoDB's data. Plan more space: grow the volume (step 10), then the file system. |

### Logs

Each service logs to its own CloudWatch Logs group, `/roadmap-poc/<service>`: `api`, `worker`, `pdf`, `caddy`, `clamav` and `otel-collector`. They are kept 30 days. If CloudWatch can't keep up, Docker drops log lines rather than slowing the app down.

MongoDB's log is the exception. It stays on the server, because its slow-query lines can hold values from the queries, such as email addresses and note text. Docker keeps the last 50 MB of it (5 files of 10 MB). Read it in a session on the server:

```bash
sudo docker logs --since 1h roadmap-poc-mongo-1
```

### 8. Times and what is kept

Every time below is UTC.

| Time  | What runs |
| ----- | --------- |
| 03:00 | The backup timer dumps MongoDB to the backup bucket (`mongo/<date>.archive.gz`), and then `verify-backup` restores that dump into a scratch database and checks it (step 9). It writes the dump to `/srv/mongo-backup` first, which is on the root disk, and removes it after the upload. |
| 04:00 | The patch timer installs Amazon Linux security updates. It may reboot the server. After a reboot, MongoDB and the app start again by themselves. |
| 05:00 | Data Lifecycle Manager snapshots the data volume. |

Backups and snapshots are kept for 14 days.

If a nightly job failed, it shows up here:

```bash
systemctl --failed
journalctl -u roadmap-backup.service -n 50
```

Docker keeps its sign-in token for the image registry in `/root/.docker/config.json`. The token lasts 12 hours. Every deploy signs in again, so you never refresh it by hand. If you pull an image by hand and get a sign-in error, run a deploy.

### 9. Restore a backup

This puts one night's dump back into MongoDB. List what exists:

```bash
aws s3 ls s3://$(terraform -chdir=deploy/poc/terraform output -raw backup_bucket)/mongo/
```

Open a session as in step 6. First restore into a spare database and look at it. This leaves the live data alone:

```bash
/opt/roadmap/bin/restore-mongo 2026-11-25 --to roadmap_restore_check
```

To replace the live data (it drops and rewrites the collections it restores):

```bash
/opt/roadmap/bin/restore-mongo 2026-11-25
```

#### Every night's backup is checked

Right after `backup-mongo`, the same service runs `verify-backup`. It restores that night's dump into a scratch database called `restore_check`, then checks that:

- mongorestore restored at least 1 document and reports `0 document(s) failed to restore`;
- every collection of the live database also exists in `restore_check`.

It drops `restore_check` when it ends, whatever the result. Only when both checks pass does it publish the CloudWatch metric `Roadmap/POC` / `BackupVerified` with the value 1. The "backup missed" alarm fires when no verified backup has been published for 26 hours, so a dump that uploaded but can't be restored raises the alarm too.

If a check fails, the backup service shows as failed and no metric is published:

```bash
systemctl status roadmap-backup.service
journalctl -u roadmap-backup.service -n 100
```

Lines from the check start with `verify-backup:`. To run it by hand for a night (default: today, UTC): `/opt/roadmap/bin/verify-backup 2026-11-25`. If `restore_check` is left behind (the log says it could not drop it), remove it with `mongosh` as root in the mongo container: `db.getSiblingDB("restore_check").dropDatabase()`.

#### The quarterly restore drill

The dump check does not cover the data volume. On the 1st of January, April, July and October a scheduled workflow (`.github/workflows/restore-drill.yml`) opens a GitHub issue, "Quarterly restore drill", from `deploy/poc/restore-drill.md`. Work through its checklist: restore the data volume from the newest snapshot by step 10, time it against the 4-hour recovery time target, check that sign-in and a roadmap work, and fix anything in this runbook that was wrong. GitHub runs scheduled workflows only from the default branch. You can also start the drill any time from the Actions tab.

### 10. Restore the whole data volume from a snapshot

Use this when the data volume is damaged or lost. It goes back to the snapshot's moment, up to a day of data.

1. Find the snapshot you want:

   ```bash
   aws ec2 describe-snapshots --owner-ids self \
     --filters Name=tag:Snapshot,Values=roadmap-poc-data \
     --query 'sort_by(Snapshots,&StartTime)[-5:].[SnapshotId,StartTime]' --output table
   ```

2. In a session on the server (step 6), stop the stack, stop Docker and unmount the volume. Docker must be stopped first: its unit (`docker.service`, through the drop-in `wait-for-data.conf`) has `RequiresMountsFor=/srv/mongo`, so systemd would otherwise stop it for you at the unmount, and you would start it by hand later. Stopping `docker.socket` as well keeps a Docker command from starting it again in between.

   ```bash
   dc down
   systemctl stop docker docker.socket
   umount /srv/mongo
   ```

3. Detach the old volume, then make a new one from the snapshot in the same zone. The new volume must carry the same `Snapshot` tag so the daily snapshots keep covering it.

   ```bash
   tf="terraform -chdir=deploy/poc/terraform"
   instance=$($tf output -raw instance_id)
   old=$(aws ec2 describe-volumes --filters Name=tag:Name,Values=roadmap-poc-data --query 'Volumes[0].VolumeId' --output text)
   zone=$(aws ec2 describe-volumes --volume-ids "$old" --query 'Volumes[0].AvailabilityZone' --output text)
   aws ec2 detach-volume --volume-id "$old"
   aws ec2 wait volume-available --volume-ids "$old"
   new=$(aws ec2 create-volume --snapshot-id <snapshot id> --availability-zone "$zone" --volume-type gp3 \
     --tag-specifications 'ResourceType=volume,Tags=[{Key=Name,Value=roadmap-poc-data},{Key=Snapshot,Value=roadmap-poc-data},{Key=Project,Value=roadmap},{Key=Environment,Value=poc}]' \
     --query VolumeId --output text)
   aws ec2 wait volume-available --volume-ids "$new"
   aws ec2 attach-volume --volume-id "$new" --instance-id "$instance" --device /dev/sdf
   aws ec2 wait volume-in-use --volume-ids "$new"
   ```

4. Back in the session, mount it, start Docker, and run the deploy script for the release that was running. The file system keeps the same ID as the snapshot, so the `fstab` line still works. Do not use a bare `docker compose up` here. The images are always pulled, and the registry sign-in lasts only 12 hours, so the pull would fail on a server that has not deployed lately. After a reboot, `/run/roadmap/compose.env` is gone too. The deploy script checks the mount, makes the settings files again, signs in to the registry, starts the stack and waits until it is healthy.

   ```bash
   mount /srv/mongo
   systemctl start docker
   release=$(cat /opt/roadmap/current)
   /opt/roadmap/releases/$release/deploy/poc/host/deploy "$release"
   ```

5. Tell Terraform about the new volume, so the next `apply` does not try to put the old one back.

   ```bash
   $tf state rm aws_volume_attachment.data aws_ebs_volume.data
   $tf import aws_ebs_volume.data "$new"
   $tf import aws_volume_attachment.data "/dev/sdf:$new:$instance"
   $tf plan
   ```

   The plan should show no changes, or only tags. Keep the old volume for a few days, then delete it with `aws ec2 delete-volume --volume-id "$old"`.

### 11. The server does not come back after a reboot

The data volume is mounted by `fstab` with no `nofail`, on purpose. If the volume is not there at boot, the server stops in emergency mode instead of starting MongoDB on the root disk (which would look like an empty database).

How to tell it happened:

- The site is down after a reboot, and the instance shows as running with passing status checks, but it does not appear in Systems Manager (`aws ssm describe-instance-information` does not list it, or says `ConnectionLost`). Emergency mode stops before the SSM agent starts.
- The EC2 serial console shows `You are in emergency mode`.

To fix it, first check in the EC2 console (or with `aws ec2 describe-volumes`) that the data volume is attached as `/dev/sdf`. If it is not, attach it:

```bash
aws ec2 attach-volume --volume-id <data volume id> --instance-id <instance id> --device /dev/sdf
```

Then reboot the instance. If it is attached and the server still stops, use the EC2 serial console (it must be allowed for the account) to read the error and fix `/etc/fstab`. If the console is not available, stop the instance, move its root volume to a helper instance, fix `/etc/fstab` there, and move it back.

### 12. Rotate secrets

Three secrets can be rotated. They live in SSM Parameter Store and Terraform generates them. Each has a version number in `deploy/poc/terraform/secret-versions.auto.tfvars`. Terraform loads that file by itself, and it is committed to git. Raising a number writes a new random value for that secret only. A deploy then reads it.

A version only ever goes up. The file is in git, so a fresh clone has the right numbers. Raise a number in that file and commit it. A lower number counts as a change too, and Terraform would write a new password that no longer matches MongoDB (or, for the unsubscribe key, break every link already sent).

**Never rotate `totp-enc-key`.** It encrypts every person's authenticator secret. A new key makes every enrolled authenticator unreadable, and everyone is locked out of two-step sign-in. It is not in the version map for that reason.

**The unsubscribe key.** Raise it, apply, deploy. Every unsubscribe link in an email already sent stops working.

Change `"unsubscribe-key" = 1` to `2` in `deploy/poc/terraform/secret-versions.auto.tfvars`, then:

```bash
terraform -chdir=deploy/poc/terraform apply
git add deploy/poc/terraform/secret-versions.auto.tfvars
git commit -m "chore(infra): rotate the unsubscribe key"
gh workflow run deploy-poc.yml --ref <branch>
```

**A MongoDB password.** Changing the value in SSM does not change the password inside MongoDB, so you change both. The new value is only known once Terraform has written it, so the steps are below. Plan for a short break, from the moment MongoDB's password changes until the deploy in step 3 finishes, a few minutes. In that time:

- After the app user's password changes, every new database connection from the API and the worker fails to sign in. People may see errors.
- After the root user's password changes, the MongoDB health check (which still uses the old root password) turns unhealthy, and a backup that starts then fails.

That is why step 3 runs the deploy script on the server in the same session, and not the workflow, which can wait for a reviewer.

1. Raise the number for `mongo-app-password` (or `mongo-root-password`) in `secret-versions.auto.tfvars`, then apply and commit. Nothing breaks yet, because the running containers keep their old values.

   ```bash
   terraform -chdir=deploy/poc/terraform apply
   git add deploy/poc/terraform/secret-versions.auto.tfvars
   git commit -m "chore(infra): rotate a MongoDB password"
   ```

2. Open a session as in step 6. Read the new value and set it as that user's password in MongoDB. The command signs in with the old root password that is still inside the running container. For the app user:

   ```bash
   new=$(aws ssm get-parameters-by-path --path /roadmap/poc/ --with-decryption --region us-east-1 \
     --query "Parameters[?Name=='/roadmap/poc/mongo-app-password'].Value" --output text)
   dc exec -T -e NEW="$new" mongo bash -c 'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "db.getSiblingDB(process.env.MONGO_DB).changeUserPassword(\"roadmap_app\", process.env.NEW)"'
   ```

   For the root user, read `/roadmap/poc/mongo-root-password` instead, and use this command:

   ```bash
   dc exec -T -e NEW="$new" mongo bash -c 'mongosh --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "db.getSiblingDB(\"admin\").changeUserPassword(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.NEW)"'
   ```

3. In the same session, right after the last command, run the deploy script for the release that is running. It makes the settings files again from SSM, signs in to the registry, recreates the containers whose settings changed, and waits until they are healthy. This ends the break.

   ```bash
   release=$(cat /opt/roadmap/current)
   /opt/roadmap/releases/$release/deploy/poc/host/deploy "$release"
   ```

### 13. Upgrade Docker Compose on the live server

The Compose version is pinned in `deploy/poc/terraform/ec2.tf` (`compose_version` and `compose_sha256`). That only shapes a new server. User data runs once, and Terraform ignores changes to it, so editing those lines does not touch the live server. On the live server it is a host step: download, check the SHA-256, install.

Pick a release at least two weeks old. Open a session as in step 6, then:

```bash
version=v5.7.0
cd "$(mktemp -d)"
curl -fsSL -o docker-compose "https://github.com/docker/compose/releases/download/$version/docker-compose-linux-aarch64"
curl -fsSL -o docker-compose.sha256 "https://github.com/docker/compose/releases/download/$version/docker-compose-linux-aarch64.sha256"
cat docker-compose.sha256
sha256sum docker-compose
```

The two hashes must be the same. If they are, install it:

```bash
install -D -m 0755 docker-compose /usr/libexec/docker/cli-plugins/docker-compose
docker compose version
```

Then update `compose_version` and `compose_sha256` in `ec2.tf` to match, so a replacement server gets the same version.

## Cost and tearing down

### 14. What it costs

At list prices, per month:

| Item | About |
| ---- | ----- |
| t4g.large server (2 vCPU, 8 GB) | $49 |
| 50 GB of gp3 disk (30 GB root, 20 GB data) | $4 |
| Public IPv4 address | $3.65 |
| KMS key | $1 (a second one, $1 more, if `region` is not `us-east-1`) |
| Monitoring: the health check, six alarms, five custom metrics, logs and traces | about $4 to $6 |
| S3, ECR, SES and Route 53 | a few dollars |

The monitoring row, at us-east-1 list prices (Route 53, CloudWatch and X-Ray pricing pages, November 2026):

- Route 53 health check on an AWS endpoint, $0.50, plus $1.00 for HTTPS: $1.50.
- Six standard alarms at $0.10: $0.60.
- Five custom metrics at $0.30 (`disk_used_percent` for two disks from the agent, `ApiServerErrors` and `ApiResponseTime` from the two metric filters, and `BackupVerified`): $1.50.
- The agent's PutMetricData calls, one a minute, at $0.01 per 1,000: about $0.45.
- Log ingestion at $0.50 per GB and storage at $0.03 per GB-month. At POC traffic that is 0.5 to 2 GB a month: $0.25 to $1.05.
- X-Ray at $5 per million traces. 5% of 20,000 requests a day, plus 5% of the worker's passes, is about 35,000 traces a month: about $0.20.

The free tier (10 alarms, 10 custom metrics, 1 million API requests, 5 GB of logs and 100,000 traces a month) would bring this row to under $2 while it applies. The volumes are estimates for a small team; more traffic mostly adds logs.

That is about $65 a month. The PRD said $33. The difference is the larger server, which the memory measurements called for (ClamAV and Chromium can reach 4.5 GiB together), and the charge AWS now makes for every public IPv4 address.

### 15. Tear it down

A plain `terraform destroy` stops on purpose. The data volume has `prevent_destroy`, and the server has termination protection, so nobody deletes the database by accident. The buckets are not emptied for you either.

Only do this when you are sure. It deletes the data.

1. Keep what you need. Run a backup now (`systemctl start roadmap-backup.service` in a session) and copy the file out of the backup bucket.
2. Empty the three buckets (files, backups, releases). They keep old versions, so delete those too. Run this once for each bucket and repeat it if the bucket held more than 1000 objects:

   ```bash
   bucket=<bucket name>
   aws s3api list-object-versions --bucket "$bucket" --output json \
     --query '{Objects: [Versions, DeleteMarkers][][].{Key: Key, VersionId: VersionId}}' > /tmp/versions.json
   aws s3api delete-objects --bucket "$bucket" --delete file:///tmp/versions.json
   ```

3. Delete the images. The repositories are not set to delete with images in them:

   ```bash
   for name in api pdf caddy clamav; do aws ecr delete-repository --repository-name "roadmap-poc-$name" --force; done
   ```

4. In `deploy/poc/terraform/ec2.tf`, delete the `prevent_destroy = true` line in `aws_ebs_volume.data`, and change `disable_api_termination` to `false`. Then apply that change, and destroy.

   ```bash
   terraform -chdir=deploy/poc/terraform apply
   terraform -chdir=deploy/poc/terraform destroy
   ```

5. Delete what Terraform did not make: the snapshots that Data Lifecycle Manager took (find them with the command in step 10) with `aws ec2 delete-snapshot --snapshot-id <id>`. The KMS key is not deleted at once. AWS schedules it for deletion in 30 days and bills it until then.
6. Last, empty and destroy the state bucket the same way as in step 2 of this list, using the bucket from step 1 and `terraform -chdir=deploy/poc/terraform/bootstrap destroy`. If `destroy` refuses because the bucket has versions, empty it first.
