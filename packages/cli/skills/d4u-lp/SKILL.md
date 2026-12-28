---
name: d4u-lp
description: 用 d4u lp CLI 脚手架创建、护栏校验与预览 365D4U 独立营销落地页（apps/lp -> /lp/<slug>），严格执行品牌视觉规范与 AI 禁发护栏。
---

# 365D4U 营销落地页 SOP（`d4u lp`）

仅修改独立目录 `apps/lp/*`，严禁触碰 `apps/web`、`apps/backend`、`apps/admin`、`packages/contracts` 或任何支付代码。AI 仅负责建页、压缩素材、护栏检查与预览，**严禁执行生产发布或回滚**（`D4U_ACTOR_MODE=ai` 会触发 `AI_PUBLISH_FORBIDDEN` 硬拦截）。

## 标准流程

1. **查看现有页面**：`d4u lp list --json`，确认目标 `<slug>` 未冲突（规则 `^[a-z0-9]+(?:-[a-z0-9]+)*$`）。
2. **脚手架建页**：`d4u lp scaffold <slug> --template custom-jewelry|pinterest-lookbook --json`，页面自动包裹 `LpBaseLayout.astro`。
3. **素材压缩与上传 R2**：新增图片先用 `d4u media compress <文件> --profile catalog --out ./compressed --json` 压缩再传官方 R2（`img.3654u.top` / `img.365d4u.com`），或使用 `apps/lp/public/images/` 本地矢量素材，严禁坏图与不可靠外链。
4. **视觉与安全红线**：
   - 纯白 `#FFFFFF` + 极黑 `#0B0B0B`/`#111111` + 暖石灰 `#F6F6F6` / 细线 `#E5E5E5`；字体 `DM Sans` + `tabular-nums`；胶囊按钮 `rounded-full`、卡片 `rounded-xl`。
   - 必须使用 `LpBaseLayout`；严禁手写第三方像素 `<script>`（由 `src/kit/tracking.ts` 运行时统一加载）；严禁硬编码密钥；严禁 `backdrop-blur`；严禁 `fixed bottom-0` 悬浮底栏（移动端主 CTA 放文档流）；严禁文案暴露技术/云厂商词。
   - CTA 按钮添加 `data-d4u-cta` 与 `data-d4u-event`，指向同域路径（`/product-category/high-custom`、`/contact`、`/shop`、`/product/<handle>`）无缝承接 `_d4u_aid` / `_d4u_attr` 归因。
5. **强校验与构建**：运行 `d4u lp check <slug> --json`，确保 0 静态违规、`astro check` 与 `astro build` 全通过。
6. **生成零追踪预览**：运行 `d4u lp preview <slug> --dry-run --json`，按草稿分支 `lp-preview/<slug>` 获取零追踪预览链接（`https://lp-preview-<slug>-d4u-lp.team-gpt.workers.dev/lp/<slug>?preview=1`），在 1440px 桌面端与 390px 移动端验视无误后，将预览链接与如下命令交给老板/运营真人确认发布：
   - 真人发布：`d4u lp publish <slug> --confirm`
   - 真人回滚：`d4u lp rollback --to <ref> --confirm`
