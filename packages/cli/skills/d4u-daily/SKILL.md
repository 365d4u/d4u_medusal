---
name: d4u-daily
description: 用 d4u CLI 查阅每日出货实拍，管理 Daily Completed Customs 每日完成定制作品的草稿、时间线发布和撤回，同时影响全站出货浮卡。适用于 /timeline。
---

# 每日完成定制作品

## 只读查阅（0.5.1+）

登录 365D IAM 后使用以下 GET 命令。只查阅时，得到结果即停止。列表默认每页 20 条，`--limit` 为 1–100，`--offset` 从 0 开始。脚本使用 `--json`，按 `count` 判断是否继续，下一页 offset 加 limit。

用 `record_id` 或 `source_id` 查每日出货实拍。状态可选 all、draft（含 draft_changes）、published。详情按原顺序列出图片和视频，`completed_at` 表示完成时间。现有数据用产品编号 `product_code` 标识关联，标题沿用该编号，不推断商品 ID。

```sh
d4u daily list --q AB --status draft --limit 20 --offset 0 --json
d4u daily get cli:job-1 --json
```

## 素材与录入

仅需本地预压缩时使用 `d4u-media`，不登录、不推送。0.5.0 起可用 `d4u media compress --manifest ./daily.json --out ./ready --dry-run --json` 预演，去掉 `--dry-run` 生成独立成品目录。后续获准推送时改用成品目录，先运行 `d4u daily push ./ready --require-prebuilt --dry-run --json`，预检通过再按下面的授权流程执行。严格模式缺标记、摘要不符或超限会停在上传前，不要自动去掉该选项。仅在明确要求重新编码时使用互斥的 `--force-compress`。报告 `summary` 中的复用、缓存、实际编码和 PUT 次数及较低规格提示。

先运行 `d4u --version` 和 `d4u whoami --json`。需要 0.4.0 以上版本，核对员工、环境和 `cli_domains` 中的 `daily`。401 用 `d4u login`，403 核对商品与分类权限 `products`，426 或退出码 42 用 `d4u upgrade`。

每件作品建一个目录，放入 `daily.json` 和已获公开授权的素材。只写四个字段。用稳定的 `source_id`（2–80 位英文字母、数字、点、下划线或连字符）、公开编号 `product_code`、带时区的完成时间 `completed_at` 和 1–20 个 `media` 相对路径或站内 CDN 链接。编号和来源 ID 都会公开。检查素材、文件名和编号，去掉邮箱、电话、地址和客户身份信息。草稿记录隔离，但上传完成后的媒体链接可访问。

1. 用 `d4u daily validate <目录> --offline --json` 检查文件，再用 `d4u daily push <目录> --dry-run --json` 核对件数和时区。视频转码需要 ffmpeg 与 ffprobe，已验证成品只需 ffprobe。未标记的 MP4 在缺失 ffmpeg 时最多直通 20 MiB。
2. 用户授权录入后运行 `d4u daily push <目录> --json`。报告压缩前后体积、成功和失败项。用 `d4u daily status --from .d4u-last-daily-push.json --json` 检查草稿，`draft_changes` 表示线上仍展示旧版。查询已有内容用 `d4u daily list --status published --json`。
3. 展示待操作的 ID、编号、时间、素材和动作。说明发布同时影响时间线和全站浮卡。仅在获得这些作品的明确确认后运行 `d4u daily publish <ids...> --yes --json`，撤回用 `unpublish`，也需确认。整批获准才用 `--from`。退出码 2 表示只返回预览。
4. 再查 status，分享发布结果中的 `public_url` 深链。缓存刷新可能有延迟。遇到容量上限、缺失或部分失败时先报告，保留历史飞书记录。
