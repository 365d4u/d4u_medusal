# 客服文件订单素材管线

在仓库根目录使用 Node 24。默认盘为 /Volumes/Xiaomi PSSD/media，需先挂载。
本工具只读 PDS，仅在本地写入文件。请通过进程环境注入 PDS_API_KEY。
PDS_BASE_URL 或 --base-url 可指定受信任的 HTTPS 服务，命令行优先。
默认并发 4。网络错误、429 和 5xx 触发指数退避，元数据请求最多重试 4 次，下载最多重试 3 次。下载使用独立 HTTPS 连接，空闲超时 60 秒，单次尝试总时限 15 分钟，最多跟随 5 次 HTTPS 跳转。

## 运行

以下示例假设已从运营台准备好 website_admin 阶段清单。每次同步前使用最新清单。
未传 --protected-stages 时只沿用扫描清单中已有的保护标记，工具不会查询运营台。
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

- scan 只读目录元数据，可用 --limit-orders N 限制订单目录数。相同标签会覆盖本地报告。
  reports 中 Markdown 按判定和阶段汇总，JSON 的 items 保留逐文件记录。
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
