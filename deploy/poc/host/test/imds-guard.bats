#!/usr/bin/env bats
load helpers

setup() { setup_server; }

@test "NFR IMDS guard: allows exactly the four app addresses, then drops" {
  run "$HOST_DIR/imds-guard"
  [ "$status" -eq 0 ]
  rules=$(grep -F 'iptables -w -A ' "$STUB_LOG")
  expected='iptables -w -A ROADMAP-IMDS-NEW -s 10.254.253.10 -j RETURN
iptables -w -A ROADMAP-IMDS-NEW -s 10.254.254.10 -j RETURN
iptables -w -A ROADMAP-IMDS-NEW -s 10.254.253.11 -j RETURN
iptables -w -A ROADMAP-IMDS-NEW -s 10.254.253.12 -j RETURN
iptables -w -A ROADMAP-IMDS-NEW -j DROP'
  [ "$rules" = "$expected" ]
  # The jump goes in after the chain is complete, and the chain ends up under its real name.
  [ "$(grep -n -- '-j DROP' "$STUB_LOG" | cut -d: -f1)" -lt "$(grep -n -- '-I DOCKER-USER' "$STUB_LOG" | cut -d: -f1)" ]
  logged "iptables -w -I DOCKER-USER 1 -d 169.254.169.254/32 -j ROADMAP-IMDS-NEW"
  logged "iptables -w -E ROADMAP-IMDS-NEW ROADMAP-IMDS"
  [ -f "$STUB_STATE/chain_ROADMAP-IMDS" ]
  [ -f "$STUB_STATE/jump_ROADMAP-IMDS" ]
  [ ! -f "$STUB_STATE/chain_ROADMAP-IMDS-NEW" ]
}

@test "NFR IMDS guard: a second run leaves one jump and never opens the rules" {
  "$HOST_DIR/imds-guard"
  : > "$STUB_LOG"
  run "$HOST_DIR/imds-guard"
  [ "$status" -eq 0 ]
  # The new jump goes in before the old one comes out, and the old chain is emptied only after that.
  ins=$(grep -n -- '-I DOCKER-USER 1 -d 169.254.169.254/32 -j ROADMAP-IMDS-NEW' "$STUB_LOG" | cut -d: -f1)
  del=$(grep -n -- '-D DOCKER-USER -d 169.254.169.254/32 -j ROADMAP-IMDS$' "$STUB_LOG" | cut -d: -f1)
  flush=$(grep -n -- '-F ROADMAP-IMDS$' "$STUB_LOG" | cut -d: -f1)
  [ "$ins" -lt "$del" ]
  [ "$del" -lt "$flush" ]
  [ "$(grep -c -- '-A ROADMAP-IMDS-NEW' "$STUB_LOG")" -eq 5 ]
  [ -f "$STUB_STATE/chain_ROADMAP-IMDS" ]
  [ -f "$STUB_STATE/jump_ROADMAP-IMDS" ]
  [ ! -f "$STUB_STATE/jump_ROADMAP-IMDS-NEW" ]
  [ "$(find "$STUB_STATE" -name 'jump_*' | wc -l | tr -d ' ')" -eq 1 ]
}

@test "NFR IMDS guard: a failure while building keeps the rules that were live" {
  "$HOST_DIR/imds-guard"
  : > "$STUB_LOG"
  STUB_IPTABLES_FAIL_ON='-A ROADMAP-IMDS-NEW -j DROP' run "$HOST_DIR/imds-guard"
  [ "$status" -ne 0 ]
  [ -f "$STUB_STATE/chain_ROADMAP-IMDS" ]
  [ -f "$STUB_STATE/jump_ROADMAP-IMDS" ]
  not_logged "-D DOCKER-USER"
  not_logged "-X "
  not_logged "-I DOCKER-USER"
}

@test "NFR IMDS guard: a run stopped after the switch is finished by the next one" {
  "$HOST_DIR/imds-guard"
  : > "$STUB_LOG"
  # Fails on the rename, which comes last: the new chain is live under its temporary name.
  STUB_IPTABLES_FAIL_ON='-E ROADMAP-IMDS-NEW' run "$HOST_DIR/imds-guard"
  [ "$status" -ne 0 ]
  [ -f "$STUB_STATE/jump_ROADMAP-IMDS-NEW" ]
  run "$HOST_DIR/imds-guard"
  [ "$status" -eq 0 ]
  [ -f "$STUB_STATE/chain_ROADMAP-IMDS" ]
  [ -f "$STUB_STATE/jump_ROADMAP-IMDS" ]
  [ ! -f "$STUB_STATE/jump_ROADMAP-IMDS-NEW" ]
  [ ! -f "$STUB_STATE/chain_ROADMAP-IMDS-NEW" ]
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
