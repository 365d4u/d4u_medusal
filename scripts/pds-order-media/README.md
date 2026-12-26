# 客服文件订单素材管线

在仓库根目录使用 Node 24。默认盘为 /Volumes/Xiaomi PSSD/media，需先挂载。
scan、scan-finished、scan-recent、sync、delta 只读 PDS，仅在本地写入文件。请通过进程环境注入 PDS_API_KEY。
push 使用独立的 365D IAM 凭证，默认只读对账。显式传入 --apply 会直传 R2 并静默更新订单图库。
PDS_BASE_URL 或 --base-url 可指定受信任的 HTTPS 服务，命令行优先。
默认并发 4。网络错误、429 和 5xx 触发指数退避，元数据请求最多重试 4 次，下载最多重试 3 次。下载使用独立 HTTPS 连接，空闲超时 60 秒，单次尝试总时限 15 分钟，最多跟随 5 次 HTTPS 跳转。

## 运行

以下示例假设已从运营台准备好 website_admin 阶段清单。每次同步前使用最新清单。
未传 --protected-stages 时本地只沿用扫描清单中已有的保护标记。push 还会在服务端重新检查正式订单和图库。
保护文件可为数组，也可为包含 protected 数组的对象。无效规则会终止执行。

~~~json
{"protected":[{"order_no":"CD26DEC0035","stage":"sketch"}]}
~~~

~~~sh
media='/Volumes/Xiaomi PSSD/media'
cli=scripts/pds-order-media/cli.mjs
node "$cli" scan --year 2026年 --month 12月DEC --tag 2026-12 \
  --protected-stages "$media/protected.json" --workdir "$media"
node "$cli" sync --manifest "$media/reports/2026-12-manifest.json" \
  --protected-stages "$media/protected.json" --orders CD26DEC0035 \
  --limit-files 10 --concurrency 4 --keep-raw
node "$cli" delta --drive-id 1070 --init-cursor
node "$cli" delta --drive-id 1070
node --test scripts/pds-order-media/tests/*.mjs
~~~

### 按时间发现活跃订单

~~~sh
node "$cli" scan-recent --days 30 --tag recent-stages \
  --protected-stages "$media/protected.json" --workdir "$media"
node "$cli" scan-recent --drive-id 1040 --root-name 'B每日出货-Daily finished products' \
  --since 2026-12-01T00:00:00Z --time-field updated_at --tag recent-finished \
  --protected-stages "$media/protected.json" --workdir "$media"
node "$cli" sync --manifest "$media/reports/recent-finished-manifest.json" \
  --protected-stages "$media/protected.json" --workdir "$media"
~~~

- 默认搜索 1070 盘最近 30 天创建的图片和视频。--since 接受含时区的 ISO 时间，和 --days 互斥。按 UTC 计算起点，包含起点。--time-field 可选 created_at 或 updated_at。
- --kind 可选 stages 或 finished。1040 默认 finished，其他盘默认 stages。省略 --root-name 时搜索全盘，1040 请按示例指定出货根目录，避免收录其他业务目录。默认并发 6。
- 搜索按时间倒序翻完所有页，沿父目录寻找 CD 订单并缓存祖先。--limit-orders N 仅展开最先命中的 N 个不同订单，同一订单在后续页命中的目录也会展开。
- 时间条件只用于发现目录。每个命中的订单目录都递归扫描全部文件，沿用相应的分类、返修和保护规则。例如同目录 10 月的 3 张旧图和 12 月新增的 1 张图会一起进入清单。另一个没有时间命中的独立出货目录不会自动纳入，若同单历史图分散在这些目录，替换图库前应扩大时间范围或用 scan-finished 覆盖全部相关出货月份。
- 默认标签为 recent-<盘号>。reports/<tag>-manifest.json 的 activity 记录订单号、命中目录 ID、recent_hit_count 和命中文件的 latest_created_at。items 含脱敏文件名和源创建、更新时间。sync 按断点补齐文件，push 使用同一清单。reports/<tag>-summary.md 汇总活跃订单数和本次扫描的订单月份、阶段及分类。

### 每日出货成品

~~~sh
node "$cli" scan-finished --year 2026 --month 202612,202611 --tag 2026-12-finished \
  --drive-id 1040 --root-name 'B每日出货-Daily finished products' \
  --protected-stages "$media/protected.json" --workdir "$media" --concurrency 4
node "$cli" sync --manifest "$media/reports/2026-12-finished-manifest.json" \
  --protected-stages "$media/protected.json" --workdir "$media"
~~~

- 盘号和根目录默认如上。--month 可指定同一年内一个或多个出货月。逐月遍历所有批次目录，日期笔误也保留在 ship_date_folder。
  --limit-days N 限制本次扫描的批次总数，--limit-orders N 限制不同订单数，已选订单会合并所选批次内的所有目录。抽样清单可能缺图，请用完整扫描结果推送。
- 只识别以 CD、2 至 4 位年份、3 位英文字母和 3 至 6 位数字开头的订单目录。递归采集 JPG、JPEG、PNG、WebP、HEIC、MP4 和 MOV，跳过备份、归档和工厂内部文件。
  返修、重做、补发和 rework 目录进入复核。按 file_id 去重，人工保护优先于复核，复核优先于正常收录。
- reports/<tag>-summary.md 汇总订单月份、文件分类及可同步成品超过 15 个的订单数。清单保留全部合规文件，由 push 的 plan 校验容量。
  sync 和 push 共用同一份清单，优先读取文件的 drive_id，其次读取清单的 drive_id，旧清单默认为 1070。不同网盘的原件和断点分开保存。

### 通用规则

- scan 只读目录元数据，可用 --limit-orders N 限制订单目录数。相同标签会覆盖本地报告。
  reports 中 Markdown 按判定和阶段汇总，JSON 的 items 保留逐文件记录和网盘源时间 source_updated_at。
  为避免备注和文件名泄露个人信息，original_name 是脱敏模式名。请用订单号和 file_id 回查。
- sync 只消费本工具生成的可信清单。先排除受保护阶段和非 include 项，再按订单、文件数过滤。
  保护范围是整个订单阶段，既有缓存和产物保持原样。未来导入也必须重新应用最新保护名单。
  默认保留 raw，--clean-raw 在确认产物完成后删除对应原件。原件及媒体内容可能包含敏感信息，请限制磁盘访问。
- 断点粒度为单个文件。重新执行同一命令会验证已完成产物的 SHA-256，缺失或损坏时优先复用 SHA-1 一致的原件。
  无 SHA-1 时以 revision_id 判定已完成版本，缺少两者时停止同步。尚未完成的下载会从头重试。
  同一工作目录请一次运行一个写入任务。state/checkpoint.jsonl 记录本地完成情况，r2_key 仅供后续使用。
- delta 的 --init-cursor 会重置 state/delta-cursor.json。增量命令仅统计变更，全部分页成功才推进游标。
  缺少明确事件时按创建和更新时间推断新增或覆盖，信息不足计为 unknown。不会删除本地文件。
- 离线测试使用默认盘下自动清理的临时目录，也可用 PDS_TEST_WORKDIR 指定现有目录。
  编码依赖 /opt/homebrew/bin 下的 ffmpeg、ffprobe、cwebp。

## 批量同步故障处理

sync 对下载、校验和转码失败逐文件隔离。图片直接探测或编码失败时先尝试用 ffmpeg 转 PNG 再编码。
失败会追加到 state/failed.jsonl，只记录订单号、文件 ID、阶段、空 r2_key、固定错误码与消息、时间。
zero_bytes 表示空文件，corrupt_media 表示缺少有效尺寸，ffprobe_failed 表示探测执行或解析失败。
失败记录是历次尝试的日志，同一文件可能出现多次。重新执行原命令会跳过已完成产物，重试失败项。

标准输出为 {"processed":10,"skipped":2,"failed":1} 形式的当次统计。
有失败时标准错误输出数量，默认退出码仍为 0。传 --fail-on-error 则在全批结束并输出统计后返回 1。
清单非法、无法持久化断点或失败日志等批次级错误仍会中止任务。

## 订单阶段静默导入

用环境变量 D4U_API_BASE_URL 提供受信任的 Medusa HTTPS 源站，用 D4U_API_TOKEN 提供 d4u 登录所得的 IAM Bearer 凭证值。
可用 --api-base 覆盖源站，--token-env 指定其他环境变量名。只有本机回环地址允许 HTTP。
无需 PDS_API_KEY、R2 长期密钥或数据库凭据。请勿把凭证放在命令行、清单或报告里。

~~~sh
media='/Volumes/Xiaomi PSSD/media'
cli=scripts/pds-order-media/cli.mjs
manifest="$media/reports/2026-12-v2-manifest.json"
node "$cli" push --manifest "$manifest" --workdir "$media" --limit-orders 50 \
  --protected-stages "$media/protected.json" --report "$media/reports/plan.json" --json
node "$cli" push --manifest "$manifest" --workdir "$media" --orders CD26DEC0035,CD26DEC0036 \
  --protected-stages "$media/protected.json" --batch-id dec-pilot-1 --concurrency 4 --apply
~~~

- 仅处理 include。按 file_id、订单、阶段和 SHA-1（无 SHA-1 时按 revision_id）查找最新完成的断点。
  忽略未换行尾记录。缺少匹配断点的阶段整体暂缓，以免仅替换部分成品。文件缺失、路径越界、大小或 SHA-256 不符均中止。
  captured_at 沿用 source_updated_at，缺失时取 source_created_at。两者都缺失时留空，不使用断点处理时间。
- 每批最多 50 单。默认仅调用 plan，输出中文汇总。--json 输出结构化明细，--report 写脱敏 JSON。
  insert_empty 补齐空阶段，append_pds 同源去重追加。replace_croper 会在验真通过后，**整阶段替换旧同步来源的可见记录**。
  先核对阶段数、拟删除行数及新增数。请使用完整清单，服务端无法发现清单外遗漏的文件。
  既有人工上传优先跳过，任意隐藏行转复核，其他来源（含 legacy_shipping_media）跳过。
  明细和回执中的 target_version_nos 列出计划写入的版本，advances_version 表示计划升版。
  advanced_version_stages 统计计划升版的阶段数，实际写入以 committed 回执为准。
- 分版以同一订单、同一阶段的清单为单位。首稿、初稿和无标记文件归为一组。
  修改稿、改稿、末尾的「 改」「_改」「-改」「g改」与改1、二稿、第2稿、v2 同组，改2、三稿、v3 为下一组，依此类推。
  例如 g改稿_01.jpg 到 g改稿_04.jpg 是同版四张图。旧清单不会恢复扫描时未提取的标记，需要时重新扫描。
  专用 scan-finished 出货清单沿用原有的无版本提示规则。
- 空阶段和首次替换 Croper 都从 V1 开始。只剩一组时，即使写着「改2」也只建 V1。
  多组按上述顺序连续编号，单次提交原子写入所有版本。已有 PDS 素材时，先跨版本按 SHA-256 去重。
  无标记补图追加到最新版，每组有净新增的改稿各升一版，均使用 append_pds。全命中返回 already_committed，跳过上传和提交。
- 比较同批相邻两组的源时间，优先取 source_created_at，缺失时取 source_updated_at，已去重文件也参与比较。
  前组最晚时间比后组最早时间晚超过 10 分钟，或标记冲突，整阶段转 needs_review_version。
  旧清单缺少源时间时仍可按明确标记分组。终稿仅在单组，或时间齐全且严格晚于其余组时自动处理。
  每版最多 9 个文件（成品 15 个），任一版超限则整阶段转 needs_review_capacity。
- --apply 重新对账后调用 presign 和 commit。仅上传缺失对象，默认并发 4，429、5xx 与网络错误指数退避。
  412 由服务端继续验真。单阶段事务失败会保留原图库。不会删除对象、改里程碑、写推进队列或发通知，新增可见素材可在 /track 展示。
  回执追加到 state/push.jsonl。中断时用同一清单重新执行，始终以服务端重查结果为准，已提交阶段不会再次写入。
- 三个 POST 接口共用 /admin/order-media/pds-import/ 前缀。接受 365D IAM 的 CLI Bearer 或通过来源检查的运营台会话，
  要求超管、orders 或 custom-orders 权限。后端用 JWT_SECRET（至少 32 个字符）签发绑定环境和员工的 30 分钟 HMAC 计划。
  只有 NODE_ENV 和 BUSINESS_ENVIRONMENT 同为 test 时才允许缺省，使用进程内随机密钥。重启后该测试凭证失效。
  预签地址有效 5 分钟。计划和预签地址只保留在内存中。

隔离验活使用本机空白 PG17 的迁移后副本，库名 media_734，127.0.0.1 端口大于 10000。
在 apps/backend 设置 BUSINESS_ENVIRONMENT=test、DATABASE_URL 和 PDS_MEDIA_TEST_PG_DIR（该实例的数据目录），
运行 `node --require ts-node/register --test tests/pds-order-media.test.ts`。测试用真实 IAM 路由和模拟对象存储。
