import hashlib
import http.client
import http.server
import io
import os
import re
import shlex
import runpy
import ssl
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


SCRIPTS = Path(__file__).resolve().parent
nginx = runpy.run_path(str(SCRIPTS / 'configure-nginx.py'))
feishu = runpy.run_path(str(SCRIPTS / 'deploy-feishu-test.py'))
deploy = runpy.run_path(str(SCRIPTS / 'deploy-test.py'))


class TestCustomDeployment(unittest.TestCase):
    def web_release_fixture(self, directory):
        folder = Path(directory)
        root_patch = patch.dict(deploy['deploy_web'].__globals__, {'ROOT': folder})
        root_patch.start()
        self.addCleanup(root_patch.stop)
        commands = []
        def local(path):
            if path == deploy['REMOTE'] + '/apps/backend/.env':
                return folder / 'backend-settings'
            if '/releases/' in path and path.endswith('/.env.production.local'):
                return folder / 'build-settings'
            return folder / Path(path).name
        def execute(_, cmd):
            commands.append(cmd)
            words = cmd.split()
            if words[:3] == ['if', '[', '-f']:
                path = shlex.split(cmd)[3]
                fixture_cmd = cmd.replace(shlex.quote(path), shlex.quote(str(local(path))))
                return subprocess.check_output(fixture_cmd, shell=True).decode()
            if words[0] == 'awk':
                source = ('MEDUSA_R2_ENDPOINT=https://acct123.r2.cloudflarestorage.com/\n'
                          'MEDUSA_R2_BUCKET=d4u-media\nMEDUSA_R2_PREFIX=/test_c365/medusa/\n'
                          'MEDUSA_R2_SECRET_ACCESS_KEY=fixture-secret\nR2_ACCESS_KEY_ID=fixture-key\n')
                # Exercise the deployment's actual field selection against a synthetic backend.
                return subprocess.check_output(['awk', shlex.split(cmd)[1]], input=source, text=True)
            if words[0] == 'install':
                local(words[-1]).touch(mode=0o600)
            elif words[0] == 'flock':
                script = shlex.split(cmd)[-1].replace('/var/www/d4u_medusa/apps/web/',str(folder)+'/')
                subprocess.run(['sh','-c',script], check=True)
            elif words[:2] == ['rm', '-f']:
                local(words[-1]).unlink(missing_ok=True)
        sftp = SimpleNamespace(file=lambda path, mode: local(path).open(mode), putfo=Mock(),
            chmod=lambda path, mode: local(path).chmod(mode))
        return SimpleNamespace(open_sftp=lambda: nullcontext(sftp)), execute, commands

    def test_cookie_secret_generation_preservation_and_override_are_runtime_only(self):
        deploy_web = deploy['deploy_web']
        with tempfile.TemporaryDirectory() as directory:
            c, run, commands = self.web_release_fixture(directory)
            runtime = Path(directory)/'storefront-cookie.env'
            unit = Path(directory)/'d4u-medusa-web.service'
            with patch.dict(deploy_web.__globals__, {'run':run, 'package_web':Mock(), 'print':Mock()}), \
                 patch.dict(os.environ, {'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY':'pk_fixture'}, clear=True):
                runtime.touch()
                deploy_web(c)
                generated = runtime.read_text()
                self.assertRegex(generated, r'^STOREFRONT_COOKIE_SECRET="[a-f0-9]{64}"\n$')
                self.assertEqual(runtime.stat().st_mode & 0o777, 0o600)
                deploy_web(c)
                self.assertEqual(runtime.read_text(), generated)
                self.assertIn('/apps/web/storefront-cookie.env', unit.read_text())
                self.assertNotIn('SECRET', (Path(directory)/'build-settings').read_text())
                self.assertIn('d4u_web_cart_v1=readiness',commands[-1])
                self.assertIn('/account/api/cart',commands[-1])
                supplied = 'server-secret-with-special-characters-' + '"$\\'
                os.environ['STOREFRONT_COOKIE_SECRET'] = supplied
                deploy_web(c)
                with c.open_sftp() as sftp:
                    self.assertEqual(deploy['read_cookie_secret'](sftp, str(runtime)), supplied)
                self.assertNotIn(supplied, str(commands) + unit.read_text())

    def test_short_supplied_or_existing_cookie_secret_prevents_activation(self):
        deploy_web = deploy['deploy_web']
        with tempfile.TemporaryDirectory() as directory:
            c, run, commands = self.web_release_fixture(directory)
            with patch.dict(deploy_web.__globals__, {'run':run, 'package_web':Mock()}), \
                 patch.dict(os.environ, {'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY':'pk_fixture'}, clear=True):
                (Path(directory)/'storefront-cookie.env').write_text('STOREFRONT_COOKIE_SECRET=short\n')
                for value in (None, '', 'short', 'x'*40+'\nNEXT_PUBLIC_EXPOSE=1'):
                    if value is not None:
                        os.environ['STOREFRONT_COOKIE_SECRET'] = value
                    with self.assertRaisesRegex(ValueError, 'STOREFRONT_COOKIE_SECRET'):
                        deploy_web(c)
                self.assertFalse(any('systemctl restart' in cmd for cmd in commands))

    def test_existing_unit_cookie_secret_migrates_to_private_runtime_file(self):
        deploy_web = deploy['deploy_web']
        with tempfile.TemporaryDirectory() as directory:
            c, run, _ = self.web_release_fixture(directory)
            root = Path(directory)
            preserved = 'existing-host-specific-secret-from-the-previous-release'
            (root/'d4u-medusa-web.service').write_text('EnvironmentFile=/var/www/d4u_medusa/apps/web/releases/previous/server-settings\n')
            (root/'server-settings').write_text('STOREFRONT_COOKIE_SECRET='+preserved+'\n')
            with patch.dict(deploy_web.__globals__, {'run':run, 'package_web':Mock(), 'print':Mock()}), \
                 patch.dict(os.environ, {'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY':'pk_fixture'}, clear=True):
                deploy_web(c)
            with c.open_sftp() as sftp:
                self.assertEqual(deploy['read_cookie_secret'](sftp, str(root/'storefront-cookie.env')),preserved)

    def test_db_tunnel_defaults_and_port_overrides(self):
        parse_args = runpy.run_path(str(SCRIPTS / 'db-tunnel.py'))['parse_args']
        with patch.dict(os.environ, {}, clear=True):
            args = parse_args([])
            self.assertEqual((args.ssh_host, args.ssh_port, args.ssh_user, args.pg_port, args.local_pg_port),
                             ('177.3.43.115', 32783, 'root', 8432, 8432))
            os.environ.update(DEPLOY_PG_PORT='5432', LOCAL_PG_PORT='15432')
            args = parse_args(['--local-pg-port', '25432'])
            self.assertEqual((args.pg_port, args.local_pg_port), (5432, 25432))

    def test_web_release_accepts_only_the_configured_origin_and_calls_medusa_on_loopback(self):
        deploy_web = deploy['deploy_web']
        origin = 'https://testmedusa.365d4u.com'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            c, run, _ = self.web_release_fixture(directory)
            with patch.dict(deploy_web.__globals__, {'run': run, 'package_web': Mock(), 'print': Mock()}), \
                 patch.dict(os.environ, {'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY': 'pk_fixture'}, clear=True):
                deploy_web(c)
            env_file = root/'build-settings'
            settings = dict(line.split('=', 1) for line in env_file.read_text().splitlines())
            for key in ('APP_ORIGIN', 'NEXT_PUBLIC_SITE_URL', 'NEXT_PUBLIC_MEDUSA_BACKEND_URL'):
                self.assertEqual(settings[key], origin)
            self.assertEqual(settings['MEDUSA_BACKEND_URL'], 'http://127.0.0.1:9055')
            for scope in ('', 'NEXT_PUBLIC_'):
                self.assertEqual(settings[scope + 'R2_UPLOAD_ORIGIN'], 'https://acct123.r2.cloudflarestorage.com')
                self.assertEqual(settings[scope + 'R2_UPLOAD_PATH_PREFIX'], '/d4u-media/test_c365/medusa/pending-video/')
            self.assertNotRegex(env_file.read_text(), r'ACCESS_KEY|fixture-secret|fixture-key')
            self.assertNotIn('GOOGLE_OAUTH_CLIENT_ID', settings)
            self.assertNotIn('NEXT_PUBLIC_GOOGLE_CLIENT_ID', settings)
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
            subprocess.run(['node', '--experimental-strip-types', f'--env-file={env_file}', '--input-type=module',
                            '-e', probe], cwd=SCRIPTS.parent/'apps/web', env={'PATH': os.environ['PATH']}, check=True)

    def test_google_web_release_precedence_before_build(self):
        deploy_web = deploy['deploy_web']
        primary, public = deploy['GOOGLE_WEB_KEYS']
        ids = [f'123-{name}.apps.googleusercontent.com' for name in ('local', 'backend', 'active', 'shared', 'override')]
        local_id, backend_id, active_id, shared_id, override_id = ids
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            c, run, commands = self.web_release_fixture(directory)
            web = root / 'apps/web'
            web.mkdir(parents=True)
            (web / '.env.local').write_bytes(f'LOCAL_SECRET=fixture-only\r\n{public}="{local_id}"\r\n'.encode())
            backend = root / 'backend-settings'
            unit = root / 'd4u-medusa-web.service'
            active_path = deploy['REMOTE'] + '/apps/web/releases/old/active-settings'
            shared_path = deploy['REMOTE'] + '/shared/staging-settings'
            build_settings = root / 'build-settings'
            def build(expected):
                def check_build(connection, command):
                    if 'npm run build' in command:
                        content = build_settings.read_text()
                        fields = [line for line in content.splitlines() if 'GOOGLE' in line]
                        self.assertEqual(fields, [f'{key}={expected}' for key in (primary, public)] if expected else [])
                        self.assertNotIn('fixture-only', content)
                    return run(connection, command)
                with patch.dict(deploy_web.__globals__, {'run': check_build, 'package_web': Mock(), 'print': Mock()}):
                    deploy_web(c, upload_only=True)
                self.assertIn('npm run build', commands[-1])
            with patch.dict(os.environ, {'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY': 'pk_fixture'}, clear=True):
                backend.write_text('GOOGLE_OAUTH_CLIENT_IDS=foreign.example\n')
                build(local_id)
                backend.write_bytes(f'GOOGLE_OAUTH_CLIENT_IDS="invalid, {backend_id}, {local_id}"\r\n'.encode('utf-8-sig'))
                build(backend_id)
                unit.write_text(f'EnvironmentFile={active_path}\nEnvironmentFile=-{shared_path}\n')
                (root / 'active-settings').write_text(f'{public}={active_id}\n')
                build(active_id)
                (root / 'staging-settings').write_text(f'{public}={shared_id}\nOTHER_SECRET=fixture-only\n')
                build(shared_id)
                (root / '.env.production.local').write_text(f"{primary}='{active_id}'\n")
                build(active_id)
                os.environ[public] = override_id
                build(override_id)
                os.environ[primary] = shared_id
                build(shared_id)
                os.environ[primary] = os.environ[public] = ''
                build(None)
                del os.environ[primary], os.environ[public]
                (root / '.env.production.local').write_text(f'{public}=\n')
                build(None)
            self.assertFalse(any(value in cmd for value in ids for cmd in commands))

    def test_google_active_release_survives_redeploy_and_explicit_disable_wins_at_runtime(self):
        deploy_web = deploy['deploy_web']
        primary, public = deploy['GOOGLE_WEB_KEYS']
        expected = '123-current.apps.googleusercontent.com'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            c, run, _ = self.web_release_fixture(directory)
            unit = root / 'd4u-medusa-web.service'
            build = root / 'build-settings'
            (root / 'storefront-cookie.env').write_text('STOREFRONT_COOKIE_SECRET=' + 'a' * 32 + '\n'
                                                        + primary + '=123-old.apps.googleusercontent.com\n')
            with patch.dict(deploy_web.__globals__, {'run': run, 'package_web': Mock(), 'print': Mock()}), \
                 patch.dict(os.environ, {'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY': 'pk_fixture', public: expected}, clear=True):
                deploy_web(c)
                del os.environ[public]
                deploy_web(c)
                for key in (primary, public):
                    self.assertIn(f'{key}={expected}', build.read_text().splitlines())
                self.assertLess(unit.read_text().index('/storefront-cookie.env'), unit.read_text().index('/.env.production.local'))
                self.assertNotIn('UnsetEnvironment=', unit.read_text())
                os.environ[public] = ''
                deploy_web(c)
                self.assertNotIn('GOOGLE', build.read_text())
                self.assertIn(f'UnsetEnvironment={primary} {public}', unit.read_text().splitlines())

    def test_google_client_id_rejected_before_web_build_without_disclosing_value(self):
        deploy_web = deploy['deploy_web']
        good = '123-web.apps.googleusercontent.com'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            c, run, commands = self.web_release_fixture(directory)
            with patch.dict(deploy_web.__globals__, {'run': run, 'package_web': Mock()}), \
                 patch.dict(os.environ, {'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY': 'pk_fixture'}, clear=True):
                for key in deploy['GOOGLE_WEB_KEYS']:
                    for value in (good + '\nEXTRA=1', good + '\r', good + '\t', ' ' + good, good + ' ',
                                  good + '\x7f', good + '.invalid', 'a' * 257 + '.apps.googleusercontent.com'):
                        with self.subTest(key=key, value=value):
                            os.environ[key] = value
                            with self.assertRaises(ValueError) as error:
                                deploy_web(c, upload_only=True)
                            self.assertEqual(str(error.exception), 'Invalid ' + key)
                    del os.environ[key]
                web = root / 'apps/web'
                web.mkdir(parents=True)
                (web / '.env.local').write_bytes(f'GOOGLE_OAUTH_CLIENT_ID={good}\x00ignored\n'.encode())
                with self.assertRaisesRegex(ValueError, '^Invalid GOOGLE_OAUTH_CLIENT_ID$'):
                    deploy_web(c, upload_only=True)
                (root / '.env.production.local').write_text(f'NEXT_PUBLIC_GOOGLE_CLIENT_ID="{good}\nEXTRA=1"\n')
                with self.assertRaisesRegex(ValueError, '^Invalid NEXT_PUBLIC_GOOGLE_CLIENT_ID$'):
                    deploy_web(c, upload_only=True)
            self.assertFalse((root / 'build-settings').exists())
            self.assertFalse(any('npm run build' in cmd for cmd in commands))

    def test_r2_pin_validation_uses_backend_names_and_rejects_invalid_locations(self):
        settings = deploy['web_upload_settings']
        backend = dict(R2_ENDPOINT='acct.r2.cloudflarestorage.com', R2_BUCKET='media', R2_PREFIX='test/custom')
        def resolve(values):
            output = ''.join(f'{key}={value}\n' for key, value in values.items())
            with patch.dict(settings.__globals__, {'run': Mock(return_value=output)}):
                return settings(None)
        self.assertEqual(resolve(backend), ('https://acct.r2.cloudflarestorage.com', '/media/test/custom/pending-video/'))
        for key, value in [('R2_ENDPOINT', 'https://other.example'), ('R2_ENDPOINT', 'https://secret@acct.r2.cloudflarestorage.com'),
                           ('R2_BUCKET', 'media/foreign'), ('R2_PREFIX', '../other'), ('R2_PREFIX', ''),
                           ('MEDUSA_R2_BUCKET', 'conflicting-bucket')]:
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                resolve({**backend, key: value})
        with self.assertRaises(ValueError):
            resolve({})

    def test_crm_scope_uses_builtin_map_and_preserves_client_headers(self):
        config = nginx['render_test_config']()
        self.assertIn('map $http_x_d4u_integration_key $d4u_crm_key_nonempty {\n    "" 0;\n    default 1;', config)
        self.assertNotRegex(config, r'(?im)^\s*(?:perl_\w+|proxy_pass_request_headers\s+off|proxy_set_header\s+x-d4u-integration-key)\b')

    def test_both_entry_points_preserve_legacy_routes_and_protect_bearer_paths(self):
        routes = {'/_next/', '/pay', '/pay/', '/account', '/account/api/'}
        api_route = '/store/payment-cards/'
        with patch.dict(os.environ, {'D4U_TEST_WEB_PORT': '3201'}):
            configured = nginx['render_test_config']()
            self.assertEqual(configured, feishu['test_nginx_config']())
        legacy = configured
        for route in routes | {api_route}:
            pattern = r'^    location ' + ('= ' if route == '/pay' else r'\^~ ') + re.escape(route) + r' \{\n(.*?)^    \}\n'
            matches = list(re.finditer(pattern, configured, re.M | re.S))
            self.assertEqual(len(matches), 1, route)
            block = matches[0].group()
            self.assertLess(matches[0].start(), configured.index('    location ~ ^/(app|admin|store|hooks|webhooks)'))
            port = 9055 if route == api_route else 3201
            self.assertIn(f'proxy_pass http://127.0.0.1:{port};', block)
            for header, value in [('Host', '$host'), ('X-Forwarded-Host', '$host'), ('X-Real-IP', '$remote_addr'),
                                  ('X-Forwarded-For', '$remote_addr'), ('X-Forwarded-Proto', 'https')]:
                self.assertIn(f'proxy_set_header {header} {value};', block)
            if route in {api_route, '/pay/'}:
                self.assertIn('access_log off;', block)
                self.assertIn('error_log /dev/null crit;', block)
            if route == api_route:
                self.assertIn('limit_req zone=d4u_invoice burst=30 nodelay;', block)
                self.assertIn('limit_req_status 429;', block)
            if route == '/account/api/':
                self.assertIn('client_max_body_size 64k;', block)
            legacy = legacy.replace(block, '')
        redirect = re.search(r'^    location ~ \^/\(pay\|store/payment-cards\)/ \{.*?^    \}\n',
                             legacy, re.M | re.S)
        self.assertIsNotNone(redirect)
        self.assertIn('return 301 https://$host$request_uri;', redirect.group())
        self.assertIn('access_log off;', redirect.group())
        self.assertIn('error_log /dev/null crit;', redirect.group())
        self.assertIn('CRM_SCOPE_FORBIDDEN', configured)
        for prefix in ('/custom-payment-cards/', '/store/custom-orders/payment-cards/', '/custom-payment/'):
            blocks = re.findall(r'^    location \^~ ' + re.escape(prefix) + r' \{\n.*?^    \}\n', legacy, re.M | re.S)
            self.assertEqual(len(blocks), 2)
            for block in blocks:
                for directive in ('access_log off;', 'error_log /dev/null crit;', 'return 404;'):
                    self.assertIn(directive, block)
                legacy = legacy.replace(block, '', 1)
        limited = re.search(r'^    location @d4u_rate_limited \{\n.*?^    \}\n', legacy, re.M | re.S).group()
        for directive in ('add_header Retry-After 10 always;', 'add_header Cache-Control "no-store" always;',
                          "return 429 '{\"code\":\"RATE_LIMITED\",\"message\":\"Too many requests\"}';"):
            self.assertIn(directive, limited)
        original = legacy.replace(redirect.group(), '').replace(limited, '').split('limit_req_zone', 1)[1]
        original = re.sub(r'^    (?:if \(\$d4u_crm_outside_api\)|error_page (?:418|429)).*?\n', '', original, flags=re.M)
        original = re.sub(r'^    location @d4u_crm_forbidden \{\n.*?^    \}\n', '', original, flags=re.M | re.S)
        self.assertEqual('limit_req_zone' + original, nginx['conf'])

    def test_overlay_removes_every_retired_source_and_compiled_route(self):
        routes = {
            'admin': ['', '[id]', '[id]/cancel'],
            'store': ['[token]', '[token]/pay', '[token]/payment-intents'],
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            old = []
            for base, ext in [('src', 'ts'), ('.medusa/server/src', 'js'), ('.medusa/server', 'js')]:
                for scope, suffixes in routes.items():
                    for suffix in suffixes:
                        file = root/'apps/backend'/base/'api'/scope/'custom-orders/payment-cards'/suffix/('route.' + ext)
                        file.parent.mkdir(parents=True, exist_ok=True)
                        file.write_text('retired')
                        old.append(file)
            current = 'apps/backend/.medusa/server/src/api/admin/payment-cards/route.js'
            with tarfile.open(root/'release.tar.gz', 'w:gz') as archive:
                # Include an obsolete compiled artifact to exercise a stale local --build, too.
                for name in [current, old[-1].relative_to(root).as_posix()]:
                    entry = tarfile.TarInfo(name)
                    entry.size = 3
                    archive.addfile(entry, io.BytesIO(b'new'))
            unpack = deploy['unpack_backend_release'](directory, 'release.tar.gz')
            for _ in range(2):
                subprocess.run(unpack, shell=True, check=True)
                self.assertFalse(any(file.exists() for file in old))
                self.assertEqual((root/current).read_text(), 'new')

    def test_feishu_packages_middleware_dependencies_as_source_and_compiled_modules(self):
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

    def test_remote_custom_settings_take_precedence_even_when_empty(self):
        merge = deploy['custom_environment']
        remote = {
            'CUSTOM_STOREFRONT_URL': 'https://shop.test', 'PUBLIC_BACKEND_URL': 'https://api.test',
            'CUSTOM_ORDER_WEBHOOK_URL': 'https://webhook.test', 'CUSTOM_ORDER_WEBHOOK_SECRET': '',
            'CUSTOM_ORDER_AMQP_URL': 'amqps://broker.test', 'CUSTOM_ORDER_AMQP_QUEUE': 'orders_test',
            'CUSTOM_ORDER_EMAIL_ENABLED': 'false', 'CRM_INTEGRATION_SECRET': 'fixture-key', 'CRM_INTEGRATION_ENABLED': 'true',
        }
        local = {key: 'local' for key in remote}
        local['UNRELATED'] = 'keep'
        self.assertEqual(merge(local, remote), {**remote, 'UNRELATED': 'keep'})
        defaults = {'CUSTOM_STOREFRONT_URL': 'local', 'PUBLIC_BACKEND_URL': 'local', 'UNRELATED': 'keep'}
        self.assertEqual(merge(local, {}), defaults)
        self.assertEqual(merge(local, {'CUSTOM_ORDER_EMAIL_ENABLED': 'true'}),
                         {**defaults, 'CUSTOM_ORDER_EMAIL_ENABLED': 'true'})

    def test_backend_google_audience_preservation_including_explicit_remote_disable(self):
        merge = deploy['custom_environment']
        key = 'GOOGLE_OAUTH_CLIENT_IDS'
        local = {key: '123-local.apps.googleusercontent.com'}
        remote = {key: '123-web.apps.googleusercontent.com,123-mobile.apps.googleusercontent.com'}
        self.assertEqual(merge({}, remote), remote)
        self.assertEqual(merge(local, remote), remote)
        self.assertEqual(merge(local, {key: ''}), {key: ''})
        self.assertEqual(merge(local, {}), local)

    def test_regular_deployment_writes_remote_channels_and_media_to_the_new_env(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            remote = root/'remote'
            remote.mkdir()
            (root/'.private').mkdir()
            (root/'.private/deployment.json').write_text('{"database_password":"fixture","redis_password":"fixture"}')
            for app in ['backend', 'storefront']:
                (root/'apps'/app).mkdir(parents=True)
                (root/'apps'/app/'fixture-settings').write_text('CUSTOM_ORDER_EMAIL_ENABLED=true\nCUSTOM_ORDER_AMQP_URL=amqp://local\n')
                (remote/app).write_text('')
            audience = '123-staging.apps.googleusercontent.com'
            (remote/'backend').write_text(f'GOOGLE_OAUTH_CLIENT_IDS={audience}\n'
                                          'CUSTOM_ORDER_AMQP_QUEUE=remote_queue\nCUSTOM_ORDER_EMAIL_ENABLED=false\n'
                                          'PUBLIC_BACKEND_URL=https://api.test\nCUSTOM_STOREFRONT_URL=https://shop.test\n'
                                          'R2_ENDPOINT=test\nR2_BUCKET=test\nR2_ACCESS_KEY_ID=test\nR2_SECRET_ACCESS_KEY=test\n')
            sftp = SimpleNamespace(file=lambda path, mode='rb': (remote/Path(path).parent.name).open(mode),
                                   chmod=lambda path, mode: (remote/Path(path).parent.name).chmod(mode))
            write_env = deploy['environments']
            read_text = Path.read_text
            def read_fixture(path, *args, **kwargs):
                if path.name == '.env':
                    path = path.with_name('fixture-settings')
                return read_text(path, *args, **kwargs)
            connection = SimpleNamespace(open_sftp=lambda: nullcontext(sftp))
            with patch.dict(write_env.__globals__, {'ROOT': root}), patch.object(Path, 'read_text', read_fixture), \
                 patch.dict(os.environ, {}, clear=True):
                write_env(connection)
                saved = dict(line.split('=', 1) for line in (remote/'backend').read_text().splitlines())
                self.assertEqual(saved['GOOGLE_OAUTH_CLIENT_IDS'], audience)
                for override in ('123-next.apps.googleusercontent.com, ' + audience, ''):
                    os.environ['GOOGLE_OAUTH_CLIENT_IDS'] = override
                    write_env(connection)
                    self.assertIn('GOOGLE_OAUTH_CLIENT_IDS=' + override, (remote/'backend').read_text().splitlines())
                before = (remote/'backend').read_bytes()
                os.environ['GOOGLE_OAUTH_CLIENT_IDS'] = audience + '\nINJECTED=value'
                with self.assertRaisesRegex(ValueError, '^Invalid GOOGLE_OAUTH_CLIENT_IDS override$'):
                    write_env(connection)
                self.assertEqual((remote/'backend').read_bytes(), before)
            self.assertEqual(saved['CUSTOM_ORDER_EMAIL_ENABLED'], 'false')
            self.assertEqual(saved['CUSTOM_ORDER_AMQP_QUEUE'], 'remote_queue')
            self.assertNotIn('CUSTOM_ORDER_AMQP_URL', saved)
            self.assertEqual([saved['PUBLIC_BACKEND_URL'], saved['CUSTOM_STOREFRONT_URL']],
                             ['https://api.test', 'https://shop.test'])
            self.assertEqual(saved['R2_BUCKET'], 'test')


def probe_crm_headers(binary):
    """Exercise the rendered vhost on loopback and observe the header received by its upstream."""
    free_port = runpy.run_path(str(SCRIPTS/'probe-custom-nginx.py'))['free_port']
    header = 'X-D4U-Integration-Key'

    class Echo(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(204)
            self.send_header('X-Probe-Key', 'absent' if header not in self.headers else 'present:' + self.headers[header])
            self.end_headers()

        do_POST = do_GET

        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory() as directory, http.server.ThreadingHTTPServer(('127.0.0.1', 0), Echo) as upstream:
        root = Path(directory)
        plain, tls = free_port(), free_port()
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
                        '-keyout',root/'privkey.pem','-out',root/'fullchain.pem'], check=True, capture_output=True)
        cmd = [binary,'-p',directory,'-c',str(root/'nginx.conf'),'-e','stderr']
        prefix = 'pid nginx.pid; error_log error.log; events {} http { access_log access.log;\n'
        for name in ('client_body','proxy','fastcgi','uwsgi','scgi'):
            prefix += f'{name}_temp_path {root}/{name};\n'
        for site in (nginx['render_test_config'](), feishu['test_nginx_config']()):
            site = site.replace('listen 80;', f'listen 127.0.0.1:{plain};').replace('listen 443 ssl', f'listen 127.0.0.1:{tls} ssl')
            site = site.replace('/etc/letsencrypt/live/testmedusa.365d4u.com/', directory + '/')
            site = re.sub(r'proxy_pass http://127\.0\.0\.1:\d+;', f'proxy_pass http://127.0.0.1:{upstream.server_port};', site)
            (root/'nginx.conf').write_text(prefix + site + '}')
            subprocess.run(cmd + ['-t'], check=True)

        def request(method, path, key, secure=True):
            conn = (http.client.HTTPSConnection('127.0.0.1', tls, context=ssl._create_unverified_context(), timeout=5)
                    if secure else http.client.HTTPConnection('127.0.0.1', plain, timeout=5))
            try:
                conn.request(method, path, headers={} if key is None else {header: key})
                response = conn.getresponse()
                return response.status, response.getheader('X-Probe-Key'), response.read()
            finally:
                conn.close()

        threading.Thread(target=upstream.serve_forever, daemon=True).start()
        subprocess.run(cmd, check=True)
        try:
            for method, path in [('GET','/admin/custom-orders?limit=1'), ('GET','/admin/custom-orders/CO_test'),
                                 ('POST','/admin/custom-orders/drafts'), ('GET','/admin/payment-cards'),
                                 ('POST','/admin/payment-cards'), ('POST','/admin/payment-cards/cc_test/cancel')]:
                assert request(method, path, 'fixture')[:2] == (204, 'present:fixture')
            for path in ('/store/staff/invoices','/admin/invoices','/api/invoices','/','/admin/orders'):
                for secure in (False, True):
                    status, marker, body = request('GET', path, '0', secure)
                    assert (status, marker, body) == (403, None, b'{"code":"CRM_SCOPE_FORBIDDEN"}')
                assert request('GET', path, '')[:2] == (204, 'present:')
                assert request('GET', path, None)[:2] == (204, 'absent')
            for method, path in [('POST', '/admin/custom-orders'), ('GET', '/admin/custom-orders/drafts'),
                                 ('DELETE', '/admin/payment-cards'), ('GET', '/ADMIN/payment-cards')]:
                assert request(method, path, 'fixture') == (403, None, b'{"code":"CRM_SCOPE_FORBIDDEN"}')
        finally:
            subprocess.run(cmd + ['-s','quit'], check=True)
            upstream.shutdown()
        print('CRM probe passed: six allowed methods/paths, HTTP/TLS edge rejection, and distinct empty/absent upstream headers.')


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--probe-nginx':
        probe_crm_headers(sys.argv[2])
    else:
        unittest.main()
