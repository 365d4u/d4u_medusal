import { setTimeout as sleep } from 'node:timers/promises'
import { apiClient,integer,required,type State } from './api'
import { previewProducts,readOnly,repairProducts,replayOrders,snapshot,streams,summary,type Watermarks } from './source'
import { repairFulfillment } from './repair-fulfillment'
import { mediaOnce } from './media'

async function syncContext(options:string) {
  const api=apiClient()
  const state=await api<State>('state?media_limit=0'+options)
  const marks:Watermarks=Object.fromEntries(state.streams.map(s=>[s.stream_key,s.cursor_ts]))
  const times=streams.map(s=>marks[s]).filter((t):t is string=>!!t).map(Date.parse)
  const expected_watermark=times.length?new Date(Math.max(...times)).toISOString():null
  const url=required('FLOW_DATABASE_URL')
  return {api,state,marks,times,expected_watermark,url}
}

export async function syncOnce(dry=false,reconcile=false,since?:Date) {
  const {api,state,marks,times,expected_watermark,url}=await syncContext(reconcile?'&reconcile=1':since?'':'&conflicts=1')
  if (since) {
    // Only replay the selected products. Never move any incremental checkpoint.
    const {orders,skipped}=await readOnly(url,db=>replayOrders(db,since))
    const size=integer('BATCH_SIZE',100,250)
    if (!dry) for (let i=0;i<orders.length;i+=size)
      await api('apply-batch',{expected_watermark,orders:orders.slice(i,i+size)})
    return {dry_run:dry,since:since.toISOString(),skipped:{orders:skipped},counts:{orders:orders.length}}
  }
  if (reconcile) {
    const source=await readOnly(url,summary)
    const lag_seconds=Math.max(0,Math.floor((Date.now()-Math.min(...times))/1000))
    const lag_alert=times.length!==streams.length || lag_seconds>integer('LAG_ALERT_SECONDS',900,86400*30)
    const count_delta=state.summary!.order_count-source.order_count
    const digest_match=state.summary!.order_digest===source.order_digest
    if (!dry) await api('apply-batch',{reconcile_summary:{...source,lag_seconds,lag_alert}})
    return {order_count:source.order_count,count_delta,digest_match,lag_seconds,lag_alert,alert:lag_alert || !digest_match || !!count_delta}
  }
  if (!state.conflict_emails) throw new Error('Missing conflict inventory')
  const {stream_cursors,skipped,conflict_snapshot,...groups}=await readOnly(url,db=>
    snapshot(db,marks,integer('OVERLAP_MINUTES',10,1440),state.conflict_emails))
  const size=integer('BATCH_SIZE',100,250)
  // The last request is the only checkpoint. Any interrupted run replays idempotent pages.
  if (!dry) {
    const {customers,...orders}=groups
    const {owners,...evidence}=conflict_snapshot
    for (let i=0;i<customers.length;i+=size)
      await api('apply-batch',{expected_watermark,customers:customers.slice(i,i+size)})
    for (let i=0;i<owners.length;i+=size)
      await api('apply-batch',{expected_watermark,conflict_snapshot:{...evidence,owners:owners.slice(i,i+size)}})
    for (const [name,rows] of Object.entries(orders)) {
      for (let i=0;i<rows.length;i+=size)
        await api('apply-batch',{expected_watermark,[name]:rows.slice(i,i+size)})
    }
    await api('apply-batch',{expected_watermark,stream_cursors})
  }
  return {dry_run:dry,skipped,counts:Object.fromEntries(Object.entries(groups).map(([key,rows])=>[key,rows.length]))}
}

async function main(args:string[]) {
  const command=args[0]?.startsWith('-')?'sync':args.shift()??'sync'
  if (command==='backfill-preview') {
    if (args.length>1 || (args.length && !['--dry-run','--apply'].includes(args[0]))) throw new Error('Invalid backfill')
    const {api,url,expected_watermark}=await syncContext('')
    const {scanned,previews}=await readOnly(url,previewProducts)
    const size=integer('BATCH_SIZE',100,250),apply=args[0]==='--apply'
    let changed=0
    for (let i=0;i<previews.length;i+=size) {
      if (i) await sleep(250)
      const page=previews.slice(i,i+size)
      const result=await api<{changed:number}>('apply-batch',{action:command,apply,expected_watermark,previews:page})
      if (!Number.isSafeInteger(result.changed) || result.changed<0 || result.changed>page.length)
        throw new Error('Invalid backfill count')
      changed+=result.changed
    }
    console.log(JSON.stringify({command,dry_run:!apply,scanned,eligible:previews.length,changed}))
    return
  }
  if (command==='repair-fulfillment-mode') {
    if (args.length>1 || (args.length && !['--dry-run','--apply'].includes(args[0]))) throw new Error('Invalid repair')
    const {api,url,expected_watermark}=await syncContext('')
    const products=await readOnly(url,repairProducts)
    const result=await repairFulfillment(products,expected_watermark,args[0]==='--apply',api)
    console.log(JSON.stringify({command,...result}))
    return
  }
  const start=args.indexOf('--since')
  let since:Date|undefined
  if (start!==-1) {
    const [,date]=args.splice(start,2)
    if (command!=='sync' || !args.includes('--once') || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      new Date(date).toISOString().slice(0,10)!==date) throw new Error('Invalid replay')
    since=new Date(date+'T00:00:00+08:00')
  }
  const dry=args.includes('--dry-run')
  const daemon=args.includes('--daemon') || (!dry && !args.includes('--once') && command!=='reconcile')
  if (!['sync','media','reconcile'].includes(command) || args.some(a=>!['--daemon','--once','--dry-run'].includes(a)) ||
    (daemon && (dry || args.includes('--once') || command==='reconcile')) || (command==='media' && dry))
    throw new Error('Invalid arguments')
  do {
    try {
      const result=command==='media'?await mediaOnce():await syncOnce(dry,command==='reconcile',since)
      console.log(JSON.stringify({command,...result}))
      if (!daemon && ('alert' in result && result.alert || 'failed' in result && result.failed)) process.exitCode=2
    } catch {
      if (!daemon) throw new Error('Run failed')
      console.error(JSON.stringify({command,error:'RUN_FAILED'}))
    }
    if (daemon) await sleep(integer('POLL_SECONDS',180,86400)*1000)
  } while (daemon)
}
if (require.main===module) main(process.argv.slice(2)).catch(()=>{
  console.error(JSON.stringify({error:'RUN_FAILED'}))
  process.exitCode=1
})
