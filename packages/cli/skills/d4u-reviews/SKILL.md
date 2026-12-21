---
name: d4u-reviews
description: 用 d4u CLI 录入真实顾客授权的店铺评价，查询 Customer Says 待审队列，按确认范围批准、隐藏或移入回收站。适用于 /customer-says 的全店评价。
---

# Customer Says 店铺评价

先运行 `d4u --version` 和 `d4u whoami --json`。需要 0.4.0 以上版本，核对环境、官网和 `cli_domains` 中的 `reviews`。401 用 `d4u login`，403 核对评价权限，426 或退出码 42 用 `d4u upgrade`。不要转发凭证。

每条评价单独建目录及 `review.json`。使用获准公开的 `reviewer_name`、原始 `rating`（整数 1–5）和 `content`（3–5000 字符）。不要杜撰顾客、评分、引文或来源。用稳定的 `source_id` 去重，改已有记录可指定 `id`。可选 `title`、`review_date`、`helpful_count` 和最多 10 个 `media` 路径或站内 CDN 链接。仅在必要时填写私有 `reviewer_email`，勿在预览中展示。确认图片和视频可公开，移除聊天截图里的联系方式。

`source_platform` 仅接受 instagram、whatsapp、imessage、facebook、tiktok、trustpilot、google、email。例如 `"source_platform": "instagram"` 对应 “from Instagram”。来源不明时省略。同一来源的批次可给 validate 或 push 加 `--source-platform instagram`，单条指定的来源优先。

1. 运行 `d4u reviews validate <目录> --offline --json`，再用 `d4u reviews push <目录> --dry-run --json` 核对范围。视频需要 ffmpeg，单件输出上限为 10 MiB。
2. 用户授权录入后运行 `d4u reviews push <目录> --json`。重推已批准的记录会立即撤下并重新待审，操作前说明影响。向用户报告压缩体积和失败项。核对 `d4u reviews status --from .d4u-last-reviews-push.json --json`，也可用 `d4u reviews list --status pending --json`。
3. 展示具体 ID、内容、评分、来源、媒体和目标动作。只有获得对这些记录的明确确认后才运行 `d4u reviews approve <ids...> --yes --json`。隐藏用 `hide`（spam），移入回收站用 `trash`，同样需确认。整批获准时才用 `--from` 替代 ID。退出码 2 表示只返回预览。
4. 再读 status，核对成功项和 `/customer-says`。有缺失、目标变化或部分失败时先报告，避免对整批重复操作。
