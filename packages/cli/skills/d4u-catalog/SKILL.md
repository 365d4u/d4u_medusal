---
name: d4u-catalog
description: 在 365D4U 用 d4u CLI 将本地商品素材整理成标品或高定草稿，核对价格与媒体，并在操作人确认后批量上架。适用于商品目录导入、更新、查询和发布。
---

# 365D4U 商品运营

## 安装与更新

先运行 `d4u --version`。缺少 CLI 时，准备 Node.js 22+ 和 npm，再按平台运行一行安装命令。

- macOS / Linux 运行 `curl -fsS https://madmin.365d4u.com/cli/install.sh | sh`。
- Windows PowerShell 5.1 / 7 运行 `irm https://madmin.365d4u.com/cli/install.ps1 | iex`。

`d4u upgrade --check` 只查询版本。需要更新时运行 `d4u upgrade`。安装和升级都会同步 Codex Skills。单独刷新可运行 `d4u skill sync`，仅替换包内 `d4u-*` 技能的同名目录。

## 登录与权限

在本批次的工作目录操作。首次使用运行 `d4u login`，让同事在本机浏览器用本人的 365D IAM 账号登录。已有登录可直接运行 `d4u whoami --json`，核对员工、部门、环境和官网域名。默认连接 `https://madmin.365d4u.com`。不要索取、读取或转发登录凭证，勿转发授权链接。

确认 `cli_domains` 含 `catalog` 后，运行 `d4u catalog taxonomy --json` 读取分类层级、标签、合集与默认仓位。遇 401 重新登录并核对身份。遇 403 或缺少 catalog 时暂停，说明需要商品管理权限 `products`，请同事联系管理员。若员工或店铺变更，重新核对本批商品与发布确认。

## 整理素材

每个商品一个目录，保留原素材，用清晰的相对路径引用图片和 MP4。写 `product.json`，采用稳定的短横线英文 `handle`，按素材和同事给出的事实编写英文 `title`、`description`。缺少关键价格、库存、材质或规格时先核实，避免猜测。

- `categories` 填分类 handle 数组，`tags` 填标签值数组，`collection` 填合集 handle。按展示顺序排列 `images`，首张默认作缩略图。`catalog_cover_video` 为首页与目录封面，`video` 为商详展示，两个视频内容必须不同。可用非负整数 `fresh_drops_weight` 调整排序。
- 标品用 `"mode":"standard"`，如 `"options":[{"title":"Size","values":["6","7"]}]`。每个 `variants` 元素形如 `{"sku":"R-6","options":{"Size":"6"},"price_usd":299,"sale_price_usd":249,"stocked_quantity":5}`。原价与可选秒杀价按美元填写。可加商品级 `seckill`，包含总份数 `total`、截止 Unix 秒 `end_ts`、直播标记 `for_live`。
- 高定用 `"mode":"custom_quote"`，按美分填写 `deposit_cents`、`estimated_total_min_cents`、`estimated_total_max_cents`，按需填写 `estimated_price_note`、`self_serve_deposit_enabled`。不要填标品变体或占位售价。

## 草稿与确认

1. 运行 `d4u catalog validate <目录> --json`。用 `d4u catalog status <handle...> --json` 核对同名商品。新商品应在 `missing`，撞名时先核实。已上架商品默认保留上架状态，修改会直接对外可见。要退回草稿需先说明影响，获得同事同意后在清单写 `"status":"draft"`。
2. 运行 `d4u catalog push <目录> --json`。检查 `failed`，修正后可复用上传缓存重跑。当前目录的 `.d4u-last-push.json` 仅包含本次成功项，下次推送会覆盖。记录清单绝对路径和本批 handle。
3. 运行 `d4u catalog status --from .d4u-last-push.json --json`。把环境、标题、handle、模式、美元起价或定金、图片数、视频数、状态和后台链接列成表给同事核对。明确列出任何失败项。**停在这里，等同事回复「确认上架」。** 非交互 `publish` 未加 `--yes` 返回预览和退出码 2，不能自动重试为确认。
4. 收到明确确认后先核对批次与预览仍一致，再运行 `d4u catalog publish --from .d4u-last-push.json --yes --json`。若只确认部分商品，改用明确确认的 handle 列表。回传 `published` 中每件商品的官网链接和 `failed` 明细。若批次或价格等已变化，重新展示后再确认。
