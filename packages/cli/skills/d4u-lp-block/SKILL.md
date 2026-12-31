---
name: d4u-lp-block
description: 365D4U 营销落地页模式 B SOP：当现有标准积木无法满足需求时，按品牌 Token、响应式、埋点与 Zod 契约规范开发并沉淀新版图/新积木组件（d4u lp block scaffold）。
---

# 365D4U LP 新积木开发 SOP（模式 B：`d4u-lp-block`）

当现有 11 块标准积木（24 个变体，含 `product-item` 商品 Item 积木与 `waterfall-showcase` 瀑布流展示积木）及其 `variant` 无法满足新营销创意时，使用本流程将新版图沉淀为可复用的标准积木。若只需拼装已有积木，请改用 `d4u-lp` Skill（模式 A）。

## 严格边界

- 仅改动 `packages/contracts/src/lp-blocks.ts`（并运行 `apps/backend` `sync:shared` / `check:shared` 保持单仓共享校验同步）、`apps/lp/src/blocks/*` 与必要测试；
- 严禁修改 `apps/web`、`apps/admin`、`apps/backend` 业务逻辑、三大支付页或数据库；
- 严禁绕过 `LpBaseLayout.astro` 锁死的全局品牌壳、官方 365D4U Logo 与 `LpMessageUsIsland`。

## 视觉、响应式与埋点契约

1. **品牌高定视觉 Token**：
   - 纯白画布 `#FFFFFF`、极黑墨色 `#0B0B0B` / `#111111`、暖石表面 `#F7F6F3`、暖石细线 `#E7E2DA` / `#EFECE6`、柔和香槟金点缀 `#C9A96E` / `#FAF7F0` / `#8A6C34`；
   - 字体 `DM Sans` + 数字/价格一律 `tabular-nums`；胶囊按钮 `rounded-full`、卡片 `rounded-xl`；
   - **全站零 `backdrop-blur`**、**严禁 `fixed bottom-0` 悬浮底栏**、严禁暴露云厂商或框架技术词。
2. **响应式硬标准**：
   - 必须在 `1440px` 桌面端与 `393px` 手机端均无横向溢出（`overflow-x` 为 0）、文字折行清晰、CTA 触控面积充足。
3. **归因与埋点契约**：
   - 根 `<section>` 必须输出 `data-lp-block="<block-id>"`、`data-lp-variant={variant}`、`data-track-id={block.trackId ?? 'lp_<block_id>'}`，并按 `surface: 'white' | 'stone' | 'obsidian'` 真实切换三底色；
   - 每个主/次 CTA 必须输出 `data-d4u-cta`、`data-d4u-event`、`data-d4u-placement`、`data-track-id`（支持 `/product/<handle>` 与 `?contact=1` 呼出 `Message Us`），严禁内联任何第三方像素 `<script>`；
   - **Video-First 与视频安全规范**：商品展示积木遵循 Video-First（存在 `videoUrl` 且 `preferVideo !== false` 时默认直接加载 `<video poster={image.src} muted loop playsInline preload="metadata" data-track-id="lp_video_player">` 并通过 `IntersectionObserver` 实现进入视口自动播放、离开视口暂停，同时尊重 `prefers-reduced-motion: reduce`）；全部视频地址必须遵守 `lpVideoUrlSchema` 白名单（`img.3654u.top` / `img.365d4u.com` / `media.365d4u.com` / `/lp/videos/*.mp4|webm`），微控制条与弹窗遮罩严禁使用 `backdrop-blur`（统一使用纯实色半透明 `bg-[#0B0B0B]/85`）。

## 标准开发步骤

1. **生成积木骨架**：
   ```sh
   d4u lp block scaffold <block-id> --json
   ```
   自动创建 `apps/lp/src/blocks/<block-id>/` 下的 `schema.ts`、`<PascalName>Block.astro` 与 `preview.ts`（至少包含 2 个可复用 `variant`）。
2. **合入共享 Zod 契约**：
   - 将 `schema.ts` 合入 `packages/contracts/src/lp-blocks.ts`（更新 `LP_BLOCK_TYPES`、`LP_BLOCK_VARIANTS`、`LP_BLOCK_CATALOG`、`lpBlockSchema`）；
   - 运行共享校验与同步：
     ```sh
     npm --prefix packages/contracts run typecheck && npm --prefix packages/contracts test
     npm --prefix apps/backend run sync:shared && npm --prefix apps/backend run check:shared
     ```
3. **注册渲染器与可视化图鉴**：
   - 在 `apps/lp/src/blocks/registry.ts` 注册新积木预览数据与变体说明；
   - 在 `apps/lp/src/blocks/LpBlockRenderer.astro` 添加 `case '<block-id>':` 分发；
   - 打开 `/lp/_catalog/` 自动看到新积木全部 `variant` 的真实渲染效果与 JSON 复制按钮。
4. **全量检验与视觉验收**：
   - 运行 `d4u lp blocks --json` 确认新积木已出现在 CLI 目录；
   - 运行 `d4u lp check --json`（含静态护栏 + `astro check` + `astro build`）；
   - 在本地静态预览下用 `1440px` 与 `393px` 实拍验收 `/lp/_catalog/`，确认零 `backdrop-blur`、零溢出后再提交 PR。
