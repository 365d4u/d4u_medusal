import type { PoolClient } from 'pg'
import { contentRecord, managementDb, upsertContent } from '../store-management'
import { saveContent } from '../catalog-cli/content'
import { configured, connectFeishu, reason } from './source'
import { shipmentStorage } from './media'
import { emptyResult, indexKey, liveKey, prepare, publish, syncKey, withdraw, type Index, type Result } from './reconcile'

type Mode = 'scheduled' | 'manual' | 'retry'
type Report = Result & { mode:Mode; started:string; finished?:string; error?:string; actor:string }
const now = () => new Date().toISOString()
const backupKey = 'daily_feishu_before_activation_v1'

export async function syncStatus() {
  const report:Report|undefined = await contentRecord(syncKey)
  const running = !!report && !report.finished && Date.now() - Date.parse(report.started) < 15 * 60_000
  return {
    enabled:configured(), running,
    report: report ? { ...report, actor:undefined, failed:report.failures.length, failures:report.failures.slice(0,100),
      error:report.error || (!report.finished && !running ? 'INTERRUPTED' : undefined) } : null,
  }
}

// Serialize only the short read/merge/write with d4u daily publish. Use the same lock as catalog-cli.
async function commit<T extends {payload:unknown}>(db:PoolClient, work:(raw:any,index:Index)=>T, backup=false) {
  await db.query('BEGIN')
  try {
    await db.query("SET LOCAL lock_timeout='5s'")
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[liveKey])
    const raw = await contentRecord(liveKey,db)
    const index:Index = await contentRecord(indexKey,db) ?? { versions:{}, blocked:{} }
    if (backup) {
      await saveContent(db,backupKey,{ at:now(), live:raw ?? null, index },true)
    }
    const before = JSON.stringify(raw), prior = JSON.stringify(index)
    const value = work(raw,index)
    if (JSON.stringify(value.payload) !== before) await upsertContent(db,liveKey,value.payload)
    if (JSON.stringify(index) !== prior) await upsertContent(db,indexKey,index)
    await db.query('COMMIT')
    return { value, index }
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

// Can be called by the release process before enabling jobs. Insert-only, even on retries.
export async function preserveDailySnapshot() {
  const db = await managementDb().connect()
  try { await commit(db,raw=>({payload:raw}),true) }
  finally { db.release() }
}

async function execute(db:PoolClient, report:Report, previous?:Report) {
  try {
    const source = await connectFeishu()
    const rows = await source.read()
    report.scanned = rows.length
    // Withdraw vetoed content even if the subsequent storage or status API is unavailable.
    const first = emptyResult()
    const { value, index } = await commit(db,(raw,index)=>({ payload:withdraw(rows,index,raw,first) }),!previous)
    report.removed = first.removed
    const storage = shipmentStorage(source.download)
    try {
      const ready = await prepare(rows,index,value.payload,report,storage.transfer,
        previous?.failures ?? [],report.mode === 'retry',Date.now()+4*60_000)
      // Re-read before publication in case a staff member edited a record during a long transfer.
      const current = ready.size ? await source.read() : rows
      const final = { ...report, failures:[...report.failures] }
      const merged = await commit(db,(raw,index)=>publish(current,index,raw,final,ready))
      Object.assign(report,final)
      await source.write(merged.value.updates)
    } finally { storage.close() }
  } catch (error) {
    report.error = reason(error)
  }
  report.finished = now()
  await upsertContent(db,syncKey,report)
  console.info('Daily shipment sync finished',JSON.stringify({ ...report, actor:undefined,
    failures:report.failures.length, reasons:[...new Set(report.failures.map(f=>f.reason))].slice(0,10) }))
}

export async function startSync(mode:Mode, actor='scheduler') {
  if (!configured()) return 'disabled'
  const db = await managementDb().connect()
  let handedOff = false
  try {
    // Session lock lives across downloads, but no transaction or content lock does.
    const lock = await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',[syncKey])
    if (!lock.rows[0].acquired) return 'busy'
    const previous:Report|undefined = await contentRecord(syncKey,db)
    if (mode === 'scheduled' && previous?.mode === 'scheduled' &&
        Date.now()-Date.parse(previous.started) < 60_000) return 'busy'
    const report:Report = { ...emptyResult(), mode, actor, started:now() }
    await upsertContent(db,syncKey,report)
    if (mode === 'scheduled') await execute(db,report,previous)
    else {
      handedOff = true
      void execute(db,report,previous)
        .catch(()=>console.error('Daily shipment sync report failed'))
        .finally(()=>db.release(true))
    }
    return 'started'
  } finally {
    // Discard this dedicated session so no session lock can leak into the pool.
    if (!handedOff) db.release(true)
  }
}
