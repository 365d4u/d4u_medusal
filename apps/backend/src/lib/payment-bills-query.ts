import { MedusaError } from '@medusajs/framework/utils'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { database } from '../modules/payment-shared/security'
import type { Row } from '../modules/customization/store'
import {
  PAYMENT_BILL_DATES, PAYMENT_BILL_ORIGINS, PAYMENT_BILL_PDF_LIMIT, PAYMENT_BILL_SORTS,
  PAYMENT_BILL_SOURCES, PAYMENT_BILL_STATUSES,
  type PaymentBillRef, type PaymentBillsListResponse, type PaymentBillSource,
} from '../shared/contracts'
import { invoiceReportDate, INVOICE_TIMEZONE } from './invoice-reporting'
import { hasD4uInvoiceTable } from './invoice-pg'
import { unifiedPaymentSchema } from '../modules/payment-shared/target'
import { billProjection } from './payment-bills-sql'
import { billItem, cents } from './payment-bills-view'
import { currentStaffGrant, type StaffGrant } from './staff-access'

const db = () => database(process.env.DATABASE_URL!)
const invalid = (message: string) => new MedusaError(MedusaError.Types.INVALID_DATA,message)
const forbidden = () => new MedusaError(MedusaError.Types.FORBIDDEN,'Payment bill access denied.')
export interface BillAccess { sources: PaymentBillSource[]; grant: StaffGrant }

export async function billAccess(req: { auth_context?: { actor_type: string; actor_id: string }; staff_grant?: StaffGrant }): Promise<BillAccess> {
  const actor = req.auth_context
  if (actor?.actor_type!=='user' || !actor.actor_id)
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED,'Administrator sign-in required.')
  const grant = req.staff_grant ?? await currentStaffGrant(actor.actor_id)
  if (!grant?.enabled) throw forbidden()
  const sources = PAYMENT_BILL_SOURCES.filter(s => grant.super_admin ||
    (s==='self_serve_deposit' ? grant.pages.some(page=>page==='custom-orders'||page==='invoices')
      : grant.pages.includes(s==='medusa_invoice'?'invoices':'orders')))
  if (!sources.length) throw forbidden()
  return { sources, grant }
}

export function parseBillQuery(input: Row, now = new Date()) {
  function field(key: string, choices?: readonly string[]) {
    const value = input[key] ?? ''
    if (typeof value!=='string' || value.length>250 || value.includes('\0') || (choices && value && !choices.includes(value)))
      throw invalid('Invalid '+key+'.')
    return value.trim()
  }
  function integer(key: string, fallback: number) {
    if (input[key]===undefined) return fallback
    const value = String(input[key])
    if (!/^\d+$/.test(value) || Number(value)>2147483647 || Array.isArray(input[key])) throw invalid('Invalid '+key+'.')
    return Number(value)
  }
  const today = invoiceReportDate(null,now)
  const from = field('paid_from'), to = field('paid_to')
  const preset = field('date_preset',PAYMENT_BILL_DATES) || (from || to ? 'custom' : 'all')
  if (from) invoiceReportDate(from)
  if (to) invoiceReportDate(to)
  if ((from && to && from>to) || (preset==='custom' && !from && !to)) throw invalid('Invalid date range.')
  const start = preset==='custom' ? from : preset==='today_shanghai' ? today :
    preset==='last_7d' ? new Date(Date.parse(today)-6*86400000).toISOString().slice(0,10) : ''
  const end = preset==='custom' ? to : preset==='all' ? '' : today
  return {
    q: field('q').replace(/^(?:(?:#|INV-)(?=\d+(?:-\d+)?$)|#(?=CO_))/i,''), today, start: start || null, end: end || null,
    status: field('status',PAYMENT_BILL_STATUSES), risk: field('risk',['clear','review']),
    source: input.source==='woo_receipt' ? 'woo_legacy' : field('source',PAYMENT_BILL_SOURCES), origin: field('origin',PAYMENT_BILL_ORIGINS),
    gateway: field('gateway'), sort: field('sort',PAYMENT_BILL_SORTS) || 'paid_desc',
    limit: Math.min(100,Math.max(1,integer('limit',50))), offset: integer('offset',0),
  }
}

export function billRefs(input: unknown, access: BillAccess): PaymentBillRef[] {
  if (!Array.isArray(input) || !input.length || input.length>PAYMENT_BILL_PDF_LIMIT)
    throw invalid('Choose between 1 and 20 payment bills.')
  return input.map(item => {
    if (item?.source==='woo_receipt') item={...item,source:'woo_legacy'}
    if (!item || !PAYMENT_BILL_SOURCES.includes(item.source) || typeof item.ref!=='string' || item.ref.length>1024 ||
        !(item.source==='self_serve_deposit' ? /^co_[a-zA-Z0-9_-]{1,125}$/ :
          (item.source==='medusa_invoice' || item.source==='standard_checkout') ? /^[1-9]\d{0,15}$/ : /^[1-9]\d{0,9}(?:~[a-f0-9]+~[a-f0-9]+)?$/).test(item.ref) ||
        (item.source==='woo_legacy' && Number(item.ref.split('~')[0])>2147483647)) throw invalid('Invalid payment bill reference.')
    if (!access.sources.includes(item.source)) throw forbidden()
    return {source:item.source,ref:item.ref}
  })
}

async function projection(access: BillAccess, search: boolean, selected?: PaymentBillRef[]) {
  const deposits = access.sources.includes('self_serve_deposit') &&
    (!selected || selected.some(r=>r.source==='self_serve_deposit'))
  const checkout = access.sources.includes('standard_checkout') &&
    (!selected || selected.some(r=>r.source==='standard_checkout'))
  const orders = access.grant.super_admin || access.grant.pages.some(p=>p==='orders'||p==='custom-orders')
  const invoices = !selected || selected.some(r=>r.source==='medusa_invoice'||r.source==='woo_legacy')
  const native = invoices && access.sources.includes('medusa_invoice')
  // Probe before parsing any statement that references an optional relation.
  const legacy = invoices && access.sources.includes('woo_legacy') && (await db().query(`SELECT
    to_regclass('public.d4u_woo_receipt') IS NOT NULL AND
    to_regclass('public.d4u_woo_payment_link') IS NOT NULL AS ready`)).rows[0].ready
  const [unified, hasD4u] = await Promise.all([
    (native || deposits || checkout)
      ? unifiedPaymentSchema(db())
      : Promise.resolve({ installed: false, hasIntentNo: false, hasGatewayOrderNo: false, hasOrderCart: false }),
    native ? hasD4uInvoiceTable(db()) : Promise.resolve(false),
  ])
  return {
    legacy,
    hasD4u,
    sql: native || legacy || deposits || checkout
      ? billProjection(native, legacy, search, !!selected, deposits, checkout, true, orders, unified, hasD4u)
      : null,
  }
}

// Restrict large JSON snapshots and line-item lookups to the requested page.
// Snapshot contents stay private to the allowlisted DTO mapper.
function hydrateSql(hasD4u: boolean) {
  if (!hasD4u) {
    return {
      selectPayload: 'doc.payload',
      joins: `LEFT JOIN d4u_content_record doc ON doc.deleted_at IS NULL AND doc.key=
          (CASE WHEN p.source='medusa_invoice' THEN 'invoice:' WHEN p.source='woo_legacy' THEN 'order:' END)||p.number
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('title',l.title,'quantity',oi.quantity,'unit_price',coalesce(oi.unit_price,l.unit_price))
            ORDER BY oi.created_at,oi.id) AS items
          FROM "order" o JOIN order_item oi ON oi.order_id=o.id AND oi.version=o.version AND oi.deleted_at IS NULL
          JOIN order_line_item l ON l.id=oi.item_id AND l.deleted_at IS NULL
          WHERE p.source IN ('medusa_invoice','standard_checkout') AND o.id=p.medusa_id
        ) lines ON true`,
    }
  }
  return {
    selectPayload: `CASE WHEN p.source='medusa_invoice' AND starts_with(p.medusa_id,'inv_') THEN d4u_doc.payload ELSE doc.payload END AS payload`,
    joins: `LEFT JOIN d4u_content_record doc ON doc.deleted_at IS NULL AND NOT starts_with(coalesce(p.medusa_id,''),'inv_') AND doc.key=
        (CASE WHEN p.source='medusa_invoice' THEN 'invoice:' WHEN p.source='woo_legacy' THEN 'order:' END)||p.number
      LEFT JOIN LATERAL (
        SELECT jsonb_build_object(
          'storage_backend','d4u_invoice',
          'order_id',di.id,
          'display_id',di.display_id,
          'token',di.access_token,
          'amount',di.amount_cents / 100.0,
          'currency_code',di.currency_code,
          'created_by',di.created_by,
          'note',di.note,
          'customer_note',di.customer_note,
          'email',di.recipient_email,
          'invoice_email_recipient',di.recipient_email,
          'invoice_email_enabled',di.invoice_email_enabled,
          'contact_version',di.contact_version,
          'target_order_id',di.target_order_id,
          'paypal_order_id',di.paid_paypal_order_id
        ) AS payload
        FROM public.d4u_invoice di
        WHERE p.source='medusa_invoice' AND starts_with(p.medusa_id,'inv_') AND di.id=p.medusa_id AND di.deleted_at IS NULL
      ) d4u_doc ON true
      LEFT JOIN LATERAL (
        SELECT CASE WHEN p.source='medusa_invoice' AND starts_with(p.medusa_id,'inv_') THEN (
          SELECT jsonb_agg(jsonb_build_object('title',it.title,'quantity',it.quantity,'unit_price',it.unit_price_cents / 100.0)
            ORDER BY it.sort_order,it.id)
          FROM public.d4u_invoice_item it WHERE it.invoice_id=p.medusa_id
        ) ELSE (
          SELECT jsonb_agg(jsonb_build_object('title',l.title,'quantity',oi.quantity,'unit_price',coalesce(oi.unit_price,l.unit_price))
            ORDER BY oi.created_at,oi.id)
          FROM "order" o JOIN order_item oi ON oi.order_id=o.id AND oi.version=o.version AND oi.deleted_at IS NULL
          JOIN order_line_item l ON l.id=oi.item_id AND l.deleted_at IS NULL
          WHERE p.source IN ('medusa_invoice','standard_checkout') AND o.id=p.medusa_id
        ) END AS items
      ) lines ON true`,
  }
}

export async function listPaymentBills(access: BillAccess, input: Row): Promise<PaymentBillsListResponse> {
  const q = parseBillQuery(input)
  const {sql, hasD4u} = await projection(access,!!q.q)
  const hyd = hydrateSql(hasD4u)
  const order = (q.sort==='paid_desc' ? 'paid_at DESC NULLS LAST,' : q.sort==='amount_desc' ? 'gross DESC,' :
    q.sort==='number_desc' ? "CASE WHEN number ~ '^[0-9]{1,18}$' THEN number::bigint END DESC NULLS LAST,coalesce(number,info->>'custom_order_no') DESC," : '')+'created_at DESC NULLS LAST,bill_key ASC'
  const result = sql ? await db().query(sql + `, scoped AS MATERIALIZED (
      SELECT *,paid_at >= ($4::date::timestamp AT TIME ZONE '${INVOICE_TIMEZONE}') AND
        paid_at < (($4::date+1)::timestamp AT TIME ZONE '${INVOICE_TIMEZONE}') AS today,
        matches AND ($5='' OR status=$5) AND ($6='' OR risk=$6) AND ($7='' OR source=$7)
        AND ($8='' OR origin=$8) AND ($9='' OR gateway=$9)
        AND ($10::date IS NULL OR paid_at>=($10::date::timestamp AT TIME ZONE '${INVOICE_TIMEZONE}'))
        AND ($11::date IS NULL OR paid_at<(($11::date+1)::timestamp AT TIME ZONE '${INVOICE_TIMEZONE}')) AS included
      FROM bills
    ), totals AS (
      SELECT count(*) FILTER (WHERE today AND source='medusa_invoice') AS a_count,
        sum(gross) FILTER (WHERE today AND source='medusa_invoice') AS a_gross,
        count(*) FILTER (WHERE today AND source='woo_legacy') AS b_count,
        sum(gross) FILTER (WHERE today AND source='woo_legacy') AS b_gross,
        count(*) FILTER (WHERE today AND source='self_serve_deposit') AS c_count,
        sum(gross) FILTER (WHERE today AND source='self_serve_deposit') AS c_gross,
        count(*) FILTER (WHERE today AND source='standard_checkout') AS d_count,
        sum(gross) FILTER (WHERE today AND source='standard_checkout') AS d_gross,
        count(*) FILTER (WHERE included) AS total,count(paid_at) FILTER (WHERE included) AS paid,
        sum(gross) FILTER (WHERE included AND paid_at IS NOT NULL) AS gross_paid,
        sum(refunded) FILTER (WHERE included) AS refund_total,count(*) FILTER (WHERE included AND risk='review') AS reviews
      FROM scoped
    ), page AS (
      SELECT * FROM scoped WHERE included ORDER BY ${order} LIMIT $12 OFFSET $13
    )
    SELECT t.*,p.*,${hyd.selectPayload},lines.items AS native_items FROM totals t LEFT JOIN page p ON true
    ${hyd.joins} ORDER BY ${order}`,
    [businessEnvironment(),q.q,[],q.today,q.status,q.risk,q.source,q.origin,q.gateway,q.start,q.end,q.limit,q.offset]) : { rows: [] }
  const t = result.rows[0] ?? {}
  const a = {count:Number(t.a_count ?? 0),gross_cents:cents(t.a_gross)}
  const b = {count:Number(t.b_count ?? 0),gross_cents:cents(t.b_gross)}
  const c = {count:Number(t.c_count ?? 0),gross_cents:cents(t.c_gross)}
  const d = {count:Number(t.d_count ?? 0),gross_cents:cents(t.d_gross)}
  const total = Number(t.total ?? 0)
  return {
    items:result.rows.filter(r=>r.bill_key).map(r=>billItem(r,access.grant)), total,limit:q.limit,offset:q.offset,
    visible_sources:access.sources,summary:{
      shanghai_date:q.today,today_paid_count:a.count+b.count+c.count+d.count,today_paid_gross_cents:a.gross_cents+b.gross_cents+c.gross_cents+d.gross_cents,
      today_by_source:{medusa_invoice:a,woo_legacy:b,self_serve_deposit:c,standard_checkout:d},filtered_count:total,filtered_paid_count:Number(t.paid ?? 0),
      filtered_paid_gross_cents:cents(t.gross_paid),filtered_refunded_cents:cents(t.refund_total),filtered_review_count:Number(t.reviews ?? 0),
    },
  }
}

// Resolve both migration directions once per batch. Only these candidates and
// explicit Woo refs need receipt aggregation and snapshot expansion. An empty
// array must stay restricted, even when the requested invoice has no migration.
async function selectedWooNumbers(refs: PaymentBillRef[], hasD4u = false) {
  const woo = refs.filter(r=>r.source==='woo_legacy').map(r=>r.ref.split('~')[0])
  const native = refs.filter(r=>r.source==='medusa_invoice').map(r=>r.ref)
  if (!native.length) return woo
  const d4uTargets = hasD4u
    ? ` UNION ALL SELECT di.id, di.woo_bill_number AS number FROM public.d4u_invoice di WHERE di.display_id=ANY($1::bigint[]) AND di.deleted_at IS NULL`
    : ''
  const {rows} = await db().query(`WITH targets AS MATERIALIZED (
      SELECT o.id,CASE WHEN i.payload->>'created_by'='api:woo-bill' THEN o.metadata->>'woo_bill_number' END AS number
      FROM "order" o JOIN d4u_content_record i ON i.key='invoice:'||o.display_id AND i.deleted_at IS NULL
        AND i.payload->>'order_id'=o.id
      WHERE o.display_id=ANY($1::bigint[]) AND o.deleted_at IS NULL${d4uTargets}
    )
    SELECT number FROM targets WHERE number IS NOT NULL
    UNION ALL
    SELECT substr(b.key,7) FROM d4u_content_record b
    WHERE b.deleted_at IS NULL AND b.key LIKE 'order:%'
      AND b.payload->>'medusa_invoice_id' IN (SELECT id FROM targets)`,[native])
  for (const {number} of rows) {
    if (/^[1-9]\d{0,9}$/.test(number) && Number(number)<=2147483647) woo.push(number)
  }
  return [...new Set(woo)]
}

export async function selectedBills(access: BillAccess, input: unknown) {
  const refs = billRefs(input,access)
  const {sql,legacy,hasD4u} = await projection(access,false,refs)
  const hyd = hydrateSql(hasD4u)
  const woo = legacy ? await selectedWooNumbers(refs, hasD4u) : []
  const keys = refs.map(r=>r.source+':'+r.ref)
  const result = sql ? await db().query(sql + `
    SELECT p.*,${hyd.selectPayload},lines.items AS native_items FROM bills p ${hyd.joins}
    WHERE p.bill_key=ANY($4::text[]) OR (p.source='woo_legacy' AND 'woo_legacy:'||p.number=ANY($4::text[]))`,
    [businessEnvironment(),'',woo,keys]) : { rows: [] }
  return keys.map(key => {
    const rows = result.rows.filter(row=>row.bill_key===key || (row.source==='woo_legacy' && 'woo_legacy:'+row.number===key))
    if (rows.length!==1) throw new MedusaError(MedusaError.Types.NOT_FOUND,'Payment bill not found. Use the reference from the list.')
    return rows[0] as Row
  })
}
