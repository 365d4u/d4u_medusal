import re
import runpy
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
nginx = runpy.run_path(str(ROOT / 'configure-nginx.py'))
deploy = runpy.run_path(str(ROOT / 'deploy-production.py'))


class ProductionRelease(unittest.TestCase):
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
