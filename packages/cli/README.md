# d4u 商品运营 CLI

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

- `d4u --version`、`d4u -v` 和 `d4u version` 显示本地版本。`d4u upgrade --check` 只查询版本。`d4u upgrade` 校验并安装新版本，随后同步技能。`--force` 按清单版本重新安装，包括清单版本较低的情况。
- 默认读取当前 API 地址下的 `/cli/manifest.json`。`D4U_CLI_DIST_URL` 可指定分发目录，`d4u upgrade --url <manifest_url>` 可为本次升级指定完整清单地址。只使用可信的 HTTPS 来源，本机测试可用 HTTP。下载不携带登录凭证，也不跟随重定向。
- 交互命令每 12 小时最多在后台检查一次更新，检查时间保存在 `~/.d4u/update-check.json`。提醒写入标准错误流。`--json`、版本查询、升级和离线校验不会触发后台检查。
- `d4u skill sync` 将包内的 `d4u-*` 目录同步到 `~/.codex/skills/`，若 `~/.agents/skills/` 已存在也同步一份。只替换包内技能的同名目录，请将个人修改另存。`d4u skill sync --target <dir> --json` 只写入指定目录并列出技能路径。
- 已有离线包可运行 `npm install -g ./365d4u-cli-0.2.0.tgz`，再运行 `d4u skill sync`。

同步 [d4u-catalog](skills/d4u-catalog/SKILL.md) 后，可直接对 Codex 说「用 $d4u-catalog 把这个文件夹整理成草稿，发我预览，等我确认上架」。

## 构建分发目录

在源码目录 `packages/cli` 运行 `npm ci`。本地开发可用 `npm run build && npm link`。运行以下命令构建静态文件，两个参数均可省略。

```sh
npm run build:dist -- --base-url https://madmin.365d4u.com/cli --out-dir ../../artifacts/cli-dist
```

默认输出位于仓库根目录下的 `artifacts/cli-dist/`。发布时先放置 `releases/365d4u-cli-<version>.tgz`、`install.sh`、`install.ps1`，最后更新 `manifest.json`。保留历史版本包，同版本内容变化时先提升版本号。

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
- 使用相对路径，如 `"images":["front.jpg","side.webp"]`、`"catalog_cover_video":"cover.mp4"`、`"video":"detail.mp4"`。支持 JPEG、PNG、WebP、GIF（每张至多 10 MiB）和 MP4（至多 50 MiB）。可选 sharp 尝试最长边 2048、质量 82 的 WebP，仅在体积变小时采用。GIF 原样上传，sharp 不可用时仍会校验文件并直传。已有 HTTPS 地址跳过上传，视频须来自当前店铺媒体库且两个位置不能重复。
- 上传通过 5 分钟签名直接 PUT 到 R2。商品目录内的 `.d4u-upload-cache.json` 按 API 地址与文件 SHA-256 复用 CDN URL。断点续传可重跑同一命令。清单预检和 `--dry-run` 都不会上传或修改商品。

## 后端配置

复用运营台现有的 IAM、Redis、员工目录和会话。沿用原 `IAM_REDIRECT_URI`，无需新增环境变量、数据库迁移或 IAM 回调。生产环境通过 Redis 保存登录事务，浏览器回调完成后只有原终端可以在 2 分钟内领取一次。每次目录操作都读取本地会话与最新有效权限。上传仍使用现有 R2，商品使用默认仓位及唯一有效的 `365D4U Storefront` 销售渠道。
