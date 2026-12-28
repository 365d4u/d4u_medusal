import { pdsCron } from '../lib/pds-media/tasks'
import { commsTasks, websiteTasks } from './registry'
import { log, runnerPreset, workerOptions } from './runtime'

export async function startWebsiteWorker() {
  const {run,parseCronItems} = await import('graphile-worker')
  const options = await workerOptions()
  const db = options.pgPool
  try {
    const taskList = websiteTasks(db)
    const {rows:[{installed}]}=await db.query("SELECT to_regclass('public.d4u_comms_delivery_log') IS NOT NULL AS installed")
    if(installed)Object.assign(taskList,commsTasks(db))
    if (!Object.keys(taskList).length) {
      log('no_tasks_enabled')
      return
    }
    const runner = await run({
      ...options,
      parsedCronItems:parseCronItems(pdsCron()),
      preset:runnerPreset(),
      noHandleSignals:true,
      taskList,
    })
    let stopping: Promise<void> | undefined
    const stop = () => {
      if (!stopping) {
        log('draining')
        stopping = runner.stop()
      }
    }
    process.on('SIGINT',stop)
    process.on('SIGTERM',stop)
    log('started')
    try {
      await runner.promise
      await stopping
      if (!stopping) throw new Error('Unexpected worker exit')
      log('stopped')
    } finally {
      process.off('SIGINT',stop)
      process.off('SIGTERM',stop)
    }
  } finally { await db.end() }
}

if (require.main===module) startWebsiteWorker().catch(()=>{
  log('worker_failed','error')
  process.exitCode = 1
})
