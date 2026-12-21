# Flow 订单详情

## 发布和验收

本次只需部署 apps/backend，官网无数据库迁移和前端变更。确认 Flow 端专用接口已启用后，在 Medusa 后端通过密钥管理配置 FLOW_STUDIO_ORDERS_TOKEN 并重启后端。不要加入 NEXT_PUBLIC_、前端配置、日志或 Git。Flow 只保存服务密钥的 SHA-256 摘要。旧列表接口返回格式不变。

验收时登录测试账号，进入 Custom Orders，检查测试件 03 的两张 3D 示例图、两笔付款与 850 美元余额，06、07 的 TEST-ONLY 模拟运单。演示明细单独保存，不代表实际收款或发货。回退时移除该变量并重启服务即可恢复旧版摘要。

登录已验证邮箱的账号，在 Custom Orders 的 Orders placed with your advisor 中点击订单。无阶段素材时只显示现有预览图。检查不同阶段的进度、刷新、返回列表，以及没有金额和物流信息时的提示。此页只读，设计确认和付款继续联系顾问处理。

## 官网读取方式

- 页面位于 /account/custom-orders/studio/[orderNo]。
- 官网 GET /account/api/studio-orders/detail?order_no=CD001 转发给 GET /store/account/orders/studio/detail?order_no=CD001。只接受一个订单号，返回 { order: StudioOrderDetail }，字段定义见 packages/contracts/src/studio-order.ts。
- 后端从已验证会话取得邮箱，使用 Bearer 服务凭据 POST 到 Flow /api/integrations/storefront/studio-orders。请求体只发送 email，详情附加 order_no。Flow 对整个邮箱检查客户归属，官网返回前复查会话。多客户冲突返回 409，目标不存在或同号官网原生定制单返回 404。只有未配置凭据时使用旧 /en_products 接口，专用接口报错时不会自动回退。
- 进度按 STATU_TS 映射，缺少状态文案时参考 Product Stage。进度表示当前阶段，不能证明各阶段已经审核。预览图沿用列表逻辑，不能作为设计稿或成品图。
- TOTAL PRICE、ALREADY PAID 为美元主单位，官网返回整数美分。总价大于零且已付金额明确时才显示余额，最低为零。不会把汇总金额拆成付款流水。

## 详情数据

Flow 专用接口返回可用的分阶段时间、逐笔收款和物流明细。每个订单仅展示明确发布到 new_storefront_order_extras.published_media 的素材。所有字段均可缺省。由 apps/backend/src/adapters/flow-studio-orders.ts 过滤和转换。

各阶段附件沿用每个 product 对象上的以下字段。每项为 URL 字符串或含 url 属性的对象，数组每组最多展示 24 个不同附件。仅接受 https://img.365d4u.cn 上的 JPG、JPEG、PNG、WebP、GIF、AVIF、MP4、MOV、WebM、M4V 文件。视频实际播放依赖浏览器支持的编码。

| 字段 | 展示区域 |
| --- | --- |
| flat_design | 设计稿 |
| 3d_design | 3D 图 |
| wax_mold | 蜡模 |
| silver_mold | 铸造 |
| polish_mold | 抛光 |
| finished_image | 成品 |
| extra_shot | 其他图片或视频 |

新增可选对象 storefront_detail，放在对应 product 上。以下为约定示例，非实际订单。时间使用 YYYY-MM-DD 或带时区的 ISO 8601 时间戳。stage_updates 可用键为 sketch、cad、production、ready、shipping、delivered。payments 只传已成功收款的正数美元金额和实际时间，汇总仍取上面的两个金额字段。物流只展示承运商、单号及日期，不接收第三方跳转链接。

```json
{
  "flat_design": ["https://img.365d4u.cn/example/sketch.jpg"],
  "3d_design": [{ "url": "https://img.365d4u.cn/example/cad.mp4" }],
  "storefront_detail": {
    "stage_updates": { "sketch": "2026-01-02", "cad": "2026-01-05T08:30:00Z" },
    "payments": [{ "amount": "50.00", "paid_at": "2026-01-01T14:00:00Z" }],
    "shipment": {
      "carrier": "Example Express",
      "tracking_number": "EXAMPLE123",
      "shipped_at": "2026-02-01",
      "estimated_delivery": "2026-02-05"
    }
  }
}
```
