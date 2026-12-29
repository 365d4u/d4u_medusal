import { DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU, flowProductType, repairReasons,
  type FlowRepairBatch, type RepairReason, type RepairReport } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { AccountError } from './errors'
import { genericLine } from './order-products'

// Only the internal placeholder is disposable. Keep real items, order and
// exact JSON values in PostgreSQL, including mixed historical snapshots.
const placeholder=JSON.stringify([{is_generic_custom_product:true,sku:DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU}])
export const withoutGenericLines=`CASE WHEN o.line_items @> '${placeholder}'::jsonb THEN (
  SELECT jsonb_agg(item ORDER BY pos)
  FROM jsonb_array_elements(o.line_items) WITH ORDINALITY AS items(item,pos)
  WHERE NOT (item @> ('${placeholder}'::jsonb->0))
) ELSE o.line_items END`

type Candidate = {
  id:string, no:string, origin:string, is_test:boolean, native:boolean, pending:boolean, invalid:boolean,
  fulfillment_mode:string, product_type:string|null, needs_line:boolean, has_placeholder:boolean
}

export async function repairFulfillment(db:Connection,batch:FlowRepairBatch):Promise<RepairReport> {
  // The caller establishes a read-only snapshot or holds the common sync lock.
  // Include all live origins in the uniqueness check before filtering.
  const {rows}=await db.query<Candidate>(`SELECT o.id,upper(btrim(o.order_no)) no,o.origin,o.is_test,
      o.medusa_order_id IS NOT NULL native,coalesce(o.detail_json#>>'{classification,pending}'='true',false) pending,
      coalesce(jsonb_typeof(o.detail_json)<>'object' OR jsonb_typeof(o.line_items)<>'array',false) invalid,
      o.fulfillment_mode,o.detail_json->>'flow_product_type' product_type,
      o.line_items IS NULL OR o.line_items='[]'::jsonb needs_line,
      coalesce(o.line_items @> '${placeholder}'::jsonb,false) has_placeholder
    FROM public.d4u_order o WHERE o.deleted_at IS NULL AND upper(btrim(o.order_no))=ANY($1::text[])
    ORDER BY o.id ${batch.apply?'FOR UPDATE':''}`,[batch.products.map(p=>p.order_no)])
  const unique=new Map<string,Candidate|null>()
  for (const row of rows) unique.set(row.no,unique.has(row.no)?null:row)

  const counts=Object.fromEntries(repairReasons.map(r=>[r,0])) as RepairReport['counts']
  const samples:RepairReport['samples']=[]
  const changes:{id:string,product_type:string,mode:string}[]=[]
  let needGeneric=false
  function plan({order_no,product_type}:FlowRepairBatch['products'][number]):RepairReason {
    const type=flowProductType(product_type)
    if (!type || type==='unknown') throw new AccountError(400,'FLOW_SYNC_INVALID')
    const row=unique.get(order_no)
    if (row===null) return 'skipped_duplicate'
    if (!row) return 'skipped_missing'
    if (row.origin!=='legacy_flow') return 'skipped_non_flow'
    if (row.is_test) return 'skipped_test'
    if (row.invalid) return 'skipped_invalid_snapshot'
    if (row.pending) return 'skipped_pending'
    const mode=type.fulfillment_mode
    const flip=row.fulfillment_mode!==mode
    if (row.native && flip) return 'skipped_native_conflict'
    const lines=mode==='bespoke'?row.needs_line:row.has_placeholder
    const metadata=row.product_type!==type.product_type
    if (!flip && !metadata && !lines) return 'same'
    if (mode==='bespoke' && lines) needGeneric=true
    changes.push({id:row.id,product_type:type.product_type,mode})
    if (flip) return mode==='standard'?'bespoke_to_standard':'standard_to_bespoke'
    return lines?'lines_only':'metadata_only'
  }
  batch.products.forEach((p,index)=>{
    const reason=plan(p)
    counts[reason]++
    if (reason.startsWith('skipped_') && counts[reason]<=3) samples.push({reason,index})
  })
  // Preflight requires the same draft as apply. Never provision a product.
  const generic=needGeneric?JSON.stringify([await genericLine(db)]):null
  if (batch.apply && changes.length) {
    const updated=await db.query(`UPDATE public.d4u_order o SET fulfillment_mode=x.mode,
        detail_json=coalesce(o.detail_json,'{}')||jsonb_build_object('flow_product_type',x.product_type),
        line_items=CASE WHEN x.mode='standard' THEN ${withoutGenericLines}
          ELSE coalesce(nullif(o.line_items,'[]'::jsonb),$2::jsonb) END,
        version=o.version+1,updated_at=now()
      FROM jsonb_to_recordset($1::jsonb) x(id text,product_type text,mode text)
      WHERE o.id=x.id AND o.origin='legacy_flow' AND NOT o.is_test AND o.deleted_at IS NULL
        AND NOT EXISTS (SELECT FROM public.d4u_order other WHERE other.id<>o.id AND other.deleted_at IS NULL
          AND upper(btrim(other.order_no))=upper(btrim(o.order_no))) RETURNING o.id`,[JSON.stringify(changes),generic])
    if (updated.rows.length!==changes.length) throw new AccountError(409,'FLOW_ORDER_AMBIGUOUS')
  }
  return {counts,samples}
}
