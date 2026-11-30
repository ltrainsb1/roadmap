#!/usr/bin/env bats
load helpers

setup() {
  setup_server
  make_release rel-now
  echo rel-now > "$ROADMAP_ROOT/current"
  printf "BACKUP_BUCKET='roadmap-backups-bucket'\nMONGO_DB='roadmap'\n" > "$ROADMAP_ENV_DIR/compose.env"
  TODAY=$(date -u +%F)
  mkdir -p "$STUB_S3_DIR/roadmap-backups-bucket/mongo"
  printf 'ARCHIVE-BYTES' > "$STUB_S3_DIR/roadmap-backups-bucket/mongo/$TODAY.archive.gz"
}

# The scratch database is dropped by a mongosh call in the mongo container.
dropped() { grep 'mongosh' "$STUB_LOG" | grep -q 'dropDatabase'; }

@test "NFR backups: a good restore publishes BackupVerified" {
  run "$HOST_DIR/verify-backup"
  [ "$status" -eq 0 ]
  restore=$(grep mongorestore "$STUB_LOG")
  contains "$restore" '--nsTo "$1.*" --username'
  contains "$restore" "restore restore_check"
  logged "aws s3 cp s3://roadmap-backups-bucket/mongo/$TODAY.archive.gz"
  logged "aws cloudwatch put-metric-data --namespace Roadmap/POC --metric-name BackupVerified --value 1 --unit Count"
  dropped
  # The collection check runs as root in the mongo container.
  check=$(grep mongosh "$STUB_LOG" | grep -v dropDatabase)
  contains "$check" "exec -T -u root mongo"
  contains "$output" "verify-backup:"
}

@test "NFR backups: it verifies the date it is given" {
  printf 'OLD' > "$STUB_S3_DIR/roadmap-backups-bucket/mongo/2026-11-24.archive.gz"
  run "$HOST_DIR/verify-backup" 2026-11-24
  [ "$status" -eq 0 ]
  logged "aws s3 cp s3://roadmap-backups-bucket/mongo/2026-11-24.archive.gz"
  logged "aws cloudwatch put-metric-data"
}

@test "NFR backups: a failed restore publishes nothing, fails, and still drops restore_check" {
  STUB_RESTORE_FAIL=1 run "$HOST_DIR/verify-backup"
  [ "$status" -ne 0 ]
  not_logged "put-metric-data"
  dropped
}

@test "NFR backups: a missing backup publishes nothing, fails, and still drops restore_check" {
  rm "$STUB_S3_DIR/roadmap-backups-bucket/mongo/$TODAY.archive.gz"
  run "$HOST_DIR/verify-backup"
  [ "$status" -ne 0 ]
  not_logged "put-metric-data"
  dropped
}

@test "NFR backups: zero documents restored fails" {
  STUB_RESTORE_SUMMARY="0 document(s) restored successfully. 0 document(s) failed to restore." run "$HOST_DIR/verify-backup"
  [ "$status" -ne 0 ]
  contains "$output" "verify-backup:"
  not_logged "put-metric-data"
  dropped
}

@test "NFR backups: no summary at all fails" {
  STUB_RESTORE_SUMMARY="" run "$HOST_DIR/verify-backup"
  [ "$status" -ne 0 ]
  not_logged "put-metric-data"
}

@test "NFR backups: failed documents fail" {
  STUB_RESTORE_SUMMARY="5 document(s) restored successfully. 2 document(s) failed to restore." run "$HOST_DIR/verify-backup"
  [ "$status" -ne 0 ]
  not_logged "put-metric-data"
  dropped
}

@test "NFR backups: a collection missing from restore_check fails" {
  STUB_MISSING_COLLECTIONS="projects" run "$HOST_DIR/verify-backup"
  [ "$status" -ne 0 ]
  contains "$output" "projects"
  not_logged "put-metric-data"
  dropped
}

@test "NFR backups: ROADMAP_METRICS=off skips the metric" {
  ROADMAP_METRICS=off run "$HOST_DIR/verify-backup"
  [ "$status" -eq 0 ]
  not_logged "put-metric-data"
  dropped
}

@test "NFR backups: a bad date is a usage error (exit 2)" {
  run "$HOST_DIR/verify-backup" ../../etc/passwd
  [ "$status" -eq 2 ]
  contains "$output" "usage"
  not_logged "put-metric-data"
  not_logged mongorestore
}

@test "NFR backups: too many arguments is a usage error (exit 2)" {
  run "$HOST_DIR/verify-backup" 2026-11-24 extra
  [ "$status" -eq 2 ]
}

@test "NFR backups: a failed metric put fails the run" {
  STUB_METRIC_FAIL=1 run "$HOST_DIR/verify-backup"
  [ "$status" -ne 0 ]
}
