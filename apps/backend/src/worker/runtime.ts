import { deliveryEngineIssues } from '../lib/delivery-engine-guard'
import { migrationDirectory } from '../lib/migration-directory'
import { assertMigrationsCurrent } from '../shared/db-migrate'
import { Pool } from 'pg'

export function log(event: string, level = 'info', details?: Record<string, string>) {
  console.log(JSON.stringify({ service: 'd4u-medusa-worker', event, level, ...details }))
}

export function workerRuntimeIssues(env: NodeJS.ProcessEnv = process.env): string[] {
  return deliveryEngineIssues(env)
}

function positive(value: string|undefined, fallback: number, max = 2147483647) {
  if (!value) return fallback
  if (!/^\d+$/.test(value) || Number(value)<1 || Number(value)>max)
    throw new Error('Invalid worker setting')
  return Number(value)
}

export async function workerOptions() {
  const {Logger} = await import('graphile-worker')
  const engineIssues = workerRuntimeIssues(process.env)
  if (engineIssues.length) {
    const message = `Invalid delivery engine configuration: ${engineIssues.join(', ')}`
    log('invalid_delivery_engine', 'error', { message })
    throw new Error(message)
  }
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('Missing database URL')
  const concurrency = positive(process.env.WEBSITE_WORKER_CONCURRENCY,5,100)
  const pollInterval = positive(process.env.WEBSITE_WORKER_POLL_INTERVAL_MS,2000)
  const pgPool = new Pool({connectionString,max:concurrency+3})
  pgPool.on('error',()=>log('pool_error','error'))
  pgPool.on('connect',client=>client.on('error',()=>log('client_error','error')))
  try {
    await assertMigrationsCurrent(pgPool, { dir: migrationDirectory(), allowMissingBaseline: true })
  } catch (error) {
    await pgPool.end()
    if (error instanceof Error && /^(Missing public|Schema outdated|Migration checksum|Invalid migration|Duplicate migration)/.test(error.message))
      log(error.message, 'error')
    throw error
  }
  const logger = new Logger(()=>level=>{
    if (level==='error' || level==='warning') log('graphile_worker',level)
  })
  return {pgPool,logger,schema:'graphile_worker',concurrency,pollInterval}
}

// run() normally bootstraps and applies pending migrations itself. Guard both
// paths with official hooks before any DDL, including on dependency upgrades.
export function runnerPreset(): GraphileConfig.Preset {
  // In Graphile 0.18 the unbatched completion path is fire-and-forget.
  // Zero-delay batches participate in runner.stop(), including job unlocks.
  const worker = {completeJobBatchDelay:0,failJobBatchDelay:0}
  return {worker,...requireMigrated}
}

const requireMigrated: GraphileConfig.Preset = {
  plugins:[{
    name:'WebsiteExplicitMigrations',
    worker:{hooks:{
      prebootstrap() { throw new Error('Run worker:migrate first') },
      async premigrate(ctx,{client}) {
        const {rows:[row]} = await client.query('SELECT max(id) AS revision FROM graphile_worker.migrations')
        if (row.revision!==ctx.maxMigrationNumber) throw new Error('Check worker migration revision')
      },
    }},
  }],
}
