import { isDeepStrictEqual } from 'node:util'
import type { MedusaRequest } from '@medusajs/framework/http'
import type { PinItem, PinChange, PinChanges } from '../shared/contracts'
import { pinChangesSchema, safePinSummary } from '../shared/contracts/marketing-hub'
import type { Audit, Change } from '../modules/high-custom-pins/service'
import { contentAudit } from './staff-audit'
import { hubActor } from './marketing-hub/auth'

function asset(item:PinItem,from_position?:number,to_position?:number):PinChange {
  const {kind,pin_id} = item
  const base = {pin_id,kind,from_position,to_position}
  if (kind==='product') return {...base,product_id:item.product_id,product_handle:item.product_handle}
  return {...base,daily_record_id:item.daily_record_id ?? undefined,
    media_index:item.media_index ?? (item.from_daily ? 0 : undefined),
    title:safePinSummary.safeParse(item.title).data}
}

export function pinChanges(before:PinItem[],after:PinItem[]):PinChanges {
  const prior = new Map(before.map(item=>[item.pin_id,item]))
  const next = new Set(after.map(item=>item.pin_id))
  const changes:PinChanges = {added:[],removed:[],moved:[],updated:[]}
  for (const item of before) if (!next.has(item.pin_id)) changes.removed.push(asset(item,item.position))
  for (const item of after) {
    const old = prior.get(item.pin_id)
    const change = asset(item,old?.position,item.position)
    if (!old) changes.added.push(change)
    else {
      if (item.position!==old.position) changes.moved.push(change)
      if (!isDeepStrictEqual({...old,position:item.position},item)) changes.updated.push(change)
    }
  }
  return pinChangesSchema.parse(changes)
}

export function pinAudit(req:MedusaRequest,start:number,action:Change,target_version?:number):Audit {
  return async (db,{scope,version,revision,count,summary,publish},previous,before,after)=>{
    const actor = hubActor(req)
    const row = contentAudit(req,start,{scope,version,revision,count,summary,
      previous_version:previous.version,previous_revision:previous.revision})
    Object.assign(row.safe_summary_json,{
      action_kind:action==='prepend' ? publish ? 'prepend_publish' : 'prepend_draft' : action,
      actor_mode:actor?.actor_mode ?? 'human',ai_task_id:actor?.ai_task_id,request_id:actor?.request_id,
      target_version,changes:pinChanges(before,after),
    })
    await db.query('INSERT INTO public.d4u_staff_audit_log '+
      'SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log,$1::jsonb)',[JSON.stringify(row)])
  }
}
