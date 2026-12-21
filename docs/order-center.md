# 订单中心 v1 查询与操作契约

[共享类型与规则](../packages/contracts/src/order-center.ts)由 sync:shared 同步。GET 接口只读，原生、定制、人工开单和支付卡入口维持原协议。

## 路由与授权

- GET `/store/order-center/orders` 和 `/store/order-center/orders/:id` 要求有效客户 bearer。由认证主体确定 customer_id。定制还需原生、定制及标记一致。访客、代付邮箱、支付卡令牌、CRM key 均不能授权账户查询。
- GET `/admin/order-center/orders` 和 `/admin/order-center/orders/:id` 要求已启用的员工授权。orders、custom-orders、invoices 分别授权标品、定制、过渡账单。超级管理员可跨域。finance/admin 在已授权域内可看退款额度和分摊。CRM 白名单不变。
- 列表返回 OrderPage，详情返回 `{ order: OrderDetail | StaffOrderDetail }`。列表、详情、统计共用归属与类型限制。客户仅见主号，员工详情可见有来源的别名和待核原因。无邮箱、地址、支付链接、令牌、网关数据、内部备注或交付物 URL。
- :id 只认 Medusa Order.id。q 精确匹配本人可见的 ID 或主号。员工还可查原生展示号、定制 ID/号、Invoice 号和 cd_no。相同别名返回所有授权候选，必须用 order_id 打开详情。历史 Woo 订单无原生身份，留在历史报表，绝不按数字合并。
- 可筛选 order_kind、source、currency_code、order_status、payment_status、refund_status、fulfillment_status、risk_status。取值见 ORDER_FILTERS。按创建时间倒序、ID 升序，limit 默认 25 最大 100，offset 默认 0。count 和 totals 覆盖筛选后的所有页。按币种分组，逐单计算差额再求和，金额不可核验的记录计入 unpriced_count。
- 业务错误按 [errors.ts](../packages/contracts/src/errors.ts) 映射。非法查询 400，缺少身份 401，权限拒绝 403，越权单笔与不存在同为 404，来源不可读 503。版本冲突 409 留给动作接入。中间件可先返回其原有认证错误。

## 事实来源与金额

正式池以非草稿原生单为准。标品主号为 `#display_id`。人工账单和已转正、归属核验通过的高定自助定金统一显示 `INV-display_id`，例如 `INV-200169`。自助定金仍属定制单，原定制号保留为 `custom_number` 别名，可精确搜索，支付卡、账本和集成事件继续使用原号。其他定制单沿用 `order_no`。

标品和账单取当前版本原生应收与成功捕获、实退。Invoice 仅过渡，资料须人工复核。定制通过 medusa_order_id 绑定，以最近已确认的商品价加运费为应收，无确认修订时回到首版。未确认修订、快照冲突等进入待核。定制取消按批准留存结算。原生取消若无留存证据不展示应催余额。

金额为 currency_code 对应的安全整数，minor_digits 给出精度。定制账本为两位小数。跨币种、精度不符、金额无可靠来源时 amounts 为 null。每单仅取已过账分摊，批次、网关证据和原生锚点不叠加。net_minor 为 captured_minor 减 refunded_minor。total_minor 减 net_minor 的正部为 due_minor，反向正部为 overpaid_minor。授权不计实收，待核和在途退款保留额度，不计实退。每笔可退额受原分摊、原扣款余额及整单审批上限约束，多笔上限不得相加突破整单限额。退款不会自动降低应收。

订单、支付、退款、履约和风险相互独立。差额仅用于对账，取消、在途、全退、异常和超收不能自动催款。定制已开工阶段依据原记录，后续门槛按模板及前序确认判断，发货仍需含运费结清、生产完成和地址核验。现有原生单缺少可信的地址核验凭证时返回 ADDRESS_UNVERIFIED。allowed_actions 和 blocked_actions 仅作当前身份的提示，写入须重新授权和校验。version 是不透明读取版本，定制详情另给原工作流的数值版本。原生动作由原生流程复核。

## 对账和部分履约

原生每个 payment collection 的已确认捕获合计须与有效 capture 明细相符。提供方未返回、部分金额对不上、原生与定制双记账等冲突优先进入 review。无法分清成功明细时整单金额为 null，不进入各币种合计和财务可退额。合法多次部分捕获仍计入实收。胜出会话被删除后保留同环境、可核对目标的交易证据，未匹配到原生入账前禁止再次收款。成功或待核 guard 按原请求逐笔匹配，未落账的成功证据先保留额度，不能冲销另一笔实退。

财务分配的 basis 为 payment 或 custom_tranche。原生 refundable_minor 只表示整单或 payment 的余额上限。多次捕获后的原生退款缺少逐笔映射，capture_refundable_minor 始终为 null。不得把上限当作某一笔原扣款的退款授权。Invoice 核对原开票额、实际 collection 与当前版本贷项，净实收只减一次成功退款。组合卡按成交明细双向核对，任一项异常，整批待核。

标品按当前有效行数量区分 partially_fulfilled、fulfilled、partially_shipped、shipped、partially_delivered、delivered。账户 active_count 保留定制账本 active 口径，不含 shipped，pending_review_count 只计可评审项。发货后不提示审图。只有经核实的已确认降价超收或取消核准待退，且无其他风险或保留时，才向有权财务提示 refund。该提示不触发任何交易。详情 ID 为空、超长、含空白、控制字符或路径分隔符时返回 400。

## 正式单写入

Store 和 Admin 分别 POST `/store/order-center/orders/:id/actions` 和 `/admin/order-center/orders/:id/actions`。路径中只接受原生订单 ID。请求体为 [OrderCommand](../packages/contracts/src/order-commands.ts)，每次都带 action、读取返回的 version 和 idempotency_key。版本是读取快照的不透明摘要，涵盖账本、地址、核验与履约变化。调用主体来自现有认证，不能提交角色、审批额度、代付邮箱、地址通过标志或生产完成标志。

| 动作 | 授权和必需数据 |
| --- | --- |
| propose_quote、confirm_quote、void_quote | 定制员工提案给出商品价、运费和原因。客户确认本人当前 revision，员工代确认须提供凭据。员工作废须说明原因。待确认不改变有效报价。 |
| pay、record_payment | 本人用金额、币种、提供方发起已有续款会话，Ocean 还需 billing_address，后续仍走原会话确认。定制财务可按金额、币种、凭据和原因登记已发生的人工收款。草稿和组合卡仍走专有入口。 |
| review_artifact | 客户本人或定制员工对指定交付物作决定，代审保留凭据。 |
| refund、cancel | 定制员工沿用现有流程按已开工阶段计算留存。待发货阶段的取消、人工调整留存和执行退款必须由财务复核。退款须给出分配 ID、金额、币种和原因。线下实退需要原工作流要求的凭据。获准退差不超过历史有效价能够证明的实际超收，取消单受核准留存约束。原生操作限具有原生写权限的管理员，退款必须能对应唯一成功扣款。 |
| set_address、verify_address | 定制员工通过原生服务更新收货地址，另一次显式审核记录员工、时间和有效地址摘要。标品使用原生地址。修改后须重新审核。 |
| fulfill、ship、complete | 标品管理员按 package_id、location_id、行 ID 和数量创建包裹，按 fulfillment_id 发运和交付。定制员工在生产完成且含运费结清后登记承运人和运单号，随后确认交付。Invoice 不进入生产或自动履约。 |

标品全额退款后禁止履约、发运与交付。部分退款后禁止新履约和发运未发包裹，返回 REVIEW_REQUIRED。已发且未取消、未交付的本单包裹仍可交付，后续改址不影响它。发运必须核对包裹和当前核验地址。定制员工审图和发运须具备管理权。

定制退款由服务器在锁内确定 [CustomRefundAuthorization](../packages/contracts/src/order-center.ts)。中心仅接受当前已确认 revision 的剩余退差或取消时批准的剩余退款，余额为零即关闭 refund。财务独立售后只走专业接口 POST `/admin/custom-orders/:id/refunds`，须另给同单一次性审批编号 `after_sales_reference`，线下凭据不能替代它。财务对该审批负责，系统记录来源和编号，不接入外部审批系统。售后不能动用取消留存，也不能替代退差。refundable_minor 是原分摊余额上限，不代表已获批准。

允许对有完整批准历史的降价余额再次提案。只有可逐笔核对为已过账退差的历史退款，才允许在后续确认加价后按新版本收取正差额。未决、异常及普通售后不能通过改价产生可催余额，有效待审提案可作废。草稿报价只接受有客户确认凭据的修订。待确认时冻结退差。主管特批只解锁阶段，最终发货必须覆盖商品、运费和已确认调整。标品取消限无未决授权或到账的未履约订单。

同环境、同主体、同键仅接受同一订单及同一内容，成功重试先返回已有回执。返回 200 和 `{ receipt }`，退款已受理待确认时返回 202。receipt 含 action_id、order_id、action、previous_version、status 和适用的 resource_id，客户支付会话仍按原协议返回。审计仅存指纹、必要引用、状态和人员时间，不保存原始地址、令牌或网关密钥。跨模块结果未确认时冻结重复操作，凭原请求及权威记录核对。执行完成后重新 GET 取得下一版。非法字段 400，认证或角色不符 401/403，越权订单 404，版本过期、同键异参、超额、条件变化及未确认操作 409，权威数据不可用 503。成功事实恢复不使用旧页面版本作拒绝依据。

有订单归属的原生退款与中心共用执行器、主体和幂等键。无键原生请求由服务端生成键。断线不释放未决动作。重复请求只观察已受理退款，202 保持处理中，确拒为 409。资金已退时仅按原键核对和补齐本地交易、贷项及摘要，核对完整后才返回 200。证据冲突或结果未知时保持冻结，仍可读取详情。

## 统一订单出站事件

[OrderCenterEvent](../packages/contracts/src/order-center.ts) 是历史事实。Webhook 与 RabbitMQ 使用同一份不可变 JSON，按 `orderEventId(environment, order_id, event_type, causeKey)` 幂等。保留原三参数 ID 的编码。订单身份使用原生 ID，携带 order_no、order_kind、读取版本 version、UTC ISO occurred_at、environment（test 或 production）。amounts 为 OrderAmounts 加小写 currency_code，均为安全整数最小单位。原生取消没有批准留存时，事件使用取消前应收快照，仅用于对账，不能据此催款。CRM 映射按业务来源带上存在的 crm_contact_id、crm_channel、crm_conversation_id、crm_agent_id。禁止附带收件信息及网关数据。

| event_type | 致因和含义 |
| --- | --- |
| order.payment_recorded | allocation_id 为定制分摊或原生 capture ID，amount_minor 为本次金额 |
| order.fully_paid | settlement_sequence 从 1 开始。每次有欠款再结清递增一次，未决或冲突时暂缓，重放沿用原序号 |
| order.fulfillment_ready | task_id 为独立履约任务键。只在结清、无退款阻断、地址核验有效、订单可履约且定制生产完成时生成。标品入箱与派送均须通过实际可配送行、剩余量和库存预留检查。定制单仅有已核实的确认退差时携带 reductions_only=true，仍需满足 ship 的全部条件。付款和再次结清均不创建发货指令 |
| order.cancelled | cancellation_id 对应本单取消事实 |
| order.refund_settled | refund_id 为实退记录，amount_minor 为本次实退 |

各目标独立确认、退避和死信。按环境、单一目标、有限时间窗和失败记录显式审计重放。配置关闭、缺失或更换目标时不得自动清空积压。消费方按 event_id 和动作防重，发现版本变化须回源。履约方另按任务防重，首期保留人工确认。旧 order_paid 仅由原生标品及过渡账单适配器发布，定制单禁止路由到该队列。

原生结清按有效订单版本的应收、确认变更及各笔捕获与实退重建，同一版本按资金发生时间和来源 ID 排序。退款对应的贷项不增加结清序号。普通编辑不改变事件发生时间。早于 ORDER_CENTER_EVENTS_START_AT 的事实记为 BEFORE_ACTIVATION。无法证明发生时间时以 Unix 纪元占位并标记 UNKNOWN_OCCURRENCE，禁止直接重放。账本核验失败会留下隔离记录，相关证据、退款保护记录、分摊、支付意图等修正后可重新补查。

四个 CRM 字段仅允许安全标识符。合并卡付款及其退款按同一分摊查找原卡，独立会话不拼入订单路由。无法确认归属或含邮箱、链接、凭据的整组路由从消息移除，在 d4u_notification_review 记录 UNTRUSTED_CRM_REMOVED，审计不复制原值。

- WAITING_FOR_FULFILLMENT 表示本次复核未通过。核址、补款或恢复库存后重新投影，沿用原事件和任务，只恢复未送达的目标，原状态保存在 fulfillment-resumed 审计中。终止履约后标记 FULFILLMENT_CLOSED。
- TARGET_UNCONFIGURED 或 TARGET_CHANGED 需核实收件目标后按窗口显式重放。恢复配置不会自动释放积压。
- DELIVERY_OUTCOME_UNKNOWN 表示响应或确认丢失，或发送租约到期仍无本地结果。先按 event_id 向对应目标核对回执。已受理或无法确认时保持挂起，确认未受理后才可由超管填写原因并重放。明确 HTTP 拒收、AMQP nack 或不可路由仍按目标有限退避。

## 收款凭证与发信

付款会话按环境和会话 ID 冻结联系邮箱、收货和账单地址、付款版本以及目标绑定。人工账单的付款邀请收件人和实际付款会话分开。切换付款方式保留旧会话，付款前不把持卡人资料写到原单。凭证以实际捕获会话为准，缺失、归属冲突或不唯一时留痕待核。合并定制代付仅给同一订单归属人一封汇总。投递前回查取消、全退和归属，已收款的邀请也须抑制。SMTP 结果未知时保留确定的 Message-ID 并暂停自动重发，人工核对后再处理。
