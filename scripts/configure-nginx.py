"""Render production separately. Test changes require an existing live vhost."""
import importlib
import re
import sys
from pathlib import Path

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

WOO_START = '# D4U WOO COMPAT START'
WOO_END = '# D4U WOO COMPAT END'
ASSETS = (r'~ ^/assets/((fonts|layout|invoice-layout|invoice-payment)[.]css|'
          r'(invoice-navigation|address-states|invoice-payment|address-select)[.]js|'
          r'vendor/oceanpayment-(applepay-)?[a-f0-9]+[.]js|fonts/[^/]+[.]woff2|cards/[^/]+[.]png)$')


def location(site, selector):
    matches = re.findall(r'^    location ' + re.escape(selector) + r' \{\r?\n.*?^    \}\r?\n',
                         site, re.M | re.S)
    if len(matches) != 1:
        raise ValueError('Missing or ambiguous vhost location')
    return matches[0]


def render_test_config(current):
    """Only accept the reviewed test-site layout. Never rebuild it from production."""
    if isinstance(current, bytes):
        return render_test_config(current.decode()).encode()
    if (current.count(WOO_START) != 1 or current.count(WOO_END) != 1
            or current.count('    server_name testmedusa.365d4u.com;\n') != 2
            or current.count('    location / { return 301 https://$host$request_uri; }') != 1
            or current.count('    location ~ ^/(app|admin|store|hooks|webhooks)(/|$) {') != 1
            or 'ssl_certificate_key ' not in current or '/.well-known/acme-challenge/' not in current):
        raise ValueError('Unexpected test vhost')
    woo = current[current.index(WOO_START):current.index(WOO_END) + len(WOO_END)]
    ajax = location(current, '= /wp-admin/admin-ajax.php')
    collection = location(current, '= /api/collection')
    if ('location @woo_mobile_nonce' not in woo or 'error_page 418 = @woo_mobile_nonce;' not in ajax
            or 'return 418;' not in ajax):
        raise ValueError('Missing Woo Mobile nonce handler')

    site = re.sub(r'^    location = /app/invoices/? \{ return 302 /invoices/new/\?feishu=1; \}\n',
                  '', current, flags=re.M)
    if 'location = /app/invoices' in site:
        raise ValueError('Unrecognized invoice redirect')
    # The IAM backend owns staff authentication. Retire the legacy staff bridge.
    for selector in ('^~ /api/staff/feishu/',
                     '~ ^/(api/account/(login|register)|api/staff/login|api/review-media|api/reviews)$'):
        if '    location ' + selector + ' {' in site:
            site = site.replace(location(site, selector), '')
    root = location(site, '/')
    backend = location(site, '~ ^/(app|admin|store|hooks|webhooks)(/|$)')
    auth = location(site, '^~ /auth/')
    legacy = location(site, '~ ^/(payit|checkout/order-pay|api/invoices)(/|$)')
    if (not re.search(r'proxy_pass http://127\.0\.0\.1:(8100|3001);', root)
            or any('proxy_pass http://127.0.0.1:9055;' not in b for b in (backend, auth))
            or 'proxy_pass http://127.0.0.1:8100;' not in legacy):
        raise ValueError('Unexpected upstream')
    invoices = location(site, '^~ /store/invoices/')
    for block in (root, backend, auth, legacy, invoices):
        updated = block.replace(':8100;', ':3001;') if block == root else block
        if 'proxy_set_header X-Forwarded-Host ' not in block:
            updated = updated.replace('proxy_set_header Host $host;',
                                      'proxy_set_header Host $host;\n        proxy_set_header X-Forwarded-Host $host;')
        if block in (legacy, invoices) and private_logs not in block:
            updated = updated.replace('{\n', '{\n' + private_logs, 1)
        site = site.replace(block, updated)
    # Remove only our own exact insertions before rendering again. Reject
    # partially edited managed blocks instead of duplicating routes or maps.
    result = _render(3001, site, False)
    if any(result.count(part) != 1 for part in (woo, ajax, collection)):
        raise ValueError('Protected Woo or collection location changed')
    return result


def render_production_config(host='www.365d4u.com'):
    if not re.fullmatch(r'[a-z0-9.-]+', host):
        raise ValueError('Invalid production host')
    # Legacy Express storefront (:8100) is retired in production. Route public
    # invoice, order-pay, payment-return and health endpoints to apps/web (:3001)
    # and close retired /api/invoices/ quietly without logging secrets.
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
        routes = ('^~ /payit/', '^~ /checkout/order-pay/', '^~ /payment/return')
        body = block.split('\n', 1)[1].replace(':8100;', ':3001;')
        retired_api = (
            '    location ^~ /api/invoices/ {\n'
            + private_logs
            + '        return 404;\n'
            + '    }\n'
        )
        return ''.join('    location ' + route + ' {\n' + private_logs + body for route in routes) + retired_api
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
    routes += ('^~ /checkout/callback',)
    if production:
        routes += ('= /health',)
    else:
        routes = tuple('= /account' if r == '^~ /account' else r for r in routes)
        routes += ('^~ /account/', ASSETS, '= /health', '^~ /auth/staff/iam/',
                   '= /auth/session', '= /auth/session/', '= /auth/token/refresh', '= /auth/token/refresh/')
    blocks = []
    for route in routes:
        upstream = port
        if '/auth/' in route:
            upstream = 9055
        if not production and route in (ASSETS, '= /health'):
            upstream = 8100
        access = private_logs if '/auth/' in route or route == ASSETS else ''
        if route in ('^~ /pay/', '^~ /checkout/callback'):
            access = private_logs + '        limit_req zone=d4u_invoice burst=30 nodelay;\n        limit_req_status 429;\n'
        body_limit = '        client_max_body_size 64k;\n' if route == '^~ /account/api/' else ''
        blocks.append(f'''    location {route} {{
{access}{body_limit}        proxy_pass http://127.0.0.1:{upstream};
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
        private_redirect = private_redirect.replace(
            'pay|store/payment-cards',
            'pay|payit|payment/return|store/payment-cards|store/invoices|api/invoices|checkout/order-pay|checkout/callback'
        )
        private_redirect = private_redirect.replace(')/ {', ')(/|$) {')
    else:
        private_redirect = private_redirect.replace(
            'pay|store/payment-cards',
            'pay|payit|store/payment-cards|store/invoices|api/invoices|checkout/order-pay|checkout/callback|auth/staff/iam'
        ).replace(')/ {', ')(/|$) {')
        guard = guard.replace('418', '419')
        retired += '    location = /ready { return 404; }\n    location ^~ /ready/ { return 404; }\n'
        blocks.append('    location ^~ /api/staff/ { return 404; }\n')
        if '$d4u_crm_outside_api' in template:
            for part, count in ((namespace_guard, 1), (guard + retired, 2),
                                (private_redirect, 1), (limited + ''.join(blocks), 1)):
                if template.count(part) != count:
                    raise ValueError('Unexpected managed test vhost directives')
                template = template.replace(part, '')
        if re.search(r'\b(?:error_page|return) 419\b', template):
            raise ValueError('CRM status already in use')
    guarded = namespace_guard + template.replace(name, name + guard + retired)
    return guarded.replace(redirect, private_redirect + redirect, 1).replace(anchor, limited + ''.join(blocks) + anchor, 1)


if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    sys.exit(importlib.import_module('deploy-test').main(sys.argv[1:], nginx_only=True))
