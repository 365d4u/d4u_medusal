---
name: d4u-feeds
description: Inspect and refresh Google Shopping, Meta and Pinterest product catalogs with the d4u CLI. Diagnose excluded products, pricing, stock, images and tracking IDs.
---

Use `d4u login` for 365D IAM. Set `D4U_ACTOR_MODE=ai` for AI operations. Reads require `tracking` or `tracking-manage`.

1. Run `d4u feeds status --json` to compare default URLs, counts, exclusion reasons and generation times.
2. Diagnose exclusions with `d4u feeds audit --platform google --limit 50 --json` (limit 1–1000). Counts cover the entire feed. Only the excluded list is truncated.
3. Spot-check `d4u feeds sample meta --limit 5 --json` (limit 1–100). Standard item IDs are variant IDs. The group ID is the product ID. Check the effective USD price and availability against the product page.
4. Defaults are standard-only. For Meta or Pinterest, try `d4u feeds audit --platform pinterest --include-custom --json` and `d4u feeds sample pinterest --include-custom --json`. Quotes use the product ID and the positive minimum estimated total. Never substitute a deposit. Google always excludes quotes.
5. When asked to refresh, run `d4u feeds refresh --json` with `tracking-manage`. Check `revalidation.status` and recheck the counts. A disabled or degraded storefront revalidation can leave the public proxy stale.
