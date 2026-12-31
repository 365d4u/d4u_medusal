---
name: d4u-lp
description: 365D4U 营销落地页 AI Work 双模式入口与模式 A（3 分钟 JSON 积木快拼落地页）SOP：用 d4u lp blocks / compose / check / preview 快速拼装受 Schema 校验的品牌壳落地页。
---

# 365D4U 营销落地页 SOP（双模式路由 + 模式 A：JSON 积木快拼）

## 双模式路由

1. **模式 A（常规活动/投放页 — 90% 场景，走本 Skill）**：复用现有 11 块标准积木（24 个变体），通过 JSON 配置 (`apps/lp/src/content/pages/<slug>.json`) 在 3 分钟内拼装新落地页，自动继承锁死的官方 365D4U 品牌壳（官方 Logo + 受控 Header + 统一 Footer + 1:1 官网同款 `Message Us` 悬浮插件）。
   - 标准积木含：`hero`、`trust-bar`、`process-steps`、`media-gallery`、`material-compare`、`reviews-grid`、`estimator-cta`、`faq-accordion`、`closing-cta`、**`product-item`**（`product-grid` / `featured-spotlight` / `compact-carousel`，**Video-First 视频优先**：有合规 `videoUrl` 且 `preferVideo !== false` 时默认直接加载 `<video>` 并按视口智能静音循环播放、离开暂停，`image` 作 `poster` 与无视频商品的静图/悬停副图兜底；支持 `white` / `stone` / `obsidian` 三底色、色点、Klarna/Afterpay 分期轻提示及 `productHandle` 构建期自动水合视频与主图）、**`waterfall-showcase`**（`pinterest-masonry` / `editorial-mosaic`，支持 `white` / `stone` / `obsidian` 三底色、均衡防跳动分列、视口预览视频 + 图文混排、分类 Tab、Load More 与无模糊纯实色 Lightbox）。
2. **模式 B（沉淀全新版图/交互积木样式 — 走 `d4u-lp-block` Skill）**：当现有积木和 `variant` 无法满足新创意版图时，切换到 `d4u-lp-block` Skill，用 `d4u lp block scaffold <block-id>` 开发并注册新标准积木。

## 安全与边界红线

- 模式 A 仅修改 `apps/lp/src/content/pages/<slug>.json`（及必要时 `apps/lp/public/images/`）；严禁触碰 `apps/web`、`apps/admin`、`apps/backend` 或三大支付页。
- AI 仅负责拼装、素材压缩、校验与零追踪预览，**严禁执行生产发布或回滚**（`D4U_ACTOR_MODE=ai` 硬拦截 `AI_PUBLISH_FORBIDDEN`）。
- 严禁手写第三方像素 `<script>`、硬编码密钥、`backdrop-blur`、`fixed bottom-0` 悬浮底栏、或文案中出现技术/云厂商词。

## 模式 A：3 分钟 JSON 积木快拼标准流程

1. **查看可用积木与变体**：
   - 运行 `d4u lp blocks --json` 查看全部标准积木 ID、支持 `variant` 及说明；
   - 或在本地预览打开 `/lp/_catalog/` 直接浏览所有积木实时效果并一键复制 JSON 片段。
2. **检查现有页面避免冲突**：
   - 运行 `d4u lp list --json`，确认 `<slug>` 未被占用（须匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$`）。
3. **一键生成受校验的 JSON 拼装页**：
   - 运行 `d4u lp compose <slug> --preset custom-jewelry|pinterest-lookbook|blank --json`；
   - 在 `apps/lp/src/content/pages/<slug>.json` 中按需求调整 `shell.headerMode`（`minimal` 默认转化模式 / `standard` 官网标准导航模式）、`shell.showMessageUs` 与 `blocks[]` 数组。
4. **图片、视频与素材规范**：
   - 新增图片先经 `d4u media compress <文件> --profile catalog --out ./compressed --json` 压缩后上传官方 R2（`https://img.3654u.top/...` 或 `https://img.365d4u.com/...`），或使用 `apps/lp/public/images/` 本地矢量素材。
   - **商品积木选品与 Video-First 规范**：`product-item` 选品优先挑选官网已有实拍视频的商品并填入 `videoUrl`（默认 `preferVideo: true`，`image` 作 `<video poster>` 与回退主图）；若提供 `productHandle`，构建期 `hydrateLpProductItems` 会自动拉取主站 `cover_video_url` / `video_url` / `metadata` 视频字段并优先生效。视频地址必须走白名单（`https://img.3654u.top/*`、`https://img.365d4u.com/*`、`https://media.365d4u.com/*` 或 `/lp/videos/*` 的 `.mp4` / `.webm`），播放器统一挂载 `data-track-id="lp_video_player"`。
   - 所有 CTA 跳转必须使用同域相对路径（`/product-category/high-custom`、`/contact?...`、`/shop`、`/product/<handle>` 或 `?contact=1` 呼出 `Message Us`）并配齐 `ctaId` / `event` / `trackId`。
5. **强 Schema 校验与静态构建**：
   - 运行 `d4u lp check <slug> --json`，确保 Zod Schema 校验、静态护栏、`astro check` 与 `astro build` 全部通过（0 违规）。
6. **生成零追踪预览并交真人确认发布**：
   - 运行 `d4u lp preview <slug> --dry-run --json` 获取零追踪预览地址，在 1440px 桌面端与 393px 移动端检查排版、`Message Us` 与无溢出后，交付以下真人命令给老板/运营确认：
     - 真人发布：`d4u lp publish <slug> --confirm`
     - 真人回滚：`d4u lp rollback --to <ref> --confirm`
