# Include in the www TLS server before the PHP deny rule. These are Medusa
# adapters only. Keep the existing ^~ order and CRM routes and PayPal callback.
add_header Link '<https://www.365d4u.com/wp-json/>; rel="https://api.w.org/"' always;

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
