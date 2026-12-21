# 个人中心聊天记录

## 查看方式

登录后进入 /account/chat-history。页面只在打开、刷新、切换会话或读取更早记录时访问历史消息。切换渠道时可以选择该渠道下的不同对话。没有发送、修改、删除和已读回执操作。个人中心概览不会预取聊天。

Instagram 会话显示我方 `@用户名 · 最后一条可见消息的日期`。后端按工作区 1 的渠道账号 ID 匹配公开用户名，只向页面返回 `instagram_handle`，不返回账号 ID。新增或更名时需同步更新 `apps/backend/src/adapters/chat-history.ts` 中的 `instagramHandles`。未匹配时显示 `Instagram · 日期`。

## 归属和数据范围

- 后端从有效的官网账号会话获取已验证邮箱。首次查看不要求客户再验证 Instagram 或 WhatsApp。前端无法指定邮箱、CRM 编号、客户编号和会话原始编号。
- 官网后端以专用凭据调用 Flow 的 POST /api/integrations/storefront/crm-id，仅提交已验证邮箱。Flow 通过 public.active_customers 按完整邮箱匹配，兼容多个分隔符，忽略大小写。未匹配或缺少有效 crm_id 时返回空列表。匹配多个客户时返回 409，页面隐藏聊天并提示联系客服。
- 一个 Flow 客户名下的多个邮箱都可访问该客户在网站指定工作区的所有支持渠道。因此邮箱录入错误或共用邮箱可能造成误展示。上线前应核实客户资料并处理错误关联。变更后刷新、切换或翻页会重新检查归属。已在浏览器中看到的内容无法撤回。
- 只读访问 crm_db 的 public.customers、public.channel_accounts、public.channel_conversations 和 public.messages。排除已合并、已删除、测试、内部事件、客户不可见记录以及未确认发送的客服消息。页面展示对客消息正文。带可用原件的图片支持放大，视频支持播放和拖动进度。缺少原件的附件保留类型提示。语音暂无播放器。备份库存在同步延迟。
- 接口路径为 GET /account/api/chat-history 和 GET /store/account/chat-history。可选参数 thread 和 earlier 绑定当前登录会话。每页按 timeline_at、id 倒序定位 31 行，展示 30 条，第 31 行用于判断是否还有上一页。响应禁止缓存，浏览器不保存历史副本到本地存储。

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

在 apps/backend 下运行 `node --require ts-node/register --test tests/account-chat-history.test.ts tests/studio-orders.test.ts`。测试使用本地模拟数据，无需连接真实客户库。
