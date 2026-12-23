# Woo 全局政策回放

2026-12-24 通过本机 Biz 对 `billing_woocommerce_db.wp_options` 执行只读查询。按 UTF-8 字节数与数据库返回的 SHA-256 逐项比对，7 项全部匹配。查询如下。

```sql
SELECT option_name, LENGTH(option_value) bytes, SHA2(option_value,256) digest, option_value
FROM wp_options WHERE LEFT(option_name,10)='wc_global_' ORDER BY option_name;
```

| Woo 键 | 原值字节数 | 内容 |
| --- | ---: | --- |
| wc_global_faqs | 4944 | FAQS、188 字节说明、14 组问答，含付款、材质、物流、联系方式 |
| wc_global_process_details | 2950 | 标准及优先订金方案，全款免预览直接生产 |
| wc_global_process_details_for_flash_sale | 2647 | 闪购订金及全款流程，全款也有 4 天设计预览 |
| wc_global_process_details_for_full_custom | 1404 | 高定四次付款、设计、3D、开模、生产及每周视频更新 |
| wc_global_process_details_for_semi_deposit | 2647 | 半定制流程，与闪购原文逐字相同 |
| wc_global_refund_returns | 2286 | 取消与退款、保修维修、重镀、丢件责任四部分 |
| wc_global_shipping_policy | 3883 | 美国三档与非美国两档运费、签收、清关及地址限制 |

`apps/backend/scripts/woo-global-policies.json` 去除键名前缀 `wc_global_`，6 个 HTML 字符串原样保存。FAQ 按 PHP 序列化字节长度解码，保留 title、description，items 按原索引 9 至 22 的顺序转为 JSON 数组。高定原文的 `$xx`、5 年有限保修与 1.5 年免费维修、Instagram、电话及 SUPPORT@CUSTOM365D.COM 均保留。无脚本、href 或 src。页面仅输出 React 文本节点，不生成外链。

## 读取与显示

后端 `GET /store/legacy?action=global_policies` 每次通过 legacyContent 按 key 查第一条有效记录，直接返回 payload，缺失返回 `{}`。该分支在商品目录缓存前返回。Web 沿用 300 秒再验证周期，回放后首次请求可能仍命中旧缓存，待后台刷新后复查。

标品保留 Description & Details 和 Specifications 原有显示条件、顺序、展开状态与全部样式，随后沿用原折叠样式呈现 Process Details、Shipping Policy、Refund & Returns、FAQs。闪购和半定制选用对应流程，缺失时回退通用流程。FAQ 保留说明与 14 组完整问答。退款小标题和嵌套运费列表按原文顺序转为安全文本块。

高定路由与组件保持主分支原样，不挂载标品手风琴。Reviews 首位，How to Start、FAQ 和评论隐藏逻辑不变。原高定 FAQ 已有 5 条精选问答，并会从全局 FAQ 去重后追加最多 4 条。因此若同步前全局记录为空，同步后高定 FAQ 面板会按既有逻辑显示 9 条。此处未禁用既有数据消费。

## 仅供 Server & Deploy Lead 执行

发布包含此提交的 backend 与 web 后，在 165 当前版本目录使用服务运行环境的 Node 22 和有对应环境文件读取权限的账户。先确认目标库、留存原记录备份。原 `import-storefront-parity.ts` 会改商品、变体、价格和目录开关，保留 test 限制。以下专用脚本无迁移，无 Medusa 启动，默认离线校验固定 SHA-256。

```sh
cd /var/www/d4u_medusa/apps/backend && node scripts/sync-global-policies.cjs --dry-run
```

确认 fields 为 7，faqs 为 14。正式写入仅允许 BUSINESS_ENVIRONMENT=production 且 DATABASE_URL 非空。单条 SQL 使用有效 key 的部分唯一索引，冲突时仅在 JSONB 不同时更新 payload 和 updated_at，不更改已有 id 或软删除记录。重复运行返回 unchanged。若线上已有人工编辑，回放会替换该 key 的整个 payload。

```sh
cd /var/www/d4u_medusa/apps/backend && node --env-file=.env scripts/sync-global-policies.cjs --apply --allow-production
```

验活通过本机后端端口读取完整 JSON，与快照深比较，成功打印 7 fields, 14 FAQs。密钥由 Web 环境文件加载。

```sh
cd /var/www/d4u_medusa/apps/backend && node --env-file=../web/.env.production -e 'fetch("http://127.0.0.1:9055/store/legacy?action=global_policies",{headers:{"x-publishable-api-key":process.env.MEDUSA_PUBLISHABLE_KEY},signal:AbortSignal.timeout(10000)}).then(async r=>{if(!r.ok)throw Error(String(r.status));const p=await r.json();require("node:assert/strict").deepEqual(p,require("./scripts/woo-global-policies.json"));console.log(Object.keys(p).length,"fields,",p.faqs.items.length,"FAQs")})'
```

打开有规格的标品，核对 Specifications 及四项政策、14 条 FAQ 和对应流程。有描述时另有独立 Description & Details。高定页核对 Reviews 首位、How to Start、FAQ、无 Comments、无标品政策手风琴。此处命令仅供交接，开发阶段未连接生产或测试库。
