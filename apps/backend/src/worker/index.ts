import { closeAccountEmailTransporter } from '../adapters/account-email'
import { triggerGracefulShutdown } from '../lib/graceful-shutdown'
import { closePaymentPools } from '../modules/payment-shared/security'
import { websiteCron } from './cron'
import { commsTasks, websiteTasks } from './registry'
import { log, runnerPreset, workerOptions } from './runtime'
import { runReviewBackfill } from './review-media-opt-backfill'

const shutdownLogger = {
  info() {},
  warn() {
    log('shutdown_hook_warning', 'warning')
  },
  error() {
    log('shutdown_hook_error', 'error')
  },
}

export async function startWebsiteWorker() {
  const {run,parseCronItems} = await import('graphile-worker')
  const options = await workerOptions()
  const db = options.pgPool
  let stopSignal: NodeJS.Signals = 'SIGTERM'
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
      parsedCronItems:parseCronItems(websiteCron()),
      preset:runnerPreset(),
      noHandleSignals:true,
      taskList,
    })
    let stopping: Promise<void> | undefined
    const stop = (signal: NodeJS.Signals) => {
      stopSignal = signal
      if (!stopping) {
        log('draining')
        stopping = runner.stop()
      }
    }
    const onSigInt = () => stop('SIGINT')
    const onSigTerm = () => stop('SIGTERM')
    process.on('SIGINT',onSigInt)
    process.on('SIGTERM',onSigTerm)
    log('started')
    try {
      await runner.promise
      await stopping
      if (!stopping) throw new Error('Unexpected worker exit')
      log('stopped')
    } finally {
      process.off('SIGINT',onSigInt)
      process.off('SIGTERM',onSigTerm)
    }
  } finally {
    await Promise.allSettled([
      triggerGracefulShutdown(stopSignal, {
        drainTimeoutMs: 0,
        hookTimeoutMs: 3000,
        hardTimeoutMs: 0,
        exitOnComplete: false,
        logger: shutdownLogger,
      }),
      closePaymentPools(),
      Promise.resolve().then(() => closeAccountEmailTransporter()),
      db.end(),
    ])
  }
}

if (require.main === module) {
  const backfill = process.argv[2] === 'review-media-opt-backfill'
  const main = backfill ? runReviewBackfill(process.argv.slice(3)) : startWebsiteWorker()
  main.catch(() => {
    log(backfill ? 'review_media_backfill_failed' : 'worker_failed', 'error')
    process.exitCode = 1
  })
}
