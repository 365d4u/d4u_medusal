---
name: d4u-reviews
description: 用 d4u CLI 录入真实顾客授权的店铺评价，查阅 Customer Say 买家秀和 Customer Says 待审队列，按确认范围批准、隐藏或移入回收站。适用于 /customer-says 的全店评价。
---

# Customer Says 店铺评价

## 只读查阅（0.5.1+）

登录 365D IAM 后使用以下 GET 命令。只查阅时，得到结果即停止。列表默认每页 20 条，`--limit` 为 1–100，`--offset` 从 0 开始。脚本使用 `--json`，按 `count` 判断是否继续，下一页 offset 加 limit。

Customer Say 的 `review`、`customer-say`、`reviews` 共用 list 和 get。可按 1–5 星及 all、pending、approved、spam、trash 筛选。用 ID 或 source_id 查全文、评分、状态、图片和视频。缺少置顶信息时 `pinned` 为 null。审核操作仍只用原命令 `reviews`。

```sh
d4u review list --q ring --status approved --rating 5 --limit 20 --offset 0 --json
d4u review get customer-1 --json
d4u customer-say list --rating 4
d4u customer-say get customer-1 --json
d4u reviews list --status pending
d4u reviews get customer-1
```

## 素材与录入

仅需本地预压缩时使用 `d4u-media`，不登录、不推送。0.5.0 起可用 `d4u media compress --manifest ./review.json --out ./ready --dry-run --json` 预演，去掉 `--dry-run` 生成独立成品目录。后续获准推送时改用成品目录，先运行 `d4u reviews push ./ready --require-prebuilt --dry-run --json`，预检通过再按下面的授权流程执行。严格模式缺标记、摘要不符或超限会停在上传前，不要自动去掉该选项。仅在明确要求重新编码时使用互斥的 `--force-compress`。报告 `summary` 中的复用、缓存、实际编码和 PUT 次数及较低规格提示。

先运行 `d4u --version` 和 `d4u whoami --json`。需要 0.4.0 以上版本，核对环境、官网和 `cli_domains` 中的 `reviews`。401 用 `d4u login`，403 核对评价权限，426 或退出码 42 用 `d4u upgrade`。不要转发凭证。

每条评价单独建目录及 `review.json`。使用获准公开的 `reviewer_name`、原始 `rating`（整数 1–5）和 `content`（3–5000 字符）。不要杜撰顾客、评分、引文或来源。用稳定的 `source_id` 去重，改已有记录可指定 `id`。可选 `title`、`review_date`、`helpful_count` 和最多 10 个 `media` 路径或站内 CDN 链接。仅在必要时填写私有 `reviewer_email`，勿在预览中展示。确认图片和视频可公开，移除聊天截图里的联系方式。

`source_platform` 仅接受 instagram、whatsapp、imessage、facebook、tiktok、trustpilot、google、email。例如 `"source_platform": "instagram"` 对应 “from Instagram”。来源不明时省略。同一来源的批次可给 validate 或 push 加 `--source-platform instagram`，单条指定的来源优先。

1. 运行 `d4u reviews validate <目录> --offline --json`，再用 `d4u reviews push <目录> --dry-run --json` 核对范围。视频转码需要 ffmpeg 与 ffprobe，已验证成品只需 ffprobe，单件输出上限为 10 MiB。
2. 用户授权录入后运行 `d4u reviews push <目录> --json`。重推已批准的记录会立即撤下并重新待审，操作前说明影响。向用户报告压缩体积和失败项。核对 `d4u reviews status --from .d4u-last-reviews-push.json --json`，也可用 `d4u reviews list --status pending --json`。
3. 展示具体 ID、内容、评分、来源、媒体和目标动作。只有获得对这些记录的明确确认后才运行 `d4u reviews approve <ids...> --yes --json`。隐藏用 `hide`（spam），移入回收站用 `trash`，同样需确认。整批获准时才用 `--from` 替代 ID。退出码 2 表示只返回预览。
4. 再读 status，核对成功项和 `/customer-says`。有缺失、目标变化或部分失败时先报告，避免对整批重复操作。
