# d4u 0.17.0 首页 Banner、收款账单、埋点规则、询盘汇总、Stories、分类页、广告落地页、商品、店铺评价与每日出货 CLI

## 首页 Banner

用 `d4u banner upload` 单独上传素材，或用 `add`、`update` 一次完成本地压缩、R2 直传和排期。带文件的 `--dry-run` 可离线预演。详见 [Banner 操作指南](skills/d4u-banner/SKILL.md)。

```sh
d4u banner upload --pc-file ./hero.jpg --mobile-file ./phone.png --dry-run --json
```

## 收款账单

使用 `d4u pay` 开具本人手工美元收款账单、查询状态与实付、获取付款长链/短链、重发邮件邀请或作废未付账单，详见 [d4u-pay 操作指南](skills/d4u-pay/SKILL.md)。权限为 CLI-only（`pay-cli-read`、`pay-cli-create`、`pay-cli-manage`，不开放运营台网页登录）。

```sh
d4u pay create --title "Custom Pendant Deposit" --amount 100.00 --email a@b.com --short --json
d4u pay create --file items.json --email a@b.com --dry-run
d4u pay list --status unpaid --limit 20
d4u pay get INV-123456
d4u pay link INV-123456 --short
d4u pay resend INV-123456
d4u pay void INV-123456 --yes
```

- 金额统一 USD 十进制文本（`100` 与 `100.00` 均为 `10000` 分）；总额严格超过 USD `2,000.00` 或作废需显式 `--yes`（或 `--confirm`），禁止自动补确认。
- `--title` / `--note` 客户可见，勿写入 `CO_`/`CC_`/`UUID` 等内部单号。邮件返回 `queued` 仅表示已入队，实际投递受 Comms Center `invoice` 模板开关约束。
- `--short` 默认关（可在 `~/.d4u/config.json` 配置 `{"pay":{"short":true}}`，`--no-short` 覆盖）。开单成功但短链降级返回 `SHORT_UNAVAILABLE` 时退出码为 `0`，补跑 `d4u pay link <bill_no> --short`，勿换键重开。`void` 绝不自动重试。

## 埋点规则

使用 `d4u tracking schema` 查询组件、触发器和安全占位符。先运行 `d4u tracking rules validate --file rules.json` 做本地校验，再按[埋点指南](skills/d4u-tracking/SKILL.md)模拟广告来源、保存草稿和检查渠道。仅允许公开页面，禁止在支付页和 `/sms-consent` 下发规则。发布和回滚需人工确认。

## 网站询盘点击

用 `npm run build` 构建本地 CLI，工作树内可用 `node dist/bin.js` 替代下列 `d4u`。线上版本号和发布清单保持原状。在线查询需要已有的 tracking 只读或管理权限和目标环境的 IAM 登录。AI 操作设置 `D4U_ACTOR_MODE=ai`。

```sh
export D4U_ACTOR_MODE=ai
d4u tracking summary --environment test \
  --from 2026-12-21T00:00:00+08:00 --until 2026-12-28T00:00:00+08:00 \
  --account 10001 --ads 20001,20002 --group-by ad --check --json
d4u tracking preview --file examples/inquiry-tracking-v2.json --offline --json
```

- `--environment test|production` 必须匹配 API 的业务环境。按到站时间取左闭右开区间，日期或未带偏移的时间默认北京时间，响应时间为 UTC ISO。广告编号以字符串传入，`--ads` 需配套 `--account`，最多 500 条。可加 `--landing-page /custom365d`。
- `--group-by` 可取 `ad`（默认）、`account`、`landing_page`、`channel`、`component`。`--channel sms`、`--component floating_contact_widget` 只筛点击。用 `total.click_visitors / total.visitors` 算点击转化率，分母为零或覆盖不完整时不计算。总计独立去重，禁止累加分组人数。
- `d4u-inquiry-summary/v1` 的 `total` 含到站人数、持续浏览人数、有效点击次数、点击人数。`paths` 和 `revisit_groups` 按人互斥，`other_actions` 和 `unidentified_actions` 按次。`--check` 增加来源、冲突、去向、缺键、重复、路径与覆盖诊断。仅 `coverage.status=complete` 使用主值，其他状态看 `known` 和 `coverage.gaps`。路径、复访和诊断始终显示已知部分。
- `preview` 要求 `--offline`，仅本地核验 `d4u-tracking-request/v1` 的 `review_only` 清单。无须登录，不更新、不发布、不投递。示例含三页十二项。实际采集、模块可见性和链接去向需要前端联调。
- 错误均非零退出。400 `UNSUPPORTED_FILTER` 表示筛选非法，`SUMMARY_LIMIT` 表示超过 1,000 组或 200,000 行，需缩小范围。401 `AUTH_REQUIRED` 需要登录，403 `FORBIDDEN` 要检查权限和环境。`INVALID_PREVIEW` 表示文件或预览参数无效，`SUMMARY_UNAVAILABLE` 表示读取失败，`CLI_UPGRADE_REQUIRED` 退出码为 42。

详见[采集契约和验收记录](../../docs/inquiry-tracking-v2.md)。原有 `tracking events list` 等命令不变。

## Pins

用 `d4u pins list` 查看高级定制各分类，按 [置顶指南](skills/d4u-pins/SKILL.md) 校验、预演、发布或恢复历史版本。仅精选排序展示置顶。每个分类最多 60 条，素材沿用官网已发布的每日出货或公开链接。

## Stories

使用 [Stories 操作指南](skills/d4u-stories/SKILL.md) 上传视频、准备清单、预演置顶和发布。放置位置仅支持 `high-custom` 与 `homepage`。
`stories-read` 查看和校验，`stories-edit` 上传及维护草稿，`stories-publish` 发布、直接置顶发布和回滚。编辑与发布都包含读取权限。

```sh
d4u stories list --json
d4u stories validate items.json --placement high-custom
d4u stories prepend items.json --placement high-custom --dry-run
```

## 分类页

先用 `d4u category schema --json` 获取当前契约。`category-edit` 负责上传和改稿，`category-preview` 可看预览与差异，`category-publish` 单独负责发布、回滚、重置与刷新。改名和 SEO 描述只写入草稿。具体送审步骤见 [分类页操作指南](skills/d4u-category/SKILL.md)。从源码构建 CLI 时，先运行 `npm ci --prefix ../contracts` 安装分类页校验依赖。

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

只需预压缩时可直接使用 [d4u-media](skills/d4u-media/SKILL.md)，无需登录。要操作店铺时用本人员工账号在浏览器完成 365D IAM 登录。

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

## 只读查阅（0.5.1）

登录 365D IAM 后使用以下 GET 命令。只查阅时，得到结果即停止。列表默认每页 20 条，`--limit` 为 1–100，`--offset` 从 0 开始。脚本使用 `--json`，按 `count` 判断是否继续，下一页 offset 加 limit。 商品、分类、每日出货、评价的列表数组依次为 `products`、`categories`、`items`、`reviews`，详情对象依次为 `product`、`category`、`item`、`review`。为避免暴露签名，输出移除媒体链接的查询参数。

### 商品与分类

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

### 每日出货实拍

用 `record_id` 或 `source_id` 查每日出货实拍。状态可选 all、draft（含 draft_changes）、published。详情按原顺序列出图片和视频，`completed_at` 表示完成时间。现有数据用产品编号 `product_code` 标识关联，标题沿用该编号，不推断商品 ID。

```sh
d4u daily list --q AB --status draft --limit 20 --offset 0 --json
d4u daily get cli:job-1 --json
```

### Customer Say

Customer Say 的 `review`、`customer-say`、`reviews` 共用 list 和 get。可按 1–5 星及 all、pending、approved、spam、trash 筛选。用 ID 或 source_id 查全文、评分、状态、图片和视频。缺少置顶信息时 `pinned` 为 null。审核操作仍只用原命令 `reviews`。

```sh
d4u review list --q ring --status approved --rating 5 --limit 20 --offset 0 --json
d4u review get customer-1 --json
d4u customer-say list --rating 4
d4u customer-say get customer-1 --json
d4u reviews list --status pending
d4u reviews get customer-1
```

商品列表和详情、Daily 和评价详情、星级过滤依赖本版后端的 GET 扩展。401 请重新运行 `d4u login`，403 请联系管理员确认权限（商品与 Daily 为 products，评价为 reviews，以上只读查询也可使用 content-read），404 请核对 ID、handle 和服务端版本。不要粘贴登录凭证。

## 升级与 Codex Skills

```sh
d4u upgrade --check
d4u upgrade
d4u skill sync
```

- `d4u --version`、`d4u -v` 和 `d4u version` 显示本地版本。`d4u upgrade --check --json` 查询并缓存升级策略，返回 `current_version`、`latest_version`、`min_version`、`update_available`、`force_upgrade` 和 `upgrade_message`。`d4u upgrade` 校验并安装新版本，随后同步技能。`--force` 按清单版本重新安装，包括清单版本较低的情况。
- 默认读取当前 API 地址下的 `/cli/manifest.json`。`D4U_CLI_DIST_URL` 可指定分发目录，`d4u upgrade --url <manifest_url>` 可为本次升级指定完整清单地址。只使用可信的 HTTPS 来源，本机测试可用 HTTP。下载不携带登录凭证，也不跟随重定向。
- **软提示**。已满足最低版本时可继续操作。交互命令每 12 小时最多在后台检查一次，发现新版会在标准错误流提示一行。检查结果保存在 `~/.d4u/update-check.json`。`--json`、版本查询、升级和离线校验不会触发后台检查。
- **强制升级**。代码默认最低版本为 `0.13.0`，线上最低版本以分发清单和服务端配置为准。本地已知版本过低时，业务命令（含离线校验）退出码为 42，`--json` 返回 `CLI_UPGRADE_REQUIRED`。服务端也会实时检查版本，缺失或过低时返回 HTTP 426，CLI 会清除更新缓存并停止。仍可用 `upgrade`、版本查询、`config`、`logout` 和 `skill sync`。先运行 `d4u upgrade`，核对 `d4u --version` 后重试。老版本若没有升级命令，请重跑上方安装脚本。
- `d4u skill sync` 将包内的 `d4u-*` 目录同步到 `~/.codex/skills/`，若 `~/.agents/skills/` 已存在也同步一份。只替换包内技能的同名目录，请将个人修改另存。`d4u skill sync --target <dir> --json` 只写入指定目录并列出技能路径。
- 已有安装包可运行 `npm install -g ./365d4u-cli-0.17.0.tgz`，再运行 `d4u skill sync`。npm 需能安装对应平台的 `sharp` 及其原生依赖。

同步 [d4u-catalog](skills/d4u-catalog/SKILL.md) 后，可直接对 Codex 说「用 $d4u-catalog 把这个文件夹整理成草稿，发我预览，等我确认上架」。

## 构建分发目录

在源码目录 `packages/cli` 运行 `npm ci`。本地开发可用 `npm run build && npm link`。用以下命令构建静态文件。软升级保留原最低版本，强制升级时同步提高清单与后端的最低版本。可用 `--upgrade-message` 说明升级原因。

```sh
npm run build:dist -- --min-version 0.17.0 --base-url https://madmin.365d4u.com/cli --out-dir ../../artifacts/cli-dist
```

默认输出位于仓库根目录下的 `artifacts/cli-dist/`。发布时先放置 `releases/365d4u-cli-<version>.tgz`、`install.sh`、`install.ps1`，最后更新 `manifest.json`。保留历史版本包，同版本内容变化时先提升版本号。

## 提前压缩，稍后上传

`d4u media compress` 完全离线，保留原件，不登录、不上传、不查询升级。已有清单时，生成一份可直接推送的新目录。

```sh
d4u media compress --manifest ./ring/product.json --out ./ready/ring --dry-run --json
d4u media compress --manifest ./ring/product.json --out ./ready/ring
d4u media compress --manifest ./record/review.json --out ./ready/review
d4u media compress --manifest ./job/daily.json --out ./ready/daily
```

按清单名推断业务和视频用途。只复制清单引用的本地素材，重写相对路径，保持顺序和远程 URL。清单可能含私有邮箱，请妥善保管。商品视频请随目录保留私有 `.d4u-media.json`，用于识别同一原片导出的不同规格。该文件不上传。不要把成品目录直接放在原批次可扫描的一级子目录内。

无清单时，指定 `--profile catalog|reviews|daily`。可输入多个文件或目录，加 `--recursive` 扫描子目录。商品视频还需明确 `--slot cover|detail`。同批不同用途请用清单或分别处理。

```sh
d4u media compress front.jpg side.png --profile catalog
d4u media compress intro.mov --profile catalog --slot cover --out ./ready
d4u media compress ./clips --recursive --profile reviews --out ./small
d4u media compress ./shipment --profile daily --out ./daily-ready
```

默认输出到 `./d4u-ready/<profile>/`。同名 foo.jpg 和 foo.png 会生成 foo.jpg.webp 和 foo.png.webp，仍有冲突会附加短哈希或停止。已存在的目标文件默认报错，核对后可用 `--force` 覆盖输出，禁止覆盖输入。拒绝符号链接、清单越界路径和动画 WebP。GIF 保留原字节，注意其中的注释和画面隐私。其他新制成品会写入固定 WebP XMP 或 MP4 comment，去掉原始 EXIF、定位标签、章节和轨道元数据。内容摘要用于发现意外修改，不能证明作者身份。只使用获准公开的素材。

**上传时指向成品目录或在原清单中明确引用成品文件**。复制到另一台电脑请按原文件发送，聊天软件转码可能导致标记失效。普通 push 自动识别，目标超限会按目标规格处理。使用较低档成品时会提示较低规格，想提高画质需从原片重新生成。

```sh
d4u catalog push ./ready/ring --require-prebuilt --dry-run --json
# 获得录入授权后再执行对应的推送
d4u catalog push ./ready/ring --require-prebuilt
d4u reviews push ./ready/review --require-prebuilt
d4u daily push ./ready/daily --require-prebuilt
```

- `--require-prebuilt` 预检整批，允许合法远程 URL、GIF 和通过标记、摘要、目标规格检查的本地成品。未标记、编辑、超限或缺少探测工具均会在首次 PUT 前停止。即使原件曾上传，严格模式仍会要求本地成品。
- `--force-compress` 跳过成品复用和 URL 缓存，强制对本地非 GIF 文件重新编码，禁用保留较小原件的回退。与 `--require-prebuilt` 互斥。两者都不改变远程链接。`push --dry-run` 只预演本地决策，不检查线上权限、分类或网络状态。
- 转码需要 `ffmpeg` 和 `ffprobe`。可设置 `D4U_FFMPEG_PATH`、`D4U_FFPROBE_PATH` 指定程序。未指定探测器时先找 ffmpeg 同目录，再查 PATH。已验证的视频仅需 ffprobe 即可上传。商品双视频还需比对视频流，保留随附记录或提供 ffmpeg 做流复制哈希。缺探测器时会提示安装，避免悄悄重压。
- `--json` 保留 `media[]`、`cached` 和体积，另给出 `decision`、`reason`、`verified`、`uploaded`。`summary` 按唯一资产统计成品复用 `prebuilt_reused`、命中网址 `url_cache_hit`、编码 `encoded`、GIF、兼容直通、远程和失败项。`image_encodes`、`video_encodes`、`encode_calls` 和 `put_count` 是实际调用次数，含重试。预演仅有计划，调用次数为 0。兼容直通的原件可能保留原始元数据，需标准化时应先用独立命令。

## 店铺评价和每日出货

`d4u whoami --json` 的 `cli_domains` 显示当前可用模块。超级管理员可使用所有模块。`reviews` 需要评价权限 `reviews`，`daily` 写入、上传及发布需要 `products`。商品上架或转为草稿还需 `products-publish`。安装、升级和 `d4u skill sync` 会同步 [d4u-catalog](skills/d4u-catalog/SKILL.md)、[d4u-reviews](skills/d4u-reviews/SKILL.md)、[d4u-daily](skills/d4u-daily/SKILL.md)、[d4u-category](skills/d4u-category/SKILL.md)、[d4u-landing](skills/d4u-landing/SKILL.md) 和 [d4u-media](skills/d4u-media/SKILL.md)。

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

在 `review.json` 里填写 `store_reply` 可编辑店铺回复，留空字符串可清除。用 `d4u reviews policy --json` 读取审核策略，保留 `revision` 并编辑 `require_approval` 与 `blocked_words` 后执行 `d4u reviews policy --from policy.json --yes` 保存。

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
- 评价视频需要转码时须安装 ffmpeg 与 ffprobe，短边 720p、CRF 26、AAC 96k，超 10 MiB 自动重试 540p、CRF 30，仍超限请剪短。每日出货短边 1080p、CRF 24、AAC 128k，上限 50 MiB。缺少 ffmpeg 时，未标记视频仅放行每日出货中不超过 20 MiB 的 MP4。转码使用 H.264、yuv420p、faststart。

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

从 0.9.0 起，上传时读取最终文件的显示宽高，包含 JPEG 方向和视频旋转修正。服务端校验后返回的尺寸优先，旧缓存会自动补齐。商品推送会填写 `cover_video_width/height`、`detail_video_width/height`、`image_width/height` 和按 URL 匹配的 `gallery_images[].width/height`。每对尺寸均为 1–8192 的整数，未知时省略或传 null。远程链接替换时请移除旧尺寸。用 `d4u catalog get <handle> --json` 核对已发布商品，草稿用 `d4u product get <handle> --json`。

使用相对路径，如 `"images":["front.jpg","side.webp"]`、`"catalog_cover_video":"cover.mov"`、`"video":"detail.mp4"`。已有 HTTPS 地址跳过上传，视频须来自当前店铺媒体库。封面与商详视频内容必须不同，改名或换容器不能代替不同的素材。

`catalog validate` 和 `push --dry-run` 会输出 `media_tools` 中的 `sharp`、`ffmpeg`、`ffprobe` 可用状态，检查文件与工具要求，不上传或修改商品。推送时复用已验证的成品，以下原件回退规则只适用于普通推送。

- JPEG、PNG、WebP 原图最大 50 MiB。必装的 `sharp` 会按方向旋转，等比缩小至最长边 2048 px 以内，不放大，编码为质量 82 的 WebP。仅当原图最长边已不超过 2048 px、体积不超过 10 MiB 且不大于 WebP 时保留原图。最终上传上限为 10 MiB。缺少 `sharp` 或处理失败会报错，请用 `d4u upgrade --force` 修复安装或检查源文件。
- GIF 最大 10 MiB，逐字节原样上传，保留动画。
- 本地 MP4、MOV 原片最大 300 MiB。CLI 使用本机 `ffmpeg` 等比转为偶数宽高的 H.264 MP4（`libx264`、`yuv420p`、`medium`、`+faststart`），无音轨也可用。上传产物最大 50 MiB。

| 清单字段 | 短边上限 | CRF | 音频 | MP4 直通上限 |
| --- | ---: | ---: | --- | ---: |
| `catalog_cover_video` 首页和目录封面 | 720 px | 26 | AAC 96k | 8 MiB |
| `video` 商详展示 | 1080 px | 24 | AAC 128k | 20 MiB |

未标记的本地原片有 `ffmpeg` 时会先转码，仅当原 MP4 在直通上限内且转码后变大才保留原片。转码失败会报错。缺少 `ffmpeg` 时，未标记原片仅允许表中上限内的 MP4，明细会标注未转码。其他情况请先安装（macOS 运行 `brew install ffmpeg`，Windows 运行 `winget install Gyan.FFmpeg`），或自行压到对应上限内的 MP4。可用 `D4U_FFMPEG_PATH` 指定可执行文件。

推送用 5 分钟签名直接 PUT 到 R2。商品目录内的 `.d4u-upload-cache.json` 按 API 地址、业务模块、压缩规格和文件 SHA-256 复用 URL，失败后可重跑。终端显示如 `cover.mov: 34.5 MiB -> 2.1 MiB (video/mp4, transcoded 720p)`。`push --json` 的 `media` 逐项列出 `handle`、`name`、`before_bytes`、`after_bytes`、`content_type`、`action` 和 `cached`。请在推送清单中向同事汇报前后体积，并在需要转码且缺少工具时提醒安装。

## 后端配置

`/admin/catalog-cli/*` 和 `/auth/staff/iam/cli/start`、`poll` 检查 `X-D4U-CLI-Version`。缺失、非法或低于最低版本时返回 426，请运行 `d4u upgrade`。登出和静态分发通道保持可用。业务请求通过 `X-D4U-CLI-Command` 发送命令名，不含参数。后端根据实际路由记录操作。

本次强制升级先发布 0.17.0 安装包、安装脚本及 `min_version=0.17.0` 的 manifest.json，验证下载和升级成功后，再将生产后端的 `D4U_CLI_MIN_VERSION` 和 `D4U_CLI_LATEST_VERSION` 均设为 `0.17.0`。代码默认最低版本仍为 `0.13.0`，环境配置只能提高最低版本。

复用运营台现有的 IAM、Redis、员工目录和会话。沿用原 `IAM_REDIRECT_URI`，无需新增环境变量、数据库迁移或 IAM 回调。生产环境通过 Redis 保存登录事务，浏览器回调完成后只有原终端可以在 2 分钟内领取一次。每次目录操作都读取本地会话与最新有效权限。上传仍使用现有 R2，商品使用默认仓位及唯一有效的 `365D4U Storefront` 销售渠道。

## Instagram 吊坠广告预览

[示例草稿](examples/landing-ig-pendants.json) 含三款 stories 与同分类去重的 waterfall。示例中的三个 handle 是结构演示占位符，分类也需核实。登录后按 [d4u-landing](skills/d4u-landing/SKILL.md) 查询公开目录，把示例另存为 landing.json，用实际分类与该分类下的真实商品替换示例值，并选用独立的活动 key。没有匹配时保留分类空状态，不补造商品。

```sh
d4u storefront config --json
d4u catalog list --category-handle pendants --json
d4u landing schema --json
d4u landing validate landing.json --json
d4u landing preview landing.json --watch --json
```

监听模式每行输出一个 JSON 事件。保存后记录 draft_id 和 revision，按 Ctrl+C 停止。冲突时先用 d4u landing get 核对远端版本，切勿自动覆盖。
