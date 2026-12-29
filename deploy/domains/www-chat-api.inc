# Include in the www TLS server. Resolve the real client IP only via trusted proxies.
location ^~ /chat-api/internal/webhooks/crm/ {
    satisfy all;
    allow 154.197.57.214/32;
    allow 150.107.38.199/32;
    deny all;

    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_cache off;
    proxy_pass http://127.0.0.1:3410/internal/webhooks/crm/;
}

location ^~ /chat-api/v1/chat/ {
    # Preserve Authorization, Last-Event-ID, Range and the play ticket query.
    access_log off;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    gzip off;
    proxy_read_timeout 90s;
    proxy_pass http://127.0.0.1:3410/v1/chat/;
}

# Do not expose /health, internal presence or future private routes.
location ^~ /chat-api/ { return 404; }
