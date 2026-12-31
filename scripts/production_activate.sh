#!/usr/bin/env bash
set -euo pipefail
umask 077

# Never fall back to a fresh connection if a master disappears.
prod=(-o ControlPath="$RUNNER_TEMP/prod165.sock" -o ProxyCommand=false)
worker=(-o ControlPath="$RUNNER_TEMP/worker69.sock" -o ProxyCommand=false)
run_remote() { ssh "${prod[@]}" prod165 "$@"; }
run_worker() { ssh "${worker[@]}" worker69 "$@"; }
timing() { echo "[timing] $1: $((SECONDS - $2))s"; }
check_active() {
  local active
  active=$(run_remote sudo /usr/local/sbin/d4u-actions-deploy status | sed -n 's|^ACTIVE=/data/d4u_medusal/releases/||p')
  [[ "$active" == "${1:?}" ]] || { echo "::error::Unexpected active production release"; exit 1; }
}
check_baseline() {
  local args=(python3 -)
  if [[ "$1" == activate ]]; then args+=("$RELEASE_NAME"); fi
  run_remote "${args[@]}" < scripts/production_inventory.py |
    python3 -B scripts/production_guard.py "$1"
}

stage_worker() {
  local start=$SECONDS stage="/opt/d4u-medusa-worker/actions-stage/${STAGE_ID}"
  test -f "$RUNNER_TEMP/bundles/worker.tar.gz"
  run_worker mkdir -m 700 "$stage"
  scp "${worker[@]}" "$RUNNER_TEMP/bundles/worker.tar.gz" "worker69:$stage/"
  run_worker sudo /usr/local/sbin/d4u-worker-deploy stage --release "$RELEASE_NAME" --stage-id "$STAGE_ID"
  timing "69 upload and stage" "$start"
}

activate_worker() {
  status_field() {
    awk -F= -v key="$1" '$1 == key {print substr($0, length(key)+2); exit}' <<< "$2"
  }
  run_worker sudo /usr/local/sbin/d4u-worker-deploy activate --release "$RELEASE_NAME"
  status_out=$(run_worker sudo /usr/local/sbin/d4u-worker-deploy status)
  active=$(status_field ACTIVE "$status_out")
  svc_worker=$(status_field SVC_WORKER "$status_out")
  nrestarts=$(status_field WORKER_NRESTARTS "$status_out")
  [[ "$active" == "/opt/d4u-medusa-worker/releases/${RELEASE_NAME}" ]] ||
    { echo "::error::Unexpected active worker 69 release: ${active:-missing}"; exit 1; }
  [[ "$svc_worker" == active ]] ||
    { echo "::error::Worker 69 service is not active after activate: ${svc_worker:-missing}"; exit 1; }
  [[ "$nrestarts" == 0 ]] ||
    { echo "::error::Worker 69 reported non-zero restarts after activate: ${nrestarts:-missing}"; exit 1; }
  echo "Verified worker 69 active release: $RELEASE_NAME" >> "$GITHUB_STEP_SUMMARY"
  run_worker sudo /usr/local/sbin/d4u-worker-deploy gc --keep "$KEEP_RELEASES"
  run_worker sudo /usr/local/sbin/d4u-worker-deploy status
}

if [[ "$TARGETS" == worker ]]; then
  check_worker_baseline() {
    run_worker sudo /usr/local/sbin/d4u-worker-deploy status | sed -n 's/^ACTIVE=//p' |
      python3 -B scripts/production_guard.py "$1"
  }
  check_worker_baseline upload
  stage_worker
  check_worker_baseline activate
  activate_worker
  exit 0
fi

start=$SECONDS
check_baseline upload
timing "165 upload guard" "$start"
if [[ "$DEPLOY_BACKEND" == true ]]; then
  stage_worker &
  worker_pid=$!
  trap 'wait "$worker_pid" || true' EXIT
fi

start=$SECONDS
stage="/data/d4u_medusal/actions-stage/${STAGE_ID}"
IFS=, read -ra selected <<< "$TARGETS"
archives=()
for target in "${selected[@]}"; do
  archives+=("$RUNNER_TEMP/bundles/$target.tar.gz")
done
run_remote mkdir -m 700 "$stage"
scp "${prod[@]}" "${archives[@]}" "prod165:$stage/"
timing "165 upload" "$start"

start=$SECONDS
run_remote sudo /usr/local/sbin/d4u-actions-deploy assemble --release "$RELEASE_NAME" --targets "$TARGETS" --stage-id "$STAGE_ID"
timing "165 assemble" "$start"

# A failed stage must prevent both switches. Recheck main and live state after waiting.
if [[ "$DEPLOY_BACKEND" == true ]]; then
  start=$SECONDS
  wait "$worker_pid"
  trap - EXIT
  timing "69 stage wait" "$start"
fi
start=$SECONDS
check_baseline activate
timing "165 activation guard" "$start"
start=$SECONDS
run_remote sudo /usr/local/sbin/d4u-actions-deploy activate --release "$RELEASE_NAME" --targets "$TARGETS" --drain-seconds "$DRAIN_SECONDS"
timing "165 activate and drain" "$start"
start=$SECONDS
check_active "$RELEASE_NAME"
if [[ "$DEPLOY_BACKEND" == true ]]; then
  run_remote curl -fsS http://127.0.0.1:9055/health --max-time 30 -o /dev/null
  echo "- Backend health check passed on 165" >> "$GITHUB_STEP_SUMMARY"
fi
echo "Verified active release: $RELEASE_NAME ($TARGETS) at $GITHUB_SHA" >> "$GITHUB_STEP_SUMMARY"
if [[ "$DEPLOY_BACKEND" == true ]]; then
  timing "165 health" "$start"
  start=$SECONDS
  activate_worker
  timing "69 activate, health and gc" "$start"
  start=$SECONDS
fi
run_remote sudo /usr/local/sbin/d4u-actions-deploy gc --keep "$KEEP_RELEASES"
run_remote sudo /usr/local/sbin/d4u-actions-deploy status
timing "165 gc and status" "$start"
