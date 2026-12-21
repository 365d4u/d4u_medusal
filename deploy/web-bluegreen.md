# Storefront blue/green cutover

Run the server commands as root from the verified checkout. These steps assume
the first migration from the single Next.js service on 3001. Keep other release
jobs paused through migration. Keep a separate continuous probe of the public
home page, checkout and a chunk from the **old** page running through both
reloads. Record any non-200 response or connection failure.

## First migration

1. Save the active vhosts and includes, upstream if present, legacy unit and
   drop-ins outside the Nginx and systemd search paths. Record the release and
   confirm the legacy service owns 3001, 3011 is free, and at least 600 MiB is
   available. Check the slot user can access the build, runtime and environment
   file. Do not print private environment values.

   ```sh
   release=$(readlink -f /var/www/d4u_medusa)
   printf '%s\n' "$release"
   systemctl show d4u-medusa-web.service -p FragmentPath -p DropInPaths -p MainPID -p Type
   ss -ltnp 'sport = :3001 or sport = :3011'
   grep '^MemAvailable:' /proc/meminfo
   runuser -u d4umedusa -- test -s "$release/apps/web/.next/BUILD_ID"
   runuser -u d4umedusa -- test -r "$release/apps/web/.env.production.local"
   runuser -u d4umedusa -- test -r "$release/apps/web/node_modules/next/dist/bin/next"
   runuser -u d4umedusa -- test -x /data/d4u_medusal/shared/runtime/node-v22.22.2-linux-x64/bin/node
   curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/
   ```

2. Install **only** the script and slot template. Keep the running legacy unit
   intact. The script needs Bash, GNU coreutils, flock, ss, curl and Nginx.

   ```sh
   install -m 0755 deploy/scripts/d4u-web-switch.sh /usr/local/sbin/d4u-web-switch
   install -m 0644 deploy/systemd/d4u-medusa-web@.service /etc/systemd/system/
   systemctl daemon-reload
   /usr/local/sbin/d4u-web-switch --from-current --skip-current-symlink --dry-run
   ```

   Expect `OLD_SLOT=3001` and proposed `ACTIVE_SLOT=3011`. Confirm the live
   release has not changed. Dry run does not validate routing or start a unit.

3. Create `/etc/nginx/conf.d/d4u-medusa-web-upstream.conf` in the HTTP context.

   ```nginx
   upstream d4u_medusa_web {
       server 127.0.0.1:3001 max_fails=2 fail_timeout=5s;
       keepalive 32;
   }
   ```

   Inspect `nginx -T` locally. In every storefront location replace the direct
   `http://127.0.0.1:3001` proxy destination with `http://d4u_medusa_web`,
   preserving any URI suffix, headers, limits and dedicated routes. Leave
   backend, admin and legacy payment destinations alone. Keep static traffic
   on Next until step 5. Run `nginx -t && systemctl reload nginx` and verify
   the old page and chunk still work. Recheck this mapping after vhost changes.
   The historical domain bootstrap generator still emits direct port 3001.

4. Migrate **the same release** while the legacy service serves traffic.

   ```sh
   /usr/local/sbin/d4u-web-switch --from-current --skip-current-symlink
   systemctl is-active d4u-medusa-web@3011.service
   systemctl is-active d4u-medusa-web.service   # expect inactive
   curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3011/
   curl -fsS -o /dev/null -w '%{http_code}\n' https://www.365d4u.com/
   ```

   Require a successful switch, `ACTIVE_SLOT=3011`, correct release under
   `/data/d4u_medusal/slots/web-3011`, correct upstream and HTTP 200s before
   proceeding. Only the switch stops legacy, after the 15-second drain.

5. Confirm the shared directory contains the old chunk and the Nginx worker
   can traverse its parent directories. Add this location in each storefront
   TLS server, replacing any conflicting location. Retain other Next routes.

   ```nginx
   location ^~ /_next/static/ {
       alias /data/d4u_medusal/shared/web-next-static/;
   }
   ```

   Run `nginx -t && systemctl reload nginx`. Fetch the old chunk and compare
   its bytes with the release. Check the origin directly as well as the CDN.

6. Only after the legacy process has stopped, install the compatibility unit.
   Check saved drop-ins for conflicting service settings before reloading.

   ```sh
   install -m 0644 deploy/systemd/d4u-medusa-web.service /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable d4u-medusa-web.service
   systemctl show d4u-medusa-web.service -p Type -p RemainAfterExit -p ExecStart
   ```

   Expect `oneshot` and `RemainAfterExit=yes`. Enable only the wrapper. It is
   inactive until started. To exercise the colleague path, run
   `systemctl restart d4u-medusa-web.service` once. This performs another
   switch, now to 3001. Check the journal, both slot states, the upstream,
   public routes and old chunk again. On cold boot the wrapper starts 3001.
   Stopping the wrapper deliberately leaves the live slot running.

## Release and rollback

- For an already built and verified absolute release directory, run
  `/usr/local/sbin/d4u-web-switch "$release" --dry-run` and then
  `/usr/local/sbin/d4u-web-switch "$release"`. By default this updates
  `/var/www/d4u_medusa`. Add `--skip-current-symlink` when the caller owns that
  link. `--drain-seconds 15` sets the overlap. Retain both slot releases and
  any directories still in use by other processes during release cleanup.
- The external workstation tool owns incremental publish, activation, rollback,
  the shared link and restart order. Its existing restart of
  `d4u-medusa-web.service` resolves current under the switch lock. The old
  worker keeps its own release path. Do not run a second switch after publish.
  Check that workstation's own health probes and any automatic rollback logic
  for fixed port 3001 before relying on it. The wrapper cannot rewrite those
  probes. Use the active upstream or the public HTTPS homepage.
- `python3 scripts/deploy-production.py web-health` verifies the configured
  active port. `python3 scripts/deploy-production.py switch-web` explicitly
  re-applies current and checks the reported port. It restarts legacy on
  hosts without the executable. Both use the repo's production SSH config.
- A failed start, probe or configuration test leaves the old service up.
  Check `journalctl -u d4u-medusa-web@3011.service -n 40` (adjust the port).
  If the caller moved current, the caller must restore its link on failure.
  For an interruption during reload or drain, inspect both units, upstream
  and actual traffic before stopping either. Once the active slot is confirmed,
  roll back through the same switch using the previous compatible release.
  Coordinate any shared-link rollback with the other services. This operation
  never changes the database.
