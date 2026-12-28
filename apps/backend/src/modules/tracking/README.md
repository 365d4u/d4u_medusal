# Tracking channels

## A2 integration

Use `StoreTrackingPublicConfig` and `parseTrackingPublicConfig` from the shared contracts. Fetch `GET /store/tracking/config` with the usual Store publishable key. Cache under `tracking-config` and accept this tag in the storefront HMAC revalidation handler. The public version is the sum of channel versions. It is independent of the version used for editing one channel.

Each channel's `enabled` controls the browser tag independently of the server delivery mode. Check the environment before loading production tags and keep restricted GTM off payment and account pages. Render the top-level `site_verifications` array as escaped name/content attributes. Do not use raw HTML. Preserve the supplied receipt event IDs for browser/server deduplication. Put epik, platform, ad_account_id and ad_id in attribution.first_touch and attribution.last_touch. Public tracking events cannot create purchases or supply contact identities.

## Admin

Use the existing IAM session and staff permissions. All paths below are relative to `/admin/tracking`. The CLI uses the same handlers via `/admin/catalog-cli/tracking` with an IAM CLI bearer, command and version headers.

- `GET /channels` returns `AdminTrackingChannelsResponse`. Read with tracking or tracking-manage. The per-channel fields include stats_24h, production_gates, has_secret and secret_hint. A missing database row has version 0.
- `PUT /channels/:channel` requires tracking-manage. Send the complete public_config and optionally expected_version, delivery_engine, mode and test_event_code. A null test code clears it. Use an array for site_verifications. On HTTP 409 reload and resolve the conflict. Production configuration can be saved on test hosts. All production gates must pass for real server delivery.
- `PUT /channels/:channel/secret` accepts a flat JSON object over HTTPS. Require a trusted ingress that overwrites forwarded protocol headers. Meta and TikTok use access_token. Pinterest also requires ad_account_id as a decimal string. GA4 uses api_secret. Google Ads uses developer_token, refresh_token, client_id and client_secret. Relay credentials use zernio_api_key. A clear-only request with clear set to true removes the encrypted override and restores environment fallback. Disable the channel explicitly to stop sending. The response contains only has_secret and secret_hint. Refetch versions after saving.
- `POST /channels/:channel/test-event` takes an optional event of purchase or lead. Check the returned status, http_status, duration_ms, summary and error. This sends one synthetic direct test independently of the configured engine. Meta requires a test code, Pinterest uses test=true and GA4 uses the debug endpoint.
- Pass `x-d4u-actor-mode: ai` for assisted requests. Secret writes and production configuration are blocked. Display test codes only in the authenticated editor.
- `GET /events?channel=meta&status=failed` filters outbox status and delivery history. `GET /attributions?id=...` matches record or entity ID. Admin replay retains the existing outbox row ID. CLI replay takes the event ID.

## Operations

Apply Migration20261227090000 before starting the new API and Worker. When applied together, both tracking migrations share Medusa's transaction. Index builds can block writes until commit. The migration preserves rows on rollback. Configure the same high-entropy TRACKING_CONFIG_ENCRYPTION_KEY on both processes, or use the STAFF_IAM_SESSION_SECRET fallback. Without either, secret writes fail closed and new optional IP and browser hints are omitted. Keep keys stable until existing envelopes are re-encrypted. Never store credentials in public configuration, CLI flags, logs or chat.

Graphile uses the existing priority 50 tracking queue. Each job resolves a fresh database snapshot. Legacy Meta forwarding remains active until a Meta override is configured. For non-Meta relay channels set ANALYTICS_ZERNIO_<CHANNEL>_DESTINATION_IDS explicitly to avoid forwarding through unrelated profile rules. Use the uppercase channel key. Google Ads and TikTok have no direct server adapter. GA4 direct delivery subscribes to server conversions only.
