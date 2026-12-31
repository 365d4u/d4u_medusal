import { createHash } from 'node:crypto'
import { parseShipmentSnapshot } from './snapshot'
import { fieldText, reason, SyncError, type Row, type Attachment } from './source'
import type { Media } from './media'

function snapshot(raw: any) {
  const parsed = parseShipmentSnapshot(raw)
  if (!parsed) throw new Error('Unrecognized shipment snapshot. Refusing to replace historical data.')
  return parsed
}

export const liveKey = 'feishu_daily_shipments'
export const syncKey = 'daily_feishu_sync'
export const indexKey = 'daily_feishu_index'
export const limit = 1.95 * 1024 ** 2
export type Index = { versions:Record<string,string>; blocked:Record<string,string> }
export type Failure = { id:string; code:string; reason:string; attemptedAt?:number }
export type Result = {
  scanned:number; added:number; updated:number; removed:number; pending:number; failures:Failure[]
}
export const emptyResult = ():Result => ({ scanned:0, added:0, updated:0, removed:0, pending:0, failures:[] })
export const keyOf = (code:string) => code.trim().replace(/^order(?:\s+#?|\s*#)\s*/i,'').replace(/^#+/,'').trim().toUpperCase()
const itemCode = (item:any) => keyOf(fieldText((item?.fields ?? item)?.['产品编号']))
const publicId = (row:Row) => 'fs:' + createHash('sha256').update(row.id).digest('hex').slice(0,32)
const isCli = (item:any) => String(item?.record_id).startsWith('cli:')
const isManaged = (item:any) => String(item?.record_id).startsWith('fs:')

export function restrictions(rows:Row[], index:Index) {
  // Missing records or partial API visibility never implicitly revoke a known veto.
  const ids = new Set<string>()
  for (const row of rows) {
    if (row.blocked) {
      index.blocked[row.id] = keyOf(row.code) || index.blocked[row.id] || ''
      delete index.versions[row.id]
      ids.add(publicId(row))
      ids.add(row.id)
    } else {
      delete index.blocked[row.id]
      for (const part of row.related ?? []) delete index.blocked[part.id]
    }
  }
  const codes = new Set(Object.values(index.blocked).filter(Boolean))
  return {
    blocked: (row:Row) => row.blocked || codes.has(keyOf(row.code)),
    remove: (item:any) => ids.has(item?.record_id) || codes.has(itemCode(item)),
  }
}

export function withdraw(rows:Row[], index:Index, raw:any, result:Result) {
  const { items,payload } = snapshot(raw)
  const policy = restrictions(rows,index)
  for (let i=items.length-1; i>=0; i--) {
    if (!policy.remove(items[i])) continue
    items.splice(i,1)
    result.removed++
  }
  return payload
}

export type Ready = Map<string,{ fingerprint:string; media:Media[] }>
export async function prepare(rows:Row[], index:Index, raw:any, result:Result,
  transfer:(file:Attachment)=>Promise<Media>, previous:Failure[], retryOnly:boolean, deadline:number) {
  const { items } = snapshot(raw)
  const existing = new Set(items.map(item=>item?.record_id))
  const cli = new Set(items.filter(isCli).map(itemCode))
  const failed = new Map(previous.map(f=>[f.id,f]))
  const ready:Ready = new Map()
  const policy = restrictions(rows,index)
  let attempts = 0
  // During backfill prefer new work to repeated failures, so bad files cannot stall progress.
  const priority = (row:Row) => failed.get(row.id)?.attemptedAt ?? 0
  const work = [...rows].sort((a,b) => priority(a)-priority(b) || b.time-a.time)
  for (const row of work) {
    if (policy.blocked(row)) continue
    const unchanged = index.versions[row.id] === row.fingerprint && existing.has(publicId(row))
    if (unchanged) continue
    try {
      if (row.error) throw new SyncError(row.error)
      if (cli.has(keyOf(row.code))) throw new SyncError('CLI_CONFLICT')
      if ((retryOnly && !failed.has(row.id)) || attempts >= 60 || Date.now() >= deadline) {
        const deferred = failed.get(row.id)
        if (deferred) result.failures.push(deferred)
        result.pending++
        continue
      }
      attempts++
      const media:Media[] = []
      for (const file of row.files) {
        if (Date.now() >= deadline) throw new SyncError('TIMEOUT')
        media.push(await transfer(file))
      }
      ready.set(row.id, { fingerprint:row.fingerprint, media })
    } catch (error) {
      result.failures.push({ id:row.id, code:row.error === 'INVALID_CODE' ? '' : row.code, reason:reason(error), attemptedAt:Date.now() })
    }
  }
  return ready
}

// Always merge into the newest locked snapshot. No external I/O inside the transaction.
export function publish(rows:Row[], index:Index, raw:any, result:Result, ready:Ready) {
  const { items,payload } = snapshot(withdraw(rows,index,raw,result))
  const policy = restrictions(rows,index)
  const cli = new Set(items.filter(isCli).map(itemCode))
  const existing = new Map(items.map(item=>[item?.record_id,item]))
  const updates = new Map<string,string>()
  const failed = new Set(result.failures.map(f=>f.id))
  const mark = (row:Row,status:string) => {
    for (const part of [row,...(row.related ?? [])]) if (part.status !== status) updates.set(part.id,status)
  }
  let size = Buffer.byteLength(JSON.stringify(payload))
  result.scanned = rows.reduce((n,r)=>n+1+(r.related?.length ?? 0),0)
  for (const row of rows) {
    if (policy.blocked(row)) { mark(row,'已下架'); continue }
    if (failed.has(row.id)) { mark(row,'同步失败'); continue }
    const id = publicId(row)
    const batch = ready.get(row.id)
    if (!batch) {
      if (existing.has(id) && index.versions[row.id] === row.fingerprint) mark(row,'已同步')
      else if (row.status === '已同步' || row.status === '已下架') mark(row,'待同步')
      continue
    }
    if (batch.fingerprint !== row.fingerprint || row.error) {
      result.pending++
      mark(row,'待同步')
      continue
    }
    // Old WordPress snapshots use db_<product_no>. Never replace independent CLI publications.
    const prior = existing.get(id) ?? existing.get(row.id) ?? items.find(item =>
      !isCli(item) && itemCode(item) === keyOf(row.code) &&
      (!isManaged(item) || item.fields?.['时间'] === row.time))
    const item = { record_id:id, fields:{
      '产品编号':row.code, '时间':row.time, '每日出货素材':batch.media,
    } }
    const bytes = Buffer.byteLength(JSON.stringify(item))
    const nextSize = size + bytes + (prior ? -Buffer.byteLength(JSON.stringify(prior)) : 1)
    if (cli.has(keyOf(row.code)) || nextSize >= limit) {
      result.failures.push({ id:row.id, code:row.code, reason:nextSize >= limit ? 'CAPACITY' : 'CLI_CONFLICT', attemptedAt:Date.now() })
      mark(row,'同步失败')
      continue
    }
    if (prior) {
      items[items.indexOf(prior)] = item
      existing.delete(prior.record_id)
      result.updated++
    } else {
      items.push(item)
      result.added++
    }
    size = nextSize
    existing.set(id,item)
    index.versions[row.id] = row.fingerprint
    mark(row,'已同步')
  }
  return { payload, updates }
}
