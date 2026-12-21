# Include in the www TLS server before the PHP deny rule. These are Medusa
# adapters only. Keep the existing ^~ order and CRM routes and PayPal callback.
add_header Link '<https://www.365d4u.com/wp-json/>; rel="https://api.w.org/"' always;

# Woo iOS 23.3 puts the REST path first in the homepage query. Internally
# select the same protected locations as /wp-json/, keeping the HTTP method,
# body and remaining query. Only accept the mobile API paths on the site root.
if ($request_uri ~ "(?x)^/[?]rest_route=(?<d4u_woo_route> / | /(?:
      wp/v2/users/me(?:/application-passwords(?:/[a-f0-9-]{36})?)?
    | wc/v3/(?:system_status|products|orders(?:/[0-9]+(?:/notes)?)?|reports/orders/totals)
    | wc/v3/settings/(?:general|wc_admin(?:/[a-z0-9_]+)?)
    | wc-analytics/(?:leaderboards(?:/products)?|reports/(?:products|(?:orders|revenue)/stats))
    | wc-admin/onboarding/tasks
)/?)(?:&(?<d4u_woo_params>.*))?$") {
    set $args $d4u_woo_params;
    rewrite ^/$ /wp-json$d4u_woo_route last;
}

location ~ ^/(?:wp-login[.]php|xmlrpc[.]php|wp-admin(?:/?|/authorize-application[.]php|/admin-ajax[.]php))$ {
    access_log off;
    error_log /dev/null crit;
    client_max_body_size 8k;
    limit_req zone=d4u_www_auth burst=12 nodelay;
    limit_req_status 429;
    proxy_pass http://127.0.0.1:9055;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-Host $host;
    proxy_redirect off;
}

location ~ ^/wp-json(?:/?$|/(?:wp/v2/users/me|wc/v3|wc-analytics|wc-admin/onboarding)(?:/|$)) {
    access_log off;
    error_log /dev/null crit;
    client_max_body_size 96k;
    limit_req zone=d4u_www_invoice burst=40 nodelay;
    limit_req_status 429;
    proxy_pass http://127.0.0.1:9055;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-Host $host;
    proxy_read_timeout 90s;
    proxy_redirect off;
}
