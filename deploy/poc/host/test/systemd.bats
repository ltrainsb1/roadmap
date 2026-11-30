#!/usr/bin/env bats
load helpers

@test "the backup timer runs at 03:00 UTC and catches up after downtime" {
  grep -qx 'OnCalendar=\*-\*-\* 03:00:00 UTC' "$HOST_DIR/systemd/roadmap-backup.timer"
  grep -qx 'Persistent=true' "$HOST_DIR/systemd/roadmap-backup.timer"
}

@test "the patch timer runs at 04:00 UTC" {
  grep -qx 'OnCalendar=\*-\*-\* 04:00:00 UTC' "$HOST_DIR/systemd/roadmap-patch.timer"
}

@test "the patch service upgrades security fixes and reboots only when needed" {
  grep -q 'dnf -y upgrade --security --releasever=latest' "$HOST_DIR/systemd/roadmap-patch.service"
  grep -q 'dnf needs-restarting -r || systemctl reboot' "$HOST_DIR/systemd/roadmap-patch.service"
}

@test "docker waits for the data volume" {
  grep -qx 'RequiresMountsFor=/srv/mongo' "$HOST_DIR/systemd/docker-wait-for-data.conf"
}

@test "the backup service runs the installed script" {
  grep -q '^ExecStart=/opt/roadmap/bin/backup-mongo' "$HOST_DIR/systemd/roadmap-backup.service"
}

@test "the IMDS guard unit follows docker and runs the installed script" {
  u="$HOST_DIR/systemd/roadmap-imds-guard.service"
  grep -qx 'PartOf=docker.service' "$u"
  grep -qx 'WantedBy=docker.service' "$u"
  grep -qx 'Requires=docker.service' "$u"
  grep -qx 'After=docker.service' "$u"
  grep -qx 'Type=oneshot' "$u"
  grep -qx 'RemainAfterExit=yes' "$u"
  grep -qx 'ExecStart=/opt/roadmap/bin/imds-guard' "$u"
}

@test "NFR backups: the backup service runs backup-mongo and then verify-backup, as two ExecStart lines of a oneshot unit" {
  u="$HOST_DIR/systemd/roadmap-backup.service"
  grep -qx 'Type=oneshot' "$u"
  [ "$(grep -c '^ExecStart=' "$u")" -eq 2 ]
  [ "$(grep '^ExecStart=' "$u" | sed -n 1p)" = 'ExecStart=/opt/roadmap/bin/backup-mongo' ]
  [ "$(grep '^ExecStart=' "$u" | sed -n 2p)" = 'ExecStart=/opt/roadmap/bin/verify-backup' ]
}
