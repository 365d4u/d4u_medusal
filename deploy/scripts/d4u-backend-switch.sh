#!/usr/bin/env bash
# Install as /usr/local/sbin/d4u-backend-switch after the one-time 9055 handoff.
set -euo pipefail
umask 022
die() { printf 'd4u-backend-switch: %s\n' "$*" >&2; exit 1; }
usage() { die "usage: d4u-backend-switch <release-dir> [--drain-seconds 15] [--slot 9057|9058]"; }

slots=${D4U_SLOTS_DIR:-/data/d4u_medusal/slots}
upstream=${D4U_UPSTREAM_CONF:-/etc/nginx/conf.d/d4u-medusa-backend-upstream.conf}
lock=${D4U_LOCK_FILE:-/run/d4u-backend-switch.lock}
meminfo=${D4U_MEMINFO:-/proc/meminfo}
minimum=${D4U_BACKEND_MIN_AVAIL_MIB:-600}
health_timeout=${D4U_BACKEND_HEALTH_TIMEOUT:-45}
drain=${DRAIN_SECONDS:-15}
requested=
[[ $# -gt 0 && $1 == /* ]] || usage
release=$1
shift
while (( $# )); do
    [[ $# -ge 2 ]] || usage
    case $1 in
        --drain-seconds) drain=$2 ;;
        --slot) [[ $2 == 9057 || $2 == 9058 ]] || usage; requested=$2 ;;
        *) usage ;;
    esac
    shift 2
done
[[ $drain =~ ^[0-9]{1,4}$ && $minimum =~ ^[0-9]{1,8}$ && $health_timeout =~ ^[1-9][0-9]{0,3}$ ]] || usage

exec 9>> "$lock"
flock -x -w 30 9 || die "another backend switch is running"
release=$(readlink -f "$release") || die "cannot resolve release"
backend=$release/apps/backend
[[ -f $backend/.medusa/server/start-cli.cjs && -f $backend/.env ]] || die "missing launcher or .env under $backend"
[[ -f $upstream && ! -L $upstream ]] || die "expected regular upstream file"
old=$(awk '
    { sub(/#.*/, ""); gsub(/[{};]/, " ")
      for (i=1; i<NF; i++) {
          if ($i=="upstream" && $(i+1)=="d4u_medusa_backend") named++
          if ($i=="server") print $(i+1)
      } }
    END { exit (named != 1) }
' "$upstream") || die "unexpected upstream"
case $old in
    127.0.0.1:9057) target=9058 ;;
    127.0.0.1:9058) target=9057 ;;
    *) die "ambiguous or unsupported upstream" ;;
esac
old=${old##*:}
[[ -z $requested || $requested == "$target" ]] || die "cannot replace active slot"
live=d4u-medusa-backend@$old.service
unit=d4u-medusa-backend@$target.service
slot=$slots/backend-$target
[[ ! -e $slot || -L $slot ]] || die "$slot must be a symlink"
if systemctl is-active --quiet d4u-medusa-backend.service; then die "legacy backend still running"; fi
systemctl is-active --quiet "$live" || die "upstream disagrees with active backend"
check_target() {
    local listeners
    if systemctl is-active --quiet "$unit"; then die "both slots running"; fi
    listeners=$(ss -H -ltn "sport = :$target") || die "cannot inspect port"
    [[ -z $listeners ]] || die "port $target occupied"
    available=$(awk '/^MemAvailable:/ && $2 ~ /^[0-9]+$/ && $3 == "kB" {print int($2/1024)}' "$meminfo")
    [[ $available =~ ^[0-9]+$ ]] || die "cannot read MemAvailable"
    (( available >= 10#$minimum )) || die "MemAvailable=$available MiB below $minimum MiB"
}
check_target

ready() {
    timeout "$health_timeout" bash -c '
        consecutive=0
        while :; do
            if code=$(curl --noproxy "*" -fsS --max-time 3 -o /dev/null -w "%{http_code}" "$1") &&
               [[ $code == 200 ]]; then
                (( ++consecutive == 2 )) && exit 0
            else
                consecutive=0
            fi
            sleep 0.5
        done
    ' _ "http://127.0.0.1:$1/ready"
}

# A successful reload only signals the master. Old workers can still return 200.
loopback() {
    timeout 5 bash -c '
        while :; do
            if response=$(curl --noproxy "*" -fsS --max-time 2 -D - -o /dev/null -w "%{http_code}" http://127.0.0.1:9055/health) &&
               [[ $(tail -n 1 <<< "$response") == 200 ]] &&
               grep -Fxiq "X-D4U-Backend: 127.0.0.1:$1" <<< "$(tr -d "\r" <<< "$response")"; then exit 0; fi
            sleep 0.2
        done
    ' _ "$1"
}
loopback "$old" || die "9055 does not serve configured slot"

backup=
tmp=
previous=
if [[ -L $slot ]]; then previous=$(readlink "$slot"); fi
drain_pid=
linked=0 started=0 changed=0 reloading=0 enabling=0 stopping=0
cleanup() {
    local rc=$?
    trap - EXIT
    trap '' HUP INT TERM
    set +e
    if [[ -n $drain_pid ]]; then kill "$drain_pid" 2>/dev/null || :; fi
    rm -f -- "$slot.tmp.$$"
    if [[ -n $tmp ]]; then rm -f -- "$tmp"; fi
    if (( rc != 0 )); then
        if (( stopping )); then
            systemctl start "$live" && ready "$old" ||
                die "cannot recover old slot; keeping new backend online"
        fi
        if (( changed )); then
            mv -Tf "$backup" "$upstream" || die "restore failed; keep both slots, backup at $backup"
            if (( reloading )); then
                nginx -t && systemctl reload nginx || echo "rollback reload failed" >&2
                loopback "$old" ||
                    die "rollback unconfirmed; keeping both slots running for inspection"
            fi
        fi
        if (( enabling )); then
            systemctl enable "$live" && systemctl disable "$unit" || die "verify boot units"
        fi
        if (( started )); then systemctl stop "$unit" || die "cannot stop $unit"; fi
        if (( linked )); then
            if [[ -n $previous ]]; then
                ln -s "$previous" "$slot.tmp.$$" && mv -Tf "$slot.tmp.$$" "$slot" || die "cannot restore $slot"
            else
                rm -f -- "$slot"
            fi
        fi
    fi
    if [[ -n $backup ]]; then rm -f -- "$backup"; fi
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
ln -s "$release" "$slot.tmp.$$"
linked=1
mv -Tf "$slot.tmp.$$" "$slot"
check_target
started=1
systemctl start "$unit"
ready "$target" || die "readiness failed for $unit"
systemctl is-active --quiet "$unit" || die "$unit exited after startup"

backup=$(mktemp "$upstream.backup.XXXXXX")
cp -p "$upstream" "$backup"
tmp=$(mktemp "$upstream.tmp.XXXXXX")
printf 'upstream d4u_medusa_backend {\n    server 127.0.0.1:%s max_fails=2 fail_timeout=5s;\n    keepalive 32;\n}\n' "$target" > "$tmp"
chmod 0644 "$tmp"
changed=1
mv -Tf "$tmp" "$upstream"
nginx -t
reloading=1
systemctl reload nginx
loopback "$target" || die "loopback health failed"
# wait is interruptible, so TERM can route back immediately during drain.
printf 'DRAIN_PID=%s OLD_SLOT=%s TARGET_SLOT=%s\n' "$$" "$old" "$target" >&2
sleep "$drain" 9>&- &
drain_pid=$!
wait "$drain_pid"
drain_pid=
systemctl is-active --quiet "$unit" && loopback "$target" || die "new backend lost during drain"
enabling=1
systemctl enable "$unit"
systemctl disable "$live"
stopping=1
systemctl stop "$live"
trap - HUP INT TERM
started=0 linked=0 changed=0 enabling=0 stopping=0
printf 'ACTIVE_SLOT=%s\nOLD_SLOT=%s\nRELEASE=%s\nMEM_AVAIL_MIB=%s\n' "$target" "$old" "$release" "$available"
