# 账单与付款页面

测试站：https://testmedusa.365d4u.com

## 使用入口

- 管理后台账单：https://testmedusa.365d4u.com/app/invoices
- 独立创建页面：https://testmedusa.365d4u.com/invoices/new/
- 管理员登录资料保存在本机忽略目录 `.private/admin-access.json`。

后台侧栏“账单 / Invoices”可创建和查询账单。创建页为英文界面，只需填写名称和金额，名称默认 Custom Piece，默认一条明细、数量为 1；金额为 USD 最终应收金额，包含需要收取的税费和运费。客户在付款页填写邮箱、收货和账单地址。既有多明细账单仍可正常查看和支付。

创建后会立即生成原生 Medusa 待付款订单。账单列表、原生 Orders 详情、邮件和支付渠道回跳统一使用 `/pay/inv_<base36(display_id)>.<24 字符 base64url 摘要>`。新旧账单均从原有随机密钥派生链接，无需重建订单或迁移数据。付款确认后，同一订单更新为已收款，禁止重复支付。

### 统一收款入口（Item 186）

使用共享契约 `isUnifiedInvoiceToken` 区分人工账单和支付卡片。句点只出现在账单令牌中。编号部分是可逆的路由提示，后端按 `invoice:<十进制编号>` 查询后还会校验完整令牌。令牌持有人可查看并支付账单，请按私密链接处理。

前端请求均带 `x-publishable-api-key`，无需客户身份。下表路径相对于 `/store/invoices/by-token/:token`，响应禁止缓存和传出来源页。

| 方法与后缀 | 请求 | HTTP 200 响应 |
| --- | --- | --- |
| `GET` | 无 | `{ invoice }`，含 `payment_path`、`payment_choice` 和可用支付方式 |
| `POST /method` | `provider_id` 和当前 `payment_version` | `{ invoice }`，下次请求使用返回的 `payment_choice.version` |
| `POST /payment` | 同上，另传 `email`、`shipping_address`、`ip_address`，若 `same_address=false` 还需 `billing_address` | `{ session: { id, provider_id, data } }` |
| `POST /complete` | `{}` | `{ invoice }`，仅 `status=paid` 表示收款已确认 |

对于 `/payit/:number/:key` 和 `/checkout/order-pay/:number/?key=...`，用 `x-invoice-key` 携带原密钥请求 `GET /store/invoices/:number`。成功后向返回的同站 `invoice.payment_path` 发送 302，保留 `payment_return=1`，清除旧密钥。响应设置 `Cache-Control: private, no-store` 与 `Referrer-Policy: no-referrer`。旧编号接口继续接受 `mo_`、`wc_order_`、64 位 hex 和统一令牌。无效链接返回 404。

### 支付状态和实时更新

- `unpaid`（待支付）和 `failed`（支付失败）允许付款、切换支付方式。员工可修改联系方式、重发邮件或作废账单，作废前仍须确认没有未处理的支付尝试。
- `on_hold`（付款审核中）表示渠道尚在确认，或已确认但尚未入账。仅在 `payment_reason=echeck` 时提示 PayPal 电子支票待清算。请勿重复付款。渠道明确拒付后可重试。
- `paid`（已支付）包含部分退款的已付账单。全额退款显示 `refunded`（已退款），作废显示 `canceled`（已作废）。这三种状态和审核中的账单均禁止再次付款、编辑、重发和作废。
- 支付渠道的 `return_path` 和 `back_path` 均为统一链接加 `?payment_return=1`，`cancel_path` 为原链接。回跳参数不代表收款成功，应以服务端状态为准。
- 使用 SSE 的付款页通过 `GET /store/invoices/:number/events` 订阅状态，请求携带 `x-publishable-api-key` 和 `x-invoice-key`（可用统一令牌）。首次连接及重连均读取当前状态。事件名为 `payment-status`，数据包含 `status` 和可选的 `payment_reason`。仅 `unpaid` 和 `on_hold` 保持连接。代理需支持流式响应，服务端设置 `X-Accel-Buffering: no`，每 15 秒发送心跳并复查状态。收到数据库通知时也会立即复查，无需在 Medusa 原生表上安装触发器。

新建原生订单与账单共用递增序列，起点为 **200000**。旧原生订单和导入的 WordPress 历史订单号保持不变；数据库事务失败等情况可能导致正常的序列空号。`apps/backend/src/scripts/set-order-number-start.ts` 只提高序列、不回退现有号码。

## 页面与飞书嵌入

客户付款页复用用户提供的 WordPress order-pay 页结构、样式、页头、保障图片、商品表格和地址区域。旧 WordPress nonce、订单密钥、支付脚本及 iframe 已清除，收款由本项目 Medusa 支付会话接管。信用卡数据进入 Oceanpayment 托管 iframe，不进入本项目后端。

独立创建页面支持移动端，可在浏览器或飞书网页容器打开；允许飞书/Lark 域内的 iframe 嵌入。飞书应用主页 `/app/invoices` 跳转到独立账单页面并启动飞书登录；开启 `FEISHU_ADMIN_ONLY=true` 后仅允许已配置的管理员通过飞书登录，其他情况下按员工授权控制账单访问。前台顾客登录与员工登录隔离。原生后台内打开账单则复用后台登录状态。详见 `feishu-sso.md`。Apple Pay 测试域名白名单由用户于 2026-09-23 确认已完成，随后启用入口。

## 账单统计、详情与 Email / Note（2026-09-24）

以下改动已部署测试站，未发布至正式站：

- 飞书初始化仅显示 `Loginning Feishu Account...` 加载卡片；完成会话检查前不闪现登录表单。
- 列表默认显示账单号、名称、支付时间、金额和状态；可按日期查看成功支付总额、笔数和当日已付账单。日期使用 Asia/Shanghai，金额为足额支付账单的应收总额（退款前），不因分次 capture 或额外重复 capture 重复计数。
- 点击账单可查看付款链接、订单和支付尝试、渠道交易号、收款与退款、收货/账单地址、通知状态以及修改历史；返回列表保留筛选状态。敏感通道密钥、完整卡号和原始支付令牌不对员工页面输出。
- 创建表单新增可选 Email 和 Note。未付款账单详情也可修改这两项；保存使用版本校验，避免覆盖他人的更新。付款成功后不允许修改。
- **仅独立 Email 字段控制账单邮件收件人，Note 中的邮箱文本没有发送功能。** 留空 Email 仅生成付款链接；设置新邮箱后进入发送队列，每分钟处理。相同账单已成功投递过的邮箱不因再次保存而重发，修改 Note 本身不会重发。历史账单不会自动补发邮件。
- Note 是客户可见的普通文本，保留多行，显示在付款页明细下方；有 Note 时保留旧站的名称强调样式。HTML 转义后显示，整段保留，不再删除首行邮箱。旧数据中未标为客户可见的内部备注不会自动公开。
- 邮件沿用旧站 Invoice 模板，包含账单明细、金额、Note 和付款按钮。客户邮件被 SMTP 接受后才发送内部副本；失败独立重试。投递细节见 `payment-business-rules.md`。
- `scripts/sql/invoice-audit.sql` 为账单、订单、地址、支付、退款及通知增加数据库审计。保存每次受监控字段的前后值；旧账单只有启用时的基线，无法恢复过去未保存的修改记录。

验证：375px / 1280px 页面布局和创建字段、真实员工会话下的列表/详情/权限隔离、统计跨日和部分收款逻辑均通过检查。邮件队列使用真实 PostgreSQL 回滚事务及模拟投递验证去重、失败重试、内部副本顺序、更换邮箱、已付款抑制与审计；真实 SMTP 连接及认证通过，未向客户发送验证邮件。

部署备份：`/var/www/d4u_medusa/shared/backups/invoice-reporting-20260924-143553`，包括代码、数据库及后端环境配置。部署脚本：`scripts/deploy-invoice-reporting.py`；复核脚本：`scripts/check-invoice-reporting-ui.cjs`、`scripts/verify-invoice-reporting-live.py`、`scripts/verify-invoice-reporting-db.cjs`、`scripts/verify-invoice-email-db.cjs`。数据库审计是增量迁移；只回退应用代码不会自动删除审计表或触发器。

### 订单时间线补全（2026-09-24）

用户指出原先只显示“Change history started”没有业务意义，因此基线记录仅保留在数据库中，API 与界面不再显示。订单详情改为实际事件时间线：已知操作人、支付方式、金额、结果、渠道交易号，以及资料和状态的前后变化；变更明细默认展开，支持全部展开/收起与刷新，手机端不横向溢出。

`invoice-history-recovery.sql` 从旧订单仍存在的创建、支付会话、授权/关闭时间、capture、refund、地址快照、Ocean 回执和通知记录恢复事件，使用原记录时间，标注 `Recovered record`。恢复项有唯一键，重复部署不会重复插入，不发送邮件、不触发收款。只恢复详细审计启用之前的记录；快照明确标记为最后保存的值，不伪造前值或无法查证的历史操作人。

新日志增加付款成功邮件/队列的排队、发送、重试和结果；既有订单/地址/支付/退款/Email/Note 的字段审计继续保留。公开付款 API 在付款链接校验通过后记录提交、重选、确认的请求和处理结果，用请求编号关联，并保留已知业务校验失败原因。操作人标记为使用付款链接的客户，不误认为已认证员工；服务器未收到的浏览器本地校验不属于服务器记录。请求失败不等于银行拒付或取消，文案明确区分。原始支付请求、凭据、完整卡号及未知渠道异常正文不写入日志。

历史分页按事件时间和 ID 排序，恢复旧事件不会挤到最新事件前面。验证覆盖数据库恢复去重、通知状态前后值、敏感字段排除、支付请求关联和手机/桌面展开明细；41 项后端测试及构建通过。此次测试站部署备份：`/var/www/d4u_medusa/shared/backups/invoice-reporting-20260924-151130`。

### 操作人显示规则

公开付款页面无需登录；提交、支付方式重选和付款确认请求的内部来源仍是 `payment_link`，界面统一显示 **User**。后台账单创建、Email/Note 修改、额度豁免和原生订单/支付状态操作使用服务器已验证的员工 ID，解析对应飞书登录名，禁止从请求正文指定操作人。

新审计记录保存 `actor_name_snapshot`，姓名修改后仍保留操作发生时的署名；旧记录有已知员工身份时从飞书绑定关系解析姓名。原生后台订单取消/完成、收款、退款等成功请求另存 Staff action，包含请求前后状态和实际登录者，补足 Medusa 部分接口不保存 changed_by 的情况；不把并发或异步的其他数据库事件强行归给该员工。原生 `order_change` 的创建、请求、确认、拒绝和取消身份也接入审计。后台自动处理、渠道回调以及无法查证来源的旧事件不伪装成某位员工操作。

测试覆盖公开页面不进入 Staff 审计、原生后台取可信飞书姓名而非伪造正文、发送成功响应前保存日志、独立/原生两类身份解析及改名后历史署名保留。

2026-09-24 测试站已部署以上操作人规则；43 项后端测试、构建、数据库回滚测试与 375px / 1280px 姓名显示检查通过。备份：`/var/www/d4u_medusa/shared/backups/invoice-reporting-20260924-152534`。

## 已验证（2026-09-23）

- #200000：$1.00 fee 样式验收账单，保留为待付款；在后台可查看链接。
- #200001：Oceanpayment 沙箱 $1，完成银行卡与 3DS 流程，原订单 captured。
- #200002：PayPal 沙箱 $1，完成买家登录、确认付款、回到原账单，原订单 captured。
- 两笔付款各有一条 capture 和一条 order_transaction；重复完成付款不会重复入账，已付款账单不能再发起支付。
- Oceanpayment 重放两次真实通知均正常应答，仍仅一条收款；篡改金额的通知被拒绝。
- 并发两次创建请求使用同一 request_id 时只返回同一订单；同一 request_id 改变账单内容被拒绝。
- 匿名创建/查询管理账单被拒绝；错误或缺失付款密钥返回 404；内部备注不出现在公开账单响应。
- 后台 UI 登录、内嵌账单列表、Orders 详情付款链接、独立页创建和桌面/移动付款页已实际浏览器验证。
- TypeScript 检查、生产构建和 15 项支付/账单/旧密码测试通过。
- 原有购物车商品、地址、运费与两个支付会话创建通过；未付款购物车仍不能生成订单。

复核脚本：`check-invoices.cjs`、`check-invoice-admin.cjs`、`check-invoice-payment.cjs`、`verify-invoice-payments.cjs`。付款脚本仅用于当前沙箱；测试结果和截图在本机 `.private/invoice-*`，不得发布该目录。

账单功能部署仅更新 `/var/www/d4u_medusa` 和对应测试站服务，未修改源 WordPress 或切换生产站。其他全站迁移的未完成范围继续以 `docs/acceptance.md` 为准。

短链接验收：#200006（Oceanpayment）与 #200007（PayPal）已使用 `/payit/` 新路径完成沙箱付款，原订单 captured，各一条收款及订单入账；列表查看和复制已更新为 `mo_` 前缀加 7 位小写字母/数字。


信用卡表单优化（2026-09-23）：复用原 WordPress 插件的卡组织图标和沙箱提示；仅显示卡号、有效期及安全码，不显示 Card Name。Oceanpayment 官方 SDK 固定为本站带内容哈希的文件，设置一年 immutable 缓存；公开环境配置直接写入付款页，不再请求 `/api/config`。页面进入时提前初始化同一个托管 iframe，切换付款方式不重复创建。隐藏 iframe 的初始化完成消息可携带高度 0，仍视为已初始化，避免等待显示才能结束加载。

实际验证：393px 手机宽度无横向溢出；重复打开 SDK transferSize 为 0，无配置 API 请求；在 iframe 预加载完成后，自动化点击至字段可见约 0.9 秒（包含浏览器操作等待，并非首次进入页面的总加载时间）。连续切换三次仍仅一个 iframe。#200008 完成 $1 Oceanpayment 沙箱 3DS 付款，原订单 captured 且只有一条 capture，重复确认不会重复入账。托管银行卡表单仍需要 Oceanpayment 网络连接。SDK 固定版本与更新说明见 `docs/oceanpayment-sdk.md`。


## 支付方式重选（2026-09-23）

- 点击付款提交前，允许选择 PayPal 或信用卡。点击付款且通过地址校验后，本页锁定付款按钮和支付方式，不再通过原先的 5 秒定时器自动解锁。SDK 明确报错/拒绝后可重新选择；刷新或新开标签页恢复选择入口。已付款账单不再展示支付入口，付款和切换 API 都拒绝重复操作。
- 每次实际切换支付方式增加 `payment_version`。提交必须同时匹配当前版本与支付方式；旧标签页和已切换掉的请求不能发起新的本站付款。即使切换回同一种方式，旧版本也不能复用。
- 按用户最终要求，**不调用 Oceanpayment 取消接口**。仅更新本站选择；旧信用卡会话保留，以处理延迟通知。账单直接使用 Medusa Payment Module 创建会话，避免通用 `createPaymentSessionsWorkflow` 自动删除所有旧会话。未付款 PayPal 会话可移除，本站不会再对其执行 capture。
- 完成付款时，优先核验任一信用卡尝试的已签名成功通知，然后才处理当前有效会话。一次确认收款后，本站停止发起任何新付款。
- 边界：重选不能作废已打开的 Oceanpayment/银行验证页面；渠道中已在途的多笔交易仍可能先后扣款。本站的版本校验和已付款拦截不能代替渠道撤销。用户已明确要求不再调用取消接口。真实重复扣款需按渠道回执人工核对，不能丢弃旧回执，也不能把本地旧请求失效描述为银行页面失效。

最终验证：17 项自动检查和生产构建通过；#200011 用 UI 挂起测试验证提交前可选、提交后超过 5 秒仍锁定、刷新和新标签页可选，并验证银行卡字段错误后刷新可改选 PayPal。#200013 验证 PayPal→信用卡→PayPal 重选、并发切换只接受一个版本、旧页面提交被拒绝；信用卡处于 3DS 中时改选 PayPal成功，之后旧信用卡完成沙箱 $1 付款，同一账单正确记为 paid，后续两种方式均被拒绝。这个测试同时验证了旧银行页面确实没有被取消。

复核脚本：`scripts/check-invoice-switch.cjs`（真实沙箱 $1；须仅用于沙箱）、`scripts/check-invoice-lock.cjs`（模拟外部交接，不扣款）、`scripts/check-invoice-failure-switch.cjs`（银行卡字段校验错误后重选）。


## Apple Pay（2026-09-23）

用户确认 `testmedusa.365d4u.com` 已加入 Oceanpayment 白名单；域名验证文件公开访问 HTTP 200。账单页增加 Apple Pay，现有购物车 Apple Pay 开关同时启用。不支持的设备显示说明并禁用此项；支持的设备在点击 Continue with Apple Pay、完成地址校验后创建服务器支付会话，再显示 Oceanpayment 托管的原生 Apple Pay 按钮。用户在原生按钮内确认，保留用户手势要求。SDK 固定为本站带哈希文件并长期缓存。

沿用支付方式版本校验、提交锁定、SDK 关闭/失败后恢复选择、付款成功后拦截。Apple Pay 与信用卡会话一样保留，切换不会调用 Oceanpayment 取消接口，延迟成功通知会正常核验。私钥和签名计算保留在服务器。Apple Pay 当前使用原有终端；配置独立 `OCEAN_APPLEPAY_TERMINAL` / `OCEAN_APPLEPAY_SECURE_CODE` 时自动覆盖。

验证：19 项自动检查、生产构建通过；#200014 验证真实 Medusa Apple Pay 沙箱会话，金额 $1.00，方式 ApplePay，返回 URL 对应原账单。使用模拟 ApplePaySession 能力的浏览器验证真实 Oceanpayment iframe 显示、`allow=payment`、关闭事件解锁、切换回 PayPal；普通浏览器验证不支持说明和禁用入口。**未模拟或声称完成真实钱包授权/扣款；Apple 商户验证与实际扣款仍需支持 Apple Pay 的设备验收。** 复核脚本 `scripts/check-invoice-applepay.cjs` 不产生钱包扣款。
