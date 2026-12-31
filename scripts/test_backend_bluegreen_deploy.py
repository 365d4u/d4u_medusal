"""Exercise the production shell with fake services and a file-backed Nginx."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import production_guard
import production_inventory as inventory

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
SWITCH = DEPLOY / "scripts/d4u-backend-switch.sh"
CONF = (DEPLOY / "nginx/d4u-medusa-backend-upstream.conf").read_text()
BLUE = "d4u-medusa-backend@9057.service"
GREEN = "d4u-medusa-backend@9058.service"


class BackendSwitch(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.old = self.root / "old"
        self.new = self.root / "new build"
        for release in (self.old, self.new):
            app = release / "apps/backend"
            (app / ".medusa/server").mkdir(parents=True)
            (app / ".medusa/server/start-cli.cjs").touch()
            (app / ".env").touch()
        self.blue = self.root / "backend-9057"
        self.green = self.root / "backend-9058"
        self.blue.symlink_to(self.old)
        self.green.symlink_to(self.old)
        (self.root / BLUE).touch()
        self.conf = self.root / "upstream.conf"
        self.conf.write_text(CONF)
        self.mem = self.root / "meminfo"
        self.mem.write_text("MemAvailable: 614400 kB\n")
        self.log = self.root / "commands"
        self.env = dict(PATH=f'{self.root}:{os.environ["PATH"]}', SANDBOX=str(self.root),
                        D4U_SLOTS_DIR=str(self.root), D4U_UPSTREAM_CONF=str(self.conf),
                        D4U_LOCK_FILE=str(self.root / "lock"), D4U_MEMINFO=str(self.mem),
                        D4U_BACKEND_HEALTH_TIMEOUT="2")
        self.fake("flock", 'test "$*" = "-x -w 30 9" && test -z "$BUSY"')
        self.fake("ss", 'echo "$LISTENERS"')
        self.fake("nginx", 'test "$1" = -t && test -z "$BAD_CONFIG"')
        self.fake("sleep", 'case "$1" in 0.5|0.2) /bin/sleep 0.025 ;; esac')
        self.fake("systemctl", r"""
case "$1" in
    is-active) test -f "$SANDBOX/$3" ;;
    start) touch "$SANDBOX/$2"; test -z "$BAD_START" ;;
    stop) rm -f "$SANDBOX/$2"; test "$2" != "$BAD_STOP" ;;
    enable|disable) exit 0 ;;
    reload) test "$2" = nginx && test -z "$BAD_RELOAD" ;;
    *) exit 1 ;;
esac""")
        self.fake("curl", r"""
case "$*" in
    *9055/health)
        port=9057
        if grep -q ':9058 ' "$D4U_UPSTREAM_CONF"; then port=9058; fi
        code=200
        if test "$port" = 9058 && test -n "$BAD_HEALTH"; then code=503; fi
        if test "$port" = 9058 && test -e "$SANDBOX/stale"; then
            rm "$SANDBOX/stale"
            port=9057
        fi
        printf 'X-D4U-Backend: 127.0.0.1:%s\r\n\r\n%s' "$port" "$code" ;;
    */ready)
        if test -s "$SANDBOX/codes"; then
            head -1 "$SANDBOX/codes"
            sed 1d "$SANDBOX/codes" > "$SANDBOX/next"
            /bin/mv "$SANDBOX/next" "$SANDBOX/codes"
        else echo "${READY:-200}"; fi ;;
    *) exit 1 ;;
esac""")
        if sys.platform == "darwin":
            self.fake("mv", 'if [ "$1" = -Tf ]; then exec /bin/mv -fh "$2" "$3"; fi\nexec /bin/mv "$@"')

    def fake(self, name, body):
        path = self.root / name
        path.write_text(f'#!/bin/sh\necho "{name} $*" >> "$SANDBOX/commands"\n{body}\n')
        path.chmod(0o755)

    def switch(self, *args, fail=False, release=None, **env):
        result = subprocess.run(["bash", SWITCH, release or self.new, *args], timeout=12,
                                text=True, capture_output=True, env={**self.env, **env})
        self.assertEqual(result.returncode == 0, not fail, result.stderr)
        if fail:
            self.assertTrue((self.root / BLUE).exists())
            self.assertFalse((self.root / GREEN).exists())
            self.assertEqual(self.blue.resolve(), self.old)
            self.assertEqual(self.green.resolve(), self.old)
            self.assertEqual(self.conf.read_text(), CONF)
        return result

    def test_both_directions_and_consecutive_checks(self):
        (self.root / "codes").write_text("200\n302\n200\n200\n")
        (self.root / "stale").touch()
        self.assertIn("ACTIVE_SLOT=9058", self.switch("--slot", "9058").stdout)
        self.assertEqual(self.green.resolve(), self.new)
        self.assertEqual(self.conf.read_text(), CONF.replace("9057", "9058"))
        log = self.log.read_text()
        self.assertEqual(log.count("9058/ready"), 4)
        self.assertEqual(log.count("9055/health"), 4)
        order = ["systemctl start " + GREEN, "9058/ready", "nginx -t", "systemctl reload nginx",
                 "sleep 15", "systemctl enable " + GREEN, "systemctl disable " + BLUE, "systemctl stop " + BLUE]
        self.assertEqual(sorted(order, key=log.index), order)
        self.assertIn("ACTIVE_SLOT=9057", self.switch(release=self.old, DRAIN_SECONDS="0").stdout)
        self.assertIn("sleep 0\n", self.log.read_text())
        self.assertEqual(self.conf.read_text(), CONF)
        self.assertTrue((self.root / BLUE).exists())
        self.assertFalse((self.root / GREEN).exists())

    def test_preflight(self):
        self.switch("--slot", "9057", fail=True)
        self.switch("--slot", "9056", fail=True)
        self.switch(fail=True, BUSY="1")
        self.switch(fail=True, LISTENERS="foreign")
        self.switch(fail=True, D4U_BACKEND_MIN_AVAIL_MIB="601")
        self.mem.write_text("MemAvailable: 614399 kB\n")
        self.assertIn("below 600", self.switch(fail=True).stderr)
        self.mem.write_text("MemAvailable: 614400 kB\n")
        for name in (".env", ".medusa/server/start-cli.cjs"):
            path = self.new / "apps/backend" / name
            path.unlink()
            self.switch(fail=True)
            path.touch()
        self.assertNotIn("systemctl start", self.log.read_text())

    def test_abort_during_drain(self):
        self.fake("sleep", 'if test "$1" = 15; then kill -TERM "$PPID"; exec /bin/sleep 10; fi')
        self.switch(fail=True)
        self.assertEqual(self.log.read_text().count("systemctl reload nginx"), 2)
        self.assertNotIn("systemctl stop " + BLUE, self.log.read_text())

    def test_readiness_timeout(self):
        self.switch(fail=True, READY="503", D4U_BACKEND_HEALTH_TIMEOUT="1")
        self.assertNotIn("nginx -t", self.log.read_text())
        self.assertIn("systemctl stop " + GREEN, self.log.read_text())

    def test_failure_restores_config_service_and_slot(self):
        for key, value in (("BAD_START", "1"), ("BAD_CONFIG", "1"), ("BAD_RELOAD", "1"),
                           ("BAD_HEALTH", "1"), ("BAD_STOP", BLUE)):
            with self.subTest(key=key):
                self.log.write_text("")
                self.switch("--drain-seconds", "0", fail=True, **{key: value})
                log = self.log.read_text()
                self.assertIn("systemctl stop " + GREEN, log)
                if key == "BAD_STOP":
                    self.assertLess(log.index("9057/ready"), log.rindex("systemctl reload nginx"))
                if key in ("BAD_HEALTH", "BAD_RELOAD", "BAD_STOP"):
                    self.assertEqual(log.count("systemctl reload nginx"), 2)
                else:
                    self.assertNotIn("systemctl reload nginx", log)


class Contracts(unittest.TestCase):
    def test_service_contract(self):
        lines = (DEPLOY / "systemd/d4u-medusa-backend@.service").read_text().splitlines()
        app = "/data/d4u_medusal/slots/backend-%i/apps/backend"
        runtime = "/data/d4u_medusal/shared/runtime/node-v22.22.2-linux-x64/bin"
        self.assertEqual([line for line in lines if line.startswith("EnvironmentFile=")], [
            f"EnvironmentFile={app}/.env", "EnvironmentFile=/etc/order-paid-relay/medusa-client.env",
            "EnvironmentFile=/etc/d4u-account-chat.env", "EnvironmentFile=/etc/d4u-daily.env"])
        for setting in ("Type=simple", "User=d4umedusa", "Group=d4umedusa", "Restart=on-failure",
                        "RestartSec=5", "TimeoutStopSec=30", "UMask=0077", "NoNewPrivileges=true",
                        "PrivateTmp=true", "After=network.target d4u-medusa-redis.service",
                        f"Environment=PATH={runtime}:/usr/bin:/bin", "Environment=HOME=/data/d4u_medusal",
                        f"WorkingDirectory={app}/.medusa/server",
                        f"ExecStart={runtime}/node --max-semi-space-size=48 {app}/.medusa/server/"
                        "start-cli.cjs start --host 127.0.0.1 --port %i"):
            self.assertIn(setting, lines)

    def test_loopback(self):
        conf = (DEPLOY / "nginx/d4u-medusa-backend-loopback.conf").read_text()
        self.assertEqual([line.strip() for line in conf.splitlines() if "listen " in line],
                         ["listen 127.0.0.1:9055;"])
        for directive in ("access_log off", "client_max_body_size 90m", "proxy_http_version 1.1",
                          'proxy_set_header Connection ""', "proxy_buffering off", "proxy_read_timeout 300s",
                          "proxy_pass http://d4u_medusa_backend", "add_header X-D4U-Backend $d4u_backend_probe always"):
            self.assertIn(directive + ";", conf)
        for name in ("Host", "X-Real-IP", "X-Forwarded-For", "X-Forwarded-Proto", "X-Forwarded-Host"):
            self.assertIn(f"proxy_set_header {name} $http_{name.lower().replace('-', '_')};", conf)

    def test_inventory_and_guard(self):
        with patch.object(inventory, "LINK"), patch.object(inventory, "release", side_effect=lambda _: {}), \
                patch.object(inventory.subprocess, "run") as run:
            def inspect(*ports):
                run.return_value.stdout = "\n".join("active" if p in ports else "inactive"
                                                     for p in (9055, 1, 3001, 3011, 9057, 9058))
                return inventory.inspect()
            baseline = inspect(1, 3001, 9055)
            for ports in ([9055], [9057], [9058], [9057, 9058]):
                self.assertEqual(inspect(1, 3001, *ports)["backend_ports"], ports)
            for ports in ((1, 3001), (3001, 9057), (1, 3001, 3011, 9058)):
                with self.assertRaises(SystemExit):
                    inspect(*ports)
            with self.assertRaises(SystemExit):
                production_guard.compare("upload", inspect(1, 3001, 9057), baseline, "backend", "new")
