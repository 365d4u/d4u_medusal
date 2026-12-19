"""Add official Woo iOS entry points to the existing test virtual host."""

def mobile_test_vhost(original):
    if 'server_name testmedusa.365d4u.com;' not in original:
        raise ValueError('Expected the Medusa test virtual host')
    old_routes = '(?:wp/v2|wc/v3)(?:/|$)'
    mobile_routes = '(?:wp/v2|wc/v3|wc-analytics|wc-admin/onboarding)(?:/|$)'
    if '# Woo iOS test entry points' in original:
        if mobile_routes in original:
            return original
        if original.count(old_routes) != 1:
            raise ValueError('Expected the installed Woo mobile location')
        return original.replace(old_routes, mobile_routes, 1)
    anchor = '    location ^~ /wp-json/wc/v3/orders {'
    if original.count(anchor) != 1:
        raise ValueError('Expected the existing Woo orders location')
    # Keep the storefront's legacy wishlist/login AJAX handler for other actions.
    ajax_location = '    location = /wp-admin/admin-ajax.php {'
    if ajax_location not in original:
        combined = '    location ~ ^/(?:wp-admin/admin-ajax[.]php|api/collection)$ {'
        if original.count(combined) != 1:
            raise ValueError('Expected the existing storefront AJAX location')
        start = original.index(combined)
        end = original.index('\n    }', start) + len('\n    }')
        body = original[start:end]
        original = original.replace(body, body.replace(combined, ajax_location) + '\n' +
                                    body.replace(combined, '    location = /api/collection {'), 1)

    original = original.replace(ajax_location, ajax_location + '''
        error_page 418 = @woo_mobile_nonce;
        if ($arg_action = rest-nonce) { return 418; }''', 1)
    snippet = '''    # Woo iOS test entry points
    add_header Link '<https://testmedusa.365d4u.com/wp-json/>; rel="https://api.w.org/"' always;
    location @woo_mobile_nonce {
        access_log off;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
    location ~ ^/(?:xmlrpc[.]php|wp-login[.]php|wp-admin(?:/?|/authorize-application[.]php))$ {
        access_log off;
        client_max_body_size 8k;
        limit_req zone=d4u_auth burst=12 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
    location ~ ^/wp-json(?:/?$|/(?:wp/v2|wc/v3)(?:/|$)) {
        access_log off;
        client_max_body_size 96k;
        limit_req zone=d4u_invoice burst=40 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:9055;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
'''
    return original.replace(anchor, snippet.replace(old_routes, mobile_routes, 1) + anchor, 1)
