# 网站询盘点击 v2.0 · Stage 1 交接

## 接口与现场配置

`npx medusa db:migrate` 由 tracking 模块发现 `Migration20261228095100`。唯一新增表为 `public.d4u_site_behavior_event`。在对应 `BUSINESS_ENVIRONMENT` 下使用 Store 发布密钥请求 `POST /store/tracking/behavior`，Admin 和 CLI 分别 GET `/admin/tracking/inquiry-summary`、`/admin/catalog-cli/tracking/inquiry-summary`。过滤字段使用下划线形式，ads 可为逗号串或重复的 ads[]。参见 [CLI 用法](../packages/cli/README.md) 和 [12 项评审输入](../packages/cli/examples/inquiry-tracking-v2.json)。

采集使用既有 Store 请求体上限 32 KB 和频率限制。可传单条、数组或 `{ "events": [...] }`，每批 1–25 条。成功 202 仅确认收到的条数。非法数据整批 400 INVALID_BEHAVIOR，环境不符 403 FORBIDDEN，写入失败 503 BEHAVIOR_UNAVAILABLE。预览、DNT、GPC、来源不符或停采时忽略。站点取 ANALYTICS_STOREFRONT_ORIGIN 或 STOREFRONT_URL。采集必须遵守站点同意设置，客户端仅在获准后发送，失败不能阻塞联系。

```json
{
  "environment":"test", "event_key":"operation-1", "event_name":"inquiry_click",
  "occurred_at":"2026-12-21T10:02:00+08:00", "sequence":3,
  "landing_page":"/custom365d", "page_path":"/products/ring",
  "page_version":"v2", "component_id":"floating_contact_widget",
  "channel":"whatsapp", "target_type":"direct_chat", "action":"click",
  "visit_kind":"ad", "ad_account_id":"10001", "ad_id":"20001"
}
```

示例省略内部标识，单独发送只能确认一次动作。实际采集加站内匿名键 `anonymous_id` 和独立的 `session_id`（推荐随机 UUID），不传客户、购物车、身份映射、地址、原始 URL、链接目标或正文。事件键在一次操作所有监听与重试中复用，第二次主动点击换键。只传安全短标识，允许字母、数字、下划线和连字符。路径仅传公开的站内路径，后端剥离查询参数和片段，拒绝敏感路由、编码及自由文本。冲突重试只增加 duplicate_count。无需向现有 GA4 或 Meta 再投递。

## Stage 2 约定

- 每次访问首先发 page_view。新广告、自然回访或空闲 30 分钟换会话。sequence 在同次访问严格递增，每条携带当次落地页与来源快照。自然到站明确传 visit_kind=organic 并清空广告字段。不同页保留当前 page_path。排除自动跳转和重定向。后端可直接用第二个不同的 page_view 派生跨页，亦支持 next_page。
- 首屏证据用 module_view 的 component_id=first_screen，后续模块使用各自稳定编号。前台可见面积至少 50% 且连续 1 秒才发，后台中断重新计时。仅靠悬浮按钮或无序记录不能判定首屏。后台计时及实际 DOM 去向需要 Stage 2 浏览器验证。
- 由现有 contact 派生 inquiry_click 或 contact_other，按真实去向填 target_type。只有 click + direct_chat + sms、whatsapp、instagram、messenger 之一计入。直播、视频、主页、复制、面板、电话、邮件及未知去向单列。优先复核 StatementVideo 与 TrackedContactLink。后端不接收自行申报的有效性。
- 只读汇总以首次到站为准，计入该会话截至 as_of 的动作，允许跨查询终点。复访窗口暂取前 90 天，历史不足归未知。查询终点在最近 60 分钟内、会话仍活跃或最近 60 分钟收到延迟超过 60 分钟的动作，标记暂定。刷新重算。实际匿名键 TTL 未确认，默认返回 null，不延长现有标识寿命。

## 覆盖、归因和回退

每个环境独立设置 D4U_INQUIRY_SETTINGS，下面仅为隔离样例，生产起点需在确认真实采集后填写。缺省不声明覆盖，输出 unavailable。断档由运维按实际区间登记。覆盖起点随保留或删除后的可查范围调整。匿名键有效期以站点实际配置为准。服务端优先匹配账户与广告编号，仅在已核验的 UTM 三元组唯一时补齐缺失编号。标签冲突单列，未匹配或自然到站不会继承历史广告。

```json
{
  "available_since":"2026-12-21T00:00:00+08:00",
  "anonymous_ttl_days":null,
  "gaps":[{"from":"2026-12-22T01:00:00+08:00","until":"2026-12-22T01:10:00+08:00"}],
  "bindings":[{"utm_source":"ig","utm_medium":"paid","utm_campaign":"rings","ad_account_id":"10001","ad_id":"20001"}]
}
```

用 D4U_INQUIRY_DISABLED=true 暂停新采集并登记断档。可回退应用及 CLI，迁移 down 保留独立表，不修改历史和原生表。此次未发布，未核实线上版本、生产覆盖或生产标识寿命。

## 隔离验收记录

在 apps/backend 执行 `node --test tests/inquiry-tracking-v2.pg.cjs`。测试自动创建仅 Unix socket 可用的 PG17 临时库，重复执行迁移，结束后清理。另用空库连续执行两次 Medusa 迁移验证自动发现。输入和输出断言均保存在测试文件中。

| 用例 | 输入与本地实测 |
|---|---|
| 01 | 8 类其他操作各 1 次，短信和 WhatsApp 合计 2 次、1 人 |
| 02 | 双监听、并发重试和再次主动点击，2 次、1 人，重复 3 次 |
| 03 | 两日两广告各 20、21 人，总计 40 人、持续 16 人、点击 3 次、点击 1 人，2.5% |
| 04 | A 进入详情后点击，B 和自然回访各 0 次，另有 1 条来源冲突单列 |
| 05 | 首屏、同页、跨页各 1 人，缺序与无可见证据合计未知 2 人，刷新与后续浏览不增深度 |
| 06 | 复访四组各 1 人，无键 2 次动作，已知点击 5 次、点击 4 人 |
| 07 | 205 → 206，重试仍 206。终点到站、区间前到站和异环境均排除，额外跨终点动作计入 |
| 08 | 完整空段为零，缺起点、断档和暂定主值为空。越权 403，错误筛选 400。离线 CLI 网络拦截测试通过 |
| 09 | Instagram 主页、私信、未知和直播各 1 次，仅私信计入 |
| 10 | 原始清单 3 页 × 4 项，共用按钮 1 次，重复 1 次，无投递或身份明细 |
