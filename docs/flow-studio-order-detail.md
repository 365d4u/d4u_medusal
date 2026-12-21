# Flow 订单详情

## 发布和验收

个人中心的 Products 入口和页面由 apps/web 提供。列表和详情统一使用现有的 /en_products，无需配置专用密钥、修改 fsapi 或迁移数据库。仅保存在 Flow 扩展表中的演示数据不会自动出现在官网。

登录已验证邮箱的账号，在 My Orders 下方的 Products 中点击产品。无阶段素材时只显示现有预览图。检查不同阶段的进度、刷新、返回列表，以及没有金额和物流信息时的提示。此页只读，设计确认和付款继续联系顾问处理。

## 官网读取方式

- 列表位于 /account/products，原 /account/custom-orders?tab=history 自动跳转到新列表。详情保留 /account/custom-orders/studio/[orderNo]，导航选中 Products。
- 官网 GET /account/api/studio-orders/detail?order_no=CD001 转发给 GET /store/account/orders/studio/detail?order_no=CD001。只接受一个订单号，返回 { order: StudioOrderDetail }，字段定义见 packages/contracts/src/studio-order.ts。
- 后端从已验证会话取得邮箱，调用现有 Flow /en_products 接口。先对整批订单检查客户归属，再取单件，返回前复查会话。多客户冲突返回 409，目标不存在或同号官网原生定制单返回 404。原生定制单走原来的入口。
- 进度按 STATU_TS 映射，缺少状态文案时参考 Product Stage。进度表示当前阶段，不能证明各阶段已经审核。预览图沿用列表逻辑，不能作为设计稿或成品图。
- TOTAL PRICE、ALREADY PAID 为美元主单位，官网返回整数美分。总价大于零且已付金额明确时才显示余额，最低为零。不会把汇总金额拆成付款流水。

## 后续数据接入

当前兼容接口的阶段附件为空，未提供分阶段时间、逐笔收款和物流明细。接入时只向官网提供已确认可让客户查看的资料。所有字段均可缺省。由 apps/backend/src/adapters/flow-studio-orders.ts 过滤和转换。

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
