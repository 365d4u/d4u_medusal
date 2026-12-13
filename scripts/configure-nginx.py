"""Render test and production hosts. Direct execution installs only the test host."""
import importlib,re,shlex,sys
sys.path.insert(0,str(__import__('pathlib').Path(__file__).parent))
deploy=importlib.import_module('deploy-test')
# Other scripts import this base template for production domains.
conf='''limit_req_zone $binary_remote_addr zone=d4u_auth:10m rate=10r/m;
limit_req_zone $binary_remote_addr zone=d4u_invoice:10m rate=60r/m;
server {
    listen 80;
    server_name testmedusa.365d4u.com;
    location ^~ /.well-known/acme-challenge/ { root /var/www/d4u_medusa/shared/acme; }
    location / { return 301 https://$host$request_uri; }
}
server {
    listen 443 ssl http2;
    server_name testmedusa.365d4u.com;
    ssl_certificate /etc/letsencrypt/live/testmedusa.365d4u.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/testmedusa.365d4u.com/privkey.pem;
    client_max_body_size 12m;
    add_header X-Robots-Tag "noindex, nofollow" always;
    # Medusa reserves /admin/* for APIs; only the bare entry opens the dashboard.
    location = /admin { return 302 /app/; }
    location = /admin/ { return 302 /app/; }
    location = /app/invoices { return 302 /invoices/new/?feishu=1; }
    location = /app/invoices/ { return 302 /invoices/new/?feishu=1; }
    location = /.well-known/apple-developer-merchantid-domain-association {
        alias /var/www/d4u_medusa/shared/apple-developer-merchantid-domain-association;
        default_type text/plain;
    }
    location ^~ /wp-json/wc/v3/orders {
        # Legacy callers send consumer_secret in the query string.
        access_log off;
        limit_req zone=d4u_invoice burst=30 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
    location = /wp-json/cus365d/v1/auto_create_order {
        access_log off;
        limit_req zone=d4u_auth burst=5 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
    location ^~ /wp-json/cus365d/v1/ {
        access_log off;
        limit_req zone=d4u_invoice burst=30 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
    location ^~ /auth/ {
        limit_req zone=d4u_auth burst=5 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location ^~ /api/staff/feishu/ {
        access_log off;
        limit_req zone=d4u_auth burst=10 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:8100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location = /store/feedback {
        limit_req zone=d4u_auth burst=5 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location ~ ^/(?:wp-admin/admin-ajax[.]php|api/collection)$ {
        limit_req zone=d4u_auth burst=10 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:8100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location ^~ /store/invoices/ {
        limit_req zone=d4u_invoice burst=30 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
    location ~ ^/(payit|checkout/order-pay|api/invoices)(/|$) {
        limit_req zone=d4u_invoice burst=30 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:8100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
    location ~ ^/(app|admin|store|hooks|webhooks)(/|$) {
        proxy_pass http://127.0.0.1:9055;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
    location ~ ^/(api/account/(login|register)|api/staff/login|api/review-media|api/reviews)$ {
        limit_req zone=d4u_auth burst=5 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:8100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location / {
        proxy_pass http://127.0.0.1:8100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
}
'''

def render_test_config(port=None):
    return _render(deploy.web_port(port), conf, False)


def render_production_config(host='www.365d4u.com'):
    if not re.fullmatch(r'[a-z0-9.-]+', host):
        raise ValueError('Invalid production host')
    # Keep only the old public invoice page, its API, payment return and the
    # exact static dependencies in renderInvoicePayment. No staff bridge/shop.
    base = conf.replace('    add_header X-Robots-Tag "noindex, nofollow" always;\n','')
    base = re.sub(r'^    location = /app/invoices.*?\n', '', base, flags=re.M)
    def replace_legacy(match):
        block = match.group()
        if '127.0.0.1:8100' not in block:
            return block
        if block.startswith('    location / {'):
            return block.replace(':8100;', ':3001;')
        if 'payit|checkout/order-pay|api/invoices' not in block:
            return ''
        routes = ('^~ /payit/', '^~ /checkout/order-pay/', '^~ /api/invoices/',
                  r'~ ^/assets/((fonts|layout|invoice-layout|invoice-payment)[.]css|'
                  r'(invoice-navigation|address-states|invoice-payment|address-select)[.]js|'
                  r'vendor/oceanpayment-(applepay-)?[a-f0-9]+[.]js|fonts/[^/]+[.]woff2|cards/[^/]+[.]png)$')
        body = block.split('\n', 1)[1]
        assets = re.sub(r'^        limit_req[^\n]+\n', '', body, flags=re.M)
        return ''.join('    location ' + route + ' {\n' + private_logs +
                       (assets if route.startswith('~ ^/assets/') else body) for route in routes)
    base = re.sub(r'^    location [^\n]+ \{\n.*?^    \}\n', replace_legacy, base, flags=re.M | re.S)
    base = base.replace('    location ^~ /store/invoices/ {\n', '    location ^~ /store/invoices/ {\n' + private_logs)
    base = base.replace('    location = /admin {', '    location = /ready { return 404; }\n    location = /admin {')
    site = _render(3001, base, True)
    site = site.replace('    client_max_body_size 12m;', '    client_max_body_size 12m;\n    add_header Referrer-Policy "no-referrer" always;')
    return (site.replace('testmedusa.365d4u.com', host).replace('/var/www/d4u_medusa','/data/d4u_medusal')
            .replace('d4u_auth','d4u_prod_auth').replace('d4u_invoice','d4u_prod_invoice')
            .replace('d4u_crm_', 'd4u_prod_crm_'))


private_logs = '        access_log off;\n        error_log /dev/null crit;\n'


def _render(port, template, production):
    routes = ('^~ /_next/', '= /pay', '^~ /pay/', '^~ /account', '^~ /account/api/')
    if production:
        routes += ('^~ /checkout/callback',)
    blocks = []
    for route in routes:
        # A card URL contains a bearer token.
        access = '        access_log off;\n        error_log /dev/null crit;\n' if route == '^~ /pay/' else ''
        if production and route in ('^~ /pay/', '^~ /checkout/callback'):
            access = private_logs + '        limit_req zone=d4u_invoice burst=30 nodelay;\n        limit_req_status 429;\n'
        body_limit = '        client_max_body_size 64k;\n' if route == '^~ /account/api/' else ''
        blocks.append(f'''    location {route} {{
{access}{body_limit}        proxy_pass http://127.0.0.1:{port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }}
''')
    blocks.append('''    location ^~ /store/payment-cards/ {
        access_log off;
        error_log /dev/null crit;
        limit_req zone=d4u_invoice burst=30 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
''')
    anchor = '    location ~ ^/(app|admin|store|hooks|webhooks)(/|$) {'
    redirect = '    location / { return 301 https://$host$request_uri; }'
    # Early HTTP redirects and failed HTTPS upstreams can also log the original bearer URL.
    private_redirect = '''    location ~ ^/(pay|store/payment-cards)/ {
        access_log off;
        error_log /dev/null crit;
        return 301 https://$host$request_uri;
    }
'''
    retired = ''.join(f'''    location ^~ {prefix} {{
        access_log off;
        error_log /dev/null crit;
        return 404;
    }}
''' for prefix in ('/custom-payment-cards/', '/store/custom-orders/payment-cards/', '/custom-payment/'))
    # Match the original path (including case) and method before any rewrite or proxy.
    # Let the proxy forward the original header, including an explicitly empty
    # value. Medusa distinguishes that value from an absent credential.
    namespace_guard = """map $http_x_d4u_integration_key $d4u_crm_key_nonempty {
    "" 0;
    default 1;
}
map "$d4u_crm_key_nonempty:$request_method:$request_uri" $d4u_crm_outside_api {
    default 1;
    ~^0: 0;
    ~^1:GET:/admin/custom-orders(?:[?].*)?$ 0;
    ~^1:GET:/admin/custom-orders/(?:CO|co)_[A-Za-z0-9_-]+(?:[?].*)?$ 0;
    ~^1:POST:/admin/custom-orders/drafts(?:[?].*)?$ 0;
    ~^1:GET:/admin/payment-cards(?:[?].*)?$ 0;
    ~^1:POST:/admin/payment-cards(?:[?].*)?$ 0;
    ~^1:POST:/admin/payment-cards/[A-Za-z0-9_-]+/cancel(?:[?].*)?$ 0;
}
"""
    # Server-level returns run before private location log settings. Finish
    # refusals in a quiet named location even when the rejected URI has a token.
    guard = """    error_page 418 = @d4u_crm_forbidden;
    if ($d4u_crm_outside_api) { return 418; }
    location @d4u_crm_forbidden {
        access_log off;
        error_log /dev/null crit;
        default_type application/json;
        return 403 '{"code":"CRM_SCOPE_FORBIDDEN"}';
    }
"""
    limited = '''    error_page 429 = @d4u_rate_limited;
    location @d4u_rate_limited {
        access_log off;
        error_log /dev/null crit;
        default_type application/json;
        add_header Retry-After 10 always;
        add_header Cache-Control "no-store" always;
        add_header X-Robots-Tag "noindex, nofollow" always;
        return 429 '{"code":"RATE_LIMITED","message":"Too many requests"}';
    }
'''
    name = '    server_name testmedusa.365d4u.com;\n'
    if production:
        private_redirect = private_redirect.replace('pay|store/payment-cards', 'pay|payit|store/payment-cards|store/invoices|api/invoices|checkout/order-pay|checkout/callback')
        private_redirect = private_redirect.replace(')/ {', ')(/|$) {')
    guarded = namespace_guard + template.replace(name, name + guard + retired)
    return guarded.replace(redirect, private_redirect + redirect, 1).replace(anchor, limited + ''.join(blocks) + anchor, 1)

def validate_test_config(c, config):
    # Check the candidate with the host's installed modules, certificates and
    # upstream configuration before replacing the live vhost or application.
    probe = 'include /etc/nginx/modules-enabled/*.conf;\nevents {}\nhttp {\n' + config + '\n}'
    deploy.run(c, "p=$(mktemp) && trap 'rm -f \"$p\"' EXIT && printf %s " +
               shlex.quote(probe) + ' > "$p" && nginx -t -c "$p"')

if __name__=='__main__':
    test_config=render_test_config()
    c=deploy.connect()
    try:
        validate_test_config(c, test_config)
        s=c.open_sftp()
        with s.file('/etc/nginx/sites-available/testmedusa.365d4u.com.conf','w') as f:f.write(test_config)
        s.close()
        print(deploy.run(c,'nginx -t && systemctl reload nginx'))
    finally:c.close()
