# 图片与视频存储

## Medusa 新上传接入 Cloudflare R2

商品后台的 `/admin/uploads`、首页和内容管理的媒体选择器，以及商品评论和全站评价的 `/api/review-media` 共用 Medusa File Module。新公开图片和视频使用 R2，同一文件的对象键和访问地址由 S3 provider 生成。

| 环境 | `BUSINESS_ENVIRONMENT` | R2 对象前缀 | 公开地址前缀 |
| --- | --- | --- | --- |
| 本地和测试 | `test` | `test_c365/medusa/` | `https://img.3654u.top/test_c365/medusa/` |
| 正式 | `production` | `c365/medusa/` | `https://img.3654u.top/c365/medusa/` |

后端环境配置使用 `MEDUSA_MEDIA_PROVIDER=r2`、`R2_ENDPOINT`、`R2_BUCKET`、`R2_ACCESS_KEY_ID` 和 `R2_SECRET_ACCESS_KEY`。`R2_PUBLIC_URL` 默认为 `https://img.3654u.top`。账号 S3 API endpoint 必须为 HTTPS，使用 `auto` region 和 path-style 请求。应用按业务环境指定固定前缀，若设置 `R2_PREFIX` 则必须与其一致。部署分别配置测试和正式的后端服务环境变量。内容记录保存公开 URL。 [R2 JavaScript SDK](https://developers.cloudflare.com/r2/examples/aws/aws-sdk-js-v3/)

评价保持 JPG、PNG、WebP、GIF、MP4 和单个文件 10 MB 上限。评价提交检查当前环境的上传地址和媒体类型。后台商品媒体走 Medusa 原生上传校验。保存到既有评价或商品记录的旧绝对地址继续由浏览器直接读取。

旧 `/review-media/<文件名>` 通过 `LEGACY_REVIEW_MEDIA_BASE_URL` 单独指定历史位置。切往 R2 前需逐件核对字节和迁移表，将核验通过的文件名填入 `LEGACY_REVIEW_MEDIA_FILES`，逗号分隔。已有 `COS_MEDIA_BASE_URL` 可继续提供旧前缀。COS 未配置文件名单时，短链接只有在对应 COS 对象可公开读取且返回媒体类型时才跳转。

原生商品导入和商品/订单 CSV 导出可沿用当前 Medusa 默认本地 File provider，配置 `MEDUSA_NONMEDIA_PROVIDER=medusa-local`。公开图片和视频使用 R2，已有本地文件键和非媒体流程继续使用原来的路径及 URL。默认本地 provider 的 `/static` 可公开访问，请沿用现有部署范围处理旧文件。需要把这些业务文件改用私有 R2 的环境，配置另一个 **未绑定公开域名且关闭公共访问** 的桶，以及 `R2_PRIVATE_BUCKET`、`R2_PRIVATE_ACCESS_KEY_ID`、`R2_PRIVATE_SECRET_ACCESS_KEY`。启用后台浏览器直传导入时，在私有桶 CORS 中允许对应后台来源发起 `PUT`。公开媒体模式可以独立运行，未配置非媒体后端的环境会拒绝私有操作。

正式机的 `/var/www/d4u_medusa` 指向 `/data/d4u_medusal/releases/` 下的活动版本。增量发布在服务器内沿用各服务的私有配置，不上传本地环境文件。

`scripts/deploy-test.py` 保留测试服务器当前使用的媒体配置组合。正式站用 `python scripts/deploy-production.py` 预检，再按[增量发布流程](production-deployment.md)更新对应服务。日常更新不执行历史导入。

### 浏览器视频直传

后台媒体选择器、商品评价和全站评价支持 MP4 和 MOV。浏览器先将 H.265 转成 H.264/AAC 并压缩，再用 15 分钟有效的签名地址把成品 PUT 到 R2。评价视频成品上限为 10 MiB，后台为 50 MiB。应用从 R2 核验文件大小和 MP4 文件头，在桶内发布后返回 `img.3654u.top` 地址。

公开媒体桶的 CORS 需允许前台和后台来源发送带 `Content-Type` 的 `PUT`。按环境使用 `pending-video/` 暂存路径，发布成功后清理对应暂存对象。 [R2 CORS 配置](https://developers.cloudflare.com/r2/buckets/cors/)

### 2026-11-18 发布验证

- 测试使用 `test_c365/medusa/`。实际前台评价 PNG 和 MP4 上传通过，后台原生上传工作流在测试服务器验证通过。普通测试后台账号无上传权限，验证保留该权限设置。视频 HTTPS 分段请求返回 206。两个旧短链接已迁到测试 R2，COS 原件保留。
- 正式使用 `c365/medusa/`，通过 `MEDUSA_NONMEDIA_PROVIDER=medusa-local` 沿用原生非媒体流程。实际后台上传 PNG、前台评价 PNG 和 MP4 的签名读取及 HTTPS 读回 SHA-256 全部一致，视频分段请求返回 206，正式评价校验拒绝测试前缀。验证只使用合成文件，已清理验证对象。
- 回滚正式发布时，使用 `/data/d4u_medusal/shared/backups/r2-media-production-_z6vq88t` 中的现场备份恢复源码、编译产物和原私有环境，再验证后台和前台健康。测试前一版本备份为 `/var/www/d4u_medusa/shared/backups/r2-media-test-zj8fl05s`。测试恢复旧 COS 上传使用原有 `COS_*` 配置。已写入 R2 的正式媒体仍由原公开地址读取。

### 复用 WordPress 历史媒体

2026-12-20 清理了旧站 `wp-content/uploads/2026/` 下 5,532 个本地副本。每个文件都从 R2 读回并核对 SHA-256，删除前再次检查本地内容。另有 67 个文件未匹配，保留原件。线上受限目录 `/var/backups/d365-media-retire-20261220-0612/` 中的 `removed.jsonl` 记录了相对路径、R2 键、大小、摘要及原权限。恢复单个文件时先核对 `audit.sha256`，按对应键读回并比对大小和摘要，仅当原路径仍为空时恢复。旧路径不会自动重定向到 R2。

WordPress 历史图片、商品相册、评论附件及视频复用原路径下已通过迁移表和 SHA-256 核验的 R2 对象。既有 Medusa 数据用 `scripts/migrate-existing-media.cjs` 生成只读计划，按环境校验数据库身份，并按同一计划和字段摘要应用或回滚。命中验证表的旧 URL 改用 R2 地址，其余引用继续用旧地址。具体参数见 `node scripts/migrate-existing-media.cjs --help`。

新一轮 WordPress 数据导入可在执行 `scripts/normalize-catalog.py` 时通过 `WORDPRESS_MEDIA_MAP` 读取同一份核验映射。商品原始视频、播放版和预览版分别按已有对象核验，再更新对应引用。映射、计划和回执放在私有目录。

## 腾讯云历史部署记录

2026-09-24 测试站已切换为腾讯云 COS。原站桶及访问域名从 WordPress 的 `tencent-cloud-cos` 实际配置只读取得；没有修改 WordPress。

- 存储桶：`c365d4ut-1325693478`，地域：`na-siliconvalley`。
- 访问域名：`https://img.365d4u.com`。
- 测试目录：`c365/medusa/test/`，与原站已有资源隔离。
- Medusa File Module 仅配置 COS 的 S3 兼容 provider，原生后台商品媒体上传也使用此 provider。必需配置缺失会拒绝启动，不回退本地文件 provider。
- 评价图片/视频由浏览器提交到同域 `/api/review-media`，应用在内存中转发给后端 `/store/review-media`，由 File Module 上传 COS；应用不写本地媒体文件。COS 不可用返回失败，不产生本地备用地址。
- 评价仍支持 JPG、PNG、WebP、GIF、MP4，保持原有每文件 10 MB 限制。服务端检查文件头和大小；评价保存仅接受当前环境 COS 目录下的上传地址，拒绝外部域名、其他环境目录和类型不符的资源。
- COS SecretId/SecretKey 仅在后端私有环境配置中。前端仅获得媒体 URL，未提供长期密钥。现有桶及 CDN 权限保持原配置。

配置项：后端 `COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_BUCKET`、`COS_REGION`、`COS_PUBLIC_URL`（HTTPS 根域名）、`COS_PREFIX`（以 `/` 结尾的对象目录）。前端 `COS_MEDIA_BASE_URL` 为公开根域名加目录，用于旧评价图片重定向。S3 SDK 使用 virtual-hosted-style 端点，参见[腾讯云域名说明](https://cloud.tencent.com/document/product/436/102489)。

`scripts/migrate-review-media-cos.cjs` 已将测试站原有两张本地测试图片上传 COS，逐个核对 SHA-256，再更新评价引用。旧 `/review-media/<文件名>` 跳转到 COS 的 `legacy-reviews/` 对象。原本地文件保留为回滚备份，不再用于正常媒体访问；验证新上传前后，本地仍仅这两张旧文件，后台 static 无新增文件。

部署脚本：`scripts/deploy-cos-media.py`。备份：`/var/www/d4u_medusa/shared/backups/cos-media-20260924-160822`（配置、代码、旧本地图片及数据库）。本次仅部署测试站；正式站发布此代码前必须配置正式 COS 目录（建议 `c365/medusa/production/`），不能复用测试目录。

验证：46 项后端测试、完整构建通过。真实 PNG 和生成的 MP4 上传成功，公开 HTTPS 地址内容校验一致，视频 Range 请求返回 206；携带 COS 图片/视频的评价可保存，无效文件拒绝。验证文件及临时评价验证后清理，不发送客户邮件。

COS 删除兼容修复：使用单对象 DeleteObject，避免默认 S3 批量删除的 Content-MD5 兼容问题；仅允许删除当前部署前缀内对象，失败向调用方返回错误。原生 Medusa uploadFilesWorkflow 上传、公开读取及 File Module 删除后 HEAD 404 均已实测。最终备份 `cos-media-20260924-161720`。
