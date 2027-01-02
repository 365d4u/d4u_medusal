import { positiveId, queryDate, wooError } from '../../lib/woocommerce-contract'

export function mobileOrderDates(query: Record<string,unknown>, storeZone: string) {
  const zone = ['true','1'].includes(String(query.dates_are_gmt).toLowerCase()) ? 'UTC' : storeZone
  return {zone, modifiedAfter:queryDate(query.modified_after,zone)}
}

function orderIds(value: unknown): string[] {
  if (value === undefined || value === '') return []
  const ids = (Array.isArray(value) ? value : [value]).flatMap(part => String(part).split(',')).map(part => part.trim())
  if (ids.length > 1000 || ids.some(id => !positiveId(id))) throw wooError('rest_invalid_param', 'Invalid order IDs.')
  return [...new Set(ids.map(id => String(Number(id))))]
}

export function mobileOrderSearchOptions(query: Record<string, unknown>) {
  const search = query.search === undefined ? '' : query.search
  if (typeof search !== 'string' || search.length > 512 || search.includes('\0')) throw wooError('rest_invalid_param', 'Invalid order search.')
  const offset = query.offset === undefined ? undefined : Number(query.offset)
  if (offset !== undefined && (!/^\d+$/.test(String(query.offset)) || !Number.isSafeInteger(offset))) throw wooError('rest_invalid_param', 'Invalid offset.')
  const fields = typeof query._fields === 'string' ? query._fields.split(',').map(field => field.trim()) : []
  const summaries = ['id', 'date_created_gmt', 'date_modified_gmt']
  return {search: search.trim(), offset, include: orderIds(query.include), exclude: orderIds(query.exclude),
    summaryOnly: fields.length === 3 && summaries.every(field => fields.includes(field))}
}

// Use only customer-facing order fields from the current order version or the
// returned archive snapshot. Private metadata, processor payloads and tokens
// must never become searchable. strpos treats % and _ as literal characters.
export function orderSearchPredicate(search: string, params: any[], hasD4uInvoice = false, hasUnified = false) {
  const placeholder = (value: string) => '$' + params.push(value)
  if (/^#\d+$/.test(search)) {
    const id = placeholder(search.slice(1))
    return `(number=${id} OR payload#>>'{woo_rest,number}'=${id})`
  }
  const term = placeholder(search)
  const contains = (expr: string) => `strpos(lower(${expr}),lower(${term}))>0`
  const digits = /^[\s()+.\-\d]+$/.test(search) ? search.replace(/\D/g,'') : ''
  const phoneTerm = digits ? placeholder(digits) : ''
  const phone = (expr: string) => phoneTerm ? ` OR strpos(regexp_replace(${expr},'[^0-9]','','g'),${phoneTerm})>0` : ''
  const addressText = (fields:string[]) => contains(`concat_ws(' ',${fields.join(',')})`)
  const nativeAddress = addressText(['a.first_name','a.last_name','a.company','a.address_1','a.address_2','a.city',
    'a.province','a.postal_code','a.country_code','a.phone'])
  const jsonbAddress = (col: string) => addressText(['first_name','last_name','company','address_1','address_2','city',
    'province','postal_code','country_code','phone'].map(field => `${col}->>'${field}'`))
  const archivedAddress = addressText(['first_name','last_name','company','address_1','address_2','city','state','postcode',
    'country','email','phone'].map(field=>`a->>'${field}'`))
  // Match the transaction_id exposed by nativeOrder, including its payment selection
  // when payment was retried. Only the two public transaction identifiers are read.
  const transaction = `(SELECT COALESCE(NULLIF(p.data->>'capture_id',''),p.data->>'ocean_payment_id')
    FROM order_payment_collection l JOIN payment p ON p.payment_collection_id=l.payment_collection_id
    WHERE l.order_id=o.id AND l.deleted_at IS NULL AND p.deleted_at IS NULL
    ORDER BY p.captured_at DESC NULLS LAST, (p.captured_at IS NULL AND p.canceled_at IS NOT NULL),p.created_at DESC,p.id LIMIT 1)`
  const d4uInvoiceSearch = hasD4uInvoice ? ` OR EXISTS (
      SELECT 1 FROM public.d4u_invoice di WHERE di.id=orders.id AND di.deleted_at IS NULL AND (
        ${contains('di.recipient_email')}
        OR ${contains('di.payer_email')}
        OR ${contains('di.paid_transaction_id')}
        OR (${jsonbAddress('di.shipping_address_json')}${phone("di.shipping_address_json->>'phone'")})
        OR (${jsonbAddress('di.billing_address_json')}${phone("di.billing_address_json->>'phone'")})
        OR EXISTS (SELECT 1 FROM public.d4u_invoice_item it WHERE it.invoice_id=di.id AND ${contains('it.title')})
      )
    )` : ''
  const legacyAddresses = `CASE WHEN jsonb_typeof(payload->'woo_rest')='object' THEN
    jsonb_build_array(payload#>'{woo_rest,billing}',payload#>'{woo_rest,shipping}')
    WHEN jsonb_typeof(payload->'addresses')='array' THEN payload->'addresses' ELSE '[]'::jsonb END`
  const array = (expr: string) => `CASE WHEN jsonb_typeof(${expr})='array' THEN ${expr} ELSE '[]'::jsonb END`
  const legacyItems = `CASE WHEN jsonb_typeof(payload->'woo_rest')='object' THEN
    (${array("payload#>'{woo_rest,line_items}'")}) || (${array("payload#>'{woo_rest,fee_lines}'")})
    ELSE ${array("payload->'items'")} END`
  const directLegacySearch = hasUnified ? `
        OR EXISTS (
          SELECT 1 FROM d4u_payment_intent u
          LEFT JOIN d4u_payment_contact f ON f.business_env=u.business_env AND f.session_id=u.intent_no
            AND f.target_type='invoice' AND f.target_id=o.id AND f.provider_id=u.provider_id
          WHERE u.target_type='invoice' AND u.target_id=o.id AND u.status='settled' AND u.posting_session_id IS NULL AND (
            ${contains('u.provider_payment_id')}
            OR ${contains("f.contact_json->>'email'")}
            OR (${jsonbAddress("(f.contact_json->'shipping_address')")}${phone("f.contact_json->'shipping_address'->>'phone'")})
            OR (${jsonbAddress("(f.contact_json->'billing_address')")}${phone("f.contact_json->'billing_address'->>'phone'")})
          )
        )` : ''
  return `(number=${term} OR (
    source='medusa' AND (EXISTS (
      SELECT 1 FROM "order" o WHERE o.id=orders.id AND (
        ${contains('o.email')}
        OR EXISTS (SELECT 1 FROM order_address a WHERE a.id IN (o.billing_address_id,o.shipping_address_id)
          AND a.deleted_at IS NULL AND (${nativeAddress}${phone('a.phone')}))
        OR ${contains(transaction)}${directLegacySearch}
        OR EXISTS (SELECT 1 FROM order_item oi JOIN order_line_item li ON li.id=oi.item_id AND li.deleted_at IS NULL
          WHERE oi.order_id=o.id AND oi.version=o.version AND oi.deleted_at IS NULL
          AND (${contains('li.title')} OR ${contains('li.product_title')} OR ${contains('li.variant_title')}))
      )
    )${d4uInvoiceSearch})
  ) OR (source='wordpress' AND (
    lower(payload#>>'{woo_rest,number}')=lower(${term})
    OR ${contains("CASE WHEN jsonb_typeof(payload->'woo_rest')='object' THEN payload#>>'{woo_rest,transaction_id}' ELSE payload->>'transaction_id' END")}
    OR ${contains("CASE WHEN jsonb_typeof(payload->'woo_rest')='object' THEN payload#>>'{woo_rest,billing,email}' ELSE payload->>'billing_email' END")}
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(${legacyAddresses}) AS a
      WHERE (jsonb_typeof(payload->'woo_rest')='object' OR a->>'address_type' IN ('billing','shipping'))
      AND (${archivedAddress}${phone("a->>'phone'")}))
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(${legacyItems}) AS item WHERE
      (jsonb_typeof(payload->'woo_rest')='object' OR item->>'type' IN ('line_item','fee')) AND ${contains("item->>'name'")})
  )))`
}
