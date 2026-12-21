"""Offline blue/green tests. Never contact systemd, Nginx, SSH or a real port."""
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

SCRIPTS = Path(__file__).resolve().parent
SWITCH = SCRIPTS.parent / 'deploy/scripts/d4u-web-switch.sh'
deploy = runpy.run_path(str(SCRIPTS / 'deploy-production.py'))
LEGACY = 'd4u-medusa-web.service'
BLUE = 'd4u-medusa-web@3001.service'
GREEN = 'd4u-medusa-web@3011.service'


class WebSwitch(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.slots = self.root / 'slots'
        self.slots.mkdir()
        self.current = self.root / 'current'
        self.conf = self.root / 'upstream.conf'
        self.conf.write_text('upstream d4u_medusa_web { server 127.0.0.1:3001; }\n')
        self.shared = self.root / 'shared'
        self.meminfo = self.root / 'meminfo'
        self.meminfo.write_text('MemAvailable: 614400 kB\n')
        self.log = self.root / 'commands'
        self.log.touch()
        self.old = self.release('old')
        self.new = self.release('new build')
        self.current.symlink_to(self.old)
        (self.slots / 'web-3001').symlink_to(self.old)
        (self.root / BLUE).touch()
        self.env = dict(PATH=f'{self.root}:{os.environ["PATH"]}', SANDBOX=str(self.root),
                        D4U_SLOTS_DIR=str(self.slots), D4U_CURRENT_LINK=str(self.current),
                        D4U_UPSTREAM_CONF=str(self.conf), D4U_STATIC_SHARED_DIR=str(self.shared),
                        D4U_MEMINFO=str(self.meminfo), D4U_LOCK_FILE=str(self.root / 'lock'),
                        D4U_WEB_HEALTH_TIMEOUT='2')
        self.fake('systemctl', r"""
case "$1" in
    is-active) test -f "$SANDBOX/$3" ;;
    show) echo "${UNIT_TYPE:-simple}" ;;
    start) touch "$SANDBOX/$2"; test -z "$BAD_START" ;;
    stop) rm -f "$SANDBOX/$2" ;;
    restart) test "$2" = d4u-medusa-web.service ;;
    reload) test "$2" = nginx && test -z "$BAD_RELOAD" ;;
    *) exit 1 ;;
esac""")
        self.fake('journalctl', 'echo "journal tail"')
        self.fake('flock', 'test "$*" = "-x -w 30 9" && test -z "$BUSY"')
        self.fake('ss', 'echo "$LISTENERS"')
        self.fake('nginx', r"""
if [ "$1" = -T ]; then
    echo "proxy_pass http://${PROXY:-d4u_medusa_web};"
else
    test "$1" = -t && test -z "$BAD_CONFIG"
fi""")
        self.fake('curl', r"""
if [ -e "$SANDBOX/codes" ]; then
    head -1 "$SANDBOX/codes"
    sed 1d "$SANDBOX/codes" > "$SANDBOX/next"
    /bin/mv "$SANDBOX/next" "$SANDBOX/codes"
else
    echo "${CODE:-200}"
fi""")
        self.fake('sleep', 'if [ "$1" = 0.5 ]; then /bin/sleep 0.02; fi')
        if sys.platform == 'darwin':
            # BSD mv -h, like GNU mv -T, replaces a symlink to a directory.
            self.fake('mv', 'if [ "$1" = -Tf ]; then exec /bin/mv -fh "$2" "$3"; fi\nexec /bin/mv "$@"')

    def fake(self, name, body):
        path = self.root / name
        path.write_text('#!/bin/sh\necho "' + name + ' $*" >> "$SANDBOX/commands"\n' + body + '\n')
        path.chmod(0o755)
        return path

    def release(self, name):
        path = self.root / name
        web = path / 'apps/web'
        (web / '.next/static/chunks').mkdir(parents=True)
        (web / '.next/cache/fetch-cache').mkdir(parents=True)
        (web / '.next/cache/fetch-cache/data').write_text(name)
        (web / '.next/BUILD_ID').write_text(name)
        (web / '.env.production.local').touch()
        (web / f'.next/static/chunks/{name}.js').write_text(name)
        return path

    def switch(self, *args, release=None, fail=False, **env):
        result = subprocess.run(['bash', SWITCH, release or self.new, *args], text=True,
                                capture_output=True, timeout=8, env={**self.env, **env})
        self.assertEqual(result.returncode == 0, not fail, result.stderr + self.log.read_text())
        return result

    def test_dry_run_and_preflight_rejections_never_start(self):
        result = self.switch('--dry-run')
        self.assertIn('DRY_RUN=1\nACTIVE_SLOT=3011', result.stdout)
        self.assertFalse(self.shared.exists())
        self.assertFalse((self.root / 'lock').exists())
        self.switch(fail=True, BUSY='yes')
        self.switch(fail=True, LISTENERS='foreign')
        self.switch(fail=True, D4U_WEB_MIN_AVAIL_MIB='601')
        self.meminfo.write_text('MemAvailable: 614399 kB\n')
        self.assertIn('below 600', self.switch(fail=True).stderr)
        self.switch(release='relative', fail=True)
        (self.new / 'apps/web/.env.production.local').unlink()
        self.switch(fail=True)
        self.assertFalse((self.slots / 'web-3011').exists())
        self.assertNotIn('systemctl start', self.log.read_text())
        self.assertEqual(self.current.resolve(), self.old)

    def test_both_directions_retention_and_drain_order(self):
        self.shared.mkdir()
        stale = self.shared / 'stale.js'
        stale.touch()
        old_chunk = self.old / 'apps/web/.next/static/chunks/old.js'
        for f in (stale, old_chunk, self.new / 'apps/web/.next/static/chunks/new build.js'):
            os.utime(f, (time.time() - 10*86400,) * 2)
        (self.root / 'codes').write_text('200\n302\n200\n200\n')
        result = self.switch(D4U_WEB_HEALTH_PATH='/warm')
        self.assertIn('ACTIVE_SLOT=3011\nOLD_SLOT=3001', result.stdout)
        self.assertIn('MEM_AVAIL_MIB=600', result.stdout)
        self.assertEqual(self.current.resolve(), self.new)
        self.assertEqual((self.slots / 'web-3011').resolve(), self.new)
        self.assertEqual((self.slots / 'web-3001').resolve(), self.old)
        self.assertIn('127.0.0.1:3011 max_fails=2 fail_timeout=5s;', self.conf.read_text())
        self.assertTrue((self.old / 'apps/web/.next/cache/fetch-cache/data').exists())
        self.assertFalse((self.new / 'apps/web/.next/cache/fetch-cache').exists())
        self.assertFalse(stale.exists())
        self.assertEqual((self.shared / 'chunks/old.js').read_text(), 'old')
        self.assertEqual((self.shared / 'chunks/new build.js').read_text(), 'new build')
        log = self.log.read_text()
        self.assertEqual(log.count('127.0.0.1:3011/warm'), 4)
        order = ['systemctl start ' + GREEN, 'curl ', 'nginx -t', 'systemctl reload nginx',
                 'sleep 15', 'systemctl stop ' + BLUE]
        self.assertEqual(sorted(order, key=log.index), order)
        (self.root / 'codes').unlink()
        result = self.switch('--drain-seconds', '0', '--skip-current-symlink', release=self.old)
        self.assertIn('ACTIVE_SLOT=3001\nOLD_SLOT=3011', result.stdout)
        self.assertIn('127.0.0.1:3001 ', self.conf.read_text())
        self.assertEqual(self.current.resolve(), self.new)
        self.assertTrue((self.root / BLUE).exists())
        self.assertFalse((self.root / GREEN).exists())

    def test_abort_keeps_old_service_current_and_upstream(self):
        original = self.conf.read_bytes()
        for reason in [dict(BAD_START='1'), dict(CODE='503', D4U_WEB_HEALTH_TIMEOUT='1'),
                       dict(BAD_CONFIG='1'), dict(PROXY='127.0.0.1:3001'), dict(BAD_RELOAD='1')]:
            with self.subTest(reason=reason):
                self.log.write_text('')
                result = self.switch(fail=True, **reason)
                self.assertIn('journal tail', result.stderr)
                self.assertEqual(self.conf.read_bytes(), original)
                self.assertEqual(self.current.resolve(), self.old)
                self.assertTrue((self.root / BLUE).exists())
                self.assertFalse((self.root / GREEN).exists())
                self.assertFalse(list(self.root.glob('*.backup.*')))
                if 'BAD_RELOAD' not in reason:
                    self.assertNotIn('systemctl reload', self.log.read_text())
                if 'CODE' in reason:
                    self.assertNotIn('nginx ', self.log.read_text())

    def test_migration_and_wrapper_do_not_clear_live_cache_or_stop_wrapper(self):
        (self.root / BLUE).unlink()
        (self.root / LEGACY).touch()
        self.conf.unlink()
        self.switch('--skip-current-symlink', release='--from-current')
        self.assertTrue((self.old / 'apps/web/.next/cache/fetch-cache/data').exists())
        self.assertFalse((self.root / LEGACY).exists())
        (self.root / LEGACY).touch()
        self.current.unlink()
        self.current.symlink_to(self.new)
        self.switch('--skip-current-symlink', release='--from-current', UNIT_TYPE='oneshot')
        self.assertTrue((self.root / LEGACY).exists())
        self.assertEqual((self.slots / 'web-3001').resolve(), self.new)
        self.assertTrue((self.old / 'apps/web/.next/cache/fetch-cache/data').exists())

    def test_first_install_failure_and_cross_device_static_copy(self):
        self.conf.unlink()
        self.fake('cp', 'test "$1" != -al || exit 1\nexec /bin/cp "$@"')
        self.switch(fail=True, BAD_CONFIG='1', D4U_STATIC_SHARED_DIR=str(self.shared) + '/')
        self.assertIn('cp -af ', self.log.read_text())
        self.assertTrue((self.shared / 'chunks/new build.js').exists())
        self.assertFalse(list(self.root.glob('shared.stage.*')))
        self.assertFalse(self.conf.exists())
        self.assertFalse((self.root / GREEN).exists())
        self.assertTrue((self.root / BLUE).exists())

    def test_cold_boot_ignores_stale_upstream(self):
        (self.root / BLUE).unlink()
        self.conf.write_text('upstream d4u_medusa_web { server 127.0.0.1:3011; }\n')
        result = self.switch('--skip-current-symlink', release='--from-current')
        self.assertIn('ACTIVE_SLOT=3001\nOLD_SLOT=none', result.stdout)
        self.assertNotIn('systemctl stop', self.log.read_text())

    def test_workstation_helper_runs_real_selection_and_checks_active_port(self):
        client = Mock()

        def local(_, command):
            return subprocess.check_output(['sh', '-c', command], text=True, env=self.env)

        switch = self.root / 'd4u-web-switch'
        with patch.dict(deploy['main'].__globals__, WEB_SWITCH=str(switch), WEB_UPSTREAM=str(self.conf),
                        run=local, connect=Mock(return_value=(client, {}))), patch('builtins.print'):
            deploy['main'](['switch-web'])
            self.assertIn('systemctl restart ' + LEGACY, self.log.read_text())
            self.assertIn('127.0.0.1:3001/', self.log.read_text())
            self.log.write_text('')
            switch.symlink_to(SWITCH)
            deploy['main'](['switch-web'])
            self.assertIn('127.0.0.1:3011/', self.log.read_text().splitlines()[-1])
            self.assertNotIn('systemctl restart', self.log.read_text())
            self.log.write_text('')
            deploy['main'](['web-health'])
            self.assertIn('127.0.0.1:3011/', self.log.read_text())
            self.assertNotIn('systemctl', self.log.read_text())
            self.assertEqual(client.close.call_count, 3)


if __name__ == '__main__':
    unittest.main()
