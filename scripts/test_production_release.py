import json
import re
import runpy
import unittest
from importlib.util import module_from_spec, spec_from_file_location
from unittest.mock import Mock, patch
from pathlib import Path

ROOT = Path(__file__).resolve().parent
nginx = runpy.run_path(str(ROOT / 'configure-nginx.py'))
deploy = runpy.run_path(str(ROOT / 'deploy-production.py'))
POLICY = Path.home() / '.codex' / 'skills' / 'd4u-medusa-prod-deploy' / 'scripts' / 'policy.py'


@unittest.skipUnless(POLICY.is_file(), 'release workstation only')
class IncrementalPlan(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = spec_from_file_location('production_policy', POLICY)
        cls.policy = module_from_spec(spec)
        spec.loader.exec_module(cls.policy)

    def test_noop_and_single_web_edit(self):
        name = 'apps/web/src/app/page.tsx'
        original = {name: 'before'}
        same = self.policy.plan(original, original, original)
        self.assertFalse(any(same.values()))
        update = self.policy.plan(original, {name: 'after'}, original)
        self.assertEqual(update['changed'], [name])
        self.assertEqual(update['apps'], ['web'])
        self.assertEqual(update['installs'], [])

    def test_dependencies_and_untracked_files(self):
        lock = 'apps/admin/package-lock.json'
        current = {lock: 'before', 'apps/admin/public/host-only.png': 'local'}
        update = self.policy.plan(current, {lock: 'after'}, {lock: 'before'})
        self.assertEqual(update['installs'], ['admin'])
        self.assertEqual(update['removed'], [])
        for name in ('apps/admin/.env.production.local', 'apps/web/node_modules/test.js',
                     'apps/web/tests/example.ts', 'docs/media-storage.md', '../wp-content/index.php'):
            self.assertFalse(self.policy.owned(name))

    def test_drift_prevents_removal_and_migrations_are_reported(self):
        route = 'apps/backend/src/api/orders/route.ts'
        migration = 'apps/backend/src/modules/orders/migrations/Migration20261220090000.ts'
        update = self.policy.plan({route: 'hotfix'}, {migration: 'new'}, {route: 'released'})
        self.assertEqual(update['drift'], [route])
        self.assertEqual(update['removed'], [])
        self.assertEqual(update['migrations'], [migration])


class ProductionRelease(unittest.TestCase):
    def test_default_plan_and_status_only_call_biz(self):
        main = deploy['main']
        reply = Mock(returncode=0, stdout=json.dumps({'ok': True, 'data': {'environment': 'production'}}))
        with patch.dict(main.__globals__, biz_command=lambda: 'biz'), patch('builtins.print'), \
                patch('subprocess.run', return_value=reply) as call, patch('subprocess.call') as native:
            for args, option in [([], '--check'), (['plan', '--verbose'], '--check'), (['status'], '--status')]:
                self.assertEqual(main(args), 0)
                self.assertEqual(call.call_args.args[0], ['biz', 'project', 'deploy', 'd4u_medusa_prod', option])
                self.assertEqual(call.call_args.kwargs['cwd'], ROOT.parent)
            native.assert_not_called()

    def test_biz_errors_do_not_retry_via_ssh_or_full_upload(self):
        main = deploy['main']
        error = json.dumps({'ok': False, 'error': {'code': 'MEDUSA_UNVERIFIED'}})
        with patch.dict(main.__globals__, biz_command=lambda: 'biz', stage_full=Mock()), \
                patch('subprocess.run') as call, patch('builtins.print') as output, patch('subprocess.call') as native:
            for code, text in [(1, error), (0, 'invalid'), (0, '{"ok":true,"data":{"environment":"test"}}')]:
                call.return_value = Mock(returncode=code, stdout=text)
                with self.assertRaises(SystemExit):
                    main([])
            self.assertIn('central Git baseline', str(output.call_args_list))
            main.__globals__['stage_full'].assert_not_called()
            native.assert_not_called()

    def test_missing_biz_stops_before_any_upload(self):
        with patch.object(Path, 'is_file', return_value=False), patch('shutil.which', return_value=None), \
                patch('subprocess.run') as run, patch('subprocess.call') as native:
            with self.assertRaisesRegex(SystemExit, 'Biz CLI'):
                deploy['main']([])
            run.assert_not_called()
            native.assert_not_called()

    def test_backend_build_output_can_precede_but_never_replace_a_receipt(self):
        command = deploy['biz_deploy']
        success = {'ok': True, 'data': {'environment': 'production', 'code': 'VERIFIED'}}
        build = 'Shared packages in sync.\r\nBackend build completed successfully\r\n'
        with patch.dict(command.__globals__, biz_command=lambda: 'biz'), patch('subprocess.run') as run:
            run.return_value = Mock(returncode=0, stdout=build + json.dumps(success) + '\r\n')
            self.assertEqual(command('--yes', '--plan', 'b'*64), success)
            run.return_value = Mock(returncode=0, stdout=json.dumps(success) + '\n' + build)
            with self.assertRaisesRegex(SystemExit, 'Missing Biz receipt'):
                command('--yes', '--plan', 'b'*64)
            self.assertEqual(run.call_count, 2)

    def test_biz_publish_rechecks_and_pins_the_reviewed_main_plan(self):
        main = deploy['main']
        commit, pin = 'a' * 40, 'b' * 64
        plan = dict(commit=commit, branch='main', plan_sha256=pin, blocked=[], drift=[], migrations=[])
        with patch.dict(main.__globals__, release_commit=lambda: commit), \
                patch('subprocess.call') as native, patch('builtins.print'):
            for args, code in [(['publish'], 'NO_RUNTIME_CHANGES'), (['publish', '--plan', pin], 'VERIFIED')]:
                biz = Mock(side_effect=[{'data': plan}, {'data': dict(plan, code=code)}])
                with patch.dict(main.__globals__, biz_deploy=biz):
                    self.assertEqual(main(args), 0)
                    self.assertEqual([c.args for c in biz.call_args_list], [('--check',), ('--yes', '--plan', pin)])
            for change in [dict(commit='c'*40), dict(branch='other'), dict(blocked=['dirty']),
                           dict(drift=['app.ts']), dict(migrations=['m.ts']), dict(plan_sha256='f'*64),
                           dict(plan_sha256=None)]:
                biz = Mock(return_value={'data': dict(plan, **change)})
                with self.subTest(change=change), patch.dict(main.__globals__, biz_deploy=biz):
                    with self.assertRaises(SystemExit):
                        main(['publish', '--plan', pin])
                    biz.assert_called_once_with('--check')
            native.assert_not_called()

    def test_publish_stops_if_main_moves_during_preflight(self):
        publish = deploy['publish']
        pin = 'b' * 64
        plan = dict(commit='a' * 40, branch='main', plan_sha256=pin, blocked=[], drift=[], migrations=[])
        biz = Mock(return_value={'data': plan})
        with patch.dict(publish.__globals__, release_commit=Mock(side_effect=['a' * 40, 'c' * 40]), biz_deploy=biz):
            with self.assertRaisesRegex(SystemExit, 'Main changed'):
                publish(pin)
        biz.assert_called_once_with('--check')

    def test_publish_never_replays_an_unexpected_receipt(self):
        main = deploy['main']
        commit, pin = 'a' * 40, 'b' * 64
        plan = dict(commit=commit, branch='main', plan_sha256=pin, blocked=[], drift=[], migrations=[])
        for change in [dict(code='PENDING'), dict(commit='c'*40), dict(plan_sha256='d'*64)]:
            result = {**plan, 'code': 'VERIFIED', **change}
            biz = Mock(side_effect=[{'data': plan}, {'data': result}])
            with self.subTest(change=change), patch.dict(main.__globals__, release_commit=lambda: commit, biz_deploy=biz):
                with self.assertRaisesRegex(SystemExit, 'Check Biz status'):
                    main(['publish', '--plan', pin])
                self.assertEqual(biz.call_count, 2)

    def test_production_checks_main_and_remote_before_writes(self):
        commit = 'a' * 40
        remote = f'ref: refs/heads/main\tHEAD\n{commit}\tHEAD\n{commit}\trefs/heads/main\n'
        with patch.object(Path, 'is_file', return_value=True), patch('subprocess.call') as call:
            for args, results in [
                (['stage'], ['feature']),
                (['publish'], ['feature']),
                (['publish'], ['main', '', commit, remote.replace(commit, 'b'*40)]),
                (['stage'], ['main', ' M apps/web/package.json']),
                (['--stage-full'], ['main', '', commit, remote.replace('main', 'master')]),
                (['activate', '20261220180000-aaaaaaaaa-abcde'], ['main', '', commit, remote.replace(commit, 'b'*40)]),
                (['activate', '20261220180000-bbbbbbbbb-abcde'], ['main', '', commit, remote]),
            ]:
                with self.subTest(args=args), patch('subprocess.check_output', side_effect=results):
                    with self.assertRaises(SystemExit):
                        deploy['main'](args)
            call.assert_not_called()
            with patch('subprocess.check_output', side_effect=['main', '', commit, remote]):
                deploy['main'](['stage'])
            self.assertEqual(call.call_args.args[0][-1], 'stage')

    def test_status_and_rollback_do_not_require_a_working_git_server(self):
        with patch.object(Path, 'is_file', return_value=True), patch('subprocess.call') as call, \
                patch('subprocess.check_output') as git:
            for op in ('status', 'rollback'):
                args = [op, '20261220180000-aaaaaaaaa-abcde']
                deploy['main'](args)
                self.assertEqual(call.call_args.args[0][-2:], args)
            git.assert_not_called()

    def test_next_cutover_preserves_only_invoice_dependencies_on_express(self):
        site = nginx['render_production_config']()
        locations = dict(re.findall(r'^    location (.*?) \{\n(.*?)^    \}\n', site, re.S | re.M))
        self.assertIn('127.0.0.1:3001;', locations['/'])
        self.assertIn('127.0.0.1:9055;', locations['~ ^/(app|admin|store|hooks|webhooks)(/|$)'])
        for route, port in [('^~ /checkout/callback', 3001), ('^~ /pay/', 3001), ('^~ /payit/', 8100),
                            ('^~ /checkout/order-pay/', 8100), ('^~ /api/invoices/', 8100),
                            ('^~ /store/payment-cards/', 9055), ('^~ /store/invoices/', 9055)]:
            block = locations[route]
            for setting in ['access_log off;', 'error_log /dev/null crit;', 'limit_req_status 429;',
                            f'proxy_pass http://127.0.0.1:{port};']:
                self.assertIn(setting, block)
        self.assertEqual(site.count('127.0.0.1:8100;'), 4)
        for retired in ['api/staff', 'wp-admin', 'invoices/new', 'testmedusa']:
            self.assertNotIn(retired, site)
        self.assertIn('location = /ready { return 404; }', site)
        self.assertIn('CRM_SCOPE_FORBIDDEN', site)
        self.assertIn('vendor/oceanpayment-', site)
        self.assertIn('checkout/callback)(/|$)', site.split('listen 443')[0])
        self.assertIn("['render_production_config']", (ROOT/'configure-production-domain.py').read_text())

    def test_staging_has_no_history_bootstrap_or_activation(self):
        command = deploy['stage_command']('/fixture')
        for forbidden in ['import-history', 'import-wordpress', 'import-wishlists', 'production-import',
                          'admin-bootstrap', 'create-test-admin', 'db:migrate', 'systemctl', 'nohup']:
            self.assertNotIn(forbidden, command)
        self.assertIn('sync:shared -- --check', command)
        self.assertIn('runtimePreflight()', command)
        self.assertIn('next build', command)
        self.assertIn('CUSTOMER_AUTH_TRUSTED_PROXIES', deploy['preflight_command']())

    def test_secrets_never_appear_in_preflight_errors(self):
        backend = dict.fromkeys(deploy['BACKEND_KEYS'], 'backend-secret')
        web = dict.fromkeys(deploy['WEB_KEYS'], 'web-secret')
        check = deploy['check_environment']
        with self.assertRaises(ValueError) as error:
            check(backend, web)
        self.assertNotIn('secret', str(error.exception))
        origin = 'https://www.365d4u.com'
        backend.update(BUSINESS_ENVIRONMENT='production', STAFF_ACCESS_ENABLED='true', CUSTOM_STOREFRONT_URL=origin)
        web.update(STOREFRONT_COOKIE_SECRET='s'*32, APP_ORIGIN=origin, NEXT_PUBLIC_SITE_URL=origin)
        check(backend, web)
        del backend['CUSTOMER_AUTH_OTP_SECRET']
        with self.assertRaisesRegex(ValueError, '^CUSTOMER_AUTH_OTP_SECRET$'):
            check(backend, web)
