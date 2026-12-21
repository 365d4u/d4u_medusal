# 365D4U · V40 手机交互预览

独立分支 `preview/v40` 基于 `origin/feat/custom-orders-billing` 的 `720cad5`。本次变更仅在 `previews/v40/`。现有 Medusa 应用、数据库和部署流程均未改动。

## 本地查看

在仓库根目录运行以下命令。使用 Node.js 22 或 24 即可，不需要安装依赖、数据库或账号。

```sh
cd previews/v40
node preview.mjs
```

- [电脑评审](http://127.0.0.1:4320/Review.html) 默认展示 For You 的 Ready to Ship 筛选结果。
- [手机样式](http://127.0.0.1:4320/365D4U.html#home?availability=ready) 可直接试用，点筛选标签上的 × 恢复完整推荐。
- [完整首页](http://127.0.0.1:4320/365D4U.html#home) 和 [老客直达](http://127.0.0.1:4320/365D4U.html#instagram) 可独立打开。
- 服务默认只监听本机。修改源码后重启即可重新构建。端口占用时可运行 `PORT=4321 node preview.mjs`。

同一 Wi-Fi 下用手机测试时，把下例的示例地址换成电脑在局域网内的 IP，在电脑上用该 IP 打开 `/Review.html`。二维码会携带当前频道、筛选和商品视图。在本地文件或 localhost 页面，评审页会提示如何连接手机。

```sh
HOST=192.168.1.100 PORT=4320 node preview.mjs
```

## 构建与部署静态预览

从 `previews/v40/` 执行以下命令。测试使用内存中的浏览器模拟环境，不会发送消息或创建订单。

```sh
node build.mjs
node tests/run.cjs
```

把生成的 `dist/365D4U.html` 和 `dist/Review.html` 放到同一个静态目录中，保留文件名大小写。入口为 `/目标目录/Review.html`，手机入口为 `/目标目录/365D4U.html`。路径中的 # 之后由浏览器处理。页面可挂在子目录，二维码和分享跟随访问地址。将这两个 HTML 作为一组更新或回滚。

图片、图标和字体均打包在页面中。视频依赖 `https://img.3654u.top`，商品与政策原文可能跳到开发站。若宿主配置了 CSP，请核对页面内已有策略及内联脚本、样式、data、blob 资源和同源 iframe 的加载情况。仅向预览受众提供静态文件，不要把测试、素材清单或整个仓库放进站点根目录。

## V40 验收

1. 在 For You、Styles 选中 Ready to Ship。瀑布流保留图片、收藏、款名、价格和一行规格。列表上方显示演示发货提示。列表不显示 Add to Bag 或 Choose options。
2. 分别点商品图片、款名和价格。都应进入当前筛选的全屏看款，退出后保留列表位置。Majestic Pear 支持单规格加购，Iced 360° Cross 需先选材质与颜色。Buy Now 仅结算当前一件。
3. 选 Cursive Name，测试选材、编辑需求、取消带入短信和模拟定金。确认草稿不会跨款带入。点击 @custom365d 老客入口核对短信、WhatsApp 和邮件草稿，测试时无需发送。
4. 复核 Daily、Reviews、收藏、评论和购物袋。跨设备扫码只传递页面地址，不携带当前标签页的草稿或模拟交易记录。

## 代码与数据

| 位置 | 用途 |
| --- | --- |
| `src/order.json` | 按顺序拼装脚本、样式。文件名后缀反映迭代历史，构建只使用这份清单 |
| `src/scripts/discover.js`、`common.js`、`home28.js` | 商品卡片、瀑布流及现货筛选 |
| `src/styles/filters30.css`、`shortcuts32.css` | 筛选结果和现货列表布局 |
| `src/scripts/viewer.js`、`retail.js`、`checkout8.js` | 沉浸看款、规格、购物袋和模拟结账 |
| `src/scripts/unified38.js`、`connect.js`、`deposit20.js` | 统一面板、联系方式和定金演示 |
| `src/Review.html`、`data/routes.json` | 电脑评审和扫码路由，调整商品或视图时同步核对 |
| `data/`、`assets/` | 预览数据、照片、演示素材、字体和图标 |
| `docs/` | [交互说明](docs/使用说明.txt)、[模拟素材说明](docs/模拟素材说明.md)、素材与询价编号清单。CSV 中的页面路径相对于发布目录 |

## 接入业务系统前

当前商品、实拍和评价来自预览快照。部分价格、时效、评论和素材是演示内容。收藏、购物袋及草稿使用浏览器存储。短信、WhatsApp 和邮件可打开真实应用，结账与定金只做本地模拟。

正式接入时需要映射 Medusa 商品与变体 ID，核对实时库存、价格、运税费、退款条件和素材授权，替换模拟订单、评论与支付逻辑，并在沙箱验证。预览短编号仅用于定位示例。此分支没有切换现有站点的路由或收款流程。