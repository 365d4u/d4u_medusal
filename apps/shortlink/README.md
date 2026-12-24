# 365D4U 短链服务

独立 Node.js 进程，只依赖 `pg`，无需加载 Medusa。主机名为 `s.365d4u.com`，默认只在本机监听。运行时连接池最多 4 条连接，统计写入异步执行，同时待写超过 64 条时丢弃新增统计。统计用于估算访问量，不能作为送达或订单状态依据。

## 环境变量

| 名称 | 默认值及用途 |
| --- | --- |
| SHORTLINK_HOST | `127.0.0.1` |
| SHORTLINK_PORT | `3020` |
| SHORTLINK_DATABASE_URL | 回退到 `DATABASE_URL`，两者至少配置一个。使用已有 PostgreSQL 的独立角色 |
| SHORTLINK_API_TOKEN | 机器接口专用随机密钥。为空时管理接口一律返回 503 |
| SHORTLINK_ALLOWED_HOSTS | 额外允许的 HTTPS 主机名，逗号分隔，精确匹配，不含路径、通配符和端口。默认放行 `*.365d4u.com` 的 HTTPS 标准端口 |
| SHORTLINK_ALLOWED_ORIGINS | `https://www.365d4u.com`，逗号分隔的 HTTPS origin，不含路径、凭据、通配符 |
| SHORTLINK_PUBLIC_BASE_URL | 默认 `https://s.365d4u.com`，可附加公开路径前缀，如 `https://testmedusa.365d4u.com/s` |
| SHORTLINK_FALLBACK_URL | `https://www.365d4u.com/track/expired`，运维指定的可信 HTTPS 页面 |

公开基础地址必须使用 HTTPS，末尾的单个 `/` 会自动去除。路径每段仅允许英文字母、数字、下划线和连字符。禁止凭据、查询串、片段、空路径段、点段和百分号编码。`SHORTLINK_ALLOWED_ORIGINS` 和后端的 `SHORTLINK_API_URL` 仍只接受纯 origin。

配置 `SHORTLINK_PUBLIC_BASE_URL=https://testmedusa.365d4u.com/s/` 后，创建及列表接口返回的短链形如 `https://testmedusa.365d4u.com/s/p/Ab12Cd34`，同样适用于 `pay` 和 `g`。反代仅向公网开放这三个命名空间的 GET/HEAD 跳转，可保留或剥离 `/s` 前缀。管理接口和健康检查仍在内网根路径 `/api/links`、`/health`。启用前先更新 Medusa 的进度短链校验，否则旧版只接受根路径下的 `/p/<code>`。

## 本地启动

使用 Node.js 22.22+ 和本地 PostgreSQL 17，以普通用户执行。以下数据库应已在本地创建。测试会自行启动并清理仅开 Unix socket 的临时 PG17，不使用环境中的业务库。若 PG17 未加入 PATH，可设置 `PG17_BIN` 为可执行文件目录。

```sh
cd apps/shortlink
export SHORTLINK_DATABASE_URL=postgresql://127.0.0.1:5432/shortlink_dev
export SHORTLINK_API_TOKEN="$(openssl rand -hex 32)"
npm ci
npm run migrate
npx tsc --noEmit
npm run build
npm test
npm start
```

迁移可重放。`Migration20261224052401` 新增可空的 `title` 并扩展原短码约束，回滚保留现有短码、备注和统计。生产用迁移角色执行一次，运行角色仅需对短链表 SELECT、INSERT、UPDATE，对点击表 INSERT 及其序列 USAGE。生产包包含 `dist/`、`scripts/`、`sql/` 和两个 npm 清单，构建后可用 `npm ci --omit=dev` 安装运行依赖。

## API 与进度链接

- 本机 `GET /health` 探测数据库和短链表。公开 `GET|HEAD /:namespace/:code` 返回 302。有效链接在跳转时再次校验目标 origin。失效、吊销、格式非法和不存在均回退。HEAD 与常见预览 UA 计入 bot，点击表只记录固定分类，不写 IP、原始 UA、来源页或请求参数。
- 管理接口统一使用 `X-Shortlink-Api-Token`，JSON 上限 32 KiB。`POST /api/links` 必填 `target_url`，可选 `namespace`（默认 p）、`ttl_days`（默认 90，1 到 365 的整数）、`entity_type`、`entity_ref`、`created_by` 和全局唯一 `idempotency_key`。可选 `title`（最多 512 字符）、`custom_code`（`^[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}$`，留空生成 8 位随机码）。同一命名空间内重复短码返回 409 `SHORT_CODE_TAKEN`。同一键对应不同目标、命名空间或指定短码返回 409 `IDEMPOTENCY_CONFLICT`。同一键重试返回最初的记录和 200，不延长时效或恢复已吊销的链接。需要新链接时请使用新键。业务标识使用不含个人信息的内部编号。
- `GET /api/links` 可按 `namespace`、`status`（active、expired、revoked）、`q`（不区分大小写，搜索 code、title、target_url、entity_ref）筛选。返回 `{links,count,limit,offset}`，默认每页 20 条，最多 100 条，按创建时间倒序。列表含点击次数、机器人点击次数、最后点击时间和敏感目标链接。
- `GET /api/links/:namespace/:code` 返回状态及统计，bigint 计数为十进制字符串。`POST /api/links/:namespace/:code/revoke` 吊销一条。`POST /api/links/revoke-by-entity` 接收 `entity_type` 和 `entity_ref`，返回本次吊销数量。
- Medusa 使用独立的 `ORDER_PROGRESS_LINK_TOKEN`，在 `x-order-progress-token` 请求头鉴权。`POST /internal/order-progress-links` 接收同客 1–20 件的 `items`，每件用统一订单 `order_id` 或 `order_no` 定位，按 ID 可填写 `amount_cents`，兼容旧字段 `next_amount_cents`（0 为纯确认），可选 `focus_stage` 和受控的 `milestone_label`。顶层可传 `ttl_days`、`created_by`、`create_short_link`。兼容原单件 `product_no` 免付请求。返回的 `id` 用于 `POST /internal/order-progress-links/:id/revoke`。新单号、原订单号和历史产品号均可检索。多个订单匹配时，请用 `order_id` 指定订单。长链前缀取自 `STOREFRONT_PUBLIC_ORIGIN`，默认官网 HTTPS origin。
- 在后端设置 `SHORTLINK_API_URL=http://127.0.0.1:3020`（跨主机使用私网 HTTPS origin）和相同的 `SHORTLINK_API_TOKEN` 后默认同时生成短链，实体为 `order_progress_link` 和链接 ID。吊销时按此实体同步撤销短链，如返回 `SHORTLINK_REVOKE_FAILED`，长链已失效，重试同一吊销请求即可。未配置或显式传 false 只返回长链。短链调用失败时默认降级为长链，显式传 true 则返回 502 和 `SHORTLINK_CREATE_FAILED`，不激活令牌。超时 5 秒，禁止跟随重定向。
- **撤销访问权限必须吊销 Medusa 的进度令牌。** 单独吊销短链无法使已经打开过的长链失效。进度令牌仅存 SHA-256 摘要。短链表的 target_url 包含完整长链，进度子项和批次表含支付卡令牌。限制表、备份及日志访问，不记录请求体、响应体和跳转地址。
- 进度链接依赖 `Migration20261224052400`。发链时保存统一客户编号、订单 ID 和当时的累计实付。客户合并、冻结、邮箱授权变更或余额变化后，原链接会重新校验。需要重新发链时，先核对客户归属和待付金额。
- 确认后沿用 `/pay/[token]`。支付卡保留 `flow_order_milestone` 类型，订单字段为 `order_id` 和 `order_no`。结算时按每件的确认金额写入 `d4u_order_payment_link` 并更新 `d4u_order` 的累计实付。多件合付的退款接口没有逐件拆分参数，仅支持整笔退回。
- 进度页面通过 Store 发布密钥和 JSON `{"token":"pt_…"}` 调用 `POST /store/track/resolve`，不需要客户登录。200 active 通过 `items` 展示每件的六步状态和四类素材。`POST /store/track/confirm` 接收 `token` 和 `mode`（`single` 需单元素 `item_ids`，`all` 覆盖全部未付项），有款项时返回相对路径 `payment_url`，收到 `PAYMENT_PENDING` 时先核对原卡。200 expired 与 404 not_found 引导使用下单邮箱登录官网查看永久记录。页面也应设置 no-store 和 no-referrer，屏蔽埋点和访问日志中的 token。后端每 IP、每令牌各限 30 次/分钟，按实际反代设置 `CUSTOMER_AUTH_TRUSTED_PROXIES`，仅信任明确的反代 IP。

## Admin 接口与权限

- `GET /admin/order-progress-links/orders?customer_no=CUS…` 使用 `custom-orders` 权限。返回根客户、`can_collect` 和同家族可推进的定制单，`preview_url` 优先展示最新可见阶段图片。单价、总额、累计实付、剩余和建议下一阶段金额均用十进制美分字符串，未定价时差额为 null。
- `POST /admin/order-progress-links` 支持 `{"items":[{"order_id":"ORD_A","amount_cents":30000},{"order_id":"ORD_B","amount_cents":20000},{"order_id":"ORD_C","amount_cents":0}]}`。新金额字段使用整数，和旧字段二选一。跨客返回 400 `CROSS_CUSTOMER_NOT_ALLOWED`。进度读模型中的 `items[].amount_cents`、`summary.total_amount_cents` 和 `summary.remaining_amount_cents` 也是整数美分。仅正数开卡，正实付使草稿订单转为 active。
- `GET /admin/short-links` 与机器列表接口使用相同参数和分页，允许 `short-links` 或 `custom-orders`。写操作需要 `short-links`，超管默认拥有。员工审计记录方法、路径模板和结果，省略令牌与目标。
- `POST /admin/short-links` 使用 `g`（默认）或 `pay`，接收上述目标、备注、自定义码、有效期、实体标识和幂等键，创建人来自当前员工。账单优先使用显式幂等键，缺省使用 `entity_ref`，再回退到 `target_url`。短链管理不直接签发 `p`。
- `POST /admin/short-links/:namespace/:code/revoke` 在 `p` 下先吊销本地进度令牌，再停用跳转。若短链服务不可用，重试同一路径即可。

## systemd 示例

以下供 Server & Deploy Lead 参考。用独立低权限账号运行，环境文件仅对受信任人员可读，应用目录只读。部署前由运维核对 Node 路径、证书、密钥和防火墙。

```ini
[Unit]
Description=365D4U short links
After=network-online.target

[Service]
User=shortlink
Group=shortlink
WorkingDirectory=/srv/shortlink/current
EnvironmentFile=/etc/shortlink.env
ExecStart=/usr/bin/node --max-old-space-size=64 dist/main.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

## Nginx 示例

仅代理公开跳转，机器管理及健康检查留在内网。不要在网关、CDN 或 APM 上缓存跳转或落盘短码、IP、UA、目标地址。下面用原始 URI 代理，请求中的参数不参与选址。

```nginx
server {
    listen 443 ssl;
    server_name s.365d4u.com;
    ssl_certificate /etc/letsencrypt/live/s.365d4u.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/s.365d4u.com/privkey.pem;
    access_log off;
    location ^~ /api/ { return 404; }
    location = /health { return 404; }
    location / {
        limit_except GET { deny all; }
        proxy_pass http://127.0.0.1:3020;
        proxy_set_header Host s.365d4u.com;
        proxy_set_header X-Shortlink-Api-Token "";
        proxy_set_header X-Forwarded-For "";
        proxy_set_header X-Real-IP "";
        proxy_set_header Referer "";
        proxy_set_header Cookie "";
        proxy_set_header Authorization "";
        proxy_cache off;
        proxy_redirect off;
    }
}
```
