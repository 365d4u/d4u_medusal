"""Offline tests. All host changes use temporary directories and fake service commands."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import subprocess
import sys
import tarfile
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import Mock, call, patch

SCRIPTS = Path(__file__).resolve().parent
nginx = runpy.run_path(str(SCRIPTS / 'configure-nginx.py'))
feishu = runpy.run_path(str(SCRIPTS / 'deploy-feishu-test.py'))
deploy = runpy.run_path(str(SCRIPTS / 'deploy-test.py'))
host = deploy['host']
BEFORE = (SCRIPTS / 'fixtures/testmedusa-before.conf').read_bytes()
RELEASE = '20261214T000000Z-abcdef123456-123456'
IAM = dict(IAM_ISSUER='https://iam.example.test/issuer', IAM_RESOURCE='https://resource.example.test',
           IAM_INTERNAL_RESOURCE='https://internal.example.test', IAM_SCOPES='openid profile offline_access',
           IAM_CLIENT_ID='fixture-only', IAM_CLIENT_SECRET='fixture"$\\value')
KEYS = """
ADMIN_CORS APPLEPAY_ENABLED AUTH_CORS BUSINESS_ENVIRONMENT COOKIE_SECRET
CUSTOMER_PAID_EMAIL_START_AT DATABASE_URL FEISHU_ADMIN_BINDINGS FEISHU_ADMIN_IDENTITIES
FEISHU_APP_ID FEISHU_APP_SECRET FEISHU_BRIDGE_SECRET FEISHU_DEFAULT_ROLE FEISHU_ENABLED
FEISHU_INVOICE_ACCESS FEISHU_INVOICE_ALLOWLIST FEISHU_TENANT_KEY HOST INVOICE_EMAIL_ENABLED
JWT_SECRET MEDUSA_MEDIA_PROVIDER NODE_ENV OCEAN_ACCOUNT OCEAN_ENABLED OCEAN_ENVIRONMENT
OCEAN_LIMIT_ENABLED OCEAN_ORDER_LIMIT OCEAN_PUBLIC_KEY OCEAN_SECURE_CODE OCEAN_TERMINAL
PAID_NOTIFICATIONS_ENABLED PAID_NOTIFICATIONS_START_AT PAID_RABBIT_PASSWORD
PAID_RABBIT_PUBLISH_URL PAID_RABBIT_USER PAID_SMTP_FROM PAID_SMTP_HOST PAID_SMTP_PASSWORD
PAID_SMTP_PORT PAID_SMTP_SECURE PAID_SMTP_USER PAYPAL_CLIENT_ID PAYPAL_CLIENT_SECRET
PAYPAL_ENABLED PAYPAL_ENVIRONMENT PAYPAL_WEBHOOK_ID PORT PUBLIC_BACKEND_URL R2_ACCESS_KEY_ID
R2_BUCKET R2_ENDPOINT R2_PREFIX R2_PUBLIC_URL R2_SECRET_ACCESS_KEY REDIS_URL
STAFF_ACCESS_ENABLED STOREFRONT_URL STORE_CORS WOO_COMPAT_API_KEYS WOO_COMPAT_CREATE_ENABLED
WOO_COMPAT_TIMEZONE WORDPRESS_HISTORY_DIR WORDPRESS_IMPORT_FILE
""".split()


def remote_env():
    values = dict.fromkeys(KEYS, 'preserve')
    values.update(DATABASE_URL='postgresql://user@127.0.0.1:8432/d4u_medusa?sslmode=disable',
                  JWT_SECRET='a'*64, COOKIE_SECRET='b'*64, HOST='127.0.0.1', PORT='9055',
                  NODE_ENV='production', BUSINESS_ENVIRONMENT='test', STAFF_ACCESS_ENABLED='true',
                  R2_ENDPOINT='https://acct123.r2.cloudflarestorage.com/', R2_BUCKET='d4u-media',
                  R2_PREFIX='/test_c365/medusa/', WOO_COMPAT_API_KEYS='[{"fixture":true}]')
    for k in ('ADMIN_CORS', 'STORE_CORS', 'AUTH_CORS', 'PUBLIC_BACKEND_URL', 'STOREFRONT_URL'):
        values[k] = host.ORIGIN
    return ''.join(host.assignment(k, v) for k, v in values.items())


class HostCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        paths = dict(ROOT=self.root, COOKIE=self.root/'cookie.env', ENV=self.root/'backend.env',
                     BACKUPS=self.root/'backup', VHOST=self.root/'test.conf', UNITS=self.root,
                     OVERRIDE=self.root/'90-d4u-release.conf', ENABLED=self.root/'sites-enabled')
        change = patch.multiple(host, **paths, identity=lambda: (os.getuid(), os.getgid()), stage=Mock())
        change.start()
        self.addCleanup(change.stop)
        host.VHOST.write_bytes(BEFORE)
        host.ENV.write_text(remote_env())
        host.ENABLED.mkdir()
        (host.ENABLED/host.VHOST.name).symlink_to(host.VHOST)
        for peer in host.PEERS:
            file = self.root / (peer + '.conf')
            file.write_text(peer)
            (host.ENABLED/file.name).symlink_to(file)


class Environments(HostCase):
    def test_merge_preserves_all_63_remote_fields_and_stays_stable(self):
        original = remote_env() + "# operator\nUNKNOWN='leave this alone'\nCUSTOM_ORDER_EMAIL_ENABLED=\n"
        self.assertEqual(len(set(KEYS)), 63)
        merged = host.merge_backend(original, {**IAM, 'FEISHU_ENABLED': 'ignore', 'CUSTOM_ORDER_EMAIL_ENABLED': 'true'})
        self.assertTrue(merged.startswith(original))
        result = host.parse_env(merged)
        self.assertEqual(host.parse_env(original).items() - result.items(), set())
        self.assertTrue(IAM.items() <= result.items())
        self.assertTrue(host.FIXED.items() <= result.items())
        self.assertEqual(result['CUSTOM_STOREFRONT_URL'], 'https://testmedusa.365d4u.com')
        self.assertEqual(result['CUSTOMER_AUTH_TRUSTED_PROXIES'], '127.0.0.1')
        self.assertEqual(result['IAM_REDIRECT_URI'], host.ORIGIN + '/auth/staff/iam/callback')
        self.assertEqual(result['STAFF_IAM_LOGOUT_REDIRECT_URI'], host.ORIGIN + '/app/login')
        self.assertEqual(result['STAFF_IAM_ENABLED'], 'true')
        self.assertNotIn('STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS', result)
        self.assertNotIn('STAFF_PASSWORD_LOGIN_ENABLED', result)
        secrets = [result[k] for k in ('JWT_SECRET', 'COOKIE_SECRET', 'CUSTOMER_AUTH_OTP_SECRET',
                                       'STAFF_IAM_TOKEN_ENCRYPTION_KEY')]
        self.assertEqual(len(set(secrets)), 4)
        for secret in secrets[2:]:
            self.assertRegex(secret, r'^[0-9a-f]{64}$')
        self.assertEqual(host.merge_backend(merged, {'IAM_CLIENT_SECRET': 'ignored'}), merged)

    def test_optional_admin_and_password_require_explicit_input(self):
        source = self.root / 'local'
        source.write_text(''.join(host.assignment(k, v) for k, v in IAM.items()) +
                          'IAM_REDIRECT_URI=http://localhost/callback\nSTAFF_PASSWORD_LOGIN_ENABLED=true\n'
                          'STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS=["dev"]\nJWT_SECRET=local\n')
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(deploy['iam_settings'](source), IAM)
            os.environ.update(STAFF_PASSWORD_LOGIN_ENABLED='false', STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS='["ok"]')
            saved = host.merge_backend(remote_env() + 'STAFF_PASSWORD_LOGIN_ENABLED=true\n',
                                       deploy['iam_settings'](source))
        settings = host.parse_env(saved)
        self.assertEqual(settings['STAFF_PASSWORD_LOGIN_ENABLED'], 'false')
        self.assertEqual(settings['STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS'], '["ok"]')
        self.assertEqual(host.merge_backend(saved, {}), saved)

    def test_rejects_unsafe_environment(self):
        for key in ('ADMIN_CORS', 'STORE_CORS', 'AUTH_CORS'):
            with self.subTest(key=key), self.assertRaises(ValueError):
                host.merge_backend(remote_env().replace(key + '="', key + '="http://localhost:3001,'), IAM)
        for key in ('IAM_REDIRECT_URI', 'STAFF_IAM_LOGOUT_REDIRECT_URI'):
            with self.assertRaises(ValueError):
                host.merge_backend(remote_env(), {**IAM, key: 'http://127.0.0.1/'})
            with self.assertRaises(ValueError):
                host.merge_backend(remote_env() + key + '=http://localhost/\n', IAM)
        for extra in ('JWT_SECRET=duplicate', 'CUSTOMER_AUTH_OTP_SECRET=' + 'b'*64,
                      'STAFF_IAM_TOKEN_ENCRYPTION_KEY=' + 'a'*64,
                      'STAFF_IAM_TOKEN_ENCRYPTION_KEY=' + 'c'*64 + '\nCUSTOMER_AUTH_OTP_SECRET=' + 'c'*64):
            with self.assertRaises(ValueError):
                host.merge_backend(remote_env() + extra, IAM)
        for supplied in ({}, {**IAM, 'IAM_CLIENT_SECRET': 'bad\nOTHER=x'}, {**IAM, 'STAFF_PASSWORD_LOGIN_ENABLED': 'yes'}):
            with self.assertRaises(ValueError):
                host.merge_backend(remote_env(), supplied)

    def test_web_uses_only_remote_audience_and_public_pins(self):
        values = host.parse_env(remote_env())
        public = {'MEDUSA_PUBLISHABLE_KEY': 'pk_fixture'}
        with patch.dict(os.environ, dict.fromkeys(host.GOOGLE, '123-local.apps.googleusercontent.com')):
            for backend in (values, dict(values, GOOGLE_OAUTH_CLIENT_IDS='')):
                settings = host.web_settings(backend, public)
                for key in host.GOOGLE:
                    self.assertEqual(settings[key], '')
        audience = '123-web.apps.googleusercontent.com'
        values['GOOGLE_OAUTH_CLIENT_IDS'] = 'invalid, ' + audience
        for key in host.GOOGLE:
            self.assertEqual(host.web_settings(values, public)[key], audience)
        self.assertFalse(any('SECRET' in k or 'ACCESS_KEY' in k for k in settings))
        for key in ('APP_ORIGIN', 'NEXT_PUBLIC_SITE_URL', 'NEXT_PUBLIC_MEDUSA_BACKEND_URL'):
            self.assertEqual(settings[key], host.ORIGIN)
        self.assertEqual(settings['MEDUSA_BACKEND_URL'], 'http://127.0.0.1:9055')
        for prefix in ('', 'NEXT_PUBLIC_'):
            self.assertEqual(settings[prefix + 'R2_UPLOAD_PATH_PREFIX'], '/d4u-media/test_c365/medusa/pending-video/')
        env_file = self.root / 'build.env'
        env_file.write_text(''.join(host.assignment(k, v) for k, v in settings.items()))
        probe = """
            import assert from 'node:assert/strict'
            import { handlePublicAuthForward } from './src/lib/bff-auth.ts'
            const site = process.env.APP_ORIGIN
            const path = '/store/account/auth/otp/request'
            const calls = []
            const fetchImpl = async url => { calls.push(url); return Response.json({ ok: true }) }
            const post = origin => handlePublicAuthForward(new Request(site + '/account/api/auth/otp/request', {
                method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: 'customer@example.test' })
            }), path, ['email'], { fetchImpl })
            assert.equal((await post(site)).status, 200)
            const rejected = await post('https://other.example.test')
            assert.equal(rejected.status, 403)
            assert.equal((await rejected.json()).code, 'FORBIDDEN_ORIGIN')
            assert.deepEqual(calls, ['http://127.0.0.1:9055' + path])
        """
        subprocess.run(['node', '--import', './tests/ts-resolve-hook.mjs', '--experimental-strip-types',
                        f'--env-file={env_file}', '--input-type=module',
                        '-e', probe], cwd=SCRIPTS.parent/'apps/web', env={'PATH': os.environ['PATH']}, check=True)

    def test_r2_rejects_invalid_and_conflicting_locations(self):
        backend = host.parse_env(remote_env())
        for key, value in [('R2_ENDPOINT', 'https://other.example'), ('R2_ENDPOINT', 'https://user@acct.r2.cloudflarestorage.com'),
                           ('R2_BUCKET', 'media/foreign'), ('R2_PREFIX', '../other'), ('R2_PREFIX', ''),
                           ('MEDUSA_R2_BUCKET', 'conflict')]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                host.web_upload_settings({**backend, key: value})

    def test_private_persistent_cookie(self):
        host.write_cookie()
        saved = host.COOKIE.read_bytes()
        self.assertRegex(saved, rb'^STOREFRONT_COOKIE_SECRET="[a-f0-9]{64}"\n$')
        self.assertEqual(host.COOKIE.stat().st_mode & 0o777, 0o600)
        host.write_cookie()
        self.assertEqual(host.COOKIE.read_bytes(), saved)
        host.COOKIE.write_text('STOREFRONT_COOKIE_SECRET=short\n')
        with self.assertRaises(ValueError):
            host.write_cookie()


class Nginx(HostCase):
    def test_byte_preserving_idempotent_render(self):
        live = BEFORE.replace(b'    listen 443', b'    real_ip_header X-Forwarded-For;\n    listen 443')
        live = live.replace(b'    location @woo', b'    # preserved whitespace\r\n    location @woo')
        render = nginx['render_test_config']
        site = render(live)
        self.assertEqual(site, render(site))
        start, end = b'# D4U WOO COMPAT START', b'# D4U WOO COMPAT END'
        self.assertEqual(site.count(live[live.index(start):live.index(end)+len(end)]), 1)
        for selector in ('= /wp-admin/admin-ajax.php', '= /api/collection'):
            self.assertEqual(nginx['location'](live.decode(), selector), nginx['location'](site.decode(), selector))
        for line in live.splitlines():
            if any(k in line for k in (b'ssl_certificate', b'real_ip', b'acme-challenge')):
                self.assertIn(line, site)
        self.assertEqual(site.count(b'error_page 418'), 1)
        self.assertEqual(site.count(b'return 418;'), 1)
        self.assertEqual(site.count(b'error_page 419 = @d4u_crm_forbidden;'), 2)
        self.assertIn(b'CRM_SCOPE_FORBIDDEN', site)
        self.assertNotIn(b'proxy_set_header x-d4u-integration-key', site.lower())
        for bad in (live + start, live.replace(end, b''), live.replace(b'return 418;', b''),
                    site.replace(b'error_page 419', b'error_page 418')):
            with self.assertRaises(ValueError):
                render(bad)

    def test_routing_headers_callback_logs_and_rate_limits(self):
        site = nginx['render_test_config'](BEFORE).decode()
        self.assertNotIn('location = /app/invoices', site)
        self.assertEqual(site.count('location = /ready { return 404; }'), 2)
        self.assertIn('checkout/callback|auth/staff/iam', site.split('listen 443')[0])
        routes = {3001: ('/', '= /pay', '^~ /pay/', '^~ /checkout/callback', '= /account',
                         '^~ /account/', '^~ /account/api/', '^~ /_next/'),
                  8100: ('~ ^/(payit|checkout/order-pay|api/invoices)(/|$)', nginx['ASSETS']),
                  9055: ('~ ^/(app|admin|store|hooks|webhooks)(/|$)', '^~ /auth/', '^~ /store/payment-cards/',
                         '^~ /auth/staff/iam/', '= /auth/session', '= /auth/token/refresh')}
        for port, selectors in routes.items():
            for selector in selectors:
                block = nginx['location'](site, selector)
                self.assertIn(f'proxy_pass http://127.0.0.1:{port};', block)
                for header in ('Host $host', 'X-Forwarded-Host $host', 'X-Forwarded-For $remote_addr',
                               'X-Forwarded-Proto https'):
                    self.assertIn('proxy_set_header ' + header + ';', block)
                if '/auth/' in selector and selector != '^~ /auth/':
                    self.assertNotIn('limit_req', block)
                if selector in ('^~ /pay/', '^~ /checkout/callback', '^~ /auth/staff/iam/', '^~ /store/payment-cards/'):
                    self.assertIn(nginx['private_logs'], block)
        self.assertIn('limit_req zone=d4u_invoice', nginx['location'](site, '^~ /store/payment-cards/'))
        self.assertIn('client_max_body_size 64k', nginx['location'](site, '^~ /account/api/'))
        self.assertIn('Retry-After 10 always', site)

    def test_global_validation_failure_restores_original_without_reload(self):
        candidate = nginx['render_test_config'](BEFORE)
        seen = []
        def execute(*cmd):
            seen.append((cmd, host.VHOST.read_bytes()))
            if len(seen) == 1:
                raise RuntimeError()
        with patch.object(host, 'execute', execute), self.assertRaises(RuntimeError):
            host.publish('nginx', RELEASE, {host.VHOST: (candidate, 0o644, None)})
        self.assertEqual(seen, [(('nginx', '-t'), candidate), (('nginx', '-t'), BEFORE)])
        self.assertEqual((host.BACKUPS/RELEASE/host.VHOST.name).read_bytes(), BEFORE)
        self.assertEqual(len(json.loads((host.BACKUPS/RELEASE/'sites.json').read_text())), 5)

    def test_reload_failure_and_peer_drift_restore_live_file(self):
        for change_peer in (False, True):
            peers = host.peer_manifest()
            cmd = Mock()
            def execute(*args):
                cmd(*args)
                if cmd.call_count == 2:
                    if change_peer:
                        (host.ENABLED/'default.conf').write_text('updated')
                    else:
                        raise RuntimeError()
            with patch.object(host, 'execute', execute), self.assertRaises((ValueError, RuntimeError)):
                host.switch('nginx', {host.VHOST: (b'candidate', 0o644, None)}, peers)
            self.assertEqual(host.VHOST.read_bytes(), BEFORE)
            self.assertEqual(cmd.call_args_list, [call('nginx', '-t'), call('systemctl', 'reload', 'nginx')]*2)

    def test_pretest_and_explicit_rollback(self):
        candidate = nginx['render_test_config'](BEFORE)
        request = dict(release=RELEASE, candidate=candidate.decode(), original=host.digest(host.VHOST))
        with patch.object(host, 'execute') as cmd, patch.object(host, 'probe') as probe:
            host.apply_nginx(request)
            self.assertEqual(cmd.call_args_list[0].args[:3], ('nginx', '-t', '-c'))
            self.assertEqual(probe.call_args_list, [call(host.BACKEND), call(host.WEB)])
            self.assertEqual(host.VHOST.read_bytes(), candidate)
            host.rollback(RELEASE)
            self.assertEqual(host.VHOST.read_bytes(), BEFORE)
            with self.assertRaises(ValueError):
                host.rollback(RELEASE)


class Deployment(HostCase):
    def test_locked_target_agent_and_known_hosts(self):
        import paramiko
        parse = deploy['parse_args']
        with patch.dict(os.environ, {}, clear=True), patch.object(paramiko, 'SSHClient') as ssh:
            args = parse(['--preflight-only'])
            deploy['connect'](args)
            client = ssh.return_value
            client.load_system_host_keys.assert_called_once()
            self.assertIsInstance(client.set_missing_host_key_policy.call_args.args[0], paramiko.RejectPolicy)
            self.assertEqual(client.connect.call_args.args, ('177.3.43.115',))
            options = client.connect.call_args.kwargs
            self.assertEqual((options['port'], args.pg_port), (32783, 8432))
            self.assertTrue(options['allow_agent'] and options['look_for_keys'])
            self.assertIsNone(options['password'])
            for option, value in (('--ssh-host', 'localhost'), ('--ssh-port', '22'), ('--pg-port', '5432'),
                                  ('--node-bin', '/usr/bin'), ('--node-bin', '/opt/../bin')):
                with self.assertRaises(ValueError):
                    parse(['--deploy-web', option, value])
            with self.assertRaises(ValueError):
                parse(['--rollback', '../../bad'])
            for argv in ([], ['--deploy-web', '--prepare-runtime'], ['--upload-only']):
                with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                    parse(argv)

    def test_db_address_and_test_origin(self):
        good = 'postgresql://127.0.0.1:8432/d4u_medusa'
        host.validate_database(good)
        for url in (good.replace('8432', '5432'), good.replace('127.0.0.1', 'example.test'),
                    good + 'l', good + '?port=5432', good + '?host=foreign'):
            with self.assertRaises(ValueError):
                host.validate_database(url)

    def test_failed_remote_output_is_never_forwarded(self):
        secret = 'PRIVATE-SENTINEL'
        client = Mock()
        stdout = Mock()
        stdout.__iter__ = Mock(return_value=iter(['building\n', secret, 'test ' + secret]))
        stdout.channel.recv_exit_status.return_value = 1
        stdin = Mock()
        client.exec_command.return_value = stdin, stdout, io.StringIO(secret)
        output = io.StringIO()
        with redirect_stdout(output), redirect_stderr(output), self.assertRaises(RuntimeError) as error:
            deploy['run'](client, {'iam': secret})
        self.assertNotIn(secret, str(error.exception) + output.getvalue() + str(client.exec_command.call_args))
        self.assertIn(secret, str(stdin.write.call_args_list[-1]))
        self.assertEqual(output.getvalue(), 'building\n')
        with patch.dict(deploy['main'].__globals__, connect=Mock(side_effect=RuntimeError(secret))), \
                redirect_stderr(output):
            self.assertEqual(deploy['main'](['--backup-only']), 1)
        self.assertNotIn(secret, output.getvalue())

    def test_woo_mobile_preflight_matches_backend_sources(self):
        src = SCRIPTS.parent / 'apps/backend/src'
        for entry in host.WOO_ENTRIES:
            self.assertTrue((src / (entry + '.ts')).is_file(), entry)
        for module in ('auth', 'orders', 'order-routes', 'handlers', 'middlewares'):
            self.assertIn('compat/woo-mobile/' + module, host.WOO_ENTRIES)

    def test_release_archives_include_only_app_and_required_dependencies(self):
        head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=SCRIPTS, text=True).strip()
        for app in ('backend', 'web'):
            sha, data = deploy['package'](app, 'HEAD')
            self.assertEqual(sha, head)
            with tarfile.open(fileobj=io.BytesIO(data)) as tar:
                names = {item.name for item in tar if item.isfile()}
            roots = {'package.json', 'package-lock.json'} if app == 'backend' else set()
            prefixes = (f'apps/{app}/', 'packages/contracts/')
            if app == 'backend':
                prefixes += ('packages/customization-core/',)
            self.assertTrue(roots <= names)
            self.assertTrue(all(p.startswith(prefixes) for p in names - roots))
            self.assertFalse(any(re.search(r'/(\.env|\.medusa/|\.next/)', p) for p in names))
            self.assertIn(f'apps/{app}/package-lock.json', names)
            self.assertIn('packages/contracts/src/index.ts', names)
            if app == 'web':
                self.assertIn('packages/contracts/src/storefront.ts', names)

    def test_pinned_archive_excludes_tracked_outputs_and_worktree_changes(self):
        package = deploy['package']
        repo = self.root/'repo'
        repo.mkdir()

        def git(*args):
            return subprocess.check_output(['git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.test',
                                            *args], cwd=repo, text=True).strip()

        required = {'apps/web/package.json', 'apps/web/package-lock.json', 'packages/contracts/src/index.ts'}
        for name in required | {'apps/web/.next/static/chunk.js', 'apps/web/.env.local', 'apps/storefront/old.js',
                                'packages/contracts/.medusa/server/index.js', 'packages/contracts/.env.test/data'}:
            path = repo/name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('pinned')
        manifest = repo/'apps/web/package.json'
        env = dict(PATH=os.environ['PATH'], HOME=str(self.root), GIT_CONFIG_NOSYSTEM='1')
        with patch.dict(package.__globals__, ROOT=repo), patch.dict(os.environ, env, clear=True):
            git('init', '-q')
            git('add', '-f', '.')
            git('commit', '-qm', 'pinned')
            pinned = git('rev-parse', 'HEAD')
            manifest.write_text('newer')
            git('commit', '-qam', 'newer')
            manifest.write_text('dirty')
            (repo/'apps/web/untracked').touch()
            sha, data = package('web', pinned)
        self.assertEqual(sha, pinned)
        with tarfile.open(fileobj=io.BytesIO(data)) as tar:
            self.assertEqual({item.name for item in tar if item.isfile()}, required)
            self.assertEqual(tar.extractfile('apps/web/package.json').read(), b'pinned')

    def test_backend_archive_rejects_missing_dependencies_and_private_files(self):
        paths = ['apps/backend', 'package.json', 'package-lock.json', 'packages/contracts', 'packages/customization-core']
        entries = ['package.json', 'package-lock.json', 'apps/backend/package.json', 'apps/backend/package-lock.json']
        for pkg in ('contracts', 'customization-core'):
            entries.extend([f'packages/{pkg}/src/index.ts', f'apps/backend/src/shared/{pkg}/index.ts'])
        def validate(names):
            data = io.BytesIO()
            with tarfile.open(fileobj=data, mode='w:gz') as tar:
                for name in names:
                    tar.addfile(tarfile.TarInfo(name))
            deploy['validate_archive']('backend', paths, data.getvalue())
        with self.assertRaisesRegex(ValueError, 'Woo Mobile'):
            validate(entries)
        entries.extend('apps/backend/src/' + p + '.ts' for p in host.WOO_ENTRIES)
        validate(entries)
        for missing in ('package.json', 'package-lock.json', 'packages/contracts/src/index.ts'):
            with self.assertRaises(ValueError):
                validate([name for name in entries if name != missing])
        for extra in ('apps/storefront/src/server.mjs', 'apps/backend/.env', 'apps/backend/.medusa/server/admin.js',
                      'packages/contracts/.env.local', 'packages/contracts/.next/BUILD_ID'):
            with self.assertRaises(ValueError):
                validate(entries + [extra])

    def test_swap_is_idempotent_and_rejects_unrelated_file(self):
        fstab, swap, swaps = (self.root / p for p in ('fstab', 'swap', 'swaps'))
        fstab.write_text('# existing\n')
        swaps.write_text('Filename Type Size Used Priority\n')
        commands = []
        def execute(*cmd):
            commands.append(cmd)
            if cmd[0] == 'dd':
                # A sparse local stand-in avoids allocating four GiB during tests.
                with Path(cmd[2][3:]).open('wb') as f:
                    f.truncate(4 * 1024**3)
            if cmd[0] == 'swapon':
                swaps.write_text(str(swap) + ' file 4194300 0 -2\n')
        with patch.multiple(host, FSTAB=fstab, SWAP=swap, SWAPS=swaps, execute=execute), \
                patch.object(host.shutil, 'disk_usage', return_value=Mock(free=9*1024**3)):
            host.prepare_swap()
            host.prepare_swap()
            self.assertEqual([c[0] for c in commands], ['dd', 'mkswap', 'swapon'])
            self.assertEqual(fstab.read_text(), f'# existing\n{swap} none swap sw 0 0\n')
            swap.write_bytes(b'other')
            with self.assertRaises(ValueError):
                host.prepare_swap()
            self.assertEqual(swap.read_bytes(), b'other')

    def test_backup_targets_db_and_required_files(self):
        with patch.object(host, 'execute', return_value='/fixture') as execute, patch.object(subprocess, 'run') as cmd:
            host.full_backup(RELEASE)
        dump = cmd.call_args_list[0].args[0]
        self.assertIn('pg_dump', dump)
        self.assertEqual(dump[-4:], ['-p', '8432', '-d', 'd4u_medusa'])
        archive = next(c.args for c in execute.call_args_list if c.args[:2] == ('tar', '-cpf'))
        self.assertEqual((host.BACKUPS/RELEASE/'backend.env').read_bytes(), host.ENV.read_bytes())
        for path in (host.ROOT/'apps/backend', host.VHOST, host.DROPS, host.RELAY, host.UNITS/host.BACKEND):
            self.assertIn(path, archive)
        self.assertEqual(execute.call_args_list[-1].args, ('sha256sum', '-c', 'SHA256SUMS'))

    def test_backend_build_order_and_sanitized_execution(self):
        node = host.NODE_BIN
        backend = host.ROOT / 'releases/backend' / RELEASE / 'apps/backend'
        commands = []
        def execute(*args, **kwargs):
            commands.append((args, kwargs))
            if args[1:] == ('run', 'build'):
                server = backend / '.medusa/server'
                paths = [server/'public/admin/index.html', server/'src/api/auth/staff/iam/config/route.js']
                for path in paths + [server / 'src' / (p + '.js') for p in host.WOO_ENTRIES]:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.touch()
        settings = host.parse_env(host.merge_backend(remote_env(), IAM))
        with patch.object(host, 'execute', execute), patch.object(host, 'check_runtime'):
            self.assertEqual(host.build('backend', RELEASE, node, b'archive', settings), backend)
        self.assertEqual([args[1] for args, _ in commands], ['-xzf', 'ci', 'ci', 'run', 'run', '-e'])
        self.assertEqual(commands[1][1]['cwd'], backend.parents[1])
        self.assertEqual(commands[1][0][:4], (node + '/npm', 'ci', '--ignore-scripts', '--include=dev'))
        self.assertEqual([kwargs['cwd'] for _, kwargs in commands[2:5]], [backend] * 3)
        self.assertIn('--include=dev', commands[2][0])
        self.assertNotIn('--ignore-scripts', commands[2][0])
        self.assertEqual([args[2] for args, _ in commands[3:5]], ['check:shared', 'build'])
        self.assertIn('runtimePreflight()', commands[-1][0][-1])
        for args, kwargs in commands:
            self.assertEqual(kwargs['user'], os.getuid())
            self.assertTrue(kwargs['env']['PATH'].startswith(node + ':'))
            self.assertNotIn('IAM_CLIENT_SECRET', str(args))
        self.assertEqual(commands[-1][1]['env']['IAM_CLIENT_SECRET'], IAM['IAM_CLIENT_SECRET'])
        self.assertNotIn('IAM_CLIENT_SECRET', commands[1][1]['env'])
        self.assertNotIn('IAM_CLIENT_SECRET', commands[2][1]['env'])

    def test_target_verifies_live_unit_site_and_database(self):
        drops, relay = self.root/'drops', self.root/'relay.env'
        drops.mkdir()
        relay.touch()
        (self.root/host.BACKEND).write_text('EnvironmentFile=' + str(host.ENV))
        (drops/'65-order-paid-relay.conf').write_text('EnvironmentFile=' + str(relay))
        (drops/'75-woo-mobile-test.conf').write_text('Environment="WOO_MOBILE_ENABLED=true"')
        calls = [host.USER, str(host.ROOT/'apps/backend/.medusa/server'), 'd4u_medusa|8432|on']
        with patch.multiple(host, DROPS=drops, RELAY=relay), patch.object(os, 'geteuid', return_value=0), \
                patch.object(host, 'execute', side_effect=calls) as execute:
            self.assertEqual(host.target(), host.parse_env(remote_env()))
            self.assertIn('PGOPTIONS=-c default_transaction_read_only=on', execute.call_args.args)
            for invalid in ([host.USER, '/var/www/other'], calls[:2] + ['d4u_medusa|5432|on']):
                execute.side_effect = invalid
                with self.assertRaises(ValueError):
                    host.target()
            host.VHOST.write_bytes(BEFORE.replace(b'testmedusa.', b'other.'))
            with self.assertRaises(ValueError):
                host.target()


    def test_checks_happen_before_mutation_and_preflight_never_installs(self):
        request = dict(release=RELEASE, node=host.NODE_BIN, original=host.digest(host.VHOST), action='preflight-only')
        with patch.object(os, 'umask'), patch.object(host, 'target') as check, \
                patch.object(host, 'execute') as cmd, patch.object(host, 'atomic') as write, \
                patch.object(host, 'prepare_runtime') as install, patch.object(Path, 'read_text', return_value=''):
            host.dispatch(request, b'')
            check.assert_called_once()
            check.side_effect = ValueError()
            for action in deploy['ACTIONS']:
                with self.assertRaises(ValueError):
                    host.dispatch(dict(request, action=action), b'')
            cmd.assert_not_called()
            write.assert_not_called()
            install.assert_not_called()

    def test_backend_probe_failure_rolls_back_env_and_override(self):
        old = host.ENV.read_bytes()
        files = {host.ENV: (b'candidate', 0o600, host.identity()), host.OVERRIDE: (b'new unit', 0o644, None)}
        with patch.object(host, 'execute'), patch.object(host, 'restart', side_effect=[RuntimeError(), None]) as restart:
            with self.assertRaises(RuntimeError):
                host.publish('backend', RELEASE, files)
        self.assertEqual(host.ENV.read_bytes(), old)
        self.assertFalse(host.OVERRIDE.exists())
        self.assertEqual(restart.call_args_list, [call(host.BACKEND, legacy=False), call(host.BACKEND, legacy=True)])

    def test_deploy_preserves_dropins_and_restores_exact_env(self):
        relay = self.root / 'relay.env'
        relay.write_text('PAID_RABBIT_USER=override\n')
        original = host.ENV.read_bytes()
        for name in ('65-order-paid-relay.conf', '75-woo-mobile-test.conf'):
            (self.root/name).write_bytes(b'unchanged')
        request = dict(release=RELEASE, iam=IAM, node=host.NODE_BIN)
        with patch.multiple(host, DROPS=self.root, RELAY=relay), \
                patch.object(host, 'build', return_value=self.root/'candidate') as build, \
                patch.object(host, 'execute'), patch.object(host, 'restart') as restart:
            host.deploy('backend', request, host.parse_env(original.decode()), b'source')
            runtime = build.call_args.args[-1]
            self.assertEqual(runtime['PAID_RABBIT_USER'], 'override')
            self.assertEqual(runtime['WOO_MOBILE_ENABLED'], 'true')
            self.assertEqual(host.ENV.stat().st_mode & 0o777, 0o600)
            self.assertTrue(host.ENV.read_bytes().startswith(original))
            override = host.OVERRIDE.read_text()
            self.assertIn('candidate/.medusa/server', override)
            self.assertIn('--max-semi-space-size=64', override)
            self.assertIn('runtimePreflight()', override)
            self.assertNotIn(IAM['IAM_CLIENT_SECRET'], override)
            restart.assert_called_once_with(host.BACKEND, legacy=False)
            host.rollback(RELEASE)
        self.assertEqual(host.ENV.read_bytes(), original)
        self.assertFalse(host.OVERRIDE.exists())
        for name in ('65-order-paid-relay.conf', '75-woo-mobile-test.conf'):
            self.assertEqual((self.root/name).read_bytes(), b'unchanged')

    def test_warmup_is_fingerprinted_and_rollback_restores_prior_override(self):
        previous = b'[Service]\nExecStart=\nExecStart=/old/node cli.js start\n'
        host.OVERRIDE.write_bytes(previous)
        before = host.snapshot('backend')
        override = host.unit('backend', self.root, host.NODE_BIN).encode()
        files = {**before, host.OVERRIDE: (override, 0o644, host.identity())}
        with patch.object(host, 'execute'), patch.object(host, 'restart'):
            host.publish('backend', RELEASE, files)
            manifest = json.loads((host.BACKUPS/RELEASE/'rollback.json').read_text())
            self.assertEqual(manifest['after'], host.fingerprints(files))
            host.OVERRIDE.write_bytes(override.replace(b'--max-semi-space-size=64', b''))
            with self.assertRaisesRegex(ValueError, 'Current release has changed'):
                host.rollback(RELEASE)
            host.OVERRIDE.write_bytes(override)
            host.rollback(RELEASE)
        self.assertEqual(host.snapshot('backend'), before)

    def test_backend_start_awaits_warmup_in_cli_process_and_fails_closed(self):
        unit = host.unit('backend', self.root, host.NODE_BIN)
        commands = [line.split('=', 1)[1] for line in unit.splitlines() if line.startswith('ExecStart=/')]
        self.assertEqual(len(commands), 1)
        argv = shlex.split(commands[0])
        self.assertEqual(argv[:2], [host.NODE_BIN + '/node', '--max-semi-space-size=64'])
        server = self.root/'.medusa/server'
        modules = self.root/'node_modules'

        def write(path, code):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(code)

        for name in ('r2-file', 'paypal', 'oceanpayment'):
            write(server/'src/modules'/name/'index.js', f"(global.loaded ??= []).push('{name}')")
        write(modules/'@medusajs/framework/index.js', "global.loaded.push('framework')")
        write(server/'src/lib/runtime-preflight.js', """
            exports.runtimePreflight = async () => {
                await new Promise(resolve => setImmediate(resolve))
                if (process.env.FAIL) throw new Error(process.env.FAIL)
                global.loaded.push('ready')
            }
        """)
        write(modules/'@medusajs/cli/cli.js', "console.log(JSON.stringify([global.loaded, process.argv.slice(2)]))")

        def start(**env):
            return subprocess.run(['node', *argv[1:]], cwd=server, env=dict(PATH=os.environ['PATH'], **env),
                                  capture_output=True, text=True, timeout=10)

        result = start()
        self.assertEqual(result.returncode, 0, result.stderr)
        loaded, args = json.loads(result.stdout)
        self.assertEqual(loaded, ['r2-file', 'paypal', 'oceanpayment', 'framework', 'ready'])
        self.assertEqual(args, ['start', '--host', '127.0.0.1', '--port', '9055'])
        failed = start(FAIL='PRIVATE-SENTINEL')
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(failed.stdout, '')
        self.assertNotIn('PRIVATE-SENTINEL', failed.stderr)

    def test_web_first_activation_failure_removes_unit(self):
        unit = host.UNITS / host.WEB
        with patch.object(host, 'execute') as cmd, patch.object(host, 'restart', side_effect=RuntimeError()):
            with self.assertRaises(RuntimeError):
                host.publish('web', RELEASE, {unit: (b'web', 0o644, None)})
            self.assertIn(call('systemctl', 'disable', '--now', host.WEB), cmd.call_args_list)
            self.assertFalse(unit.exists())

    def test_readiness_requires_true_and_iam_enabled(self):
        for responses in ([b'{"ready":false}'], [b'{"ready":1}'], [b'{"ready":true}', b'{"enabled":false}']):
            with patch.object(host, 'fetch', side_effect=responses), self.assertRaises(ValueError):
                host.probe(host.BACKEND)
        with patch.object(host, 'fetch', side_effect=[b'{"ready":true}', b'{"enabled":true}']) as fetch:
            host.probe(host.BACKEND)
            self.assertEqual(fetch.call_args_list, [call(9055, '/ready'), call(9055, '/auth/staff/iam/config')])
        with patch.object(host.http.client, 'HTTPConnection') as conn:
            conn.return_value.getresponse.return_value.status = 302
            with self.assertRaises(ValueError):
                host.fetch(3001, '/')

    def test_web_probe_requires_real_asset_and_cart(self):
        with patch.object(host, 'fetch', side_effect=[b'<html><script src="/_next/static/chunk.js">',
                                                     b'js', b'<html>', b'<html>', b'{"cart":null}']) as fetch:
            host.probe(host.WEB)
            self.assertEqual([c.args[1] for c in fetch.call_args_list],
                             ['/', '/_next/static/chunk.js', '/shop', '/account/login', '/account/api/cart'])
        with patch.object(host, 'fetch', return_value=b'<html>old storefront'), self.assertRaises(ValueError):
            host.probe(host.WEB)

    def test_dedicated_node_systemd_paths(self):
        for app, port in [('backend', 9055), ('web', 3001)]:
            unit = host.unit(app, self.root, host.NODE_BIN)
            self.assertIn('ExecStart=/opt/d4u-node22/bin/node', unit)
            self.assertIn('Environment=PATH=/opt/d4u-node22/bin:', unit)
            self.assertIn('127.0.0.1 --port ' + str(port), unit)
            self.assertNotIn('/usr/bin/node', unit)
            self.assertNotIn('SECRET', unit)

    def test_db_tunnel_defaults_and_port_overrides(self):
        parse_args = runpy.run_path(str(SCRIPTS / 'db-tunnel.py'))['parse_args']
        with patch.dict(os.environ, {}, clear=True):
            args = parse_args([])
            self.assertEqual((args.ssh_host, args.ssh_port, args.ssh_user, args.pg_port, args.local_pg_port),
                             ('177.3.43.115', 32783, 'root', 8432, 8432))
            os.environ.update(DEPLOY_PG_PORT='5432', LOCAL_PG_PORT='15432')
            args = parse_args(['--local-pg-port', '25432'])
            self.assertEqual((args.pg_port, args.local_pg_port), (5432, 25432))

    def test_feishu_packages_middleware_dependencies_as_source_and_compiled_modules(self):
        # Standalone script tests can install TypeScript under scripts/ instead of apps/backend.
        with patch.dict(os.environ, NODE_PATH=str(SCRIPTS / 'node_modules')):
            files = set(feishu['backend_release_files']())
        root = Path('apps/backend')
        sources = {p.relative_to(root) for p in files if p.suffix == '.ts'}
        # Check the current entry point's runtime edges and several nested imports
        # independently of the release builder's TypeScript graph traversal.
        entry = Path('src/api/middlewares.ts')
        imports = re.findall(r"from ['\"](\.[^'\"]+)['\"]", (SCRIPTS.parent/root/entry).read_text())
        direct = {Path(os.path.normpath(entry.parent/module)).with_suffix('.ts') for module in imports}
        self.assertTrue(direct <= sources)
        for name in ['src/lib/crm-integration-auth.ts','src/lib/payment-return-limit.ts','src/lib/payment-url-redaction.ts',
                     'src/workflows/customization/intents.ts','src/modules/customization/outbox.ts','src/shared/contracts/index.ts']:
            self.assertIn(Path(name), sources)
        for source in sources:
            self.assertIn(root/'.medusa/server'/source.with_suffix('.js'), files)

    def test_feishu_preflight_loads_candidate_and_rejects_missing_or_incompatible_modules(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            live = root/'live'
            (live/'apps/backend/node_modules').mkdir(parents=True)
            baseline = live/'current-api'
            baseline.write_bytes(b'current')
            expected = hashlib.sha256(b'current').hexdigest() + '  current-api\n'
            files = {'feishu-baseline.sha256': expected,
                     'apps/backend/.medusa/server/instrumentation.js': 'exports.register = () => {}',
                     'apps/backend/.medusa/server/src/scripts/initialize-staff-access.js': '',
                     'apps/backend/.medusa/server/src/api/middlewares.js': "require('../lib/crm-integration-auth')"}
            archive = root/'release.tar.gz'
            def check(stage):
                with tarfile.open(archive, 'w:gz') as tar:
                    for path, contents in files.items():
                        entry = tarfile.TarInfo(path)
                        encoded = contents.encode()
                        entry.size = len(encoded)
                        tar.addfile(entry, io.BytesIO(encoded))
                return subprocess.run(feishu['preflight_command'](str(root/stage), str(archive), str(live)),
                                      shell=True, capture_output=True)
            missing = check('incomplete')
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn(b'MODULE_NOT_FOUND', missing.stderr)
            files['apps/backend/.medusa/server/src/lib/crm-integration-auth.js'] = ''
            self.assertEqual(check('complete').returncode, 0)
            baseline.write_bytes(b'previous')
            self.assertNotEqual(check('incompatible').returncode, 0)
            self.assertFalse((live/'apps/backend/.medusa').exists())


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--probe-nginx':
        subprocess.run([sys.executable, SCRIPTS/'probe-custom-nginx.py', sys.argv[2]], check=True)
    else:
        unittest.main()
