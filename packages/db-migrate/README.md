# @d4u/db-migrate

在仓库根目录使用 Node.js 22.6+，先执行 `npm ci --prefix packages/db-migrate`。手工设置目标库的 `DATABASE_URL` 后按需运行以下命令。生产部署和 Web 启动均不执行迁移。

```sh
npm --prefix apps/backend run sql:migrate:status
npm --prefix apps/backend run sql:migrate -- --dry-run
npm --prefix apps/backend run sql:migrate
```

其他目录可用 `npm --prefix packages/db-migrate run migrate -- --dir /absolute/path --status`。可用 `--database-url` 覆盖环境变量。状态查询仅 SELECT，预演在会话锁内检查计划，不建表。写入同一版本表的进程应使用相同的 `--lock-key`，默认为 `d4u:schema-migrations`。仅在核对补录顺序后使用 `--allow-out-of-order`。

- 文件名为 `YYYYMMDDHHMMSS_lower_case.sql`，14 位时间戳全局唯一。校验覆盖注释和空白，仅统一 CRLF。已应用的文件保留原样，变更另写新版本。
- 默认每文件独立事务，文件中不要写事务控制语句。需要 `CREATE INDEX CONCURRENTLY` 时将 `-- d4u:transaction=false` 放在首行，每个文件仅放一条可安全重试的语句。执行和记账之间若中断，先核查实际对象和索引有效性再重试。
- 从 `src/index.ts` 导入 API，传入调用方的 `pg.Pool` 和 `{ dir }`。启动检查只调用 `await assertMigrationsCurrent(pool, { dir })`。缺表、待迁移或校验不符时让异常阻止启动。`getMigrationStatus` 返回版本表状态、已应用、待应用和乱序版本。校验不符会抛错。仅手动调用 `runMigrations`，它返回本次执行或预演的版本号。
- 本机 PG17 测试使用 `PGHOST`（默认 127.0.0.1）、`PGPORT`、`PGUSER`、`PGPASSWORD`，需要连接本机 postgres 库和创建数据库的权限。每个场景新建随机测试库，结束后删除该测试库。执行 `npm --prefix packages/db-migrate run typecheck` 和 `npm --prefix packages/db-migrate test`。
