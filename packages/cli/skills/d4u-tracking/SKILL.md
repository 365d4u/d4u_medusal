---
name: d4u-tracking
description: Manage tracking channels, domain verification, attribution and delivery in d4u CLI.
---

Use HTTPS IAM with `d4u login`. Export `D4U_ACTOR_MODE=ai` for every AI operation. Never bypass it. AI must never handle credentials or set production.

1. Run `d4u tracking channels list --json`. Review IDs, gates, stats and version. Reads need tracking, writes tracking-manage.
2. Save only public_config in public.json. Run `d4u tracking channel set meta --public-json public.json --mode dry_run --expected-version 0` with the listed version. Re-read on conflicts.
3. Humans enter JSON privately at `d4u tracking secret set meta` or pipe secret-manager JSON with `--stdin`. Never put plaintext secrets in argv, files, logs, chat or history. Use access_token for Meta, add ad_account_id for Pinterest, api_secret for GA4. Clearing with {"clear":true} restores environment fallback.
4. Set test mode with Meta `--test-code`. Run `d4u tracking test-event meta --event purchase` and inspect the direct test result. Non-Meta relays need ANALYTICS_ZERNIO_<CHANNEL>_DESTINATION_IDS.
5. Only humans may use `--mode production --confirm-production` after checking gates, tests and deduplication. Keep GTM off payment and account pages.
6. Use `d4u tracking verify-meta list`, `set <name> <content>` or `rm <name>` for public tags.
7. Inspect `d4u tracking events list --channel meta --status failed` and `d4u tracking attribution show <id>`. Check live destinations before `d4u tracking replay <event_id>`.
