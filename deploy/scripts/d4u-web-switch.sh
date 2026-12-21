#!/usr/bin/env bash
# Install as /usr/local/sbin/d4u-web-switch. See deploy/web-bluegreen.md.
set -euo pipefail
umask 022

die() { printf 'd4u-web-switch: %s\n' "$*" >&2; exit 1; }
usage() {
    die "usage: d4u-web-switch <release_dir>|--from-current [--drain-seconds 15] [--skip-current-symlink] [--dry-run]"
}

slots=${D4U_SLOTS_DIR:-/data/d4u_medusal/slots}
shared=${D4U_STATIC_SHARED_DIR:-/data/d4u_medusal/shared/web-next-static}
upstream=${D4U_UPSTREAM_CONF:-/etc/nginx/conf.d/d4u-medusa-web-upstream.conf}
current=${D4U_CURRENT_LINK:-/var/www/d4u_medusa}
lock=${D4U_LOCK_FILE:-/run/d4u-web-switch.lock}
meminfo=${D4U_MEMINFO:-/proc/meminfo}
minimum=${D4U_WEB_MIN_AVAIL_MIB:-600}
health_path=${D4U_WEB_HEALTH_PATH:-/}
health_timeout=${D4U_WEB_HEALTH_TIMEOUT:-25}
legacy=d4u-medusa-web.service
drain=15
sync_current=1
dry_run=0

[[ $# -gt 0 ]] || usage
release=$1
shift
while (( $# )); do
    case $1 in
        --drain-seconds) [[ $# -ge 2 ]] || usage; drain=$2; shift ;;
        --skip-current-symlink) sync_current=0 ;;
        --dry-run) dry_run=1 ;;
        *) usage ;;
    esac
    shift
done
[[ $drain =~ ^[0-9]+$ && $minimum =~ ^[0-9]+$ && $health_path == /* ]] || usage
[[ $health_timeout =~ ^[1-9][0-9]*$ ]] || usage
[[ $release == /* || $release == --from-current ]] || usage
shared=${shared%/}
[[ $shared == /* && ! -L $shared && $shared != */.. && $shared != */. ]] ||
    die "expected an absolute shared static directory"

# Resolve current and inspect both slots only after acquiring the deployment lock.
if (( ! dry_run )) || [[ -e $lock ]]; then
    exec 9>> "$lock"
    flock -x -w 30 9 || die "another web switch is running"
fi
if [[ $release == --from-current ]]; then release=$current; fi
release=$(readlink -f "$release") || die "cannot resolve release"
web=$release/apps/web
[[ -f $web/.next/BUILD_ID && -f $web/.env.production.local && -d $web/.next/static ]] ||
    die "expected .next/BUILD_ID, .env.production.local and .next/static under $web"
if (( sync_current )) && [[ -e $current && ! -L $current ]]; then
    die "$current must be a symlink"
fi

check_memory() {
    available=$(awk '/^MemAvailable:/ && $2 ~ /^[0-9]+$/ && $3 == "kB" {print int($2/1024)}' "$meminfo")
    [[ $available =~ ^[0-9]+$ ]] || die "cannot read MemAvailable"
    (( available >= 10#$minimum )) || die "MemAvailable=${available} MiB below ${minimum} MiB"
}
check_memory

configured=
if [[ -e $upstream ]]; then
    [[ -f $upstream && ! -L $upstream ]] || die "expected a regular upstream file"
    configured=$(awk '
        { sub(/#.*/, ""); gsub(/[{};]/, " ")
          for (i=1; i<NF; i++) if ($i=="server") print $(i+1) }
    ' "$upstream")
    case $configured in
        127.0.0.1:3001|127.0.0.1:3011) configured=${configured##*:} ;;
        *) die "ambiguous or unsupported upstream in $upstream" ;;
    esac
fi

# The compatibility oneshot may itself be invoking us. Never stop that unit.
old=none
legacy_live=0
if systemctl is-active --quiet "$legacy"; then
    legacy_type=$(systemctl show -p Type --value "$legacy")
    if [[ $legacy_type != oneshot ]]; then
        old=3001
        legacy_live=1
    fi
fi
for port in 3001 3011; do
    if systemctl is-active --quiet "d4u-medusa-web@$port.service"; then
        [[ $old == none ]] || die "multiple web services active; inspect before switching"
        old=$port
    fi
done
if [[ $old == none ]]; then
    # A reboot may leave a perfectly valid but stale upstream on disk.
    listeners=$(ss -H -ltn 'sport = :3001 or sport = :3011')
    [[ -z $listeners ]] || die "unmanaged listener on a web port"
    target=3001
else
    [[ -z $configured || $old == "$configured" ]] || die "upstream disagrees with active service"
    if [[ $old == 3001 ]]; then target=3011; else target=3001; fi
fi
unit=d4u-medusa-web@$target.service
slot=$slots/web-$target
live=$slots/web-$old
if (( legacy_live )) || [[ ! -d $live ]]; then live=$current; fi
check_port() {
    local listeners
    listeners=$(ss -H -ltn "sport = :$target") || die "cannot inspect port $target"
    [[ -z $listeners ]] || die "port $target is already occupied"
}
check_port
summary() {
    printf 'ACTIVE_SLOT=%s\nOLD_SLOT=%s\nRELEASE=%s\nMEM_AVAIL_MIB=%s\n' "$target" "$old" "$release" "$available"
}
if (( dry_run )); then
    printf 'DRY_RUN=1\n'
    summary
    exit 0
fi

# Seed the old build too, including on the first migration. Stage outside
# the public alias and publish only missing files by same-device rename.
mkdir -p "$slots" "$shared"
shared=$(readlink -f "$shared")
[[ $shared != / ]] || die "unsafe shared static directory"
chmod 0755 "$shared"
sync_static() (
    local source=$1 file dest staging link
    link=$(find "$source" -type l -print -quit)
    [[ -z $link ]] || die "symlink in static assets"
    staging=$(mktemp -d "$shared.stage.XXXXXX")
    trap 'rm -rf -- "$staging"' EXIT
    cp -al "$source/." "$staging/" 2>/dev/null || cp -af "$source/." "$staging/"
    chmod -R a+rX "$staging"
    find "$staging" -type f -print0 |
        while IFS= read -r -d '' file; do
            dest=$shared/${file#"$staging"/}
            if [[ ! -e $dest ]]; then
                [[ -d ${dest%/*} ]] || mkdir -p "${dest%/*}"
                mv -f "$file" "$dest"
            fi
        done
)
old_static=$live/apps/web/.next/static
if [[ -d $old_static && ! $old_static -ef $web/.next/static ]]; then
    sync_static "$old_static"
fi
sync_static "$web/.next/static"
chmod -R a+rX "$shared"
find "$shared" -type f -mtime +7 -print0 |
    while IFS= read -r -d '' asset; do
        rel=${asset#"$shared"/}
        if [[ ! -f $old_static/$rel && ! -f $web/.next/static/$rel ]]; then
            rm -f -- "$asset"
        fi
    done

# A rollback or the first --from-current migration can reuse the live tree.
# Next will create a missing fetch-cache as the service user.
cache=$web/.next/cache
if [[ -d $cache && ! -L $cache && ! -L $web/.next && -d $live/apps/web &&
      ! $cache -ef $live/apps/web/.next/cache &&
      ! $cache/fetch-cache -ef $live/apps/web/.next/cache/fetch-cache ]]; then
    rm -rf -- "$cache/fetch-cache"
fi

conf_tmp=${upstream%/*}/.${upstream##*/}.tmp
backup=
phase=preparing
# On any failure before reload, restore the on-disk upstream first. Once
# traffic may reach green, leave it running even if final housekeeping fails.
cleanup() {
    local rc=$?
    trap - EXIT
    set +e
    if [[ $phase == testing ]]; then
        if [[ -n $backup ]]; then
            mv -Tf "$backup" "$upstream" || die "restore failed; backup at $backup"
        else
            rm -f -- "$upstream"
        fi
    fi
    if [[ $phase == starting || $phase == testing ]]; then
        journalctl -u "$unit" -n 40 --no-pager >&2
        systemctl stop "$unit"
    fi
    rm -f -- "$conf_tmp" "$slot.tmp.$$"
    if (( sync_current )); then rm -f -- "$current.tmp.$$"; fi
    if [[ -n $backup ]]; then rm -f -- "$backup"; fi
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
ln -s "$release" "$slot.tmp.$$"
mv -Tf "$slot.tmp.$$" "$slot"
if (( sync_current )); then ln -s "$release" "$current.tmp.$$"; fi
check_memory
check_port
phase=starting
systemctl start "$unit"

# Bound the whole poll including a stalled final curl. Redirects do not count.
timeout "$health_timeout" bash -c '
    consecutive=0
    while :; do
        if code=$(curl -g -fsS --max-time 3 -o /dev/null -w "%{http_code}" "$1" 2>/dev/null) &&
           [[ $code == 200 ]]; then
            (( ++consecutive == 2 )) && exit 0
        else
            consecutive=0
        fi
        sleep 0.5
    done
' _ "http://127.0.0.1:$target$health_path" || die "health check failed for $unit"
systemctl is-active --quiet "$unit" || die "$unit exited after startup"

if [[ -e $upstream ]]; then
    backup=$(mktemp "$upstream.backup.XXXXXX")
    cp -p "$upstream" "$backup"
fi
printf 'upstream d4u_medusa_web {\n    server 127.0.0.1:%s max_fails=2 fail_timeout=5s;\n    keepalive 32;\n}\n' \
    "$target" > "$conf_tmp"
chmod 0644 "$conf_tmp"
phase=testing
mv -Tf "$conf_tmp" "$upstream"
nginx -t
# Refuse to retire the live slot if the vhost still bypasses this upstream.
nginx -T | awk '
    { sub(/#.*/, "") }
    /proxy_pass[[:space:]]+http:\/\/d4u_medusa_web[[:space:];\/]/ { used=1 }
    /proxy_pass[[:space:]]+http:\/\/127[.]0[.]0[.]1:(3001|3011)[[:space:];\/]/ { direct=1 }
    END { exit (!used || direct) }
' || die "verify all web proxy_pass directives use d4u_medusa_web"
# An interrupted reload is ambiguous. Keep both services running in that case.
phase=reloading
if ! systemctl reload nginx; then
    phase=testing
    die "nginx reload failed"
fi
phase=active

# A legacy process can still read /var/www during drain. Move that link last.
if (( sync_current && ! legacy_live )); then mv -Tf "$current.tmp.$$" "$current"; fi
if [[ $old != none ]]; then
    sleep "$drain"
    systemctl is-active --quiet "$unit" || die "$unit lost during drain; keeping old service running"
    if (( legacy_live )); then
        systemctl stop "$legacy"
    else
        systemctl stop "d4u-medusa-web@$old.service"
    fi
fi
if (( sync_current && legacy_live )); then mv -Tf "$current.tmp.$$" "$current"; fi
summary
