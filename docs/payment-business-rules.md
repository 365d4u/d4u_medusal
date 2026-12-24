# 原支付控制插件业务迁移

2026-09-23 对照本地插件及正式 WordPress 的只读查询核实。正式站 `active_plugins` 包含 `woocommerce-365d4u-payment-control`，`sendEmail.php` 的线上版本与本地通知流程一致。

## Oceanpayment 额度

- 正式配置：`custom_pay_control_enabled=yes`、`custom_pay_control_order_total=1000`。
- 金额 **大于或等于 USD 1,000** 时，信用卡和 Apple Pay 均不可选；PayPal 保留。
- 原 `_no_ocean_limit=yes` 的单订单豁免对应 Medusa 订单 metadata `no_ocean_limit=true`。管理员可在 Invoices 列表切换，后台记录操作人和时间，只允许修改未付账单。
- 账单页面、购物车页面、账单 method/payment API、Oceanpayment provider 都执行限制。provider 通过数据库里的 session → collection → order 关联读取豁免，不信任客户端传入的金额限制或豁免字段。
- 配置：`OCEAN_LIMIT_ENABLED`、`OCEAN_ORDER_LIMIT`。已发起的外部交易不会因调整额度而被取消；已确认的有效收款仍处理回执。

## 账单待确认与付款成功通知

沿用原 `sendEmail.php` 从未付转为 processing、completed 或 paid 时的内部邮件和队列规则。支持 PayPal API、钱海信用卡、Apple Pay、Klarna 和 Cash App Afterpay。手工 `paypal` 和 `Paypal Direct` 仍排除。

| 状态 | 内部邮件主题 | 付款成功队列 |
|---|---|---|
| 仅创建账单或打开付款页 | 无 | 无 |
| Klarna 或 Afterpay 已返回账单页，尚未收到渠道回执 | 无 | 无 |
| Klarna 或 Afterpay 账单预授权通过，尚未扣款 | `Order Pay Success#订单号`，正文标明批准待扣款 | 无 |
| Klarna 或 Afterpay 批准后扣款失败或取消 | `Order Pay Failed#订单号`，提醒暂停履约 | 无 |
| 渠道回执确认账单待处理 | `Order On Hold#订单号` | 无 |
| 已核实足额收款 | `Order Pay Success#订单号`，同一次交易已发批准邮件则跳过 | 一条付款事件 |

### Klarna 与 Afterpay 批准及入账

按[钱海 Klarna 说明](https://dev.oceanpayment.com/en/docs/payment/methods/bnpl/klarna/)和[Afterpay 说明](https://dev.oceanpayment.com/en/docs/payment/methods/bnpl/afterpay/)，只有验签通过、渠道和付款会话一致、订单号、交易号、金额及币种相符的服务端交易回执才可确认批准。预授权类型为 1 或 3、支付状态为 -1 且 `payment_details` 的完整代码为 `80000` 时，客户看到 **Payment Approved**，后台账单显示“支付已批准，待入账”。订单可开始处理，禁止再次付款和更换支付方式。其他待确认回执继续显示 On Hold。购物车在批准后继续查询原交易，实际收款才能完成结账并生成订单。

批准记录随回执一起保存，按会话追踪后续结果。确认失败或取消付款后可重试，已取消的订单仍关闭。直接失败、重复回调和已成功扣款后的乱序失败不产生批准后失败提醒。批准、失败邮件分别按会话去重，发往原内部收款邮箱。尚无订单号的购物车失败提醒使用钱海订单引用。发送前复查当前结果，不补发历史邮件。

Klarna 或 Afterpay 账单批准后，内部邮件使用与普通收款成功相同的 `paid_notification` 模板，从本次付款保存的联系方式填写收货地址、收货电话、账单地址和账单电话。标题注明对应渠道已批准、待扣款。同一笔交易已发批准邮件的，实际入账时不重复发送内部成功邮件。

**客户通知**在 Klarna 或 Afterpay 返回 `80000` 时不发送。核实足额扣款入账后按订单发送一次 `customer_processing_order` 成功邮件，附 PDF 收据。购物车还需完成建单。发送前复核收款、退款及本次付款保存的收件人。内部批准邮件不影响客户收据。

已批准的交易随后确认失败或取消，按付款会话发送一次 `customer_installment_failed` 通知。账单使用原付款链接，购物车引导客户用原浏览器打开 `/checkout` 并核对商品。邮件队列不保存重付链接。每次投递前复核付款会话、金额、收件人和最新结果，已收款、整单取消、换方式或已开始新付款时停止发送。联系邮箱无效时跳过。

**单笔补发**仅适用于曾收到简版批准邮件、已全额收款且没有退款的账单。经授权后，`resend-klarna-success` 接受一个订单号和 `preview` 或 `send-internal`。只向原内部收件人发送当时因去重而暂停的完整版邮件，保留原投递记录。补发记录以原邮件标识去重，投递结果不确定时不自动重试。发布代码不会触发补发。

批准阶段不记实收、不发收据、不生成 CRM 收款凭证。收到有效成功回执且足额入账后才更新为 Paid 并执行原收据、付款成功队列和统计流程。

PayPal 待清算（包括 eCheck）或钱海分期等待确认时，使用付款时保存的联系信息生成内部邮件。每分钟复查未生成提醒的在途账单。渠道已经确认成功时，停止发送原来的待确认提醒，等店铺足额入账后发送成功通知。发送前重查状态，已取消、失败、已收款或已分配的交易会停止发送旧提醒。每个账单的 `on_hold_email` 独立去重，不向客户发送待确认邮件，不占用成功通知的键。

客户从 Klarna 或 Afterpay 返回账单页时，如果当前交易仍无回执，系统会在账单上记录本次付款会话，付款页和后台账单均显示 `On Hold`。等待期间禁止再次付款或切换方式，刷新、重新打开链接和超时都不会解除限制。确认本次付款失败或取消后可以重试。整张账单被取消后仍然关闭。仅选择分期方式不触发等待，浏览器返回也不会生成渠道回执或预授权时间。

钱海分期按[交易通知](https://dev.oceanpayment.com/docs/webhook/payments/checkout/)判定结果。`payment_authType` 描述交易类型，预授权交易的 `payment_status` 可以从 `-1` 变为 `1`。只有通过验签并匹配分期方式、会话、交易号、金额、币种的服务器通知才进入原收款流程。浏览器返回不确认收款。查单接口的 `auth_status` 单独判断。

每两分钟核对最近 48 小时的分期账单。只处理同一交易从待处理变为成功且仍未入账的真实回调。至少等待两分钟，让正常回调先处理。只核对通知启用时间以后的原生账单。审计记录用于定位交易，支付模块仍会在账单锁内验证原始回调签名和已签名的会话。若支付方式已变、有其他收款、出现退款、金额不符或存在交易归属冲突，停止自动处理。补账只走原分期会话，禁止重新创建交易或切换到其他支付方式。

从北京时间 2026 年 12 月 20 日起，原生钱海账单足额入账后，支付成功时间取官网首次收到该笔成功回调的时间。按账单号、平台交易号、订单引用和已验证回执匹配 `ocean_receipt` 审计记录。分期的首次待处理回调单列为 On Hold。官网收据、账单统计和后续付款通知使用成功时间，重复回调不改变它。未匹配到可核实的回调或分次捕获时沿用原结清时间。保留实际入账时间，不回写历史交易或重发通知。

付款成功队列和收据订阅 `payment.captured`、`order.placed`。每分钟对账任务补漏，处理付款先于订单生成、回调和浏览器同时完成、进程中断等情况。历史导入不发送通知，捕获时间必须在 `PAID_NOTIFICATIONS_START_AT` 之后。

| 环境 | 邮件收件人 | RabbitMQ routing key |
|---|---|---|
| test | zsc@365d4u.com | order_paid_test |
| production | salted_fish@qq.com | order_paid |

环境由 `BUSINESS_ENVIRONMENT` 指定，不能用 `NODE_ENV=production` 判断业务环境。生产通知额外校验正式站域名，避免测试站配置错误向生产队列投递。

成功消息保留 email、transaction_id、paypal_transaction_id、ocean_transaction_id、order_no、pay_time、shipping、billing、amount、method、source_type、order_date 和 crm_payment_evidence。PayPal 使用真实 capture ID，Ocean 使用签名回执的 payment_id。pay_time 和 order_date 使用上海时区。CRM 付款凭证使用 `woo-order-paid-proof-v1`、对外订单号与 UTC 收款时间。通知 HTML 对动态字段进行转义。

### 官网自助订单的来源

新购物车发起支付时，后端将来源写入 `cart.metadata._wc_order_attribution_source_type`。Medusa 结账时将该字段复制到订单，付款通知按原协议发送 `source_type`。同一支付会话重试沿用已保存的来源。该逻辑不回填历史订单，不修改已入队消息。

按购物车的最近一次有效触达判断来源，缺少信号时使用首次触达。没有独立的购物车归因记录时使用 `d4u_attribution_v1`。同一次触达中推广参数优先于引荐域名。只传来源类别，不传原始引荐网址。

| 访问方式 | 付款队列 source_type | cron_task 的「来源」 |
|---|---|---|
| 直接访问或没有可识别的外部信号 | typein | direct(typein) |
| UTM 参数或 Google 广告点击标识 | utm | direct(utm) |
| 可识别的搜索引擎自然流量 | organic | direct(organic) |
| 其他外站引荐 | referral | direct(referral) |

队列发送前由订单中心核实 `order_kind`。Flow 优先按 `standard` 识别商城自助订单，按 `invoice` 识别账单，再用来源细分 CRM、Respond、Woo App 和后台开单。

### CRM 网站订单铃铛

官网只通过现有阿里云 `order_paid` 投递。正常结账使用原消息 ID。发件箱把购物车付款会话、订单、金额和付款人核对一致后，按旧 WooCommerce 首单规则从商品行提取最多 50 个名称及可用缩略图，在付款消息中附上 `website_order`。排除账单、Woo App、CRM、Respond、员工建单、付款链接、纯费用、续款及定制分期。首付商品须已付清该次结账应付金额。只有已验证的购物车订单才可使用历史来源 `unknown`。

投递时复核订单中心的 `standard`、已结清、无退款、无待审核或冲突、币种和总额一致。未通过时移除铃铛信息，保留原付款处理。生产 `cron_task` 的同一消费者处理收款后签名调用 CRM 网站订单接口。官网无 CRM 签名密钥、直发接口或独立铃铛定时任务。原 CRM 财务付款事件不负责铃铛。

**单笔补发**须先确认生产唯一消费者已更新并配置签名和持久化目录，且已核对同一笔 Flow 收款。仅在授权的正式站运行环境使用 Medusa 命令 `medusa exec ./src/scripts/replay-website-order-alert.ts 200263 preview`。预览核对原始队列回执、交易号、购物车付款和当前台账。确认后将末尾参数换成 `publish-crm-only` 才会向同一个 `order_paid` 发布。该命令保留原发件箱和订单，使用独立且固定的消息 ID 与专用方法 `website-order-alert-only-v1`。严禁重置原消息或在旧消费者上执行。补发只调用铃铛，须核实 CRM 回执及 Flow 原单数量。回滚消费者前先停止补发并排空在途消息。

### 投递和重试

通知在 `d4u_content_record` 中以 `paid-notification:环境:order_id:channel` 唯一存储。邮件与队列独立发送、独立重试，发送失败不回滚已收款订单。工作者使用原子领取和两分钟租约。队列保留原有的指数退避，邮件按下一节的规则重试。SMTP 必须确认接收，发送结果不明确时标记为 uncertain，留待人工核对。队列转发服务须返回 `routed=true` 和对应的 `message_id`。日志不输出订单地址或通道密钥。

队列在远端已接收后断开仍可能重试。消息属性 `message_id` 和邮件 Message-ID 固定。队列消费者应使用 message_id 或订单号去重。RabbitMQ 的确认只证明消息已路由，下游处理结果需要另行核实。

### 内部收款邮件核实和补发

后台邮件日志可按原邮件或补发邮件的 64 位标识检索，也支持带域名的 SMTP Message-ID。发信服务器接受邮件后显示为“发信服务器已接受”。经人工核实收件服务器的投递回执后可登记为“对方服务器已接收”。这两种状态均不证明收件人已读。

收款和账单邮件首次遇到发送前的网络故障或明确拒收时，等待满 1 小时，在下一轮任务中仅自动重试 1 次。再次失败即停止，旧任务已尝试两次及以上的也不会继续发送。邮件正文开始发送后丢失确认、返回结果缺少收件人确认、发送租约过期均进入“待核实”。工作者不会自动重投。查看 `smtp_delivery` 日志和邮件详情中的错误码、SMTP 命令、状态码、超时类型、正文读取状态、耗时和尝试次数。诊断信息排除 SMTP 原文、收件人、正文与登录凭据。

单笔操作在授权环境使用 Medusa 的 `exec` 命令。源码环境使用 `medusa exec ./src/scripts/reconcile-internal-mail.ts ORDER ORIGINAL preview`。正式站使用正在运行的后端服务账号，在 `apps/backend/.medusa/server` 下通过生产 Node 执行 `NODE_ENV=production node --env-file=../../.env ../../node_modules/.bin/medusa exec ./src/scripts/reconcile-internal-mail.js ORDER ORIGINAL preview`。ORDER 为订单号，ORIGINAL 为原始邮件标识。预览只返回原始和预留补发标识、通道及当前状态。核对飞书管理后台的“邮件收发记录”，按收件人、主题、订单号和两个标识查找，同时查看不限定发件人的结果，核对相邻成功邮件和替代通知。日志有延迟、范围不全、存在排队或投递记录时禁止补发。

以下两种操作都要在授权后将预览命令的末尾替换为相应动作和私有 JSON 文件路径。该文件由核查人根据邮件服务器记录填写，工具不自动登录飞书。文件不要提交到仓库。公共字段为 `provider`（feishu）、`order_no`（字符串）、`original`、`recipient`、`subject`、`checked_at`。时间用含时区的 ISO 8601 格式，核查结果在 15 分钟内有效。

- `record-delivery FILE` 仅登记已确认的投递。填写 `result=delivered_to_recipient_server`、`delivered_id` 和 `delivered_at`。允许登记原邮件或已在站外补发的对应邮件。不会发信。
- `send-confirmed-missing FILE` 限已核实缺失的内部收款邮件。等待原尝试结束至少 30 分钟以避开日志延迟。填写 `result=confirmed_missing`、最终收款主题 `success_subject`、相邻成功投递时间 `before` 和 `after`，以及 `controls_matched=true`。核实原主题、原标识、补发标识及替代邮件均无匹配后，将 `subject_matches`、`original_matches`、`replacement_matches`、`alternative_matches` 分别填写为数字 0。

命令复核交易、实收、退款和原始内部收件人。高定按付款批次独立核实。分期批准邮件不明且后来足额入账时，仅允许使用同会话因批准提醒而被抑制的最终成功邮件。发送前原子写入原记录的 `recovery`，保留原始投递状态。重复、并发或中断后再次执行都不会自动重发。发送后复查飞书投递详情，使用新的核查结果登记回执。无论结果如何都不重置订单、队列、客户收据或其他付款记录。

## 验证

- 沙箱 #200019 信用卡与 #200020 PayPal 都已收款；四条通知均 `sent`、首次发送成功。
- SMTP 接受指定测试收件人，RabbitMQ 确认路由至 `order_paid_test`；不等同于人工打开邮件或下游业务消费验收。
- 对 #200019 重放两次真实签名回调，每个通道仍一条通知、一次发送。
- #200018 验证额度边界、后台豁免、匿名请求拒绝；直接调用原生 Medusa session API 并伪造豁免参数，也无法绕过限制。
- 单元测试验证金额边界、环境隔离、队列字段、真实交易 ID、时区与邮件转义；后端构建通过。

## 未付款账单邮件（2026-09-24，测试站）

对照 `CustomerInvoiceEmail.php`、`Cus365dPayForm.php` 和原邮件模板迁移。按用户最新要求，原来的“备注首行作为邮箱”规则已替换为独立 Email 字段；Note 只作为客户可见文本，任何位置出现邮箱都不触发发送。保留原 Note 的多行显示、文本转义和有备注时明细名称强调样式。没有发现额外的 Note 指令解析器；Respond/CRM 的关联元数据不由 Note 改写。

`INVOICE_EMAIL_ENABLED=true` 在测试环境启用。创建或编辑未付账单时设置 Email 会建立发送任务；同一账单、邮箱及通道以唯一键防止普通重复投递。修改 Note 不重发已经成功的邮件；尚未发送的任务使用最新保存的备注。更换 Email 时取消旧邮箱尚未投递的任务，新地址建立独立任务。发送前再次检查账单未取消、未足额付款、客户收件人仍有效。

客户邮件包含旧站品牌模板、明细、金额、Note 和短付款链接。内部副本在客户邮件发送成功后才处理：测试地址 `zsc@365d4u.com`，生产规则保留原账单插件的 `salted_fish@foxmail.com`（本次未部署生产，且与付款成功通知的 QQ 邮箱是不同规则）。

队列存于 `d4u_content_record` 的 `invoice-mail:` 记录，每分钟处理和补漏。只处理新功能明确启用的账单，不向历史订单自动补发。复用 `PAID_SMTP_*` 配置，SMTP 接受才标记 sent，明确失败后间隔 1 小时仅自动重试 1 次。客户邮件与内部副本独立记录，失败不影响账单创建或收款。使用固定 Message-ID。投递结果不确定时停止自动重试，内部收款补发工具不处理账单邀请或客户邮件。

Email、Note 修改以及邮件状态变化进入账单审计；详情页显示收件人、通道、尝试次数、发送时间和状态。数据库回滚验证覆盖 Email 唯一触发、Note 不发信、不重复排队、重试、客户先于副本、改邮箱以及已付账单抑制；SMTP 连接及认证已验证，本次未实际向客户发信。

尚未完成的全站迁移事项见 `acceptance.md`。

## 地址选择

账单付款页 Country / Region、带固定列表的 State 可搜索；新地址默认 United States (US)，已有保存地址优先。州代码和英文名称从原 WooCommerce `i18n/states.php` 迁移；无固定列表的国家保留文本输入。搜索框支持键盘与手机触摸，改变国家清空旧州，底层提交仍使用国家/州代码。

375×667 手机视口测试通过：美国默认值、Canada → Ontario、United States → California、非列表国家文本州输入、地址一致勾选和无横向溢出。

## 客户付款确认邮件（2026-09-28，测试站）

测试站新增 `customer_email` 通道，发送到付款时保存的邮箱，包含订单明细、金额、地址和 PDF 账单；PayPal API、Ocean 信用卡及 Apple Pay 的已核实足额收款适用，手动 Paypal Direct 不发送。`CUSTOMER_PAID_EMAIL_START_AT=2026-09-28T08:07:06Z`（北京时间 16:07:06），不补发此前付款。后台模板、预览、邮件日志、账单详情均接入，缺少有效邮箱时记录 skipped。其他原站关闭的状态邮件仍关闭。

本次只发布 `testmedusa.365d4u.com`，未更新 Medusa 正式站或旧 WordPress。备份 `/var/www/d4u_medusa/shared/backups/customer-paid-email-20260928-160645`；发布脚本 `scripts/deploy-customer-paid-email.py`。68 项测试、完整后端/管理端构建、手机/桌面及只读权限路由检查通过；线上默认创建页和列表切换通过，服务器端模板预览、日志查询与 PDF 生成通过。已有浏览器验收账号没有邮件管理权限，因此对应接口按预期返回 403，管理数据用已授权 SSH 只读验证；没有调整权限或发送真实客户验收邮件。全部缺口见 `email-parity-audit.md`。
## 阿里云队列与投递确认

生产转发地址为 `https://www.365d4u.com/v1/order-paid`，测试地址为 `https://medusa.365d4u.com/v1/order-paid-test`。转发服务通过 AMQPS 发布持久消息，并等待阿里云返回路由和发布确认。应用拒绝跳转、跨环境地址、未路由和消息 ID 不一致的响应。

生产服务使用受限配置文件 `/etc/order-paid-relay/medusa-client.env`，无密钥样例见 `deploy/paid-queue/`。本地测试可在 `.private/medusa-test-client.env` 配置测试身份并运行 `npm run configure:paid-test` 和 `npm run dev:backend`。缺少测试身份时禁用本地投递。

切换前核对待投递消息、原队列消费进度和消费端去重。切换或回滚后保留原消息 ID，先核对云端确认记录，再恢复对应环境的入口和身份。保留 SMTP 投递状态，避免重发已确认邮件。
