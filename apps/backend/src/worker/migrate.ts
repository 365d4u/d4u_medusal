import { log, workerOptions } from './runtime'

export async function migrateWebsiteWorker() {
  const {runMigrations} = await import('graphile-worker')
  const options = await workerOptions()
  try {
    await runMigrations(options)
    log('migrated')
  } finally { await options.pgPool.end() }
}

if (require.main===module) migrateWebsiteWorker().catch(()=>{
  log('migration_failed','error')
  process.exitCode = 1
})
