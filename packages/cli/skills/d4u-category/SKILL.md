---
name: d4u-category
description: 使用 d4u CLI 编排分类页、上传横幅、改名和维护 SEO，完成受保护的草稿预览、发布及回滚。
---

先运行 `d4u category schema --json`，按返回的字段、上限、枚举和默认模板生成配置。再用 `d4u whoami --json` 和 `d4u category get <handle> --json` 核对站点、权限、线上版本和已有草稿。仅使用获准的分类与媒体。不得更改 handle，不得插入 HTML、CSS、脚本、外链或暂存 URL。

1. 用 `d4u category page init <handle> --from live --out page.json` 创建文件。通过 `d4u category media upload <file> --category <handle> --slot banner-desktop --json` 上传本地媒体，配置中只使用验真后的公开 URL。主商品区必须且只能出现一次。网格布局必须使用固定画幅。
2. 用 `d4u category page validate page.json --category <handle> --json` 校验后，运行 `d4u category page draft <handle> --file page.json --json`。改名、描述或上下架只用 `d4u category update <handle> --name <name> --seo-description <text> --draft-id <id> --revision <n> --json` 合入草稿。保存后记录新的 revision。遇到 409 立即停止，读取最新草稿和差异，人工合并后再保存。
3. 运行 `d4u category page diff <handle> --draft-id <id> --json`。必须将 preview_url 和包含实体变化的差异发给运营，等待对该草稿、该 revision 和当前线上版本的明确确认。不得转发授权码、会话或签名上传链接。每次修改后重新送审。
4. 只有具备 category-publish 权限的负责人可发布。先执行 `d4u category page publish <handle> --draft-id <id> --revision <n> --expected-live-version <v或none> --dry-run --json`。严禁未经确认擅传 `--confirm-publish`，此规则同样适用于 rollback 和 reset。确认后只将 --dry-run 替换为 --confirm-publish，不得自动改版本或重试发布。
5. 用 history 和 get 核验结果。若 revalidation 为 degraded，使用 `d4u category page revalidate <handle>`。回滚会追加新版本，只有明确批准恢复实体才加 --restore-entity。重置只切回默认模板。
