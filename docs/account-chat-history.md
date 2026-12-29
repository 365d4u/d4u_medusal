# 个人中心聊天记录

## 运营台前台客户视角

员工在 Chat History 中按时间查看 Live Chat、WhatsApp、Instagram、iMessage、Facebook、Email 和 Apple Messages。默认显示全部渠道。读取记录和预览图片、视频仅使用当前视图的 GET 路由，保留 Redis 会话、员工权限、目标客户和邮箱唯一性复核。兑换预览会话时仍记录访问审计。查询消息和媒体时不向数据库审计队列追加记录。

Medusa 使用 `resolveLocalChatOwner` 的本地身份判定，向 Chat Service 发送有效期 30 秒的 `X-Chat-Preview` 签名请求。签名覆盖客户、视图、用途、操作和参数。没有 CRM 授权时只能查看该账户的直接 Live Chat 消息。未完成对应 CRM ID 回填时，服务按需调用 CRM Open API 的 `visible-messages`，与本地可见消息在内存中去重。预览不创建绑定、不执行回填、不发送已读回执。媒体票据和翻页游标仅限当前视图和身份，有效期 300 秒。

每次最多读取 4 页 CRM 消息，每页 50 条，请求共用 6.5 秒超时。按最新到最早的 CRM 分页顺序续读，浏览器每次接收最多 30 条，按时间正序显示。渠道稀疏时，即使本页没有匹配项，仍可点击 Earlier messages 继续。CRM 暂时不可用时页面提示记录不完整，可刷新重试。

发布时先更新 Chat Service 和 [www Nginx 片段](../deploy/domains/www-chat-api.inc)，确保已有 `LIVE_CHAT_API_BASE_URL` 可转发 `/internal/preview/messages` 和 `/internal/preview/media`，保留签名头并绕过缓存。随后更新 Web 和 Medusa backend。复用已有 `LIVE_CHAT_JWT_SECRET`、CRM Open API 和私有媒体配置，无新增环境变量或数据库迁移。未配置服务地址时展示不可用提示。

## 旧版客户历史页

以下会话、直接读库和归档规则仅适用于旧版客户历史页。员工预览不读取 `ACCOUNT_CHAT_CRM_READ_URL`。


登录后进入 /account/chat-history。页面只在打开、刷新、切换会话或读取更早记录时访问历史消息。切换渠道时可以选择该渠道下的不同对话。没有发送、修改、删除和已读回执操作。个人中心概览不会预取聊天。

## 历史会话的我方账号

会话标题和每条我方回复按原工作区、渠道和渠道账号显示，切换会话或翻页不按当前客服、站点品牌或联系菜单重新推断。客户一侧仍显示 You 或 Customer。消息读取、附件鉴权和分页范围不变。

- Instagram 使用 `instagram_handle`。工作区 1 账号 5 显示 `@custom365d`，沿用旧 Chatwoot 的 `templates/_customer_message_items.html` 为该收件箱选择的 `static/custom365d.jpg`，同一文件随官网放在 `/images/chat-custom365d.jpg`。头像缺失或加载失败时用渠道图标。
- 其他可核实的经营账号通过可选的 `account_label` 返回 WhatsApp 业务号码、iMessage 尾号、Facebook 主页名或客服邮箱。尚未核实账号时只显示渠道，其他账号不复用 Custom365d 头像。后端和两种网页入口不接受浏览器传入的身份，不下发 CRM 账号 ID、第三方头像地址或员工信息。
- 增加映射先核对 CRM 的工作区、原渠道账号及接入记录，维护 `apps/backend/src/adapters/chat-history.ts` 中的映射和 `packages/contracts/src/customer-tools.ts` 中允许展示的名称，并在后端执行 `npm run sync:shared`。当前映射以账号为单位，没有逐个日期的头像快照。

## 重试和排查

首次打开、刷新、切换会话和翻阅更早消息共用一套只读重试逻辑。网络中断、超时和临时服务错误最多自动重试两次。两次等待分别从 400 毫秒、1.2 秒开始，并加入最多 200 毫秒随机延迟。限流时有明确等待时间才会重试，遵守服务端的 `Retry-After`。浏览器单次上限 14 秒，整轮预算 26 秒。网站转发层单次聊天查询超时为 12 秒。离开页面会取消请求和等待。不会对登录失败、归属冲突、无效参数或已识别的配置问题重复发起聊天读取。

临时失败时保留当前页面已加载的记录，重试耗尽后可手动刷新。账号校验失败或归属变更时清空已显示记录。页面提示中的 `Reference` 是本轮请求的随机编号，可按以下步骤查找对应服务日志。

1. 在网站服务的 `chat_proxy` 中按 `request_id` 查找同一轮尝试。按 `attempt` 查看鉴权、连接、超时、响应异常和重试恢复情况。浏览器的 `chat_read` 还可区分本地网络错误和浏览器超时。未到达网站的请求只能在浏览器中看到。
2. 在后端服务的 `chat_read_failed` 和 `chat_read_slow` 中查找同一编号。查看 `step` 区分账号校验、客户匹配、会话列表、分页、消息查询、附件读取和返回前复核。数据库操作还记录连接、事务或查询所处的 `phase`。日志中的 `cause`、`upstream_status`、`step_ms` 和 `elapsed_ms` 可帮助判断失败原因及耗时。连接池异常另记为 `chat_pool_error`。
3. 诊断日志不包含邮箱、消息、完整网址、SQL、凭据、附件标识或原始异常文本。每次手动操作生成新编号。附件单独请求，使用各自的编号。

## 归属和数据范围

- 后端从有效的官网账号会话获取已验证邮箱。首次查看不要求客户再验证 Instagram 或 WhatsApp。前端无法指定邮箱、CRM 编号、客户编号和会话原始编号。
- 官网后端以专用凭据调用 Flow 的 POST /api/integrations/storefront/crm-id，仅提交已验证邮箱。Flow 通过 public.active_customers 按完整邮箱匹配，兼容多个分隔符，忽略大小写。未匹配或缺少有效 crm_id 时返回空列表。匹配多个客户时返回 409，页面隐藏聊天并提示联系客服。
- 一个 Flow 客户名下的多个邮箱都可访问该客户在网站指定工作区的所有支持渠道。因此邮箱录入错误或共用邮箱可能造成误展示。上线前应核实客户资料并处理错误关联。变更后刷新、切换或翻页会重新检查归属。已在浏览器中看到的内容无法撤回。
- 只读访问 crm_db 的 public.customers、public.channel_accounts、public.channel_conversations 和 public.messages。排除已合并、已删除、测试、内部事件、客户不可见记录以及未确认发送的客服消息。页面展示对客消息正文。带可用原件的图片支持放大，视频支持播放和拖动进度。缺少原件的附件保留类型提示。语音暂无播放器。备份库存在同步延迟。
- 接口路径为 GET /account/api/chat-history 和 GET /store/account/chat-history。可选参数 thread 和 earlier 绑定当前登录会话。每页按 timeline_at、id 倒序定位 31 行，展示 30 条，第 31 行用于判断是否还有上一页。响应禁止缓存，浏览器不保存历史副本到本地存储。

## 首屏和翻页

- 初次进入和通过新版游标向前翻页时，用一条只读 SQL 同时返回会话目录和目标会话的一页消息。只有选中的会话会取正文。首次核对历史清单另需一次查询。明确切换会话、刷新指定会话或使用旧版游标时先查询目录，再按最新归属查消息。每次请求仍检查会话权限和客户归属。
- 加密游标保留原始微秒时间、消息 ID 和会话定位信息。服务端始终重新计算绑定当前身份的会话标识。会话转移或登录身份变化后不能凭旧游标读取。冷连接只提前握手，归属确定前不会发送消息查询。
- 初次进入定位到最新消息。向上接近顶部会请求上一页，保留手动按钮。浏览器只渲染相邻的最多 90 条，前后移动时按可见气泡保持位置。返回已加载内容使用本次页面内存，切换会话、刷新成功、退出和权限失效时清空旧列表。图片接近可视区时加载，视频点击后加载。
- 客户历史消息页超过 1 秒时记录 `chat_page_timing`。按请求编号核对 `steps_ms` 中的账号检查、归属查询、归档核对、数据库查询和返回前复核耗时。日志不含消息、邮箱、地址、账号 ID、游标和媒体票据。

## 单客户历史回复试点

默认规则保持不变。为一批已导入但没有原始发送回执的客服回复，后端支持独立的展示授权。客户本人完成登录验证后可以查看。其他客户、其他渠道账号和新消息不继承权限。浏览器不能传入授权、客户编号或文件路径。无需修改 CRM 消息、伪造回执、重复同步或增加数据库写权限。

本批 911 条客服回复已获得对客展示许可。官网只对已核实的唯一 Medusa 账号和规范化邮箱组合启用试点。后端以账号和邮箱的联合摘要检查登录身份，同时要求现有 Flow 查询唯一匹配指定的 CRM 客户，再重新核对工作区、渠道和会话。更换邮箱、更换账号、映射冲突及客户合并不能沿用旧授权。无需把账号或邮箱发给浏览器作为查询参数。

后端首次读取这批消息时，通过现有只读连接从 crm_db 计算按消息 ID 排序的摘要清单。每条摘要包含客户、渠道、会话、消息 ID、发送方向、时间、类型、正文和附件。只有数量和整份清单的 SHA-256 都与已核实的导入快照一致，才在进程内保存 ID 和逐条摘要。Git 和运行配置不保存消息清单、原始客户邮箱或附件地址。重建失败时不启用额外授权，保留常规查询并允许下次重试。日志中的 `archive_check` 和 `archive_mismatch` 用于排查快照变化。

列表、分页与附件票据都在实时查询中核验归属和逐条摘要。隐藏、删除、测试、失败和系统消息仍被过滤。唯一包含 30 个附件的已批准消息可读取全部 30 个，其他消息仍限 20 个。试点期间发生改动时，该条失去额外授权。进程重启后若快照无法重建，整批额外权限会暂停，需复核变化。关闭试点可移除生产数据源的 `loadArchive` 配置，经主分支与 Actions 发布后端。已查看或下载的内容无法收回。增加客户前，应建立可独立审批和撤销的批次管理流程。

## 图片和视频

- 只识别备份库 attachments 内由同步程序给出的 originalUrl，校验站点、路径、扩展名与响应媒体类型。不会请求客户输入的任意地址，也不跟随重定向。
- 浏览器仅拿到与当前登录会话绑定的短时附件标识。GET /account/api/chat-history/media 经 /store/account/chat-history/media 校验当前登录、Flow 归属、会话、消息可见性和具体附件。退出登录、切换账号或更改客户归属后旧标识失效。页面长时间停留后可刷新以获取新标识。
- 图片懒加载。视频点击后再加载，支持单段 Range。上游连接错误和临时网关故障最多尝试三次，共用 15 秒的响应头期限。无公开缓存，浏览器和转发层不记录原件地址。支持的格式以浏览器解码能力为准。

## 服务配置

仅在后端配置以下变量，不写入网站包、前端环境、请求日志或仓库。未配置时聊天接口返回 503。Flow 通过固定 HTTPS 地址访问，不需要向官网提供 Flow 数据库账号。CRM 连接启用 TLS，强制设置会话默认只读，每次查询显式开启只读事务并回滚。事务限制不能替代数据库权限隔离，建议使用专用只读身份。

| 变量 | 用途 |
| --- | --- |
| FLOW_STUDIO_ORDERS_TOKEN | 仅用于官网后端与 Flow 服务之间的认证 |
| ACCOUNT_CHAT_CRM_CA_BASE64 | 备份库可信证书的 PEM 文件内容经 base64 编码，换证时同步更新 |
| ACCOUNT_CHAT_CRM_TLS_NAME | 备份库证书上的服务名称 |
| ACCOUNT_CHAT_CRM_READ_URL | crm_db 连接（postgresql URL，不带额外查询参数），读取客户与会话的关联和可见消息 |
| ACCOUNT_CHAT_WORKSPACE_ID | 官网对应的 CRM 工作区数字编号（本次核对为 1） |

### 正式站只读范围

建议为官网服务配置仅能访问下列字段的只读身份。连接由服务器的受管配置加载。CRM 工作区以官网服务归属为准。请用以下字段清单核对授权，避免使用 Flow 业务写入账号或员工的本地查询会话。

| 数据库 | public 下的视图或表 | 需要 SELECT 的字段 |
| --- | --- | --- |
| feishuorders | active_customers | customer_no, email, crm_id |
| crm_db | customers | id, status, merged_into_customer_id |
| crm_db | channel_accounts | id, workspace_id, channel |
| crm_db | channel_conversations | id, workspace_id, customer_id, channel_account_id, channel, merged_into_customer_id |
| crm_db | messages | id, channel_conversation_id, direction, sender_type, status, kind, timeline_at, text_body, attachment_count, attachments, system_event, is_test, is_deleted, deleted_at, customer_suppressed, sent_at_verified, delivered_at, read_at |

接入前使用官网服务身份检查 CRM 的 current_database()、transaction_read_only 和所需列的 SELECT 权限，确认无业务写权限。后端只需访问可信媒体域名 img.3654u.top，不需要存储桶管理权限。

上线前用已知的测试账号核对同一邮箱、多个渠道、无匹配、冲突、分页和退出登录。记录数据库和页面各自耗时，不记录邮箱、正文和媒体地址。若备份同步异常，应暂停聊天读取并检查同步状态。

## 本地检查

在 apps/backend 下运行 `node --require ts-node/register --test tests/account-chat-history.test.ts tests/chat-archive.test.ts tests/storefront-preview.test.ts tests/studio-orders.test.ts`。测试使用本地模拟数据，无需连接真实客户库。

在 apps/web 下运行 `node --import ./tests/ts-resolve-hook.mjs --experimental-strip-types --test tests/chat-retry.test.ts tests/item181-stage04a-web.test.ts`。浏览器测试会在隔离目录构建，模拟临时失败、断线恢复、翻页、鉴权失败和移动端导航。
