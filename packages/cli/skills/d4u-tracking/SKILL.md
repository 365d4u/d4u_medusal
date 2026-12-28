---
name: d4u-tracking
description: Manage tracking channels, domain verification, attribution and delivery in d4u CLI.
---

Use HTTPS IAM with `d4u login`. Export `D4U_ACTOR_MODE=ai` for every AI operation. Never bypass it. AI must never handle credentials or set production.

For inquiry click reviews, use these read-only commands independently of channel configuration.

- Run `D4U_ACTOR_MODE=ai d4u tracking preview --file plan.json --offline --json` for a local review of a d4u-tracking-request/v1 review_only plan. No login, publication, replay or network call is needed.
- Run `D4U_ACTOR_MODE=ai d4u tracking summary --environment test --from 2026-12-21 --until 2026-12-28 --account 10001 --ads 20001,20002 --group-by ad --check --json` with tracking read access. Use the matching API environment. Dates use Shanghai arrival time, with the end excluded. Optional landing-page, channel and component filters use canonical paths and stable IDs.
- Report coverage, gaps and as_of. For incomplete coverage, label known counts as partial. Use the independently deduplicated total and skip rates for a zero denominator. Never add group visitors, merge GA4 audiences or export event or identity fields. Stop on FORBIDDEN or UNSUPPORTED_FILTER.

For channel administration follow the steps below.

1. Run `d4u tracking channels list --json`. Review IDs, gates, stats and version. Reads need tracking, writes tracking-manage.
2. Save only public_config in public.json. Run `d4u tracking channel set meta --public-json public.json --mode dry_run --expected-version 0` with the listed version. Re-read on conflicts.
3. Humans enter JSON privately at `d4u tracking secret set meta` or pipe secret-manager JSON with `--stdin`. Never put plaintext secrets in argv, files, logs, chat or history. Use access_token for Meta, add ad_account_id for Pinterest, api_secret for GA4. Clearing with {"clear":true} restores environment fallback.
4. Set test mode with Meta `--test-code`. Run `d4u tracking test-event meta --event purchase` and inspect the direct test result. Non-Meta relays need ANALYTICS_ZERNIO_<CHANNEL>_DESTINATION_IDS.
5. Only humans may use `--mode production --confirm-production` after checking gates, tests and deduplication. Keep GTM off payment and account pages.
6. Use `d4u tracking verify-meta list`, `set <name> <content>` or `rm <name>` for public tags.
7. Inspect `d4u tracking events list --channel meta --status failed` and `d4u tracking attribution show <id>`. Check live destinations before `d4u tracking replay <event_id>`.

## Public tracking rules (v0.14.0)

All commands support `--json`. Use `tracking` or `tracking-manage` for reads, validation and preview. Writes require `tracking-manage`. AI operators may prepare a draft. Only a human may confirm production publication or rollback.

1. Run `d4u tracking schema` for component IDs, triggers, allowed parameters and restricted paths.
2. Inspect `d4u tracking rules list --state all`. Use `draft` or `published` to select a state. Keep the revision you reviewed.
3. Check a local array or one rule with `d4u tracking rules validate --file rules.json`. Omit the file to validate the remote draft against the configured browser channels.
4. Run `d4u tracking rules preview --url /lp/custom-pendant --utm-campaign spring --ad-id ad7 --campaign-id c1 --file rules.json`. Omit the file to simulate the current draft. Matching uses AND across dimensions and OR within each list.
5. Run `d4u tracking rules set --file rules.json --expected-revision <sha256>`. An array replaces the draft, including an empty array. A single object upserts by ID. Add `--rule-id <id>` to select one rule from an array. Without a revision the CLI reads the current revision before writing. On HTTP 409, review the latest draft and merge changes before retrying.
6. Validate and preview the saved draft. After human review run `d4u tracking rules publish --note "spring campaign" --confirm-production`.
7. Use `d4u tracking audit --hours 24` to check duplicates, missing receipts and delivery failures. A rule with no first-party receipts may simply have had no matching traffic.
8. Use `d4u tracking rules rollback --version 2 --confirm-production` to republish a retained snapshot, or omit the version to restore the previous one. History keeps 20 releases including the current one. Rollback retains the draft.

Example rule

```json
{
  "id": "spring-cta",
  "name": "Spring landing CTA",
  "enabled": true,
  "scope": {"surfaces":["lp"],"path_patterns":["/lp/custom-pendant*"],"ad_match":{"ad_ids":["ad7"],"utm_campaigns":["spring"]}},
  "trigger": {"type":"click","track_id":"lp_primary_cta","once_per_page":true},
  "emit": {"event_name":"spring_cta","targets":["ga4","first_party"],"params":{"component":"{{track_id}}","campaign":"{{utm_campaign}}"}}
}
```

Never change main-site payment pages or target `/checkout`, `/pay`, `/payit`, `/account`, `/auth`, `/reset-password`, `/preview`, `/invoices`, `/payment-cards`, `/share-collection`, `/track` or `/sms-consent`. Omit path patterns for all public pages. Never include scripts, credentials, customer information, private links or server-only conversions. Treat all emitted parameters and campaign filters as public data.
