import type { SelfServeDepositFields } from '../shared/contracts'
import type { Connection, Row } from '../modules/customization/store'

// A self-serve checkout selects a design, not a variant. Use the first catalog
// SKU in storefront order. The physical shipping anchor is a different product.
export function referenceSku(productId: string) {
  return `(SELECT nullif(trim(v.sku),'') FROM product_variant v
    WHERE v.product_id=${productId} AND v.deleted_at IS NULL AND nullif(trim(v.sku),'') IS NOT NULL
    ORDER BY v.variant_rank,v.id LIMIT 1)`
}

// A draft has no native number. Bind the display ID through both sides of the
// promotion and the owner, never through a payment amount or a numeric alias.
const nativeLink = `n.id=o.medusa_order_id AND n.deleted_at IS NULL AND NOT n.is_draft_order
  AND n.status IS DISTINCT FROM 'draft' AND n.metadata->>'is_invoice' IS DISTINCT FROM 'true'
  AND n.metadata->>'custom_order_id'=o.id AND n.customer_id=o.customer_id AND o.promoted_at IS NOT NULL`

// Store reads have the native display ID. Verified deposit emails have the staff INV- reference.
export function formatCustomerSelfServeOrderNo(value: string | null) {
  return (value || '—').replace(/^(?:INV-)?([1-9]\d*)$/, '#$1')
}

export async function depositOrderNumbers(db: Connection, customerId: string, ids: string[]) {
  const numbers = new Map<string,string>()
  if (!ids.length) return numbers
  const {rows} = await db.query(`SELECT o.id,coalesce(n.display_id::text,nullif(to_jsonb(o)->>'display_id','')) AS number
    FROM d4u_custom_order o LEFT JOIN "order" n ON ${nativeLink}
    WHERE o.customer_id=$1 AND o.id=ANY($2::text[]) AND o.source='storefront_self_serve'
      AND o.status<>'draft' AND o.deleted_at IS NULL
      AND o.promoted_at IS NOT NULL AND (o.medusa_order_id IS NULL OR n.id IS NOT NULL)
      AND coalesce(n.display_id::text,nullif(to_jsonb(o)->>'display_id','')) IS NOT NULL`,[customerId,ids])
  for (const row of rows) numbers.set(row.id,formatCustomerSelfServeOrderNo(row.number))
  return numbers
}

// Limit captures before matching refunds. Later installments and their refunds
// belong to the order ledger, never to the initial deposit.
export function depositSql(mode: 'list' | 'selected' | 'notice') {
  const scope = mode==='notice' ? 'o.id=$1 AND t.id=$2' : mode==='selected'
    ? "o.id IN (SELECT split_part(k,':',2) FROM unnest($4::text[]) k WHERE starts_with(k,'self_serve_deposit:'))"
    : 'true'
  return `SELECT o.id AS ref,
    CASE WHEN o.promoted_at IS NOT NULL AND (o.medusa_order_id IS NULL OR n.id IS NOT NULL)
      THEN coalesce(n.display_id::text,nullif(to_jsonb(o)->>'display_id','')) END AS number,
    o.medusa_order_id AS medusa_id,o.created_at,t.paid_at,
    t.id AS capture_id,t.provider AS gateway,t.provider_payment_id AS tx,
    t.payment_card_id AS payment_card_id,t.metadata_json->>'payment_intent_id' AS payment_intent_id,
    t.amount_cents::numeric/100 AS gross,coalesce(r.amount,0)::numeric/100 AS refunded,
    jsonb_build_object(
      'currency_code',t.currency_code,'order_status',o.status,'custom_order_no',o.order_no,
      'card_tranche_id',CASE WHEN t.payment_card_id IS NOT NULL AND t.metadata_json->>'payment_intent_id' IS NOT NULL THEN t.id END,
      'customer_name',nullif(trim(concat_ws(' ',u.first_name,u.last_name)),''),
      'customer_email',o.customer_email,'customer_phone',nullif(trim(u.phone),''),
      'reference_product_id',o.spec_json->>'reference_product_id',
      'reference_product_title',coalesce(nullif(o.spec_json->>'product_title',''),o.title),
      'reference_product_sku',coalesce(nullif(o.spec_json->>'product_sku',''),${referenceSku("o.spec_json->>'reference_product_id'")}),
      'reference_product_handle',o.spec_json->>'product_handle',
      'reference_product_thumbnail_url',o.spec_json->>'thumbnail',
      'customization_notes',o.spec_json->>'notes',
      'preferred_contact',o.spec_json->>'preferred_contact',
      'metal_preference',o.spec_json->>'metal_preference','size_note',o.spec_json->>'size_note'
    ) AS info
    FROM d4u_custom_order o
    LEFT JOIN "order" n ON ${nativeLink}
    JOIN LATERAL (
      SELECT id,amount_cents,currency_code,provider,provider_payment_id,paid_at,payment_card_id,metadata_json
      FROM d4u_custom_payment_tranche
      WHERE custom_order_id=o.id AND status='captured' AND deleted_at IS NULL
      ORDER BY paid_at,created_at,id LIMIT 1
    ) t ON true
    LEFT JOIN LATERAL (
      SELECT sum(amount_cents) AS amount FROM d4u_custom_refund
      WHERE custom_order_id=o.id AND tranche_id=t.id AND status='succeeded' AND deleted_at IS NULL
    ) r ON true
    LEFT JOIN customer u ON u.id=o.customer_id AND u.deleted_at IS NULL
    WHERE o.source='storefront_self_serve' AND o.status<>'draft' AND o.deleted_at IS NULL AND ${scope}`
}

// Keep unlinked captures visible for reconciliation without inventing an invoice number.
export function depositBillNumber(row: Row) {
  return row.number ? 'INV-' + row.number : '—'
}

const methods = new Map([
  ['paypal_ppcp','PayPal'],['paypal_pay_in_4','PayPal Pay in 4'],['ocean_card','银行卡'],
  ['ocean_applepay','Apple Pay'],['bank_wire','银行转账'],['manual_recorded','线下付款'],
  ['klarna','Klarna'],['affirm','Affirm'],['afterpay','Afterpay'],
])

export function depositFields(row: Row): SelfServeDepositFields {
  const info = row.info
  return {
    custom_order_id: row.ref, custom_order_no: info.custom_order_no,
    reference_product_id: info.reference_product_id, reference_product_title: info.reference_product_title,
    reference_product_sku: info.reference_product_sku, reference_product_handle: info.reference_product_handle,
    reference_product_thumbnail_url: info.reference_product_thumbnail_url,
    customer_email: info.customer_email, customer_phone: info.customer_phone,
    customization_notes: info.customization_notes, preferred_contact: info.preferred_contact,
    metal_preference: info.metal_preference, size_note: info.size_note,
    payment_method_label: methods.get(row.gateway) ?? '其他付款方式',
  }
}
