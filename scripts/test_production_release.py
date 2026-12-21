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
    def test_default_is_a_read_only_incremental_plan(self):
        main = deploy['main']
        with patch.object(Path, 'is_file', return_value=True), \
                patch('subprocess.call', return_value=0) as call, \
                patch.dict(main.__globals__, stage_full=Mock(), release_commit=Mock()):
            self.assertEqual(main([]), 0)
            self.assertEqual(call.call_args.args[0][-1], 'plan')
            self.assertIn('d4u-medusa-prod-deploy', call.call_args.args[0][1])
            self.assertEqual(call.call_args.kwargs['cwd'], ROOT.parent)
            main.__globals__['release_commit'].assert_not_called()
            main.__globals__['stage_full'].assert_not_called()

    def test_missing_incremental_tool_never_falls_back_to_full_upload(self):
        with patch.object(Path, 'is_file', return_value=False), patch('subprocess.call') as call:
            with self.assertRaisesRegex(SystemExit, 'd4u-medusa-prod-deploy'):
                deploy['main']([])
            call.assert_not_called()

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
            for action in ('stage', 'publish'):
                with patch('subprocess.check_output', side_effect=['main', '', commit, remote]):
                    deploy['main']([action])
                self.assertEqual(call.call_args.args[0][-1], action)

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
