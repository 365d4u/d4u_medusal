import { setTimeout as sleep } from 'node:timers/promises'
import { apiClient,integer,required,type State } from './api'
import { readOnly,snapshot,streams,summary,type Watermarks } from './source'
import { mediaOnce } from './media'

export async function syncOnce(dry=false,reconcile=false) {
  const api=apiClient()
  const state=await api<State>('state?media_limit=0'+(reconcile?'&reconcile=1':''))
  const marks:Watermarks=Object.fromEntries(state.streams.map(s=>[s.stream_key,s.cursor_ts]))
  const times=streams.map(s=>marks[s]).filter((t):t is string=>!!t).map(Date.parse)
  const expected_watermark=times.length?new Date(Math.max(...times)).toISOString():null
  const url=required('FLOW_DATABASE_URL')
  if (reconcile) {
    const source=await readOnly(url,summary)
    const lag_seconds=Math.max(0,Math.floor((Date.now()-Math.min(...times))/1000))
    const lag_alert=times.length!==streams.length || lag_seconds>integer('LAG_ALERT_SECONDS',900,86400*30)
    const count_delta=state.summary!.order_count-source.order_count
    const digest_match=state.summary!.order_digest===source.order_digest
    if (!dry) await api('apply-batch',{reconcile_summary:{...source,lag_seconds,lag_alert}})
    return {order_count:source.order_count,count_delta,digest_match,lag_seconds,lag_alert,alert:lag_alert || !digest_match || !!count_delta}
  }
  const {stream_cursors,skipped,...groups}=await readOnly(url,db=>snapshot(db,marks,integer('OVERLAP_MINUTES',10,1440)))
  const size=integer('BATCH_SIZE',100,250)
  // The last request is the only checkpoint. Any interrupted run replays idempotent pages.
  if (!dry) {
    for (const [name,rows] of Object.entries(groups)) {
      for (let i=0;i<rows.length;i+=size)
        await api('apply-batch',{expected_watermark,[name]:rows.slice(i,i+size)})
    }
    await api('apply-batch',{expected_watermark,stream_cursors})
  }
  return {dry_run:dry,skipped,counts:Object.fromEntries(Object.entries(groups).map(([key,rows])=>[key,rows.length]))}
}

async function main(args:string[]) {
  const command=args[0]?.startsWith('-')?'sync':args.shift()??'sync'
  const dry=args.includes('--dry-run')
  const daemon=args.includes('--daemon') || (!dry && !args.includes('--once') && command!=='reconcile')
  if (!['sync','media','reconcile'].includes(command) || args.some(a=>!['--daemon','--once','--dry-run'].includes(a)) ||
    (daemon && (dry || args.includes('--once') || command==='reconcile')) || (command==='media' && dry))
    throw new Error('Invalid arguments')
  do {
    try {
      const result=command==='media'?await mediaOnce():await syncOnce(dry,command==='reconcile')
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
