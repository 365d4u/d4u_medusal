# R2 媒体直传与缓存

浏览器只向业务 API 发送 JSON，使用短期 PUT URL 将成品直接上传至 R2。图片签名有效 300 秒，MP4 为 900 秒。浏览器只显式设置 `Content-Type`，由浏览器按 Blob 自动生成已签名的 `Content-Length`。桶 CORS 保持现有三个来源 `https://madmin.365d4u.com`、`https://www.365d4u.com`、`https://medusa.365d4u.com`，允许 PUT 和 GET，请求头只放行 `Content-Type`。

后端校验票据和长度，通过 Range 读取图片前 32 字节或视频前 12 字节验魔数，用 ETag 条件复制到正式键并替换 MIME 和缓存元数据，随即删除暂存。每张票据只对应一个正式键。复制后删除失败可在票据有效期内重试 complete。客户端只保存 complete 返回的正式 URL。

## R2 生命周期

在公开桶分别添加四条按前缀匹配的对象过期规则，保留期设为 **1 天（24 小时）**。这些规则兜底处理浏览器中断、重复 PUT 或删除失败的孤儿对象。

- `c365/medusa/pending-media/`
- `c365/medusa/pending-video/`
- `test_c365/medusa/pending-media/`
- `test_c365/medusa/pending-video/`

切勿给上级 `medusa/` 或整个桶设置同样的过期时间。对公开域名阻断上述暂存路径并绕过缓存，浏览器使用账号的 R2 S3 端点上传。

## 边缘缓存

建议对 `img.3654u.top/c365/*` 的正式图片、视频 GET/HEAD 启用边缘缓存，排除暂存前缀、错误响应及私有资源。尊重源站的 `Cache-Control: public, max-age=31536000, immutable`，保留视频 Range 支持。替换文件时使用新键，避免覆盖已有 URL。测试前缀独立配置。预签名 URL、票据和 API 响应禁止缓存或写入日志。

## 评价与问答配额

图片与视频 prepare 共用每客户 25 次/10 分钟的限制，另有每客户 100 次和每 IP 200 次的 24 小时固定窗口，分别由 `REVIEW_MEDIA_CUSTOMER_DAILY_LIMIT`、`REVIEW_MEDIA_IP_DAILY_LIMIT` 正整数调整。complete 单独限每客户 25 次/10 分钟。按现有 `REDIS_URL` 共享计数，故障时使用进程内计数。由可信代理覆盖转发头，并将实际代理地址列入 `CUSTOMER_AUTH_TRUSTED_PROXIES`，避免所有用户共用代理 IP 配额。

R2（包括默认配置）及生产环境的 `POST /store/review-media` 在读取二进制前返回 `410 DIRECT_UPLOAD_REQUIRED`。仅非生产本地测试或非生产 COS 显式设置 `ALLOW_REVIEW_MEDIA_RELAY=true` 时保留旧处理逻辑。前台和后台 BFF 应一并停用旧媒体中转入口。
