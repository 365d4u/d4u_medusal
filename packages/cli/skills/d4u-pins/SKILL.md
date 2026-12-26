---
name: d4u-pins
description: Manage High Custom Featured pins using d4u pins.
---

Use d4u 0.11.0 or later. Run `d4u whoami` and `d4u pins list` first. Add `--category ring` (default all) consistently. Each category is independent. All commands support `--json`.

Prepare a JSON array, first item first, up to 60 total. Use published products and Daily records, or existing HTTPS media on img.3654u.top or img.365d4u.com. No uploads, query strings, internal codes or AI labels in copy.

```json
[{"kind":"product","product_handle":"example"},{"kind":"daily_story","daily_record_id":"cli:example","media_index":0}]
```

1. Run `d4u pins get`, `get --draft` and `validate pins.json`.
2. Preview `prepend pins.json --dry-run`. Use a unique `--idempotency-key` per batch and reuse it on retries. Prepend uses the draft if present. Use `set pins.json` to replace, `remove --id ID` to remove one pin or `clear` to empty the draft.
3. Review `diff` before `publish`. Pin reviewed values with `--expected-revision N --expected-live-version N` (or none). On conflict read again. Use `revoke` to discard a draft.
4. Only publish with approval. `prepend --publish` includes the current draft. `clear --publish` restores default order. Use `history` then `rollback --version N` to restore a release.
