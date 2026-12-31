---
name: d4u-banner
description: 管理 365D4U 首页 Hero Banner，本地压缩图片和视频并直传 R2，编辑点击行为、排期、排序及删除。
---

修改首页前执行 `d4u banner list --json`，核对环境、revision、ID 和服务端时间。查看需 store-settings 或 store-settings-edit，上传和写入需 store-settings-edit。纯图可省略所有文案。

## 上传本地素材

`upload` 只上传素材，返回每个槽位的 URL、原始和上传字节数、尺寸及处理策略。用 `add` 或 `update` 可在一次命令中上传并排期。每个槽位从文件和 HTTPS 地址中任选其一，不同槽位可以混用。

| 槽位 | 本地文件 | 已上传地址 | 默认处理 |
| --- | --- | --- | --- |
| 桌面图 | `--pc-file` | `--pc-image` | 长边最多 2048 px |
| 手机图 | `--mobile-file` | `--mobile-image` | 长边最多 1200 px |
| 通用视频 | `--video-file` | `--video` | H.264 / AAC MP4 |
| 桌面视频 | `--pc-video-file` | `--pc-video` | H.264 / AAC MP4 |
| 手机视频 | `--mobile-video-file` | `--mobile-video` | H.264 / AAC MP4 |

- JPEG、PNG、WebP 按 EXIF 校正方向，等比缩小、不放大，以 WebP 质量 82 编码（`webp_compressed`）。若原图不超过 10 MiB 且编码后没有变小，保留原始字节、格式和尺寸（`original_kept`）。`--no-compress` 跳过图片编码，GIF 始终原样上传（`gif_passthrough`）。最终每张图片不得超过 10 MiB。
- 视频使用本地 ffmpeg 和 ffprobe，MP4 / MOV 按详情视频规格转码并校验（`mp4_transcoded`，短边最多 1080 px，保留可选音轨，最多 50 MiB）。`--no-compress` 仅影响图片。
- 新增 Banner 时，若有手机专用视频，请同时提供至少一张图片、通用视频或桌面视频。仅含手机专用视频的条目会被现有首页过滤。
- 带文件的 `--dry-run` 只在本地处理并输出计划，无需登录，不读取线上配置、不上传、不写入。正式执行才检查远端版本、已有 ID 和合并后的排期。CLI 仅向后台发送元数据，文件直接 PUT 到 Cloudflare R2，确认后的公网地址以 `https://img.3654u.top/` 开头。

```sh
d4u banner upload --pc-file ./hero.jpg --mobile-file ./phone.png --dry-run --json
d4u banner add --pc-file ./hero.jpg --mobile-file ./phone.png --link /shop --starts-at '2027-01-01 09:30' --dry-run
d4u banner update <id> --pc-video-file ./wide.mov --mobile-video-file ./portrait.mp4 --dry-run
d4u banner update <id> --pc-file ./ready.webp --no-compress --dry-run
```

## 编辑与排期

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

执行已授权的变更时去掉 `--dry-run`。写入首页时附上最近一次 `list` 的 `--revision <hash>`。所有文件上传确认后才一次性保存首页。若保存时发生版本冲突，已上传素材会留在 R2，重新 `list` 并核对差异，禁止自动覆盖。完成后再次 `list` 验证。
