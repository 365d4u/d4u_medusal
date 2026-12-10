"""Run the test vhost on loopback with an isolated prefix, certificate and upstream."""
import http.client
import http.server
import json
import runpy
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


class Upstream(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(204)
        key = 'X-D4U-Integration-Key'
        self.send_header('X-Probe-Key', 'present:' + self.headers[key] if key in self.headers else 'absent')
        self.end_headers()

    do_POST = do_GET

    def log_message(self, *args):
        pass


def probe(binary, root, upstream_port):
    http_port, tls_port = free_port(), free_port()
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN=localhost', '-keyout', root/'privkey.pem', '-out', root/'fullchain.pem'],
                   check=True, capture_output=True)
    config = root/'nginx.conf'
    cmd = [binary, '-p', str(root), '-e', 'stderr', '-c', str(config)]
    prefix = ('include /etc/nginx/modules-enabled/*.conf;\npid nginx.pid; error_log error.log;\n'
              'events {}\nhttp { access_log access.log;\n')
    prefix += ''.join(f'{name}_temp_path {root}/{name};\n' for name in ('client_body','proxy','fastcgi','uwsgi','scgi'))
    for script, renderer in [('configure-nginx.py','render_test_config'), ('deploy-feishu-test.py','test_nginx_config')]:
        site = runpy.run_path(str(SCRIPTS/script))[renderer]()
        site = site.replace('listen 80;', f'listen 127.0.0.1:{http_port};').replace('listen 443 ssl', f'listen 127.0.0.1:{tls_port} ssl')
        site = site.replace('/etc/letsencrypt/live/testmedusa.365d4u.com/', str(root) + '/')
        for port in (3001, 9055, 8100):
            site = site.replace('127.0.0.1:' + str(port) + ';', '127.0.0.1:' + str(upstream_port) + ';')
        config.write_text(prefix + site + '\n}')
        subprocess.run(cmd + ['-t'], check=True)
    proc = subprocess.Popen(cmd + ['-g', 'daemon off; master_process off;'])
    try:
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', http_port), timeout=0.1):
                    break
            except OSError:
                if proc.poll() is not None:
                    raise RuntimeError('Nginx failed to start')
                time.sleep(0.05)

        def request(method, path, tls=True, key=None):
            conn = (http.client.HTTPSConnection('127.0.0.1', tls_port, context=ssl._create_unverified_context(), timeout=3)
                    if tls else http.client.HTTPConnection('127.0.0.1', http_port, timeout=3))
            try:
                conn.request(method, path, headers={} if key is None else {'X-D4U-Integration-Key': key})
                res = conn.getresponse()
                return res.status, dict(res.getheaders()), res.read()
            finally:
                conn.close()

        def logs():
            return [(root/name).read_bytes() for name in ('access.log','error.log')]

        assert request('GET', '/log-control')[0] == 204
        assert b'/log-control' in logs()[0]
        before = logs()
        for tls in (False, True):
            for path in ('/custom-payment-cards/private-card', '/store/custom-orders/payment-cards/private-card/pay',
                         '/custom-payment/callback?ref=private-ref', '/custom-payment/return?token=private-ref'):
                assert request('GET', path, tls)[0] == 404
                assert request('GET', path, tls, 'fixture')[0] == 403
        assert logs() == before
        print('HTTP and HTTPS: 8 retired requests returned 404, 8 mixed requests returned 403. Both log files stayed byte-identical.')
        for method, path in [('GET','/admin/custom-orders?limit=1'), ('POST','/admin/custom-orders/drafts'),
                             ('GET','/admin/custom-orders/CO_test'), ('GET','/admin/payment-cards'),
                             ('POST','/admin/payment-cards'), ('POST','/admin/payment-cards/cc_test/cancel')]:
            assert request(method, path, key='fixture')[0] == 204
        for tls in (False, True):
            for method, path in [('GET','/store/staff/invoices'), ('GET','/admin/invoices'), ('GET','/api/invoices'),
                                 ('GET','/'), ('GET','/admin/orders'), ('POST','/admin/custom-orders'),
                                 ('GET','/admin/custom-orders/drafts'), ('DELETE','/admin/payment-cards'),
                                 ('GET','/ADMIN/payment-cards'), ('HEAD','/admin/custom-orders')]:
                status, _, body = request(method, path, tls, 'fixture')
                assert status == 403, (method, path, status)
                if method != 'HEAD':
                    assert json.loads(body)['code'] == 'CRM_SCOPE_FORBIDDEN'
        # Stock Nginx passes an empty machine header to the backend on proxied routes.
        status, headers, _ = request('GET', '/store/staff/invoices', key='')
        assert (status, headers.get('X-Probe-Key')) == (204, 'present:')
        print('Six CRM method/path combinations reached the upstream. 20 out-of-scope requests returned 403. Empty machine headers reached the upstream.')
        for _ in range(60):
            status, headers, body = request('POST', '/store/payment-cards/returns/confirm?ref=private-limit')
            if status == 429:
                break
            assert status == 204
        assert status == 429 and headers['Retry-After'] == '10' and headers['Cache-Control'] == 'no-store'
        assert json.loads(body) == {'code':'RATE_LIMITED', 'message':'Too many requests'}
        assert all(b'private-limit' not in log for log in logs())
        print('Edge 429 returned Retry-After 10, Cache-Control no-store and the expected JSON. Neither log contains the return reference.')
    finally:
        proc.send_signal(signal.SIGQUIT)
        proc.wait(timeout=5)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory, http.server.ThreadingHTTPServer(('127.0.0.1', 0), Upstream) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            probe(sys.argv[1] if len(sys.argv) > 1 else 'nginx', Path(directory), server.server_port)
        finally:
            server.shutdown()
