import { loadFlowProducts } from '../../adapters/flow-studio-orders'
import type { Connection } from '../customization/store'
import type { AccountDatabase, AccountWork } from './database'
import { flowMailbox, mailboxWhitespace } from './flow-customer-candidates'
import { insertStagingRows, isFlowTestProduct, lockFlowDirectory, newStagingId } from './flow-order-staging-import'
import { galleryKinds, projectFlowProduct, type FlowProduct } from './flow-order-staging-projection'
import { refreshEnabled } from './flow-products-config'

const claimable = `flow_email_normalized=$1 AND linked_customer_id IS NULL
  AND link_source='unlinked' AND audit_bucket='B2_NOT_IN_MEDUSA'
  AND flow_cus_id ~ '^CUS[0-9]+$' AND source_key='flow:new_products:'||flow_product_no
  AND NOT issue_flags ?| ARRAY['multi_cus_same_email','multi_email_in_field','multi_medusa_same_email',
    'bad_email','bad_order_no','invalid_customer_no','no_customer_no','missing_email']`

// Share the import/OTP mailbox lock. Serialize competing mailbox claims for
// the same CUS before inspecting both directions of the mapping.
async function uniqueOwner(tx: Connection, id: string, email: string, cus: string) {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, ['d4u-account:email:' + email])
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, ['d4u-flow:cus:' + cus])
  const { rows: owners } = await tx.query(`SELECT id,has_account,
      CASE WHEN metadata->>'source'='flow_import' THEN metadata->>'flow_cus_id' END AS prior_cus
    FROM public.customer WHERE deleted_at IS NULL AND lower(btrim(email,$2))=$1 FOR SHARE`,
    [email, mailboxWhitespace])
  const [owner] = owners
  if (owners.length !== 1 || owner.id !== id || !owner.has_account || (owner.prior_cus && owner.prior_cus !== cus))
    return false
  const conflict = await tx.query(`SELECT 1 FROM public.d4u_flow_order_staging
    WHERE (flow_email_normalized=$1 OR flow_cus_id=$2)
      AND (flow_cus_id IS DISTINCT FROM $2 OR flow_email_normalized IS DISTINCT FROM $1
        OR (linked_customer_id IS NOT NULL AND linked_customer_id<>$3)
        OR audit_bucket LIKE 'C%' OR issue_flags ?| ARRAY['multi_cus_same_email','multi_email_in_field','multi_medusa_same_email'])
    LIMIT 1`, [email, cus, id])
  return !conflict.rows.length
}

export async function claimFlowProducts(work: AccountWork, id: string, email: string) {
  // Do not scan customer or take write locks on the normal read path.
  const { rows: [candidate] } = await work.query(`SELECT flow_cus_id FROM public.d4u_flow_order_staging
    WHERE ${claimable} LIMIT 1`, [email])
  if (!candidate) return
  try {
    await work.transaction(async tx => {
      await tx.query("SET LOCAL lock_timeout = '10ms'")
      if (!await uniqueOwner(tx, id, email, candidate.flow_cus_id)) return
      await tx.query(`UPDATE public.d4u_flow_order_staging SET linked_customer_id=$2,
        link_source='auto_email',audit_bucket='A1_LINKED',updated_at=now()
        WHERE ${claimable} AND flow_cus_id=$3`, [email, id, candidate.flow_cus_id])
    })
  } catch (error) {
    // A concurrent import can own the mailbox. Show existing links and retry on the next read.
    if ((error as { code?: string }).code !== '55P03') throw error
  }
}

function compatibilityProduct(product: Record<string, unknown> & { ID: string }): FlowProduct {
  const list = (value: unknown) => (Array.isArray(value) ? value : value ? [value] : [])
    .map(item => typeof item === 'string' ? item : item?.url).filter(url => typeof url === 'string')
  const text = (value: unknown) => typeof value === 'string' ? value : null
  const price = (value: unknown) => typeof value === 'number' ? value : text(value)
  const extra = product.storefront_detail as FlowProduct['detail_json']
  // website_product_compat.ID is the raw new_products.product_no. record_id is
  // empty and orderKey(ID) is lossy. Only the Stage 1 projector constructs keys.
  return {
    product_no: product.ID, product_name: text(product['PRODUCT NAME']),
    status: text(product.STATU_TS), product_stage: text(product['Product Stage']),
    preview_urls: list(product['PRODUCT PIC']), reference_urls: list(product['REFERENCE PIC']),
    total_price_amount: price(product['TOTAL PRICE']), total_received_amount: price(product['ALREADY PAID']),
    detail_json: {
      galleries: Object.fromEntries(Object.values(galleryKinds).map(key => [key, list(product[key])])),
      payments: extra?.payments, shipment: extra?.shipment, stage_updates: extra?.stage_updates,
    },
  }
}

// The compatibility response is often sparser than the historical export.
// Merge published groups and shipment fields without clearing missing history.
const mergeSnapshot = insertStagingRows + `ON CONFLICT (source_key) DO UPDATE SET
  title=CASE WHEN excluded.issue_flags ? 'missing_title' THEN existing.title ELSE excluded.title END,
  status=coalesce(nullif(excluded.status,''),existing.status),
  preview_url=coalesce(excluded.preview_url,existing.preview_url),
  paid_cents=coalesce(excluded.paid_cents,existing.paid_cents),
  total_cents=coalesce(excluded.total_cents,existing.total_cents),
  detail_json=jsonb_build_object(
    'current_stage',coalesce(nullif(excluded.detail_json->'current_stage','null'),existing.detail_json->'current_stage'),
    'stage_updates',coalesce(existing.detail_json->'stage_updates','{}') || excluded.detail_json->'stage_updates',
    'galleries',coalesce((SELECT jsonb_agg(g ORDER BY n)
      FROM jsonb_array_elements(excluded.detail_json->'galleries' || coalesce(existing.detail_json->'galleries','[]'))
        WITH ORDINALITY AS groups(g,n)
      WHERE n<=jsonb_array_length(excluded.detail_json->'galleries')
         OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(excluded.detail_json->'galleries') x
           WHERE x->>'kind'=g->>'kind')), '[]'),
    'payments',CASE WHEN jsonb_array_length(excluded.detail_json->'payments') >=
        coalesce(jsonb_array_length(existing.detail_json->'payments'),0)
      THEN excluded.detail_json->'payments' ELSE existing.detail_json->'payments' END,
    'shipment',CASE WHEN excluded.detail_json->'shipment'='null' THEN existing.detail_json->'shipment'
      ELSE coalesce(nullif(existing.detail_json->'shipment','null'),'{}') ||
        jsonb_strip_nulls(excluded.detail_json->'shipment') END),
  last_synced_at=now(),updated_at=now()
  WHERE existing.link_source='auto_email' AND existing.audit_bucket='A1_LINKED'
    AND existing.linked_customer_id=excluded.linked_customer_id
    AND existing.flow_email_normalized=excluded.flow_email_normalized
    AND existing.flow_cus_id=excluded.flow_cus_id AND existing.flow_product_no=excluded.flow_product_no
    AND existing.last_synced_at <= $2 AND (existing.source_updated_at IS NULL OR existing.source_updated_at <= $2)`

export async function refreshFlowProducts(db: AccountDatabase, id: string, email: string, request: typeof fetch = fetch) {
  if (!refreshEnabled()) return
  const start = new Date()
  const rows = await loadFlowProducts(email, request)
  if (!rows.length || !refreshEnabled()) return
  const cus = rows[0].customer // loadFlowProducts validates ownership across all rows
  const keys = new Set<string>()
  const records: Record<string, unknown>[] = []
  for (const { product } of rows) {
    if (keys.has(product.ID)) return
    keys.add(product.ID)
    const upstreamEmail = product.email ?? product.EMAIL
    if (upstreamEmail != null && (typeof upstreamEmail !== 'string' || flowMailbox(upstreamEmail) !== email)) return
    const input = compatibilityProduct(product)
    if (isFlowTestProduct(input)) continue
    const { flags, ...projected } = projectFlowProduct(input)
    records.push({ ...projected, id: newStagingId(), flow_cus_id: cus, flow_email_normalized: email,
      linked_customer_id: id, link_source: 'auto_email', audit_bucket: 'A1_LINKED', issue_flags: [...flags].sort() })
  }
  if (!records.length) return
  await db.run(work => work.transaction(async tx => {
    await tx.query("SET LOCAL lock_timeout = '1s'")
    await lockFlowDirectory(tx)
    if (await uniqueOwner(tx, id, email, cus) && refreshEnabled())
      await tx.query(mergeSnapshot, [JSON.stringify(records), start])
  }))
}
