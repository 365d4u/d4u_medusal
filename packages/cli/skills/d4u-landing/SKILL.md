---
name: d4u-landing
description: 用 365D4U 官方 d4u CLI 查询官网配置与公开商品，为广告活动编写、校验和协作预览落地页草稿，刷新商品数据或撤销预览。
---

# 365D4U 广告落地页预览

V1 仅预览，不发布、不修改官网配置或商品状态。官网站点配置、公开商品目录与落地页草稿只通过 365D IAM 授权的 d4u 官方 API 读取。严禁抓取网页、直连数据库或切换未授权备用数据源。不得分享凭据。

先用 `d4u --version` 确认版本至少 0.7.0，必要时用 `d4u upgrade`。通过 `d4u login` 登录并用 `d4u whoami --json` 查看 permissions。遇到 401 停止并提示重新登录。遇到 403 立即停手，按操作提示申请权限。

- 站点配置需要 store-settings 或 landing-edit。
- 公开商品需要 catalog-read 或 products。
- 校验、创建、编辑、刷新和撤销需要 landing-edit。
- 查看草稿与预览需要 landing-preview 或 landing-edit。读取结构也允许 store-settings。

## 从选品到预览

1. 运行 `d4u storefront config --json` 核对站点、地区、币种、语言、导航、品牌样式、前端版本和组件限制。
2. 运行 `d4u catalog list --category-handle pendants --limit 24 --json`，按活动替换分类。用 `d4u catalog get <handle> --json` 核对素材、分类、价格与库存。显式清单用 `--handles` 或 `--ids`，保留顺序并报告 unavailable_reason。只有返回 href 的条目有公开详情。无匹配商品时保留筛选条件与空状态，严禁虚构商品或用 AI 生成假图补位。
3. 运行 `d4u landing schema --json`，按白名单和字段限制生成本地 landing.json。使用唯一 key，只填纯文本和目录确认的标识。Instagram 吊坠广告可先放三款 stories，再放同分类 waterfall 并开启 deduplicate_above。
4. 运行 `d4u landing validate landing.json --json`，按 errors 的 path 和 suggestion 修正问题，向运营说明 warnings。只读校验通过后再预览。
5. 运行 `d4u landing preview landing.json --watch --json`。逐行解析 NDJSON，记录 draft_id、revision、preview_url、expires_at 与 warnings。链接仅供有权限的员工预览。调整本地配置并保存，监听器自动同步。配置有误时保留上版，修复后再保存。Ctrl+C 停止监听。
6. 用 `d4u landing status <id> --json` 核对状态。需要更新商品数据时运行 `d4u landing refresh <id> --json`，核对 product_revision 和 data_as_of。仅在运营明确要求撤销时运行 `d4u landing revoke <id> --json`，所有设备的预览都会失效。

发生 409 REVISION_CONFLICT 时停止写入，先运行 `d4u landing get <id> --json` 核对最新 draft、编辑人和 revision。与运营确认差异并合并、重新校验后，用 `d4u landing preview landing.json --draft-id <id> --revision <n> --watch --json` 恢复，禁止盲目重试覆盖。410 表示已撤销或过期，停止更新并确认是否另建预览。503 时报告数据暂不可用，稍后通过原接口重试。
