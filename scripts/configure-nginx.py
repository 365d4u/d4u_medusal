"""Install the testmedusa virtual host. D4U_TEST_WEB_PORT defaults to 3001."""
import importlib,sys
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
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
    location ^~ /auth/ {
        limit_req zone=d4u_auth burst=5 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location ^~ /api/staff/feishu/ {
        access_log off;
        limit_req zone=d4u_auth burst=10 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:8100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location = /store/feedback {
        limit_req zone=d4u_auth burst=5 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location ~ ^/(?:wp-admin/admin-ajax[.]php|api/collection)$ {
        limit_req zone=d4u_auth burst=10 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:8100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location ^~ /store/invoices/ {
        limit_req zone=d4u_invoice burst=30 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
    location ~ ^/(payit|checkout/order-pay|api/invoices)(/|$) {
        limit_req zone=d4u_invoice burst=30 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:8100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
    location ~ ^/(app|admin|store|hooks|webhooks)(/|$) {
        proxy_pass http://127.0.0.1:9055;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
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
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location / {
        proxy_pass http://127.0.0.1:8100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 90s;
    }
}
'''

def render_test_config(port=None):
    port = deploy.web_port(port)
    routes = ('^~ /_next/', '= /pay', '^~ /pay/', '^~ /account')
    blocks = []
    for route in routes:
        # A card URL contains a bearer token.
        access = '        access_log off;\n        error_log /dev/null crit;\n' if route == '^~ /pay/' else ''
        blocks.append(f'''    location {route} {{
{access}        proxy_pass http://127.0.0.1:{port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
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
    # Medusa authenticates native admin endpoints before project middleware.
    # Keep the CRM key in the three project namespaces with explicit scope handling.
    namespace_guard = """map $http_x_d4u_integration_key $d4u_crm_key_present {
    "" 0;
    default 1;
}
map "$d4u_crm_key_present:$uri" $d4u_crm_outside_api {
    default 0;
    ~*^1:/admin/(custom-orders|payment-cards|staff-access)(/|$) 0;
    ~*^1:/admin(/|$) 1;
}
"""
    tls_guard = """    if ($d4u_crm_outside_api) { return 403 '{"code":"CRM_SCOPE_FORBIDDEN"}'; }
"""
    guarded = namespace_guard + conf.replace('    ssl_certificate ', tls_guard + '    ssl_certificate ', 1)
    return guarded.replace(redirect, private_redirect + redirect, 1).replace(anchor, ''.join(blocks) + anchor, 1)

if __name__=='__main__':
    test_config=render_test_config()
    c=deploy.connect()
    try:
        s=c.open_sftp()
        with s.file('/etc/nginx/sites-available/testmedusa.365d4u.com.conf','w') as f:f.write(test_config)
        s.close()
        print(deploy.run(c,'nginx -t && systemctl reload nginx'))
    finally:c.close()
