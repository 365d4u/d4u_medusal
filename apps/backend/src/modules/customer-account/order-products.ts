import type { MedusaContainer } from '@medusajs/framework/types'
import { concreteProductSql, ensureGenericCustomProductPg, genericHandle, publicProductSql } from '../../lib/generic-custom-product-sql'
import { DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU as genericSku, type AdminUnifiedOrderCreateRequest,
  type OrderLineItem, type AdminOrderProductSearchResponse } from '../../shared/contracts'
import type { Connection, Row } from '../customization/store'
import { AccountError } from './errors'

export const paymentStatusSql = `CASE WHEN total_paid_cents=0 THEN 'unpaid'
  WHEN total_paid_cents>=grand_total_cents THEN 'paid_in_full' ELSE 'partially_paid' END payment_status`

export const productFields = `line_items,line_items->0->>'product_id' product_id,
  line_items->0->>'variant_id' variant_id,line_items->0->>'product_title' product_title,
  line_items->0->>'product_handle' product_handle,line_items->0->>'product_thumbnail' product_thumbnail,
  coalesce(line_items->0->>'is_generic_custom_product'='true',false) is_generic_custom_product`

const columns = `p.id product_id,p.title product_title,p.handle product_handle,p.thumbnail product_thumbnail`
export async function searchProducts(db:Connection,q:string,limit:number):Promise<AdminOrderProductSearchResponse> {
  const {rows} = await db.query(`SELECT ${columns},null::text variant_id,false is_generic_custom_product,
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.id,'title',v.title,'sku',v.sku) ORDER BY v.variant_rank,v.id)
      FROM product_variant v WHERE v.product_id=p.id AND v.deleted_at IS NULL),'[]') variants
    FROM product p WHERE ${publicProductSql}
      AND (strpos(lower(concat_ws(' ',p.title,p.handle,p.id)),lower($1))>0 OR EXISTS (
        SELECT 1 FROM product_variant v WHERE v.product_id=p.id AND v.deleted_at IS NULL AND strpos(lower(v.sku),lower($1))>0))
    ORDER BY p.title,p.id LIMIT $2`,[q,limit])
  return {products:rows as AdminOrderProductSearchResponse['products']}
}

async function product(db:Connection,id:string,variant?:string|null,historical=false) {
  return (await db.query<OrderLineItem>(`SELECT ${columns},v.id variant_id,v.sku,'1' quantity,false is_generic_custom_product
    FROM product p LEFT JOIN product_variant v ON v.product_id=p.id AND v.id=$2 AND v.deleted_at IS NULL
    WHERE p.id=$1 AND ${historical?concreteProductSql:publicProductSql}
      AND ($2::text IS NULL OR v.id IS NOT NULL OR $3) `,[id,variant,historical])).rows[0]
}

export async function genericLine(db:Connection,_scope?:MedusaContainer) {
  const find = async () => (await db.query<OrderLineItem>(`SELECT ${columns},v.id variant_id,v.sku,'1' quantity,
    true is_generic_custom_product FROM product p JOIN product_variant v ON v.product_id=p.id AND v.deleted_at IS NULL
    WHERE p.deleted_at IS NULL AND p.status='draft' AND p.handle=$1 AND v.sku=$2
      AND p.metadata @> '{"internal_only":true,"d4u_generic_custom_product":true}'`,[genericHandle,genericSku])).rows[0]
  let line = await find()
  if (!line) {
    try {
      await ensureGenericCustomProductPg(db)
      line = await find()
    } catch {
      // Read-only snapshots or restricted schemas fall through to GENERIC_CUSTOM_PRODUCT_REQUIRED.
    }
  }
  if (!line) throw new AccountError(503,'GENERIC_CUSTOM_PRODUCT_REQUIRED')
  return line
}

export async function adminLine(db:Connection,input:AdminUnifiedOrderCreateRequest,scope?:MedusaContainer) {
  if (!input.product_id) {
    if (input.fulfillment_mode==='standard' || input.variant_id) throw new AccountError(400,'PRODUCT_REQUIRED')
    return genericLine(db,scope)
  }
  const line = await product(db,input.product_id,input.variant_id)
  if (!line) throw new AccountError(400,'INVALID_PRODUCT')
  return line
}

export async function customLine(db:Connection,o:Row,scope?:MedusaContainer) {
  const ref = o.spec_json?.reference_product_id
  if (ref) {
    const design = await product(db,ref,ref===o.product_id?o.variant_id:null,true)
    if (design) return design
  }
  if (o.product_id && o.sku!==genericSku) {
    const anchor = await product(db,o.product_id,o.variant_id,true)
    if (anchor) return anchor
  }
  return genericLine(db,scope)
}

export function checkoutLines(lines:Row[]):OrderLineItem[] {
  if (!lines.length || lines.some(l=>!l.product_id || l.sku===genericSku || l.product_handle===genericHandle))
    throw new AccountError(409,'PRODUCT_REQUIRED')
  return lines.map(l=>({
    product_id:l.product_id,variant_id:l.variant_id??null,product_title:l.product_title||l.title,
    product_thumbnail:l.thumbnail??null,product_handle:l.product_handle??null,is_generic_custom_product:false,
    sku:l.sku??null,quantity:String(l.quantity),
  }))
}

export const nativeLineColumns = `l.title,l.variant_sku sku,l.variant_id,coalesce(l.product_id,v.product_id) product_id,
  l.product_title,l.product_handle,l.thumbnail,i.quantity::text quantity`
export const nativeLineTables = `order_item i JOIN order_line_item l ON l.id=i.item_id AND l.deleted_at IS NULL
  LEFT JOIN product_variant v ON v.id=l.variant_id`

// Only fill missing snapshots. A historical standard without a native id is
// reported for repair, never relabeled as a bespoke product.
export async function backfillProducts(db:Connection,apply:boolean,scope?:MedusaContainer) {
  const stats = {scanned:0,updated:0,unmapped:0}
  let fallback:OrderLineItem|undefined
  let after = ''
  for (;;) {
    const {rows} = await db.query(`SELECT o.id,o.fulfillment_mode,o.medusa_order_id,
      coalesce(c.product_id,o.spec_json->>'product_id') product_id,coalesce(c.variant_id,o.spec_json->>'variant_id') variant_id,
      coalesce(c.sku,o.spec_json->>'sku') sku,coalesce(c.spec_json,o.spec_json) spec_json
      FROM d4u_order o LEFT JOIN d4u_order_source s ON s.order_id=o.id AND s.source_system='legacy_custom_order'
      LEFT JOIN d4u_custom_order c ON c.id=s.source_key
      WHERE o.line_items IS NULL AND o.deleted_at IS NULL AND o.id>$1 ORDER BY o.id LIMIT 250`,[after])
    const updates:Row[]=[]
    for (const o of rows) {
      after=o.id
      stats.scanned++
      let lines:OrderLineItem[]
      if (o.fulfillment_mode==='standard') {
        if (!o.medusa_order_id) { stats.unmapped++; continue }
        const native = (await db.query(`SELECT ${nativeLineColumns} FROM ${nativeLineTables}
          JOIN "order" n ON n.id=i.order_id AND n.version=i.version AND n.deleted_at IS NULL
          WHERE n.id=$1 AND i.quantity>0 AND i.deleted_at IS NULL AND n.metadata->>'is_invoice' IS DISTINCT FROM 'true'
          ORDER BY i.id`,[o.medusa_order_id])).rows
        try { lines=checkoutLines(native) }
        catch (error) {
          if (!(error instanceof AccountError)) throw error
          stats.unmapped++
          continue
        }
      } else {
        if (!apply) continue
        try {
          if (!o.spec_json?.reference_product_id && !o.product_id)
            lines=[fallback??=await genericLine(db,scope)]
          else lines=[await customLine(db,o,scope)]
        }
        catch (error) {
          if (scope || !(error instanceof AccountError) || error.code!=='GENERIC_CUSTOM_PRODUCT_REQUIRED') throw error
          stats.unmapped++
          continue
        }
      }
      if (apply) updates.push({id:o.id,lines,mode:o.fulfillment_mode,native:o.medusa_order_id})
    }
    if (updates.length) stats.updated+=(await db.query(`UPDATE d4u_order o SET line_items=x.lines
      FROM jsonb_to_recordset($1) x(id text,lines jsonb,mode text,native text)
      WHERE o.id=x.id AND o.line_items IS NULL AND o.deleted_at IS NULL AND o.fulfillment_mode=x.mode
        AND o.medusa_order_id IS NOT DISTINCT FROM x.native RETURNING o.id`,[JSON.stringify(updates)])).rows.length
    if (rows.length<250) return stats
  }
}
