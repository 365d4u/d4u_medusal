"""Exercise the www Woo snippet with real Nginx and a loopback-only echo server."""
import http.client
import http.server
import json
import socket
import subprocess
import tempfile
import threading
import time
from contextlib import closing
from pathlib import Path


class Echo(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0))).decode()
        result = [self.command, self.path, body, self.headers.get('X-WP-Nonce'),
                  self.headers.get('Cookie'), self.headers.get('Authorization')]
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())

    do_POST = do_PUT = do_DELETE = do_GET

    def log_message(self, *args):
        pass


def probe(snippet):
    with tempfile.TemporaryDirectory() as tmp, http.server.HTTPServer(('127.0.0.1', 0), Echo) as echo:
        root = Path(tmp)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        upstream = f'http://127.0.0.1:{echo.server_port}'
        snippet = snippet.replace('http://127.0.0.1:9055', upstream)
        conf = root / 'nginx.conf'
        conf.write_text(f'''
            daemon off; master_process off; pid nginx.pid; error_log error.log;
            events {{}}
            http {{
                access_log access.log;
                client_body_temp_path body; proxy_temp_path proxy;
                fastcgi_temp_path fastcgi; uwsgi_temp_path uwsgi; scgi_temp_path scgi;
                limit_req_zone $binary_remote_addr zone=d4u_www_auth:1m rate=100r/s;
                limit_req_zone $binary_remote_addr zone=d4u_www_invoice:1m rate=100r/s;
                server {{
                    listen 127.0.0.1:{port};
                    {snippet}
                    location ^~ /wp-json/wc/v3/orders {{ access_log off; proxy_pass {upstream}; }}
                    location / {{ return 204; }}
                }}
            }}
        ''')
        threading.Thread(target=echo.serve_forever, daemon=True).start()
        proc = subprocess.Popen(['nginx', '-p', tmp + '/', '-c', str(conf)])
        try:
            for _ in range(100):
                if proc.poll() is not None:
                    raise RuntimeError((root / 'error.log').read_text())
                try:
                    with socket.create_connection(('127.0.0.1', port), timeout=0.1):
                        break
                except OSError:
                    time.sleep(0.02)
            check_routes(port)
            logs = (root / 'access.log').read_text()
            assert 'GET /shop?' in logs and 'private-search' not in logs
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=5)
            echo.shutdown()


def check_routes(port):
    def request(method, path, body=''):
        with closing(http.client.HTTPConnection('127.0.0.1', port, timeout=3)) as conn:
            conn.request(method, path, body, {'X-WP-Nonce': 'nonce', 'Cookie': 'pair=fixture',
                                              'Authorization': 'Basic fixture', 'Content-Type': 'application/json'})
            res = conn.getresponse()
            return res.status, res.read()

    me = '/wp/v2/users/me'
    devices = me + '/application-passwords'
    cases = [
        ('GET', '/', ''), ('POST', devices, '{"name":"Woo iOS"}'),
        ('GET', devices + '?page=2', ''), ('DELETE', devices + '/12345678-1234-1234-1234-123456789abc', ''),
        ('GET', me + '?context=edit', ''), ('GET', '/wc/v3/system_status', ''),
        ('GET', '/wc/v3/orders?search=private-search%2B%23&page=2&_fields=id%2Cstatus', ''),
        ('POST', '/wc/v3/orders', '{"status":"auto-draft"}'),
        ('PUT', '/wc/v3/orders/42/', '{}'), ('GET', '/wc/v3/orders/42/notes', ''),
        ('GET', '/wc/v3/settings/wc_admin/woocommerce_date_type', ''),
        ('GET', '/wc-analytics/reports/revenue/stats?interval=day', ''),
        ('GET', '/wc-analytics/reports/products?extended_info=true', ''),
        ('GET', '/wc-admin/onboarding/tasks', ''),
    ]
    for method, route, body in cases:
        for path in ('/?rest_route=' + route.replace('?', '&'), '/wp-json' + route):
            status, data = request(method, path, body)
            assert status == 200 and json.loads(data) == [
                method, '/wp-json' + route, body, 'nonce', 'pair=fixture', 'Basic fixture'
            ], (path, status, data)
    for path in ('/', '/?utm_source=shop', '/shop?rest_route=' + me, '/?rest_route=/admin/orders',
                 '/?rest_route=/cus365d/v1/auto_create_order', '/?rest_route=/wp/v2/users/1',
                 '/?rest_route=/wc/v3/orders/../settings', '/?rest_route=/wc/v3/orders%2F42'):
        assert request('GET', path)[0] == 204, path
    print('Verified legacy and direct Woo requests, headers, bodies, filters and storefront isolation.')


if __name__ == '__main__':
    probe((Path(__file__).resolve().parents[1] / 'deploy/domains/www-woo-mobile.inc').read_text())
