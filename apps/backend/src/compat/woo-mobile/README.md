# Woo Mobile 兼容终端

本目录把外部 Woo Mobile 客户端的发现、配对、订单提交和查询请求转换为 Medusa 无头服务调用。客户端协议、鉴权和响应格式在此维护。兼容层可调用共享服务，业务模块不导入本目录。移动端搜索条件由 `order-routes.ts` 传给共享的 `WooRepository`。

仅当 `WOO_MOBILE_ENABLED=true` 时启用。关闭后移动端专属请求返回 404，共享订单 GET 仍由原 Woo 服务处理。开启时，`readWooOrders` 优先保留原服务凭据的读通道。

## HTTP 接入

Medusa 按 `src/api/<路径>/route.ts` 注册路由。下表的方括号表示动态路径段。主中间件文件 `src/api/middlewares.ts` 在 `DELETE /auth/session` 之后、`/wp-json/cus365d/v1/*` 解析器之前用一行 `...wooMobileMiddlewares,` 挂载六条配置。写请求先检查开关，再解析 XML、表单或 JSON。

| 方法 | 路径 |
| --- | --- |
| GET, POST | `/wp-login.php` |
| GET, POST | `/xmlrpc.php` |
| GET, POST | `/wp-admin` |
| GET | `/wp-admin/admin-ajax.php` |
| GET, POST | `/wp-admin/authorize-application.php` |
| GET | `/wp-json` |
| GET | `/wp-json/wp/v2/users/me` |
| GET, POST | `/wp-json/wp/v2/users/me/application-passwords` |
| DELETE | `/wp-json/wp/v2/users/me/application-passwords/[uuid]` |
| GET（共享）, POST | `/wp-json/wc/v3/orders` |
| GET（共享）, POST, PUT, DELETE | `/wp-json/wc/v3/orders/[id]` |
| GET | `/wp-json/wc/v3/orders/[id]/notes` |
| GET | `/wp-json/wc/v3/products` |
| GET | `/wp-json/wc/v3/reports/orders/totals` |
| GET | `/wp-json/wc/v3/settings/general` |
| GET | `/wp-json/wc/v3/settings/wc_admin` |
| GET | `/wp-json/wc/v3/settings/wc_admin/[id]` |
| GET | `/wp-json/wc/v3/system_status` |
| GET | `/wp-json/wc-admin/onboarding/tasks` |
| GET | `/wp-json/wc-analytics/leaderboards` |
| GET | `/wp-json/wc-analytics/leaderboards/products` |
| GET | `/wp-json/wc-analytics/reports/orders/stats` |
| GET | `/wp-json/wc-analytics/reports/products` |
| GET | `/wp-json/wc-analytics/reports/revenue/stats` |

旧服务的 `GET/POST /wp-json/cus365d/v1/get_order_status` 和 `POST /wp-json/cus365d/v1/auto_create_order` 独立保留，不受移动端开关控制。建单仅允许生产配置的 CRM 工作节点调用，其他来源返回 410。

## 退役

1. 关闭开关，验证旧服务仍能读取订单列表和详情。同步移除部署配置中强制启用开关的设置和检查。
2. 将两条共享路由改为仅导出 `lib/woocommerce-http` 的 `wooHandler('list')` 和 `wooHandler('detail')` 作为 GET。删除表内其余移动端路由，保留 `cus365d/v1` 与其解析器。
3. 从主中间件移除导入及展开行。同步移除 `scripts/staging_host.py` 和 `scripts/deploy-test.py` 中移动端源码与编译产物预检，调整部署测试。
4. 删除本目录和 `apps/backend/tests/woo-mobile.test.ts`，重新构建并运行后端与部署测试，确认旧服务凭据及自定义单隔离仍生效。
