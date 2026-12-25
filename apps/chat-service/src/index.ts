import { run } from 'graphile-worker'
import { config } from './config'
import { database, migrate } from './db/migrate'
import { tasks } from './worker/deliver'
import { consume } from './crm-bridge/mq-consumer'
import { createApp } from './app'

async function start() {
  const c = config()
  const pool = database()
  await migrate(pool)
  const {app,streams,media} = await createApp(pool,c)
  const worker = await run({pgPool:pool,concurrency:2,noHandleSignals:true,taskList:tasks(pool,c,media,streams)})
  let closing = false
  let stopQueue:()=>Promise<void> = async()=>{}
  const shutdown = async (code:number)=>{
    if (closing) return
    closing = true
    process.exitCode=code
    await stopQueue()
    await worker.stop()
    await app.close()
    await pool.end()
  }
  stopQueue = await consume(c,pool,streams,()=>void shutdown(1))
  if (closing) return
  worker.promise.catch(()=>void shutdown(1))
  process.once('SIGINT',()=>void shutdown(0))
  process.once('SIGTERM',()=>void shutdown(0))
  await app.listen({port:c.LIVE_CHAT_PORT,host:c.LIVE_CHAT_HOST})
}
start().catch(()=>{ console.error('Live Chat startup failed. Check configuration and dependencies.'); process.exit(1) })
