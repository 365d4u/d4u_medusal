# 365D4U · V44 手机交互预览

独立分支 `preview/v44` 基于 `preview/v40` 的 `f041329d`。V44 包含 V41 至 V43 的预览改动，以及新版 Reviews 浏览、选款询价和 Instagram 老客直达入口。新增文件仅位于 `previews/v44/`，原 V40 预览、Medusa 应用、数据库和部署配置均保持不变。

## 本地查看

切换到 `preview/v44` 后，在仓库根目录运行以下命令。使用 Node.js 22 或 24 即可，不需要安装依赖、数据库或账号。

```sh
cd previews/v44
node preview.mjs
```

- [电脑评审](http://127.0.0.1:4324/Review.html) 默认打开 [Reviews 首页](http://127.0.0.1:4324/365D4U.html#home?channel=reviews)。点右侧「看项链与包装」进入 [顾客实拍](http://127.0.0.1:4324/365D4U.html#reviews/notes?view=note3)，点「返回评价首页」回看瀑布流。
- [合照中的戒指](http://127.0.0.1:4324/365D4U.html#reviews/notes?view=note6&category=rings) 可测试部件选择与询价。[现货列表](http://127.0.0.1:4324/365D4U.html#home?availability=ready) 可试购，点筛选标签上的 × 恢复完整推荐。
- [完整首页](http://127.0.0.1:4324/365D4U.html#home) 和 [老客直达](http://127.0.0.1:4324/365D4U.html#instagram) 可独立打开。
- 服务默认只监听本机。修改源码后重启即可重新构建。端口占用时可运行 `PORT=4325 node preview.mjs`。

同一 Wi-Fi 下用手机测试时，把下例的示例地址换成电脑在局域网内的 IP，在电脑上用该 IP 打开 `/Review.html`。二维码会携带当前频道、筛选、商品或评价照片，以及在合照中选中的首饰。在本地文件或 localhost 页面，评审页会提示如何连接手机。

```sh
HOST=192.168.1.100 PORT=4324 node preview.mjs
```

## 构建与部署静态预览

从 `previews/v44/` 执行以下命令。测试使用内存中的浏览器模拟环境，不会发送消息或创建订单。

```sh
node build.mjs
node tests/run.cjs
```

把生成的 `dist/365D4U.html` 和 `dist/Review.html` 放到同一个静态目录中，保留文件名大小写。入口为 `/目标目录/Review.html`，手机入口为 `/目标目录/365D4U.html`。路径中的 # 之后由浏览器处理。页面可挂在子目录，二维码和分享跟随访问地址。将这两个 HTML 作为一组更新或回滚。

图片、图标和字体均打包在页面中。视频依赖 `https://img.3654u.top`，商品与政策原文可能跳到开发站。若宿主配置了 CSP，请核对页面内已有策略及内联脚本、样式、data、blob 资源和同源 iframe 的加载情况。仅向预览受众提供静态文件，不要把测试、素材清单或整个仓库放进站点根目录。

## V44 评价浏览与询价

1. 打开 Reviews，查看顾客照片、评价摘录和日期。预览快照共 7 条带图店评，附图与主图归在同一条。
2. 用右上角筛选找戒指，或打开 [多图评价](http://127.0.0.1:4324/365D4U.html#home?channel=reviews&format=extra)。确认全屏仍保留筛选条件。
3. 点照片手动浏览，或点 Play all 连播。两者共用全屏页面，播放和暂停可随时切换。
4. 在项链实拍上横滑查看包装图，上下滑换评价。从包装图询价，核对草稿同时包含主图 #REV3 和附图 #REV3B。
5. 点引文展开评价摘录，点 Original 查来源。放大查看照片细节。分享预览后，核对链接可重现照片与关注的首饰。
6. 打开戒指合照，点 Ring 切换想咨询的首饰。点 Message Us 核对短信、WhatsApp 和邮件预填的首饰与图片编号。
7. 收藏合照，从 Saved 再次询价。切换照片关注的首饰时，检查列表品类筛选保持不变。
8. 点 Similar Styles 查看相关设计，选一款后通过 Back to review 回到原评价。相关款仅供参考，未核实为同款。[手链实拍](http://127.0.0.1:4324/365D4U.html#reviews/notes?view=note4) 没有合适的推荐时只保留 Message Us。

## 既有看款、询价与下单流程

1. 在 [Baguette Cuban](http://127.0.0.1:4324/365D4U.html#watch/h19?view=photo3) 分别点款名、价格行，都应打开选材面板。切到 [Silver Tennis](http://127.0.0.1:4324/365D4U.html#watch/s8) 重试，两处都打开规格选择。
2. 点带耳机图标的 Message Us 免费咨询。定制款右侧为 Deposit，可购买的现货为 Buy Now。评论与分享保留各自的入口。
3. 在 [Pink CZ Tennis](http://127.0.0.1:4324/365D4U.html#watch/s7?availability=ready) 点简短的运费行，再用 Buy Now 检查配送选项。单件演示应显示 Faster · +$3。切换到 DHL 后核对预计送达时间和合计。
4. 在 Silver Tennis 选金色看主图，改选白色看第 2 张实拍。Iced 360° Cross 只有白色与玫瑰金拼色实拍，选其他色应提示图片仅供参考。
5. 从全屏和选材面板分别咨询同一件商品。核对精简后的草稿、已选规格和自愿附上的需求。可选 Text Us、WhatsApp、Email，无法打开应用时展开 Can’t open your app? 复制。
6. 从首页 [Message Us](http://127.0.0.1:4324/365D4U.html#message-us) 找到老客入口。单品咨询保持精简，顶部 Get help 和全屏 Instagram 图标仍通往 [老客直达](http://127.0.0.1:4324/365D4U.html#instagram)。弹窗顶部的 @365d4u 链接指向现用 Instagram，原头像旁的 @custom365d 只用于识别旧账号和接续原对话。
7. 在 [Saved](http://127.0.0.1:4324/365D4U.html#saved) 勾选两件再询价。草稿应逐件询问价格与交期。在收藏咨询中调整缩略图选择，确认草稿同步更新。Combine into one 单独用于组合设计。
8. 在 [Iced 360° Cross](http://127.0.0.1:4324/365D4U.html#watch/r1) 对比全屏与规格面板的 Message Us。两处均应询问宝石与是否含链，带入已选底材和颜色。这款暂不能加购或下单。

测试时无需发送消息。分享链接不携带私人需求。结账与定金仅作演示，不扣款。二维码只传递页面地址，收藏、购物袋、草稿与模拟记录保留在原设备。

## 代码与数据

| 位置 | 用途 |
| --- | --- |
| `src/order.json` | 按顺序拼装脚本、样式。文件名后缀反映迭代历史，构建只使用这份清单 |
| `src/scripts/discover.js`、`common.js`、`home28.js` | 商品卡片、瀑布流及现货筛选 |
| `src/scripts/home28.js`、`src/styles/grid44.css` | Reviews 瀑布流与筛选 |
| `src/scripts/review44.js`、`reviewContext44.js` | 评价全屏浏览、关联首饰与询价 |
| `src/styles/filters30.css`、`shortcuts32.css` | 筛选结果和现货列表布局 |
| `src/scripts/viewer.js`、`retail.js`、`changes42.js`、`changes43.js`、`checkout8.js` | 沉浸看款、规格、购物袋和模拟结账 |
| `src/scripts/unified38.js`、`connect.js`、`contact37.js`、`message34.js`、`deposit20.js` | 统一面板、联系方式和定金演示 |
| `src/Review.html`、`data/routes.json` | 电脑评审和扫码路由，调整商品或视图时同步核对 |
| `data/`、`assets/` | 预览数据、照片、演示素材、字体和图标 |
| `docs/` | [交互说明](docs/使用说明.txt)、[模拟素材说明](docs/模拟素材说明.md)、素材与询价编号清单。CSV 中的页面路径相对于发布目录 |

## 接入业务系统前

当前商品、实拍和评价来自预览快照。部分价格、时效、评论和素材是演示内容。收藏、购物袋及草稿使用浏览器存储。短信、WhatsApp 和邮件可打开真实应用，结账与定金只做本地模拟。

正式接入时需要映射 Medusa 商品与变体 ID，核对实时库存、价格、运税费、退款条件和素材授权，替换模拟订单、评论与支付逻辑，并在沙箱验证。预览短编号仅用于定位示例。此分支没有切换现有站点的路由或收款流程。
