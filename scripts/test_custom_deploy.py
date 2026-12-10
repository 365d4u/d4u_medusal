import os
import re
import runpy
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parent
nginx = runpy.run_path(str(SCRIPTS / 'configure-nginx.py'))
feishu = runpy.run_path(str(SCRIPTS / 'deploy-feishu-test.py'))
deploy = runpy.run_path(str(SCRIPTS / 'deploy-test.py'))


class TestCustomDeployment(unittest.TestCase):
    def test_both_entry_points_preserve_legacy_routes_and_protect_bearer_paths(self):
        routes = {'/_next/', '/pay', '/pay/', '/account'}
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
            for header, value in [('Host', '$host'), ('X-Real-IP', '$remote_addr'),
                                  ('X-Forwarded-For', '$remote_addr'), ('X-Forwarded-Proto', 'https')]:
                self.assertIn(f'proxy_set_header {header} {value};', block)
            if route in {api_route, '/pay/'}:
                self.assertIn('access_log off;', block)
                self.assertIn('error_log /dev/null crit;', block)
            if route == api_route:
                self.assertIn('limit_req zone=d4u_invoice burst=30 nodelay;', block)
                self.assertIn('limit_req_status 429;', block)
            legacy = legacy.replace(block, '')
        redirect = re.search(r'^    location ~ \^/\(pay\|store/payment-cards\)/ \{.*?^    \}\n',
                             legacy, re.M | re.S)
        self.assertIsNotNone(redirect)
        self.assertIn('return 301 https://$host$request_uri;', redirect.group())
        self.assertIn('access_log off;', redirect.group())
        self.assertIn('error_log /dev/null crit;', redirect.group())
        self.assertIn('CRM_SCOPE_FORBIDDEN', configured)
        original = legacy.replace(redirect.group(), '').split('limit_req_zone', 1)[1]
        original = re.sub(r'^    if \(\$d4u_crm_outside_api\).*?\n', '', original, flags=re.M)
        self.assertEqual('limit_req_zone' + original, nginx['conf'])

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

    def test_regular_deployment_writes_remote_channels_and_media_to_the_new_env(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            remote = root/'remote'
            remote.mkdir()
            (root/'.private').mkdir()
            (root/'.private/deployment.json').write_text('{"database_password":"fixture","redis_password":"fixture"}')
            for app in ['backend', 'storefront']:
                (root/'apps'/app).mkdir(parents=True)
                (root/'apps'/app/'.env').write_text('CUSTOM_ORDER_EMAIL_ENABLED=true\nCUSTOM_ORDER_AMQP_URL=amqp://local\n')
                (remote/app).write_text('')
            (remote/'backend').write_text('CUSTOM_ORDER_AMQP_QUEUE=remote_queue\nCUSTOM_ORDER_EMAIL_ENABLED=false\n'
                                          'PUBLIC_BACKEND_URL=https://api.test\nCUSTOM_STOREFRONT_URL=https://shop.test\n'
                                          'R2_ENDPOINT=test\nR2_BUCKET=test\nR2_ACCESS_KEY_ID=test\nR2_SECRET_ACCESS_KEY=test\n')
            sftp = SimpleNamespace(file=lambda path, mode='rb': (remote/Path(path).parent.name).open(mode),
                                   chmod=lambda path, mode: (remote/Path(path).parent.name).chmod(mode))
            write_env = deploy['environments']
            with patch.dict(write_env.__globals__, {'ROOT': root}):
                write_env(SimpleNamespace(open_sftp=lambda: nullcontext(sftp)))
            saved = dict(line.split('=', 1) for line in (remote/'backend').read_text().splitlines())
            self.assertEqual(saved['CUSTOM_ORDER_EMAIL_ENABLED'], 'false')
            self.assertEqual(saved['CUSTOM_ORDER_AMQP_QUEUE'], 'remote_queue')
            self.assertNotIn('CUSTOM_ORDER_AMQP_URL', saved)
            self.assertEqual([saved['PUBLIC_BACKEND_URL'], saved['CUSTOM_STOREFRONT_URL']],
                             ['https://api.test', 'https://shop.test'])
            self.assertEqual(saved['R2_BUCKET'], 'test')


if __name__ == '__main__':
    unittest.main()
