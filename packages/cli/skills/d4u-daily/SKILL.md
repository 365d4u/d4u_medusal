---
name: d4u-daily
description: 用 d4u CLI 管理 Daily Completed Customs 每日完成定制作品的草稿、时间线发布和撤回，同时影响全站出货浮卡。适用于 /timeline。
---

# 每日完成定制作品

先运行 `d4u --version` 和 `d4u whoami --json`。需要 0.4.0 以上版本，核对员工、环境和 `cli_domains` 中的 `daily`。401 用 `d4u login`，403 核对商品管理或店铺设置权限，426 或退出码 42 用 `d4u upgrade`。

每件作品建一个目录，放入 `daily.json` 和已获公开授权的素材。只写四个字段。用稳定的 `source_id`（2–80 位英文字母、数字、点、下划线或连字符）、公开编号 `product_code`、带时区的完成时间 `completed_at` 和 1–20 个 `media` 相对路径或站内 CDN 链接。编号和来源 ID 都会公开。检查素材、文件名和编号，去掉邮箱、电话、地址和客户身份信息。草稿记录隔离，但上传完成后的媒体链接可访问。

1. 用 `d4u daily validate <目录> --offline --json` 检查文件，再用 `d4u daily push <目录> --dry-run --json` 核对件数和时区。MOV 和超过 20 MiB 的视频需要 ffmpeg。
2. 用户授权录入后运行 `d4u daily push <目录> --json`。报告压缩前后体积、成功和失败项。用 `d4u daily status --from .d4u-last-daily-push.json --json` 检查草稿，`draft_changes` 表示线上仍展示旧版。查询已有内容用 `d4u daily list --status published --json`。
3. 展示待操作的 ID、编号、时间、素材和动作。说明发布同时影响时间线和全站浮卡。仅在获得这些作品的明确确认后运行 `d4u daily publish <ids...> --yes --json`，撤回用 `unpublish`，也需确认。整批获准才用 `--from`。退出码 2 表示只返回预览。
4. 再查 status，分享发布结果中的 `public_url` 深链。缓存刷新可能有延迟。遇到容量上限、缺失或部分失败时先报告，保留历史飞书记录。
