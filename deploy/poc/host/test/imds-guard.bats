#!/usr/bin/env bats
load helpers

setup() { setup_server; }

@test "NFR IMDS guard: allows exactly the four app addresses, then drops" {
  run "$HOST_DIR/imds-guard"
  [ "$status" -eq 0 ]
  rules=$(grep -F 'iptables -A ROADMAP-IMDS' "$STUB_LOG")
  expected='iptables -A ROADMAP-IMDS -s 10.254.253.10 -j RETURN
iptables -A ROADMAP-IMDS -s 10.254.254.10 -j RETURN
iptables -A ROADMAP-IMDS -s 10.254.253.11 -j RETURN
iptables -A ROADMAP-IMDS -s 10.254.253.12 -j RETURN
iptables -A ROADMAP-IMDS -j DROP'
  [ "$rules" = "$expected" ]
  logged "iptables -I DOCKER-USER 1 -d 169.254.169.254/32 -j ROADMAP-IMDS"
}

@test "NFR IMDS guard: a second run leaves one jump" {
  "$HOST_DIR/imds-guard"
  : > "$STUB_LOG"
  run "$HOST_DIR/imds-guard"
  [ "$status" -eq 0 ]
  logged "iptables -C DOCKER-USER -d 169.254.169.254/32 -j ROADMAP-IMDS"
  not_logged "iptables -I DOCKER-USER"
  not_logged "iptables -N"
  # The chain is flushed, then filled again, in that order.
  [ "$(grep -n 'iptables -F ROADMAP-IMDS' "$STUB_LOG" | cut -d: -f1)" -lt "$(grep -n 'iptables -A ROADMAP-IMDS' "$STUB_LOG" | head -1 | cut -d: -f1)" ]
  [ "$(grep -c 'iptables -A ROADMAP-IMDS' "$STUB_LOG")" -eq 5 ]
}

@test "NFR IMDS guard: an iptables failure fails the script" {
  STUB_IPTABLES_FAIL=1 run "$HOST_DIR/imds-guard"
  [ "$status" -ne 0 ]
}

@test "NFR IMDS guard: the allowed addresses match the Compose file" {
  compose=$(sed -n 's/^ *ipv4_address: *//p' "$POC_DIR/docker-compose.yml" | sort)
  script=$(sed -n 's/^allowed=(\(.*\))$/\1/p' "$HOST_DIR/imds-guard" | tr ' ' '\n' | sort)
  [ -n "$compose" ]
  [ "$compose" = "$script" ]
}
