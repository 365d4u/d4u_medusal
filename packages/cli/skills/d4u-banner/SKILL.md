---
name: d4u-banner
description: 管理 365D4U 首页 Hero Banner，查看状态、编辑图片和点击行为、定时上下架、排序及删除。
---

先执行 `d4u banner list --json`，核对环境、revision、ID 和服务端时间。查看需 store-settings 或 store-settings-edit，写入需 store-settings-edit。使用已上传的 HTTPS 素材地址，本地文件请先通过后台直传。纯图可省略所有文案。

```sh
d4u banner add --pc-image https://example.org/hero.webp --mobile-image https://example.org/mobile.webp --click-action contact_menu --position 2 --starts-at '2027-01-01 09:30' --enabled true --live-sale false --dry-run
d4u banner update <id> --link /shop --click-action link --alt 'New arrivals' --dry-run
d4u banner schedule <id> --starts-at 2027-01-01T09:30:00+08:00 --clear-end --dry-run
d4u banner disable <id> --dry-run
d4u banner enable <id> --dry-run
d4u banner reorder <id1,id2,...> --dry-run
d4u banner remove <id> --dry-run
```

所有写命令先预演，核对 UTC、北京时间和纽约当地时间（含夏令时）。无时区仅接受北京时间 YYYY-MM-DD HH:mm。起点包含、终点排除，可用 --clear-start 和 --clear-end 清空。手动禁用优先，启用仍遵守时间窗。直播期间仅显示 --live-sale true。点击行为可选 link、contact_menu、none。排序必须列全所有 ID，位置从 1 起算。

执行已授权的变更时去掉 --dry-run，附上预演的 --revision <hash>。遇到冲突重新 list 并核对差异，禁止自动覆盖。完成后再次 list 验证。
