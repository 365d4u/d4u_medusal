# 飞书每日出货同步

## 运行条件

- 只处理[每日出货表](https://b5s1ydl53m.feishu.cn/base/Kp2UbhyeYaFFEhsA7Odct6jSnYg?table=tbl536M9TLTNFDcV&view=vewSQt1g9A)的整张表，延续老站范围。视图过滤不会限制同步。启用前检查表中不允许公开的产品都已标记 `NO POST`。
- 使用专用飞书自建应用，授权读取字段、读取全表记录、下载附件及更新记录。已有的「新官网同步状态」必须是文本列。没有该列时首次回写会尝试创建，需要新增字段权限，也可预先建好该列。不修改老站「是否同步」。应用须有整表可见权限，包括 no post。
- 在正式后端的安全配置中提供 `DAILY_FEISHU_APP_ID` 与 `DAILY_FEISHU_APP_SECRET`，不要把密钥写入仓库、管理界面或日志。复用正式站公开 R2 存储。仅在 `BUSINESS_ENVIRONMENT=production` 且 `DAILY_FEISHU_ENABLED=true`、两项凭据均已设置时可运行。默认禁用。没有数据库结构变更。
- 启用前由后端 preserveDailySnapshot() 在内容锁内保留当前 `feishu_daily_shipments` 版本和对应私有索引，首次写入 `daily_feishu_before_activation_v1` 后不可覆盖。配置 `DAILY_FEISHU_READY_FILE` 时，只有该文件存在才允许同步，蓝绿切换和备份完成前保留关闭状态。先核实飞书权限与 R2 配置，再启用任务。超级管理员在「店铺设置 → 官网配置 → 飞书每日出货」查看状态、立即同步或重试失败记录。每 10 分钟自动运行，手动触发与定时任务互斥。

## 同步行为

1. 每轮分页读取产品编号、时间、每日出货素材、no post 和已存在的新状态列，不请求邮箱。校验字段和分页完整性。读表失败保留原有展示，不凭记录缺失推断下架。如需撤回，请标记 NO POST，勿只删除行或清空素材。
2. 先移除同一记录或同一产品编号的 NO POST 内容，包括相同编号的手工发布项。保留 CLI 草稿，禁止绕过禁发标记重新发布。删除禁发行不会清除已保存的禁发状态，应先在原记录解除标记并成功同步。下架移除官网展示，不删除已有 R2 对象，缓存需要时间刷新。
3. 根据飞书记录 ID、产品编号、时间和附件 token 列表识别变动。首次按产品编号匹配旧站历史，未匹配的历史保留。同一产品编号且出货时间完全相同的多行合并照片并分别回写状态，其他记录独立处理。遇到同编号的独立 CLI 发布项，保留手工内容并报告冲突。每轮最多尝试 60 条需传输记录，达到 4 分钟后不再开始下一次传输，剩余分批继续。先处理新内容，失败记录自动重试。
4. 校验媒体签名，支持 JPEG、PNG、WebP、GIF（每个最多 10 MiB）和 MP4（每个最多 50 MiB）。每条最多 50 个附件。只写入基于内容摘要的公开 R2 地址，不公开飞书链接或凭据。全部附件成功后再复核源记录，在共享内容锁内合并最新快照。单条失败保留旧版。沿用 1.95 MiB 展示快照上限，容量不足会报告 CAPACITY。
5. 本地提交后回写「已同步」「已下架」「待同步」或「同步失败」。回写出错不会撤销官网已完成的更新。下次对账按差异补写，不因状态列变化重复上传。后台显示最近一次任务和最多 100 条失败明细，重试按完整失败记录执行。
6. Timeline 保留历史。浮窗只显示过去 30 天的内容，无符合记录时隐藏。已完成素材 24 小时内显示 JUST COMPLETED，之后显示 RECENTLY COMPLETED。仍按 9 秒轮播。时间来自出货记录。

## 启用后核验与暂停

- 首轮核对后台统计、飞书状态列、公开媒体地址和 Timeline。观察第二轮是否跳过未变化的记录。检查 NO POST 产品已退出展示。回写失败时检查列类型和应用授权，勿清空官网快照。
- 需要暂停时将 `DAILY_FEISHU_ENABLED` 设为 false 并按正常流程重新加载后端配置。禁用不会自动回滚已发布内容。恢复快照前须保留新的手工发布和有效禁发标记。

接口参考见飞书的[多维表格附件说明](https://open.feishu.cn/document/docs/bitable-v1/faq?lang=zh-CN)、[查询记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/search)和[批量更新](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/batch_update)。
