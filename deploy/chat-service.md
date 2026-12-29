# 165 独立 Live Chat 发布

使用 GitHub Actions 的 **Deploy production chat-service** 手动工作流。只接受
`365d4u/d4u_medusal` 的 `main` 和匹配远端 HEAD 的 40 位 `expected_sha`。
`target=verify`（默认）只在 Runner 上验证、构建及解包自检，不连 165。
`target=chat-service` 另需 production 环境批准及现有 `PROD_SSH_HOST`、
`PROD_SSH_PORT`、`PROD_SSH_USER`、`PROD_SSH_KEY`、`PROD_SSH_KNOWN_HOSTS`。
与主发布共用并发组，请串行调度。原有三端工作流及 `d4u-actions-deploy`
的目标、主站 current、Web 蓝绿槽保持独立。

## 165 一次性准备

- 确认 Linux x64、Python 3、tar、systemd，以及
  `/data/d4u_medusal/shared/runtime/node-v22.22.2-linux-x64/bin/node` 可用。
  SSH 发布账户须为非 root，可写既有 `/data/d4u_medusal/actions-stage`。
  预建 `/data/d4u_medusal/releases/chat-service`，归发布账户所有，模式 0755，
  允许运行账户 `d4umedusa` 读取及遍历。确认主站 release 清理策略保留这个目录。
- 将 [服务单元](systemd/d4u-chat-service.service) 安装至
  `/etc/systemd/system/d4u-chat-service.service`，由 root 持有，执行 daemon-reload。
  用 visudo 为发布账户单独授权下列两条命令的 NOPASSWD 权限（替换用户名）。
  不要授予任意脚本、解包、写入 unit 或读取线上密钥的 sudo 权限。

  ```sudoers
  DEPLOY_USER ALL=(root) NOPASSWD: /usr/bin/systemctl restart d4u-chat-service.service, /usr/bin/systemctl stop d4u-chat-service.service
  ```

- 将生产配置写入 root 持有的 `/data/d4u_medusal/shared/chat-service.env`（0600），
  对照 [变量表](../apps/chat-service/README.md) 配置 JWT、CRM、私有 R2 和可选功能。
  示例文件含测试值，不能直接上线。保持 `NODE_ENV=production`、
  `LIVE_CHAT_HOST=127.0.0.1`、`LIVE_CHAT_PORT=3410`、
  `LIVE_CHAT_REDIS_URL=redis://127.0.0.1:6389`（如启用 Redis 认证须补充凭据）。
  `LIVE_CHAT_DATABASE_URL` 指向托管 PG 的独立 `/d4u_live_chat`，
  按托管方要求验证 TLS，使用支持 LISTEN/NOTIFY 的会话连接。
  首次启动前检查该库授权和备份，服务启动会自动执行聊天库和 Graphile 迁移。
  不使用 Medusa 数据库。
- 正式 CRM 使用 `CRM_WORKSPACE_ID=1`、`CRM_LIVE_CHAT_ACCOUNT_ID=365d4u.com`、
  `CRM_LIVE_CHAT_DRY_RUN=false`、正式 HTTPS inbox、`CRM_MQ_SYNC_ENABLED=true`、
  `CRM_MQ_PASSIVE_QUEUE=true`，显式填写正式 `CRM_MQ_QUEUE` 和 `CRM_MQ_URL`。
  阿里云共享实例需设置 `CRM_MQ_INSTANCE_ID` 为控制台实例 ID（不是实例名称），
  `CRM_MQ_URL` 使用 `amqps://USER:PASSWORD@BROKER_HOST:5671/crm_customer_events`，
  凭据按 URL 编码后仅注入运行环境。配置实例 ID 后，即使暂未启用同步，
  已填写的地址也必须使用 AMQPS。普通 RabbitMQ 留空或省略实例 ID，握手保持原样。
  沿用 AMQPS 白名单，核实 165 出口可达并有预建队列消费权限。
  消费端用 `checkQueue` 被动检查，不重新声明队列、绑定或死信交换机参数。
- 将 [www 片段](domains/www-chat-api.inc) include 到 www HTTPS server，检查无重复
  location。若经过 CDN，先配置仅信任 CDN 出口段的真实 IP 恢复，禁止信任任意转发头。
  确保 CDN 绕过缓存，票据查询串不入日志。检查 `nginx -t` 后再按上线计划加载。
  确认 CRM 两个源 IP 之外访问回调返回 403，外部无法访问内部 presence 和健康端点。

## 发布和恢复

Runner 在独立目录执行两包 npm ci 和 build，裁剪开发依赖，只交付
`dist`（含共享契约与 SQL）、生产 `node_modules` 和两个包清单文件。
165 只校验 SHA-256、解包至 `/data/d4u_medusal/releases/chat-service/<release_id>`、
原子切换同目录 `current` 软链并重启。没有服务器端依赖安装或编译。

本机 `GET http://127.0.0.1:3410/health` 需同时返回 PG 和 Redis 正常。
重启或健康检查失败会切回上一版本并复检，首发失败则撤链停服。回滚只切换代码，
不会撤销数据库迁移。SSH 意外中断时须检查 current、systemd 状态和健康端点。
首发通过后启用服务开机启动，另行检查 AMQPS 消费及双向消息、SSE 和媒体。
最后在 Medusa 配置 `LIVE_CHAT_API_BASE_URL=https://www.365d4u.com/chat-api`
及与服务相同的 `LIVE_CHAT_JWT_SECRET`。保留当前和上一健康版本，定期清理过期发布及失败暂存包。
