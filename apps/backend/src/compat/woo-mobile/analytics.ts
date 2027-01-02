import { ordinaryOrderSql } from '../../lib/custom-native-order'
import { hasD4uInvoiceRefundTable, hasD4uInvoiceTable } from '../../lib/invoice-pg'
import { businessEnvironment } from '../../modules/payment-shared/environment'
import { database } from '../../modules/payment-shared/security'
import { hasUnifiedPayments } from '../../modules/payment-shared/target'
import { listOptions, localDate, wooError } from '../../lib/woocommerce-contract'
import { requireWooMobileStaff, wooMobileReadOwner } from './auth'
import { wooMobileRoute } from './response'

const formats = { hour:'YYYY-MM-DD HH24', day:'YYYY-MM-DD', week:'IYYY-IW', month:'YYYY-MM', year:'YYYY' } as const
type Unit = keyof typeof formats
type DateType = 'date_paid' | 'date_created' | 'date_completed'

function reportOptions(query: any, zone: string, now: Date) {
  const interval = query.interval ?? 'week'
  const dateType = query.date_type ?? 'date_paid'
  const currency = String(query.currency ?? 'USD').toUpperCase()
  if (typeof interval!=='string' || !Object.prototype.hasOwnProperty.call(formats, interval) || !['date_paid','date_created','date_completed'].includes(dateType) || !/^[A-Z]{3}$/.test(currency)) {
    throw wooError('rest_invalid_param', 'Invalid report interval, date type or currency.')
  }
  const today = localDate(now, zone)!.slice(0,10)
  const {before} = listOptions({before:query.before ?? today+'T23:59:59'}, zone)
  const weekAgo = localDate(new Date(Date.parse(before!) - 7*86400000), zone)!.slice(0,10)
  const options = listOptions({
    after: query.after ?? weekAgo+'T00:00:00', before: query.before ?? today+'T23:59:59',
    page: query.page, per_page: query.per_page, order: query.order,
  }, zone)
  if (options.before! < options.after!) throw wooError('rest_invalid_param', 'The report end precedes its start.')
  return {...options, interval: interval as Unit, dateType: dateType as DateType, currency,
    totalsOnly: String(query._fields ?? '') === 'totals'}
}

// Multiple Medusa payments and partial captures can fund a single order. Use the
// first capture that settles the balance, including the older payment-only format.
export const nativeOrders = `native AS (
  SELECT o.*, COALESCE((s.totals->>'current_order_total')::numeric, (
    SELECT sum(pc.amount) FROM order_payment_collection l JOIN payment_collection pc ON pc.id=l.payment_collection_id
    WHERE l.order_id=o.id AND l.deleted_at IS NULL AND pc.deleted_at IS NULL
  )) AS amount
  FROM "order" o LEFT JOIN order_summary s ON s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
  WHERE o.deleted_at IS NULL AND NOT o.is_draft_order AND upper(o.currency_code)=$3
    AND ${ordinaryOrderSql}
    AND ($4::text IS NULL OR COALESCE(o.metadata->>'woo_mobile_staff_id',o.metadata->>'invoice_created_by')=$4)
), payments AS (
  SELECT n.id AS order_id, p.id, p.amount, p.captured_at FROM native n
  JOIN order_payment_collection l ON l.order_id=n.id AND l.deleted_at IS NULL
  JOIN payment p ON p.payment_collection_id=l.payment_collection_id AND p.deleted_at IS NULL
), captures AS (
  SELECT p.order_id,c.id,c.created_at AS ts,c.amount FROM payments p JOIN capture c ON c.payment_id=p.id AND c.deleted_at IS NULL
  UNION ALL
  SELECT p.order_id,p.id,p.captured_at,p.amount FROM payments p WHERE p.captured_at IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM capture c WHERE c.payment_id=p.id AND c.deleted_at IS NULL)
), cumulative AS (
  SELECT *,sum(amount) OVER (PARTITION BY order_id ORDER BY ts,id ROWS UNBOUNDED PRECEDING) AS balance FROM captures
), settled AS (
  SELECT n.id,min(c.ts) AS paid_at FROM native n JOIN cumulative c ON c.order_id=n.id
  WHERE n.amount>0 AND c.balance>=n.amount GROUP BY n.id
)`

function buildNativeOrders(hasUnified: boolean, env = businessEnvironment()) {
  if (!hasUnified) return nativeOrders
  const envLit = "'" + env.replace(/'/g, "''") + "'"
  return nativeOrders.slice(0, -1) + `
  UNION ALL
  SELECT n.id, coalesce(u.captured_at, u.settled_at) AS paid_at
  FROM native n
  JOIN d4u_payment_intent u ON u.business_env=${envLit} AND u.target_type='invoice' AND u.target_id=n.id
    AND u.status='settled' AND u.posting_session_id IS NULL
    AND (u.fulfilled_order_id IS NULL OR u.fulfilled_order_id=n.id)
    AND upper(u.currency_code)=$3 AND n.amount>0 AND u.amount_cents>=round(n.amount*100)
  WHERE n.metadata->>'is_invoice'='true'
    AND NOT EXISTS (SELECT 1 FROM cumulative c WHERE c.order_id=n.id AND c.balance>=n.amount)
)`
}

function nativeEvents(dateType: DateType, hasUnified = false) {
  const date = dateType === 'date_paid' ? 's.paid_at' : dateType === 'date_created' ? 'n.created_at' : `(
    SELECT min(a.occurred_at) FROM d4u_invoice_audit a WHERE a.invoice_number=n.display_id::text AND a.source='order'
      AND a.after_value->>'status'='completed' AND a.before_value->>'status' IS DISTINCT FROM 'completed'
      AND a.operation IN ('INSERT','UPDATE')
  )`
  return `${buildNativeOrders(hasUnified)}, recognized AS (
    SELECT n.id, n.version, n.amount, n.metadata, ${date} AS sale_date FROM native n JOIN settled s ON s.id=n.id
  ), refunds AS (
    SELECT p.order_id,r.created_at,r.amount,
      sum(r.amount) OVER (PARTITION BY p.order_id ORDER BY r.created_at,r.id ROWS UNBOUNDED PRECEDING) AS refunded
    FROM payments p JOIN refund r ON r.payment_id=p.id AND r.deleted_at IS NULL
  ), native_rows AS (
    SELECT n.*,n.sale_date AS event_at,0::numeric AS refund,0::numeric AS refunded FROM recognized n
    WHERE n.sale_date >= $1 AND n.sale_date < $2
    UNION ALL
    SELECT n.*,r.created_at,r.amount,r.refunded FROM recognized n JOIN refunds r ON r.order_id=n.id
    WHERE n.sale_date IS NOT NULL AND r.created_at >= $1 AND r.created_at < $2 AND r.amount>0
  ), native_values AS (
    SELECT n.*, COALESCE(lines.gross,n.amount) AS gross,
      COALESCE(lines.gross-lines.discount,n.amount) AS net,
      CASE WHEN n.metadata->>'woo_compat'='true' OR n.metadata ? 'woo_mobile_fees' THEN 0 ELSE COALESCE(lines.qty,0) END AS qty
    FROM native_rows n
    LEFT JOIN LATERAL (
      SELECT sum(i.quantity) AS qty, sum(i.quantity*COALESCE(i.unit_price,li.unit_price) /
        CASE WHEN li.is_tax_inclusive THEN tax.factor ELSE 1 END) AS gross, sum(COALESCE(adj.discount,0)) AS discount
      FROM order_item i JOIN order_line_item li ON li.id=i.item_id AND li.deleted_at IS NULL
      CROSS JOIN LATERAL (SELECT 1+COALESCE(sum(t.rate),0)/100 AS factor FROM order_line_item_tax_line t
        WHERE t.item_id=li.id AND t.deleted_at IS NULL) tax
      CROSS JOIN LATERAL (SELECT sum(a.amount / CASE WHEN a.is_tax_inclusive THEN tax.factor ELSE 1 END) AS discount
        FROM order_line_item_adjustment a WHERE a.item_id=li.id AND a.deleted_at IS NULL) adj
      WHERE i.order_id=n.id AND i.version=n.version AND i.deleted_at IS NULL
    ) lines ON true
  ), native_events AS (
    SELECT event_at,(refund=0)::int AS orders,
      CASE WHEN refund=0 THEN qty WHEN refunded>=amount AND refunded-refund<amount THEN -qty ELSE 0 END AS qty,
      CASE WHEN refund=0 THEN gross ELSE 0 END AS gross, CASE WHEN refund=0 THEN amount ELSE -refund END AS total,
      CASE WHEN refund=0 THEN net ELSE least(net,refunded-refund)-least(net,refunded) END AS net,
      CASE WHEN refund=0 THEN net ELSE 0 END AS order_net, refund FROM native_values
  )`
}

export function archiveDate(alias: 'r'|'parent', type: DateType) {
  const key = type === 'date_paid' ? 'payment_date' : type+'_gmt'
  // Both the old MySQL datetime columns and the normalized payment_date are UTC.
  return `NULLIF(NULLIF(COALESCE(${alias}.payload->'woo_rest'->>'${type}_gmt',${alias}.payload->>'${key}'),''),'0000-00-00 00:00:00')::timestamp AT TIME ZONE 'UTC'`
}

function archiveEvents(dateType: DateType) {
  const date = archiveDate('r', dateType)
  const refundDate = archiveDate('r', 'date_created')
  const wasPaid = (alias: 'r'|'parent') => `(${archiveDate(alias,'date_paid')} IS NOT NULL OR
    replace(COALESCE(${alias}.payload->'woo_rest'->>'status',${alias}.payload->>'status',''),'wc-','') IN ('paid','processing','completed','refunded'))`
  return `archive_rows AS (
    SELECT r.payload, ${date} AS event_at, false AS is_refund, NULL::jsonb AS parent
    FROM d4u_content_record r WHERE $4::text IS NULL AND r.key LIKE 'order:%' AND r.deleted_at IS NULL
      AND COALESCE(r.payload->>'type','shop_order')='shop_order' AND ${wasPaid('r')}
      AND upper(COALESCE(r.payload->'woo_rest'->>'currency',r.payload->>'currency','USD'))=$3
      AND (${date}) >= $1 AND (${date}) < $2
    UNION ALL
    SELECT r.payload, ${refundDate}, true, parent.payload
    FROM d4u_content_record r JOIN d4u_content_record parent ON parent.key='order:'||(r.payload->>'parent_order_id')
      AND parent.deleted_at IS NULL
    WHERE $4::text IS NULL AND r.key LIKE 'order:%' AND r.deleted_at IS NULL AND r.payload->>'type'='shop_order_refund'
      AND COALESCE(parent.payload->>'type','shop_order')='shop_order' AND ${wasPaid('parent')}
      AND (${archiveDate('parent',dateType)}) IS NOT NULL
      AND upper(COALESCE(parent.payload->'woo_rest'->>'currency',parent.payload->>'currency','USD'))=$3
      AND (${refundDate}) >= $1 AND (${refundDate}) < $2
  ), archive_values AS (
    SELECT a.event_at,a.is_refund,abs(COALESCE(NULLIF(a.payload->'woo_rest'->>'total',''),NULLIF(a.payload->>'total_amount',''),'0')::numeric) AS total,
      abs(COALESCE(NULLIF(a.payload->'woo_rest'->>'total_tax',''),NULLIF(a.payload->>'tax_amount',''),'0')::numeric) AS tax,
      abs(COALESCE(NULLIF(a.payload->'woo_rest'->>'shipping_total','')::numeric,items.shipping,0)) AS shipping,
      COALESCE(NULLIF(a.payload->'woo_rest'->>'discount_total','')::numeric,items.discounts,0) AS discounts,
      CASE WHEN jsonb_typeof(a.payload->'woo_rest'->'line_items')='array' THEN
        (SELECT COALESCE(sum((line->>'quantity')::numeric),0) FROM jsonb_array_elements(a.payload->'woo_rest'->'line_items') line)
        ELSE COALESCE(items.qty,0) END AS qty,
      a.parent
    FROM archive_rows a CROSS JOIN LATERAL (
      SELECT sum(NULLIF(item->'metadata'->>'cost','')::numeric) FILTER (WHERE item->>'type'='shipping') AS shipping,
        sum(NULLIF(item->'metadata'->>'discount_amount','')::numeric) FILTER (WHERE item->>'type'='coupon') AS discounts,
        sum(COALESCE(NULLIF(item->'metadata'->>'_qty','')::numeric,1)) FILTER (WHERE item->>'type'='line_item') AS qty
      FROM jsonb_array_elements(COALESCE(a.payload->'items','[]'::jsonb)) item
    ) items
  ), archive_refund_values AS (
    -- Woo can store a full cash refund without line items. Recover the original
    -- tax, shipping and quantities when the single refund equals the whole sale.
    SELECT v.*, CASE WHEN is_refund AND qty=0 AND COALESCE(NULLIF(parent->'woo_rest'->>'total',''),NULLIF(parent->>'total_amount',''))::numeric=total
      THEN parent END AS full_order FROM archive_values v
  ), archive_amounts AS (
    SELECT v.*,CASE WHEN full_order IS NULL THEN tax ELSE
      COALESCE(NULLIF(full_order->'woo_rest'->>'total_tax',''),NULLIF(full_order->>'tax_amount',''),'0')::numeric END AS actual_tax,
      CASE WHEN full_order IS NULL THEN v.shipping ELSE
      COALESCE(NULLIF(full_order->'woo_rest'->>'shipping_total','')::numeric,original.shipping,0) END AS actual_shipping,
      CASE WHEN full_order IS NULL THEN v.qty WHEN jsonb_typeof(full_order->'woo_rest'->'line_items')='array' THEN
        (SELECT COALESCE(sum((line->>'quantity')::numeric),0) FROM jsonb_array_elements(full_order->'woo_rest'->'line_items') line)
        ELSE COALESCE(original.qty,0) END AS actual_qty
    FROM archive_refund_values v LEFT JOIN LATERAL (
      SELECT sum(NULLIF(item->'metadata'->>'cost','')::numeric) FILTER (WHERE item->>'type'='shipping') AS shipping,
        sum(COALESCE(NULLIF(item->'metadata'->>'_qty','')::numeric,1)) FILTER (WHERE item->>'type'='line_item') AS qty
      FROM jsonb_array_elements(full_order->'items') item
    ) original ON full_order IS NOT NULL
  ), archive_events AS (
    SELECT event_at,(NOT is_refund)::int AS orders, CASE WHEN is_refund THEN -abs(actual_qty) ELSE actual_qty END AS qty,
      CASE WHEN is_refund THEN 0 ELSE total-actual_tax-actual_shipping+discounts END AS gross, CASE WHEN is_refund THEN -total ELSE total END AS total,
      (CASE WHEN is_refund THEN -1 ELSE 1 END)*(total-actual_tax-actual_shipping) AS net,
      CASE WHEN is_refund THEN 0 ELSE total-actual_tax-actual_shipping END AS order_net, CASE WHEN is_refund THEN total ELSE 0 END AS refund
    FROM archive_amounts
  )`
}

function d4uInvoiceEvents(dateType: DateType, hasRefundTable: boolean, env = businessEnvironment()) {
  const envLit = "'" + env.replace(/'/g, "''") + "'"
  const dateExpr = dateType === 'date_paid'
    ? 'di.paid_at'
    : dateType === 'date_created'
      ? 'di.created_at'
      : 'COALESCE(di.completed_at, di.paid_at)'
  const refundUnion = hasRefundTable ? `
    UNION ALL
    SELECT di.id, (di.amount_cents / 100.0)::numeric AS amount, di.qty, r.refunded_at AS event_at,
      (r.amount_cents / 100.0)::numeric AS refund,
      (sum(r.amount_cents) OVER (PARTITION BY di.id ORDER BY r.refunded_at, r.id ROWS UNBOUNDED PRECEDING) / 100.0)::numeric AS refunded
    FROM d4u_recognized di
    JOIN public.d4u_invoice_refund r ON r.invoice_id = di.id AND r.business_env = ${envLit}
    WHERE di.sale_date IS NOT NULL AND r.refunded_at >= $1 AND r.refunded_at < $2 AND r.amount_cents > 0` : ''
  return `d4u_recognized AS (
    SELECT di.id, di.amount_cents, ${dateExpr} AS sale_date,
      CASE WHEN di.origin IN ('crm', 'woo_mobile')
             OR di.metadata_json->>'woo_compat' = 'true'
             OR di.metadata_json ? 'woo_mobile_fees'
           THEN 0
           ELSE COALESCE((SELECT sum(it.quantity) FROM public.d4u_invoice_item it WHERE it.invoice_id = di.id), 0)
      END AS qty
    FROM public.d4u_invoice di
    WHERE di.business_env = ${envLit} AND di.deleted_at IS NULL
      AND di.status IN ('paid', 'refunded') AND di.captured_cents >= di.amount_cents AND di.paid_at IS NOT NULL
      AND upper(di.currency_code) = $3
      AND ($4::text IS NULL OR COALESCE(di.woo_mobile_staff_id, di.created_by) = $4)
  ), d4u_rows AS (
    SELECT di.id, (di.amount_cents / 100.0)::numeric AS amount, di.qty, di.sale_date AS event_at,
      0::numeric AS refund, 0::numeric AS refunded
    FROM d4u_recognized di
    WHERE di.sale_date >= $1 AND di.sale_date < $2${refundUnion}
  ), d4u_invoice_events AS (
    SELECT event_at, (refund = 0)::int AS orders,
      CASE WHEN refund = 0 THEN qty WHEN refunded >= amount AND refunded - refund < amount THEN -qty ELSE 0 END AS qty,
      CASE WHEN refund = 0 THEN amount ELSE 0 END AS gross,
      CASE WHEN refund = 0 THEN amount ELSE -refund END AS total,
      CASE WHEN refund = 0 THEN amount ELSE least(amount, refunded - refund) - least(amount, refunded) END AS net,
      CASE WHEN refund = 0 THEN amount ELSE 0 END AS order_net,
      refund
    FROM d4u_rows
  )`
}

const noSales = { orders_count:0, num_items_sold:0, gross_sales:0, total_sales:0, net_revenue:0, avg_order_value:0, refunds:0 }
export async function wooMobileStats(query: any, owner: string | undefined, zone=process.env.WOO_COMPAT_TIMEZONE || 'UTC', now=new Date()) {
  const opts = reportOptions(query, zone, now)
  const { interval, dateType, per_page, page } = opts
  const descending = opts.order === 'desc'
  const step = `interval '1 ${interval}'`
  const minSeconds = {hour:3600,day:86400,week:604800,month:28*86400,year:365*86400}[interval]
  const pool = database(process.env.DATABASE_URL!)
  const [hasD4u, hasUnified] = await Promise.all([
    hasD4uInvoiceTable(pool),
    hasUnifiedPayments(pool),
  ])
  const hasRefunds = hasD4u ? await hasD4uInvoiceRefundTable(pool) : false
  const d4uCte = hasD4u ? `, ${d4uInvoiceEvents(dateType, hasRefunds)}` : ''
  const d4uUnion = hasD4u ? ' UNION ALL SELECT * FROM d4u_invoice_events' : ''
  const result = await pool.query(`
    WITH ${nativeEvents(dateType, hasUnified)}, ${archiveEvents(dateType)}${d4uCte}, events AS (
      SELECT * FROM native_events UNION ALL SELECT * FROM archive_events${d4uUnion}
    ), grouped AS (
      SELECT date_trunc($5,event_at AT TIME ZONE $6) AS bucket,
        jsonb_build_object('orders_count',COALESCE(sum(orders),0),'num_items_sold',COALESCE(sum(qty),0),
          'gross_sales',round(COALESCE(sum(gross),0),2),'total_sales',round(COALESCE(sum(total),0),2),
          'net_revenue',round(COALESCE(sum(net),0),2),'refunds',round(COALESCE(sum(refund),0),2),
          'avg_order_value',round(COALESCE(sum(order_net)/NULLIF(sum(orders),0),0),2)) AS stats
      FROM events GROUP BY GROUPING SETS ((date_trunc($5,event_at AT TIME ZONE $6)),())
    ), bounds AS (
      SELECT $1::timestamptz AT TIME ZONE $6 AS first,($2::timestamptz-interval '1 second') AT TIME ZONE $6 AS last
    ), page_buckets AS (
      SELECT first,last,date_trunc($5,${descending ? 'last' : 'first'}) ${descending ? '-' : '+'} idx*${step} AS bucket
      FROM bounds CROSS JOIN LATERAL generate_series($7::int,
        least($7::int+$8::int-1,ceil(extract(epoch FROM (last-first))/${minSeconds})::int+1)) idx
    )
    SELECT NULL::text AS interval,NULL::text AS date_start,NULL::text AS date_end,stats FROM grouped WHERE bucket IS NULL
    UNION ALL SELECT to_char(b.bucket,$9),to_char(greatest(b.first,b.bucket),'YYYY-MM-DD HH24:MI:SS'),
      to_char(least(b.last,b.bucket+${step}-interval '1 second'),'YYYY-MM-DD HH24:MI:SS'),g.stats
    FROM page_buckets b LEFT JOIN grouped g USING(bucket)
    WHERE b.bucket<=b.last AND b.bucket+${step}>b.first
    ORDER BY date_start ${descending ? 'DESC' : 'ASC'} NULLS FIRST`,
    [opts.after,new Date(Date.parse(opts.before!)+1000).toISOString(),opts.currency,owner ?? null,interval,zone,
      Math.min((page-1)*per_page,1000000000),opts.totalsOnly ? 0 : per_page,formats[interval]])
  const [total,...rows] = result.rows
  if (opts.totalsOnly) return {totals:total.stats}
  return {totals:total.stats, intervals:rows.map(({interval,date_start,date_end,stats}) =>
    ({interval,date_start,date_end,subtotals:stats ?? {...noSales}}))}
}

export const wooMobileAnalyticsRoute = wooMobileRoute(async (req,res) => {
  const staff = await requireWooMobileStaff(req,'read')
  const owner = wooMobileReadOwner(staff)
  return res.json(await wooMobileStats(req.query, owner))
})
