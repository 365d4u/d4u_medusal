---
name: d4u-media
description: 用 d4u 0.5.0+ 离线预压缩商品、店铺评价和每日出货素材，准备可供后续上传免重压的目录。只在本地操作。
---

# 离线预压缩

1. 用 `d4u --version` 确认至少 0.5.0。不要登录、联网、读取凭证或自动执行 push、审核、发布。确认素材用途，商品封面与商详必须不同。不清楚用途时先问，不能猜槽位。
2. 已有 product.json、review.json 或 daily.json 时，使用 `d4u media compress --manifest <清单> --out <新目录> --dry-run --json`。否则用 `d4u media compress <文件或目录...> --profile catalog|reviews|daily --out <新目录> --dry-run --json`。扫描子目录加 `--recursive`。商品视频必须加 `--slot cover` 或 `--slot detail`。不同槽位分开执行。
3. 核对输出、文件数量、冲突和工具状态。只对授权素材去掉 `--dry-run` 执行。默认保留原件，遇到已有文件改用新目录，未经确认不加 `--force`。视频转码要 ffmpeg 和 ffprobe，探测已有成品要 ffprobe，可用 `D4U_FFMPEG_PATH` 和 `D4U_FFPROBE_PATH` 指定。GIF 原字节直通，动画 WebP 不支持。
4. 报告输出目录、清单路径、体积、`summary`、较低规格提示和失败原因。提醒同事核对画面和音频隐私，按原文件传递成品，保留商品视频私有 `.d4u-media.json`，不要公开含私有信息的清单。后续经授权上传时应引用新清单目录，使用 `--require-prebuilt` 可避免意外重压。到此停止。
