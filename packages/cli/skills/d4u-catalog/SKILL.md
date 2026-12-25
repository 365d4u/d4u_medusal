---
name: d4u-catalog
description: 在 365D4U 用 d4u CLI 将本地商品素材整理成标品或高定草稿，核对价格与媒体，并在操作人确认后批量上架。适用于商品和分类查阅、商品目录导入、更新、查询和发布。
---

# 365D4U 商品运营

## 只读查阅（0.5.1+）

登录 365D IAM 后使用以下 GET 命令。只查阅时，得到结果即停止。列表默认每页 20 条，`--limit` 为 1–100，`--offset` 从 0 开始。脚本使用 `--json`，按 `count` 判断是否继续，下一页 offset 加 limit。

管理查询使用 `product`，也可用 `catalog list --management` 或 `catalog get <handle> --management`。0.6.0 的 `catalog list/get` 默认读取当前渠道公开商品，每页默认 24 条。旧版 `catalog list` 使用 `--search`、`--category` 或 `--status` 时，以及 `catalog get prod_…` 按商品 ID 查询时，仍走管理接口，允许 `products` 或 `content-read` 查询。`content-read` 仅限旧版 CLI 内容查询，公开商品需另授 `catalog-read` 或 `products`，落地页需独立授权。用 ID 或完整 handle 查详情，核对分类、变体美元价、定金（美分）、图片及封面和详情视频。列表的 `--q` 与 `--search` 二选一，状态可选 all、draft、proposed、published、rejected。分类和父分类参数接受 ID 或 handle。

```sh
d4u product list --q ring --category rings --status published --limit 20 --offset 0 --json
d4u catalog list --search silver
d4u product get standard-ring --json
d4u catalog get prod_123
d4u category list --tree --limit 100 --json
d4u category list --parent jewelry --q rings --offset 0
d4u category get rings --json
d4u category get pcat_123
```

分类只含 taxonomy 中的启用项。详情列出父类和直接子类。用 `--parent` 查看直接子类，加 `--tree` 展开所有后代。树按深度优先排列，JSON 用 `depth` 表示缩进，先筛选再分页。

## 素材与录入

仅需本地预压缩时使用 `d4u-media`，不登录、不推送。0.5.0 起可用 `d4u media compress --manifest ./product.json --out ./ready --dry-run --json` 预演，去掉 `--dry-run` 生成独立成品目录。后续获准推送时改用成品目录，先运行 `d4u catalog push ./ready --require-prebuilt --dry-run --json`，预检通过再按下面的授权流程执行。严格模式缺标记、摘要不符或超限会停在上传前，不要自动去掉该选项。仅在明确要求重新编码时使用互斥的 `--force-compress`。报告 `summary` 中的复用、缓存、实际编码和 PUT 次数及较低规格提示。交接保留私有 `.d4u-media.json` 以核对封面和商详视频流。

## 安装与更新

先运行 `d4u --version`。缺少 CLI 时，准备 Node.js 22+ 和 npm，再按平台运行一行安装命令。

- macOS / Linux 运行 `curl -fsS https://madmin.365d4u.com/cli/install.sh | sh`。
- Windows PowerShell 5.1 / 7 运行 `irm https://madmin.365d4u.com/cli/install.ps1 | iex`。

`d4u upgrade --check --json` 查询最低版本、最新版本和升级原因。本次最低版本为 `0.9.0`。本地媒体推送自动记录显示宽高，替换远程链接时应删除对应旧尺寸。通过 `d4u catalog get <handle> --json` 分别核对 `cover_video_width/height`、`detail_video_width/height` 和 `image_width/height`。仅有新版提示且 `force_upgrade` 为 false 时可继续。**遇到 `CLI_UPGRADE_REQUIRED`、退出码 42、HTTP 426 或 `force_upgrade` 为 true，立即停止商品操作，先提醒同事或执行 `d4u upgrade`，运行 `d4u --version` 确认达到最低版本后再继续。** 旧版没有升级命令时重跑安装脚本。安装和升级都会同步 Codex Skills。单独刷新可运行 `d4u skill sync`，仅替换包内 `d4u-*` 技能的同名目录。

## 登录与权限

在本批次的工作目录操作。首次使用运行 `d4u login`，让同事在本机浏览器用本人的 365D IAM 账号登录。已有登录可直接运行 `d4u whoami --json`，核对员工、部门、环境和官网域名。默认连接 `https://madmin.365d4u.com`。不要索取、读取或转发登录凭证，勿转发授权链接。

确认 `cli_domains` 含 `catalog` 后，运行 `d4u catalog taxonomy --json` 读取分类层级、标签、合集与默认仓位。遇 401 重新登录并核对身份。遇 403 或缺少 catalog 时暂停，请管理员核对商品与分类权限 `products`。上架或将已上架商品转为草稿还需 `products-publish`。若员工或店铺变更，重新核对本批商品与发布确认。

## 整理素材

每个商品一个目录，保留原素材，用清晰的相对路径引用图片和 MP4、MOV。写 `product.json`，采用稳定的短横线英文 `handle`，按素材和同事给出的事实编写英文 `title`、`description`。缺少关键价格、库存、材质或规格时先核实，避免猜测。

- `categories` 填分类 handle 数组，`tags` 填标签值数组，`collection` 填合集 handle。按展示顺序排列 `images`，首张默认作缩略图。`catalog_cover_video` 为首页与目录封面，`video` 为商详展示，两个视频内容必须不同。可用非负整数 `fresh_drops_weight` 调整排序。
- 标品用 `"mode":"standard"`，如 `"options":[{"title":"Size","values":["6","7"]}]`。每个 `variants` 元素形如 `{"sku":"R-6","options":{"Size":"6"},"price_usd":299,"sale_price_usd":249,"stocked_quantity":5}`。原价与可选秒杀价按美元填写。可加商品级 `seckill`，包含总份数 `total`、截止 Unix 秒 `end_ts`、直播标记 `for_live`。
- 高定用 `"mode":"custom_quote"`，按美分填写 `deposit_cents`、`estimated_total_min_cents`、`estimated_total_max_cents`，按需填写 `estimated_price_note`、`self_serve_deposit_enabled`。不要填标品变体或占位售价。

## 媒体预检

- 检查 `catalog validate --json` 的 `media_tools`。缺少必装的 `sharp` 时先用 `d4u upgrade --force` 修复。JPEG、PNG、WebP 原图最多 50 MiB，强制按方向旋转、等比缩至最长边不超过 2048 px，生成质量 82 的 WebP。仅当原图尺寸达标、体积不超过 10 MiB 且不大于 WebP 时保留原图。上传上限 10 MiB。GIF 不超过 10 MiB，原字节直通。压缩失败须修复后再推。
- MP4、MOV 原片最多 300 MiB。本机 `ffmpeg` 自动转为 H.264 faststart MP4，产物最多 50 MiB。封面短边上限 720 px、CRF 26、AAC 96k，商详短边上限 1080 px、CRF 24、AAC 128k。无音轨可用。封面不超过 8 MiB、商详不超过 20 MiB 的 MP4 若转码变大则保留原片。
- 已预压视频需 ffprobe 验证，双视频还需随附记录或 ffmpeg 比对流。原片转码需要 ffmpeg 和 ffprobe，缺失时提醒安装。macOS 运行 `brew install ffmpeg`，Windows 运行 `winget install Gyan.FFmpeg`，可用 `D4U_FFMPEG_PATH` 指定程序。ffmpeg 缺失时仅上述未标记的小 MP4 可明确标注未转码后直通。MOV 或超限视频须安装后复检，或先自行压成上限内 MP4。

## 草稿与确认

1. 运行 `d4u catalog validate <目录> --json`。用 `d4u catalog status <handle...> --json` 核对同名商品。新商品应在 `missing`，撞名时先核实。已上架商品默认保留上架状态，修改会直接对外可见。要退回草稿需先说明影响，获得同事同意后在清单写 `"status":"draft"`。
2. 运行 `d4u catalog push <目录> --json`。在给同事的推送清单中按商品和文件列出 `media` 的压缩前后体积（`before_bytes` → `after_bytes`，换算成 KiB 或 MiB）、格式和处理结果，标明直通与缓存命中。检查 `failed`，修正后可复用上传缓存重跑。当前目录的 `.d4u-last-push.json` 仅包含本次成功项，下次推送会覆盖。记录清单绝对路径和本批 handle。
3. 运行 `d4u catalog status --from .d4u-last-push.json --json`。把环境、标题、handle、模式、美元起价或定金、图片数、视频数、状态和后台链接列成表给同事核对。明确列出任何失败项。**停在这里，等同事回复「确认上架」。** 非交互 `publish` 未加 `--yes` 返回预览和退出码 2，不能自动重试为确认。
4. 收到明确确认后先核对批次与预览仍一致，再运行 `d4u catalog publish --from .d4u-last-push.json --yes --json`。若只确认部分商品，改用明确确认的 handle 列表。回传 `published` 中每件商品的官网链接和 `failed` 明细。若批次或价格等已变化，重新展示后再确认。
