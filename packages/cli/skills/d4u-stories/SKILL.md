---
name: d4u-stories
description: 用 d4u CLI 上传 Stories、校验清单、置顶、审阅草稿、发布与回滚。
---

使用 d4u 0.10.0 或以上版本，先执行 `d4u whoami`。所有命令均支持 `--json`。位置仅有 `high-custom` 和 `homepage`。校验和上传默认使用前者。

1. 用 `d4u stories list` 与 `d4u stories get --placement high-custom` 核对版本。未初始化时参考 baseline_items。已发布空列表应保持为空。
2. 用 `d4u stories media upload --video clip.mov --poster cover.jpg --id hot-54 --json` 取得媒体字段。需要 ffmpeg、ffprobe 和 sharp。默认居中裁切至 720×1280，输出 H.264 yuv420p faststart MP4 和 Q82 WebP。已有合规文件可加 `--no-compress`。视频上限 50 MiB，海报 10 MiB。
3. 将输出补齐成 JSON 数组，每项填写唯一 id、name、shortTitle（1–28 字符）、category、站内 categoryUrl、非空 tones、primaryTone，可选 note。用 `d4u stories validate items.json` 检查。
4. 用 `d4u stories prepend items.json --placement high-custom --dry-run` 核对数量和顺序。去掉预演参数并加 `--idempotency-key batch-54` 保存草稿。重试沿用同一键。已有草稿时以草稿为底稿。整份替换用 `d4u stories draft items.json --placement high-custom`。
5. 用 `d4u stories get --placement high-custom --draft` 和 `d4u stories diff --placement high-custom` 审阅。撤销用 `d4u stories revoke --placement high-custom`。
6. 确认发布意图后用 `d4u stories publish --placement high-custom`，或在置顶时加 `--publish` 直接发布整个结果。用 `d4u stories history --placement high-custom` 查历史，`d4u stories rollback --placement high-custom --version 1` 创建回滚版本并保留待审草稿。

读取需 stories-read，编辑与发布分别需 stories-edit 和 stories-publish。清单写入默认读取最新锁，可指定审核时的 `--expected-revision 2 --expected-live-version 1`（未初始化用 none）。409 时重新核对内容，避免覆盖他人编辑。
