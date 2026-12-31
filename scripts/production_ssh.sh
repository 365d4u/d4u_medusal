#!/usr/bin/env bash
# Each master authenticates in its own step. Later commands use only its socket.
set -euo pipefail
umask 077
host=${1:?}
key="$RUNNER_TEMP/$host.key"
known="$RUNNER_TEMP/$host.known_hosts"
log="$RUNNER_TEMP/$host.ssh.log"
trap 'rm -f "$key" "$known" "$log"' EXIT
printf '%s\n' "${SSH_KEY:?}" > "$key"
printf '%s\n' "${SSH_KNOWN_HOSTS:?}" > "$known"
unset SSH_KEY SSH_KNOWN_HOSTS
chmod 600 "$key" "$known"
# Detach the master from the Actions step output pipes.
ssh -Nf -o ControlMaster=yes -S "$RUNNER_TEMP/$host.sock" \
  -i "$key" -p "${SSH_PORT:?}" -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="$known" -o IdentitiesOnly=yes -o BatchMode=yes \
  -o ConnectTimeout=15 "${SSH_USER:?}@${SSH_HOST:?}" > /dev/null 2>"$log" || {
    status=$?
    cat "$log" >&2
    exit "$status"
  }
