import { randomBytes, randomUUID } from 'node:crypto'
import { inspectPdsObject, mapPdsObjects, verifyPdsObject, type PdsObject } from '../../lib/pds-order-media-storage'
import type { AccountDatabase } from './database'
import { AccountError } from './errors'
import { commitRequest, decide, loadStages, mediaUrl, planRequest, presignRequest, protection, readPlan,
  replaceIds, retainedHash, signPlan, snapshot, type Plan, type StageState } from './pds-order-media-plan'
import { mirroredMediaSource } from './order-stage-media'

export type PdsActor = {id:string,cli:boolean}

const targetVersions = (items:PdsObject[])=>[...new Set(items.map(item=>item.version_no))]

export async function planPdsMedia(database:AccountDatabase,body:unknown,actor:PdsActor) {
  const {items,check_r2} = planRequest.parse(body)
  const groups = new Map<string,typeof items>()
  for (const row of items) {
    const key = row.order_no+':'+row.stage
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key)!.push(row)
  }
  const stages = await database.run(work=>work.transaction(async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return loadStages(db,[...new Set(items.map(i=>i.order_no))])
  }))
  const additions:PdsObject[] = []
  const details = [...groups.values()].map(group=>{
    const {order_no,stage} = group[0]
    const {plan,...detail} = decide(stages(order_no,stage),group,actor.id)
    if (!plan) return {...detail,mode:null,replace_count:0,insertable_count:0,r2_keys:[]}
    additions.push(...plan.items)
    return {...detail,mode:plan.mode,replace_count:plan.replace_ids.length,
      target_version_nos:targetVersions(plan.items),
      insertable_count:plan.items.length,r2_keys:plan.items.map(i=>i.r2_key),plan_token:signPlan(plan)}
  })
  const objects = check_r2 ? await mapPdsObjects(additions,item=>inspectPdsObject(item,false)) : []
  const missing = objects.filter(o=>o.status==='missing')
  const sources = new Map<string,number>()
  for (const detail of details) for (const source of detail.other_sources)
    sources.set(source,(sources.get(source)??0)+1)
  return {details,objects,summary:{
    other_source_stages:Object.fromEntries(sources),
    insert_empty_stages:details.filter(d=>d.mode==='insert_empty').length,
    append_pds_stages:details.filter(d=>d.mode==='append_pds').length,
    advanced_version_stages:details.filter(d=>d.advances_version).length,
    replace_croper_stages:details.filter(d=>d.mode==='replace_croper').length,
    replace_croper_rows:details.reduce((n,d)=>n+d.replace_count,0),
    importable_orders:new Set(details.filter(d=>d.status==='ready').map(d=>d.order_no)).size,
    new_files:additions.length,duplicates:details.reduce((n,d)=>n+d.duplicate_count,0),
    r2_reused_objects:objects.length-missing.length,r2_upload_objects:missing.length,
    r2_upload_bytes:missing.reduce((n,o)=>n+o.byte_size,0),check_r2,
    stages:Object.fromEntries([...new Set(details.map(d=>d.status))].map(s=>[s,details.filter(d=>d.status===s).length])),
  }}
}

export async function presignPdsMedia(body:unknown,actor:PdsActor) {
  const input = presignRequest.parse(body)
  const tokens = 'plan_tokens' in input ? input.plan_tokens : [input.plan_token]
  let items = tokens.flatMap(token=>readPlan(token,actor.id).items)
  if ('r2_keys' in input) {
    const keys = new Set(input.r2_keys)
    items = items.filter(item=>keys.has(item.r2_key))
    if (items.length!==keys.size) throw new AccountError(403,'PDS_KEY_NOT_PLANNED')
  }
  return {objects:await mapPdsObjects(items,item=>inspectPdsObject(item,true))}
}

const newId = (prefix:'OSM'|'OSV')=>prefix+'_'+randomBytes(16).toString('hex').toUpperCase()

// A retry after a lost response is safe only if subtracting our precise receipts
// restores the signed set of retained media (old replaced files no longer exist).
function replay(state:StageState,plan:Plan) {
  const receipts = new Map(plan.items.map(item=>[item.source_report_id,item]))
  const media = state.media.filter(row=>{
    const item = receipts.get(row.source_report_id)
    return !item || row.source_system!=='pds_order_media' || row.order_id!==plan.order_id ||
      row.media_url!==mediaUrl(item) || row.version_no!==item.version_no
  })
  if (state.media.length-media.length!==plan.items.length) return false
  return retainedHash(media)===plan.retained_hash
}

export async function commitPdsMedia(database:AccountDatabase,body:unknown,actor:PdsActor) {
  const {plan_token,batch_id} = commitRequest.parse(body)
  const plan = readPlan(plan_token,actor.id)
  const {order_id,order_no,stage,items} = plan
  await mapPdsObjects(items,item=>verifyPdsObject(item))
  const result = (status:string,inserted_count=0,replaced_count=0)=>({order_no,stage,status,inserted_count,replaced_count})
  return database.run(work=>work.transaction(async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
    await db.query('SELECT id FROM public.d4u_order WHERE id=$1 FOR UPDATE',[order_id])
    if (plan.exp<=Date.now()/1000) throw new AccountError(403,'INVALID_PDS_PLAN')
    const state = (await loadStages(db,[order_no]))(order_no,stage)
    if (!state || state.order.id!==order_id) return result('conflict_replan_required')
    const protectedStatus = protection(state)
    if (protectedStatus) return result(protectedStatus)
    if (snapshot(state)!==plan.precondition_snapshot_hash)
      return result(replay(state,plan)?'already_committed':'conflict_replan_required')
    const ids = replaceIds(state)
    if (JSON.stringify(ids)!==JSON.stringify(plan.replace_ids) || (ids.length>0)!==(plan.mode==='replace_croper'))
      return result('conflict_replan_required')
    const retained = state.media.filter(m=>m.source_system==='pds_order_media')
    const additions = items.filter(i=>!retained.some(m=>m.media_url===mediaUrl(i) || m.source_report_id===i.source_report_id))
    if (!additions.length) return result('already_committed')
    if (ids.length) {
      const removed = await db.query(`DELETE FROM public.d4u_order_stage_media
        WHERE order_id=$1 AND gallery_kind=$2 AND source_system=$3 AND is_visible AND id=ANY($4::text[])
        RETURNING id`,[order_id,stage,mirroredMediaSource,ids])
      if (removed.rows.length!==ids.length) throw new AccountError(409,'PDS_REPLACEMENT_CONFLICT')
    }
    const versions = new Map(state.versions.map(v=>[v.version_no,v.id]))
    const positions = new Map<number,number>()
    for (const row of retained)
      positions.set(row.version_no,Math.max(positions.get(row.version_no)??-1,row.sort_order))
    const previousVersion = Math.max(1,...positions.keys())
    for (const item of additions) {
      const {version_no,media_type,source_report_id,source_updated_at} = item
      if (!versions.has(version_no)) {
        const id = newId('OSV')
        await db.query(`INSERT INTO public.d4u_order_stage_version(id,order_id,stage_bucket,version_no,created_by)
          VALUES ($1,$2,$3,$4,$5)`,[id,order_id,stage,version_no,actor.id])
        versions.set(version_no,id)
      }
      const position = (positions.get(version_no)??-1)+1
      positions.set(version_no,position)
      const {rows} = await db.query(`INSERT INTO public.d4u_order_stage_media
        (id,order_id,order_no,source_system,source_report_id,gallery_kind,media_type,media_role,media_url,
          version_no,stage_version_id,sort_order,captured_at,snapshot_at,is_visible)
        VALUES ($1,$2,$3,'pds_order_media',$4,$5,$6,$7,$8,$9,$10,$11,$12,now(),true)
        ON CONFLICT (source_system,source_report_id) DO NOTHING RETURNING id`,
        [newId('OSM'),order_id,order_no,source_report_id,stage,media_type,media_type==='video'?'video':'orig',
          mediaUrl(item),version_no,versions.get(version_no),position,source_updated_at??item.source_created_at??null])
      if (!rows.length) throw new AccountError(409,'PDS_RECEIPT_CONFLICT')
    }
    // The queue stores a logical reference without a foreign key. Keep that version
    // even when empty. The track read model starts from visible media only.
    if (ids.length) await db.query(`DELETE FROM public.d4u_order_stage_version v
      WHERE v.order_id=$1 AND v.stage_bucket=$2 AND v.version_no>1 AND v.version_no=ANY($3::int[])
        AND NOT EXISTS (SELECT 1 FROM public.d4u_order_stage_media m WHERE m.stage_version_id=v.id OR
          (m.order_id=v.order_id AND m.gallery_kind=v.stage_bucket AND m.version_no=v.version_no))
        AND NOT EXISTS (SELECT 1 FROM public.d4u_order_progress_queue q WHERE q.stage_version_id=v.id)`,
      [order_id,stage,state.media.filter(m=>m.source_system===mirroredMediaSource).map(m=>m.version_no)])
    const route = '/admin/order-media/pds-import/commit'
    await db.query(`INSERT INTO public.d4u_staff_audit_log
      (id,request_id,actor_type,actor_id,source_channel,http_method,route_template,action,resource_type,
        resource_id,status_code,outcome,duration_ms,safe_summary_json)
      VALUES ($1,$2,$3,$4,$5,'POST',$6,$7,'pds_order_media',$8,200,'success',0,$9)`,
      [randomUUID(),randomUUID(),actor.cli?'cli_staff':'staff',actor.id,actor.cli?'cli':'admin_web',route,plan.mode,
        order_id,{batch_id,order_id,stage,target_version_nos:targetVersions(additions),
          advances_version:additions.some(i=>i.version_no>previousVersion),
          inserted_count:additions.length,replaced_count:ids.length}])
    return result('committed',additions.length,ids.length)
  }))
}
