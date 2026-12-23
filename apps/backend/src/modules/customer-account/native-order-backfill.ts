import { decimal } from '../../adapters/order-center-invoices'
import { ordinaryOrderSql } from '../../lib/custom-native-order'
import type { Connection } from '../customization/store'
import { resolveRootCustomer } from './customer-root'

// Use the same standard-order boundary as Account and Order Center, including
// archived custom anchors and invoices identified only by their content record.
// A published order later canceled remains history. Never import a canceled draft.
const page = `SELECT o.id,src.order_id IS NOT NULL AS mapped,existing.id AS existing_id,
    existing.customer_no,
    CASE WHEN identity.email_normalized IS NOT NULL THEN identity.email_normalized
      WHEN NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity denied
        WHERE denied.medusa_customer_id=o.customer_id) THEN o.email END AS mailbox
  FROM public."order" o
  LEFT JOIN public.d4u_customer_identity identity ON identity.medusa_customer_id=o.customer_id
    AND identity.status='active'
  LEFT JOIN public.d4u_order_source src ON src.source_system='medusa_native' AND src.source_key=o.id
  LEFT JOIN public.d4u_order existing ON existing.medusa_order_id=o.id
  WHERE ($1::text IS NULL OR o.id>$1) AND ($2::timestamptz IS NULL OR o.created_at<$2) AND o.deleted_at IS NULL AND NOT o.is_draft_order
    AND o.status IS DISTINCT FROM 'draft' AND ${ordinaryOrderSql}
    AND NOT EXISTS (SELECT 1 FROM public.d4u_custom_order archived
      WHERE archived.medusa_order_id=o.id AND archived.deleted_at IS NOT NULL)
    AND o.metadata->>'is_invoice' IS DISTINCT FROM 'true'
    AND NOT EXISTS (SELECT 1 FROM public.d4u_content_record i
      WHERE i.key='invoice:'||o.display_id AND i.deleted_at IS NULL AND i.payload->>'order_id'=o.id)
  ORDER BY o.id LIMIT 500`

// Summary amounts are major units. Never pass JSON numbers through JS floats.
// Medusa serializes the original decimal under raw_<field>.value when present.
export function total(key:string) {
  return decimal(`coalesce(s.totals #>> '{raw_${key},value}',s.totals->>'${key}')`)
}
function minor(field:string) {
  return `CASE WHEN round(${field} * scale) BETWEEN 0 AND 9223372036854775807
    THEN round(${field} * scale)::bigint END`
}

// Medusa normally stores freight on versioned shipping methods, outside the
// summary. Adjustments are pre-tax and each tax rate is a percentage.
export const shipping = `SELECT sum(
    CASE WHEN m.is_tax_inclusive THEN m.amount ELSE m.amount * tax.factor END
      - discount.amount * tax.factor) AS fee
  FROM public.order_shipping sh
  JOIN public.order_shipping_method m ON m.id=sh.shipping_method_id AND m.deleted_at IS NULL
  CROSS JOIN LATERAL (SELECT 1+coalesce(sum(t.rate),0)/100 AS factor
    FROM public.order_shipping_method_tax_line t
    WHERE t.shipping_method_id=m.id AND t.deleted_at IS NULL) tax
  CROSS JOIN LATERAL (SELECT coalesce(sum(a.amount),0) AS amount
    FROM public.order_shipping_method_adjustment a
    WHERE a.shipping_method_id=m.id AND a.version=o.version AND a.deleted_at IS NULL) discount
  WHERE sh.order_id=o.id AND sh.version=o.version AND sh.deleted_at IS NULL AND sh.return_id IS NULL`

const insert = `WITH facts AS (
    SELECT o.id,o.created_at,o.updated_at,lower(o.currency_code) AS currency_code,
      CASE o.status WHEN 'pending' THEN 'active' WHEN 'completed' THEN 'completed'
        WHEN 'canceled' THEN 'cancelled' ELSE 'review' END AS status,
      '#'||coalesce(o.display_id::text,o.id) AS number,
      coalesce(cur.decimal_digits,2) AS digits,power(10::numeric,cur.decimal_digits) AS scale,
      items.title,items.qty,${total('current_order_total')} AS grand,
      coalesce(${total('shipping_total')},delivery.fee,0) AS freight,
      coalesce(${total('transaction_total')},${total('paid_total')}-coalesce(${total('refunded_total')},0)) AS net
    FROM public."order" o
    LEFT JOIN public.currency cur ON cur.code=lower(o.currency_code) AND cur.deleted_at IS NULL
      AND cur.decimal_digits BETWEEN 0 AND 6
    LEFT JOIN LATERAL (
      SELECT (array_agg(v.totals))[1] AS totals FROM public.order_summary v
      WHERE v.order_id=o.id AND v.version=o.version AND v.deleted_at IS NULL HAVING count(*)=1
    ) s ON true
    LEFT JOIN LATERAL (${shipping}) delivery ON true
    LEFT JOIN LATERAL (
      SELECT (array_agg(nullif(btrim(l.title),'') ORDER BY i.item_id))[1] AS title,sum(i.quantity) AS qty
      FROM public.order_item i JOIN public.order_line_item l ON l.id=i.item_id AND l.deleted_at IS NULL
      WHERE i.order_id=o.id AND i.version=o.version AND i.deleted_at IS NULL AND i.quantity>0
    ) items ON true
    WHERE o.id=ANY($1)
  ), amounts AS (
    SELECT *,${minor('grand')} AS due,coalesce(${minor('freight')},0) AS fee,
      coalesce(${minor('net')},0) AS paid FROM facts
  ), inserted AS (
    INSERT INTO public.d4u_order(id,order_no,legacy_order_no,customer_no,medusa_order_id,origin,fulfillment_mode,
      title,status,currency_code,minor_digits,product_total_cents,shipping_fee_cents,grand_total_cents,
      total_paid_cents,created_at,updated_at)
    SELECT 'ORD_'||upper(replace(gen_random_uuid()::text,'-','')),number,number,$2::jsonb->>id,id,
      'website_checkout','standard',coalesce(title||CASE WHEN qty>1 THEN ' +'||trunc(qty-1) ELSE '' END,
        'Order '||number),status,currency_code,digits,
      -- Preserve the native total and net even when a contradictory snapshot
      -- cannot represent a nonnegative product price or an int4 basis-point ratio.
      CASE WHEN due=fee THEN 0
        WHEN due>fee AND div(paid::numeric*20000+(due-fee),2::numeric*nullif(due-fee,0))<=2147483647
          THEN due-fee END,
      fee,due,paid,created_at,updated_at
    FROM amounts
    WHERE NOT EXISTS (SELECT 1 FROM public.d4u_order prior WHERE prior.medusa_order_id=amounts.id)
    RETURNING id,medusa_order_id
  ), linked AS (
    INSERT INTO public.d4u_order_source(id,source_system,source_key,order_id,legacy_id,legacy_order_no,snapshot_at)
    SELECT 'native:'||a.id,'medusa_native',a.id,coalesce(i.id,prior.id),a.id,a.number,a.updated_at
    FROM amounts a LEFT JOIN inserted i ON i.medusa_order_id=a.id
    LEFT JOIN public.d4u_order prior ON prior.medusa_order_id=a.id
    RETURNING order_id
  )
  SELECT count(*)::int AS inserted FROM inserted`

type Candidate = {
  id:string, mapped:boolean, existing_id:string|null, customer_no:string|null, mailbox:string|null
}

// Native unmapped counts orders without a customer, including persisted orphans.
// One short snapshot per page keeps versioned facts consistent without locking
// native orders. The caller serializes applies and provides a read-only dry run.
export async function backfillNativeOrders(db:Connection,apply:boolean) {
  const stats = {scanned:0,unmapped:0,inserted:0,updated:0}
  let cursor:string|null = null
  for (;;) {
    if (apply) await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    try {
      const batch:Candidate[] = (await db.query<Candidate>(page,[cursor,process.env.PAID_ORDER_CUTOVER_AT])).rows
      const roots = new Map<string,string|null>()
      const owners:Record<string,string|null> = Object.create(null)
      const ids:string[] = []
      for (const row of batch) {
        if (!row.mapped) ids.push(row.id)
        const email = row.mailbox?.trim().toLowerCase()
        let owner = row.customer_no
        if (!row.existing_id && email) {
          if (!roots.has(email)) roots.set(email,(await resolveRootCustomer(db,{email}))?.root_customer_no??null)
          owner = roots.get(email)??null
        }
        if (!owner) stats.unmapped++
        owners[row.id] = owner
      }
      stats.scanned += batch.length
      if (apply && ids.length) stats.inserted += (await db.query(insert,[ids,JSON.stringify(owners)])).rows[0].inserted
      if (apply) await db.query('COMMIT')
      if (batch.length<500) return stats
      cursor = batch[batch.length-1].id
    } catch (error) {
      if (apply) await db.query('ROLLBACK')
      throw error
    }
  }
}
