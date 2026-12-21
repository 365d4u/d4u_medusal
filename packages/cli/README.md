# d4u 0.4.0 商品、店铺评价与每日出货 CLI

## 一分钟上手

准备 Node.js 22 或更高版本及 npm，确保 npm 全局命令目录已加入 PATH。选择对应平台的安装命令。脚本会校验安装包的 SHA-256、全局安装 `d4u` 并自动同步 Codex Skills。

macOS / Linux

```sh
curl -fsS https://madmin.365d4u.com/cli/install.sh | sh
```

Windows PowerShell 5.1 / PowerShell 7

```powershell
irm https://madmin.365d4u.com/cli/install.ps1 | iex
```

安装后用本人员工账号在浏览器完成 365D IAM 登录。

```sh
d4u --version
d4u login
d4u whoami
d4u catalog taxonomy --json
```

默认连接 `https://madmin.365d4u.com`。只打开自己终端刚生成的链接，勿转发。无法自动打开浏览器时复制终端链接，或使用 `d4u login --no-open`。登录链接 5 分钟有效。加 `--json` 时链接显示在标准错误流，标准输出仅含最终结果。

- `whoami` 实时显示员工、部门、权限和可用模块。商品管理需 `products` 或超级管理员权限。遇 401 请重新运行 `d4u login`，遇 403 请联系管理员核对所缺权限。
- 会话保存在 `~/.d4u/credentials.json`，权限为 `0600`。运行 `d4u logout` 吊销当前 CLI 会话并删除对应本地凭证，运营台保持登录。
- `d4u config show` 查看配置。通过 `d4u config set --url <地址>` 切换环境，或用 `d4u login --url <地址>` 登录并保存地址。仅本机测试可用 HTTP。切换后需为新地址登录。
- 可选的 `D4U_API_URL` 优先于已保存地址，`D4U_TOKEN` 可在 CI 中覆盖本地会话，仅接受仍有效的 CLI 员工会话。使用后清除环境变量。不要把凭证写入商品清单或发送给 Codex。

## 升级与 Codex Skills

```sh
d4u upgrade --check
d4u upgrade
d4u skill sync
```

- `d4u --version`、`d4u -v` 和 `d4u version` 显示本地版本。`d4u upgrade --check --json` 查询并缓存升级策略，返回 `current_version`、`latest_version`、`min_version`、`update_available`、`force_upgrade` 和 `upgrade_message`。`d4u upgrade` 校验并安装新版本，随后同步技能。`--force` 按清单版本重新安装，包括清单版本较低的情况。
- 默认读取当前 API 地址下的 `/cli/manifest.json`。`D4U_CLI_DIST_URL` 可指定分发目录，`d4u upgrade --url <manifest_url>` 可为本次升级指定完整清单地址。只使用可信的 HTTPS 来源，本机测试可用 HTTP。下载不携带登录凭证，也不跟随重定向。
- **软提示**。已满足最低版本时可继续操作。交互命令每 12 小时最多在后台检查一次，发现新版会在标准错误流提示一行。检查结果保存在 `~/.d4u/update-check.json`。`--json`、版本查询、升级和离线校验不会触发后台检查。
- **强制升级**。本次最低版本为 `0.3.0`。本地已知版本过低时，业务命令（含离线校验）退出码为 42，`--json` 返回 `CLI_UPGRADE_REQUIRED`。服务端也会实时检查版本，缺失或过低时返回 HTTP 426，CLI 会清除更新缓存并停止。仍可用 `upgrade`、版本查询、`config`、`logout` 和 `skill sync`。先运行 `d4u upgrade`，核对 `d4u --version` 后重试。老版本若没有升级命令，请重跑上方安装脚本。
- `d4u skill sync` 将包内的 `d4u-*` 目录同步到 `~/.codex/skills/`，若 `~/.agents/skills/` 已存在也同步一份。只替换包内技能的同名目录，请将个人修改另存。`d4u skill sync --target <dir> --json` 只写入指定目录并列出技能路径。
- 已有安装包可运行 `npm install -g ./365d4u-cli-0.4.0.tgz`，再运行 `d4u skill sync`。npm 需能安装对应平台的 `sharp` 及其原生依赖。

同步 [d4u-catalog](skills/d4u-catalog/SKILL.md) 后，可直接对 Codex 说「用 $d4u-catalog 把这个文件夹整理成草稿，发我预览，等我确认上架」。

## 构建分发目录

在源码目录 `packages/cli` 运行 `npm ci`。本地开发可用 `npm run build && npm link`。用以下命令构建静态文件。软升级保留原最低版本，强制升级时同步提高清单与后端的最低版本。可用 `--upgrade-message` 说明升级原因。

```sh
npm run build:dist -- --min-version 0.3.0 --base-url https://madmin.365d4u.com/cli --out-dir ../../artifacts/cli-dist
```

默认输出位于仓库根目录下的 `artifacts/cli-dist/`。发布时先放置 `releases/365d4u-cli-<version>.tgz`、`install.sh`、`install.ps1`，最后更新 `manifest.json`。保留历史版本包，同版本内容变化时先提升版本号。

## 店铺评价和每日出货

`d4u whoami --json` 的 `cli_domains` 显示当前可用模块。超级管理员可使用所有模块。`reviews` 需要评价权限 `reviews`，`daily` 需要 `products` 或 `store-settings`。安装、升级和 `d4u skill sync` 会同步 [d4u-catalog](skills/d4u-catalog/SKILL.md)、[d4u-reviews](skills/d4u-reviews/SKILL.md) 和 [d4u-daily](skills/d4u-daily/SKILL.md)。

每条记录占一个目录。validate 和 push 接受清单路径、单条目录或批次父目录。批量扫描限一级子目录。支持 `--json`、离线预检 `validate --offline`、推送预览 `push --dry-run` 和媒体并发 `push --concurrency 4`（1–32）。示例只演示结构，推送前替换为获准公开的真实内容和有效链接。

### Customer Says

参考 [review.json](examples/customer-says-review/review.json)。必填 `reviewer_name`、`rating`（整数 1–5）、`content`（3–5000 字符）。建议填稳定的 `source_id` 去重，也可指定 `id`。两者均缺失时每次推送都会新建。可选 `title`、ISO 日期或带时区时间 `review_date`、`helpful_count`、`media` 和私有 `reviewer_email`。仅首次写入邮箱，保留已有顾客与访客身份。

可选 `source_platform` 为 instagram、whatsapp、imessage、facebook、tiktok、trustpilot、google 或 email。忽略大小写和外侧空格。例子中的 instagram 对应 “from Instagram”。validate 和 push 的 `--source-platform` 为未填来源的条目设置批次默认值。

```sh
d4u reviews validate ./reviews --offline
d4u reviews push ./reviews --source-platform instagram --dry-run
d4u reviews push ./reviews --source-platform instagram
d4u reviews list --status pending --q ring --limit 25
d4u reviews status --from .d4u-last-reviews-push.json
d4u reviews approve --from .d4u-last-reviews-push.json
```

每次 push 均进入 pending，重推已批准的评价会立即撤下，待重新审核。禁止在清单中设置 status。确认后用 `approve` 批准并展示到 `/customer-says`，`hide` 标记为 spam，`trash` 移入回收站。list 支持 pending、approved、spam、trash。

### Daily Completed Customs

参考 [daily.json](examples/daily-custom-shipment/daily.json)。只允许稳定的公开 `source_id`（2–80 位英文字母、数字、点、下划线、连字符）、公开 `product_code`（1–120 字符）、带时区的 ISO `completed_at` 和 1–20 项 `media`。禁止提供邮箱、电话、地址等个人信息。

```sh
d4u daily validate ./daily --offline
d4u daily push ./daily --dry-run
d4u daily push ./daily
d4u daily list --status draft --limit 25
d4u daily status --from .d4u-last-daily-push.json
d4u daily publish --from .d4u-last-daily-push.json
d4u daily unpublish example-piece-001
```

推送只更新私有草稿。list 支持 all、draft（含 draft_changes）、published。draft_changes 表示公开版本保持不变。publish 将选定版本投影到 `/timeline` 和全站出货浮卡，返回含锚点的链接。unpublish 撤回 CLI 发布项，保留草稿。历史飞书记录只供查询。网站缓存可能延迟刷新。

### 批次、确认和素材

status 和状态变更命令接受空格分隔的 ID 或 `--from`，每批最多请求 30 项。推送回执在当前目录，仅记录成功 ID，绑定 API 地址及模块。list 支持 `--q`、`--limit`（1–100）和 `--offset`。目标缺失时不执行状态变更。交互确认默认取消，非交互未加 `--yes` 时打印预览并以 2 退出。只在确认对象和操作后追加 `--yes`。

媒体可用相对路径或可信的 HTTPS 公共文件链接（img.3654u.top 的当前环境 medusa 目录或 img.365d4u.com）。远程链接不会重新压缩或探测。上传完成的媒体 URL 可访问，私有草稿不能保护素材文件本身。仅使用获准公开且已去除个人信息的文件。

- 两个模块均用 sharp 输出 WebP 质量 82，GIF 保留原件，最终图片不超过 10 MiB。评价最长边 1600px，每条最多 10 件媒体。每日出货最长边 2048px。
- 评价视频必须安装 ffmpeg，短边 720p、CRF 26、AAC 96k，超 10 MiB 自动重试 540p、CRF 30，仍超限请剪短。每日出货短边 1080p、CRF 24、AAC 128k，上限 50 MiB。缺少 ffmpeg 时仅放行每日出货中不超过 20 MiB 的 MP4。转码使用 H.264、yuv420p、faststart。

## 导入与确认上架

一个目录放一个 `product.json`，批量时传入这些目录的上一级。参考[标品戒指](examples/standard-ring/product.json)和[高定吊坠](examples/custom-pendant/product.json)。示例的商品、分类和素材 URL 仅演示结构，推送前替换为实际内容。所有命令都可加 `--json`。

```sh
d4u catalog validate examples --offline
d4u catalog validate ./batch
d4u catalog push ./batch --dry-run
d4u catalog push ./batch --concurrency 4
d4u catalog status --from .d4u-last-push.json
d4u catalog publish --from .d4u-last-push.json
```

- 新建强制草稿。按 handle 更新时保留当前状态，**对已发布商品的修改会立即生效**。需要下架时在清单中显式写 `"status":"draft"`。按 SKU 更新或新增变体，保持原规格名称，不会删除未列出的变体。库存数量是默认仓的绝对值。
- 确认时可直接指定 handle，如 `d4u catalog status ring-a ring-b`、`d4u catalog publish ring-a ring-b`。终端默认拒绝，非交互模式未确认会返回预览和退出码 2。人工确认后才执行 `d4u catalog publish --from .d4u-last-push.json --yes`。批次文件在运行命令的当前目录生成，只含本次成功的商品。部分失败返回非零退出码。
- `categories` 和 `collection` 使用 handle，`tags` 使用标签值。标品 `price_usd` 是原价，`sale_price_usd` 是可选促销价，二者以美元为单位。商品级 `seckill.total` 表示本轮总额度，`end_ts` 为 Unix 秒。高定使用整数美分，定金 100 美元填 `10000`，可仅询价。

## 本地媒体处理

使用相对路径，如 `"images":["front.jpg","side.webp"]`、`"catalog_cover_video":"cover.mov"`、`"video":"detail.mp4"`。已有 HTTPS 地址跳过上传，视频须来自当前店铺媒体库。封面与商详视频内容必须不同，改名或换容器不能代替不同的素材。

`catalog validate` 和 `push --dry-run` 会输出 `media_tools` 中的 `sharp`、`ffmpeg` 可用状态，检查文件与工具要求，不上传或修改商品。实际压缩在推送时进行，保留本地源文件。

- JPEG、PNG、WebP 原图最大 50 MiB。必装的 `sharp` 会按方向旋转，等比缩小至最长边 2048 px 以内，不放大，编码为质量 82 的 WebP。仅当原图最长边已不超过 2048 px、体积不超过 10 MiB 且不大于 WebP 时保留原图。最终上传上限为 10 MiB。缺少 `sharp` 或处理失败会报错，请用 `d4u upgrade --force` 修复安装或检查源文件。
- GIF 最大 10 MiB，逐字节原样上传，保留动画。
- 本地 MP4、MOV 原片最大 300 MiB。CLI 使用本机 `ffmpeg` 等比转为偶数宽高的 H.264 MP4（`libx264`、`yuv420p`、`medium`、`+faststart`），无音轨也可用。上传产物最大 50 MiB。

| 清单字段 | 短边上限 | CRF | 音频 | MP4 直通上限 |
| --- | ---: | ---: | --- | ---: |
| `catalog_cover_video` 首页和目录封面 | 720 px | 26 | AAC 96k | 8 MiB |
| `video` 商详展示 | 1080 px | 24 | AAC 128k | 20 MiB |

有 `ffmpeg` 时会先转码，仅当原 MP4 在直通上限内且转码后变大才保留原片。转码失败会报错。缺少 `ffmpeg` 时，仅允许表中上限内的 MP4，明细会标注未转码。其他情况请先安装（macOS 运行 `brew install ffmpeg`，Windows 运行 `winget install Gyan.FFmpeg`），或自行压到对应上限内的 MP4。可用 `D4U_FFMPEG_PATH` 指定可执行文件。

推送用 5 分钟签名直接 PUT 到 R2。商品目录内的 `.d4u-upload-cache.json` 按 API 地址、业务模块、压缩规格和文件 SHA-256 复用 URL，失败后可重跑。终端显示如 `cover.mov: 34.5 MiB -> 2.1 MiB (video/mp4, transcoded 720p)`。`push --json` 的 `media` 逐项列出 `handle`、`name`、`before_bytes`、`after_bytes`、`content_type`、`action` 和 `cached`。请在推送清单中向同事汇报前后体积，并在缺少 `ffmpeg` 时提醒安装。

## 后端配置

仅 `/admin/catalog-cli/*` 检查 `X-D4U-CLI-Version`。后端可用 `D4U_CLI_MIN_VERSION` 和 `D4U_CLI_LATEST_VERSION` 分别覆盖默认最低版本 `0.3.0` 和最新版本 `0.4.0`。先确保新包、安装脚本及清单已可下载，再提高后端最低版本。IAM 登录登出和 `/cli/*` 分发路径不受门禁影响。

复用运营台现有的 IAM、Redis、员工目录和会话。沿用原 `IAM_REDIRECT_URI`，无需新增环境变量、数据库迁移或 IAM 回调。生产环境通过 Redis 保存登录事务，浏览器回调完成后只有原终端可以在 2 分钟内领取一次。每次目录操作都读取本地会话与最新有效权限。上传仍使用现有 R2，商品使用默认仓位及唯一有效的 `365D4U Storefront` 销售渠道。
