import type { Connection, Row } from '../customization/store'
import { businessEnvironment } from '../payment-shared/environment'
import { minorUnits } from '../payment-shared/money-amount'
import type { UnifiedPaymentChannel } from '../../shared/contracts'

// The gateway reference never changes. A native posting moves only the evidence
// session pointer and mirrors the frozen contact. Keep both identities visible.
export interface PaymentFact {
  source_session:string; posting_session:string|null; provider_id:string; channel:UnifiedPaymentChannel
  target_id:string; transaction_id:string; amount_cents:string; currency_code:string; paid_at:Date
  order_id:string|null; customer_id:string|null; status:string
}

export const actualCardProvider=`CASE WHEN i.payment_provider='ocean_card' AND i.payment_method IN ('klarna','afterpay')
  THEN i.payment_method ELSE i.payment_provider END`

// Read the winning method from the settled compatibility record. A family
// alone cannot distinguish Apple Pay and installments from a card payment.
export const customCaptureChannel=`(SELECT CASE ${actualCardProvider}
    WHEN 'paypal_ppcp' THEN 'paypal' WHEN 'ocean_applepay' THEN 'apple_pay'
    WHEN 'ocean_card' THEN 'ocean_card' WHEN 'klarna' THEN 'klarna' WHEN 'afterpay' THEN 'afterpay' END
  FROM d4u_custom_payment_intent i WHERE i.provider_payment_id=l.external_tx_id
    AND split_part(i.payment_provider,'_',1)=l.gateway_family AND i.deleted_at IS NULL AND i.status='settled'
    AND ((l.source_kind='card' AND i.payment_card_id=l.source_ref) OR
      (l.source_kind='tranche' AND i.payment_card_id IS NULL AND EXISTS (
        SELECT 1 FROM d4u_custom_payment_tranche source WHERE source.id=l.source_ref
          AND source.custom_order_id=i.custom_order_id AND source.provider_payment_id=l.external_tx_id))))`

export async function postingFact(db:Connection,session:string,orderId:string) {
  const {rows}=await db.query<PaymentFact>(`SELECT u.intent_no source_session,u.posting_session_id posting_session,
      u.provider_id,u.channel,u.target_id,u.provider_payment_id transaction_id,u.amount_cents::text,u.currency_code,
      u.captured_at paid_at,l.order_id,CASE WHEN u.target_type='cart' THEN u.plan_json->>'actor' ELSE u.customer_id END customer_id,u.status
    FROM d4u_payment_intent u
    JOIN d4u_payment_gateway_evidence e ON e.business_env=u.business_env AND e.session_id=u.posting_session_id
      AND e.psp_transaction_id=u.provider_payment_id AND e.allocation_status='allocated' AND e.note=u.intent_no
      AND e.gateway_family=CASE WHEN u.channel='paypal' THEN 'paypal' ELSE 'ocean' END
      AND e.target_ref=u.target_id AND e.target_type=CASE WHEN u.target_type='cart' THEN 'storefront_checkout' ELSE 'invoice' END
      AND e.amount_minor=u.amount_cents AND e.currency_code=u.currency_code
    JOIN payment_session s ON s.id=u.posting_session_id AND s.deleted_at IS NULL AND s.provider_id=u.provider_id
      AND s.amount*100=u.amount_cents AND lower(s.currency_code)=u.currency_code AND s.data->>'unified_posting'=u.id
    JOIN payment_collection pc ON pc.id=s.payment_collection_id AND pc.id=u.posting_collection_id AND pc.deleted_at IS NULL
      AND pc.amount=s.amount AND pc.captured_amount=s.amount AND lower(pc.currency_code)=u.currency_code
    JOIN order_payment_collection l ON l.payment_collection_id=pc.id AND l.deleted_at IS NULL AND l.order_id=$3
    JOIN payment p ON p.payment_session_id=s.id AND p.payment_collection_id=pc.id AND p.provider_id=s.provider_id
      AND p.deleted_at IS NULL AND p.captured_at IS NOT NULL AND p.canceled_at IS NULL AND p.amount=s.amount
      AND lower(p.currency_code)=u.currency_code AND p.data->>'unified_posting'=u.id
      AND CASE WHEN u.channel='paypal' THEN p.data->>'capture_id' ELSE p.data->>'ocean_payment_id' END=e.psp_transaction_id
    JOIN capture cap ON cap.payment_id=p.id AND cap.deleted_at IS NULL AND cap.amount=p.amount
    JOIN order_transaction t ON t.order_id=l.order_id AND t.reference='capture' AND t.reference_id=cap.id
      AND t.amount=cap.amount AND lower(t.currency_code)=u.currency_code AND t.deleted_at IS NULL
    JOIN d4u_payment_contact f ON f.business_env=u.business_env AND f.session_id=u.intent_no
      AND f.target_id=u.target_id AND f.provider_id=u.provider_id AND f.target_type=u.target_type
    JOIN d4u_payment_contact m ON m.business_env=u.business_env AND m.session_id=s.id AND m.collection_id=pc.id
      AND (m.provider_id,m.target_id,m.target_type,m.payment_version,m.contact_json)=
          (f.provider_id,f.target_id,f.target_type,f.payment_version,f.contact_json)
    WHERE u.business_env=$1 AND u.posting_session_id=$2 AND u.status IN ('settled','captured_pending_fulfillment')
      AND (u.fulfilled_order_id IS NULL OR u.fulfilled_order_id=l.order_id)
      AND ((u.target_type='invoice' AND u.target_id=l.order_id) OR (u.target_type='cart' AND EXISTS (
        SELECT 1 FROM order_cart x JOIN cart c ON c.id=x.cart_id AND c.completed_at IS NOT NULL
        WHERE x.cart_id=u.target_id AND x.order_id=l.order_id AND x.deleted_at IS NULL)))`,
    [businessEnvironment(),session,orderId])
  return rows.length===1?rows[0]:undefined
}

export async function invoiceSettledFact(db: Connection, intentId: string): Promise<PaymentFact | undefined> {
  const { rows: [meta] } = await db.query<{ ready: boolean }>(
    "SELECT to_regclass('public.d4u_invoice') IS NOT NULL AS ready",
  )
  if (!meta?.ready) return undefined
  const { rows } = await db.query<PaymentFact>(
    `SELECT u.intent_no AS source_session, NULL::text AS posting_session,
            u.provider_id, u.channel, u.target_id, u.provider_payment_id AS transaction_id,
            u.amount_cents::text, u.currency_code, coalesce(di.paid_at, u.captured_at) AS paid_at,
            di.id AS order_id, di.owner_customer_id AS customer_id, u.status
       FROM d4u_payment_intent u
       JOIN public.d4u_invoice di ON di.paid_intent_id = u.id
         AND di.payment_target_id = u.target_id
         AND di.business_env = u.business_env
         AND di.deleted_at IS NULL
         AND di.status IN ('paid', 'refunded')
         AND di.amount_cents = u.amount_cents
         AND di.captured_cents >= di.amount_cents
         AND lower(di.currency_code) = u.currency_code
       JOIN d4u_payment_gateway_evidence e ON e.business_env = u.business_env
         AND e.session_id = u.intent_no
         AND e.psp_transaction_id = u.provider_payment_id
         AND e.allocation_status = 'allocated'
         AND e.gateway_family = CASE WHEN u.channel = 'paypal' THEN 'paypal' ELSE 'ocean' END
         AND e.target_type = 'invoice'
         AND e.target_ref = u.target_id
         AND e.amount_minor = u.amount_cents
         AND e.currency_code = u.currency_code
       JOIN d4u_payment_contact f ON f.business_env = u.business_env
         AND f.session_id = u.intent_no
         AND f.target_type = 'invoice'
         AND f.target_id = u.target_id
         AND f.provider_id = u.provider_id
      WHERE u.business_env = $1 AND u.id = $2
        AND u.target_type = 'invoice'
        AND u.status IN ('settled', 'captured_pending_fulfillment')
        AND (u.fulfilled_order_id IS NULL OR u.fulfilled_order_id = di.id)`,
    [businessEnvironment(), intentId],
  )
  return rows.length === 1 ? rows[0] : undefined
}

export async function legacyInvoiceSettledFact(
  db: Connection,
  intentId: string,
  orderId?: string,
): Promise<PaymentFact | undefined> {
  const { rows: [meta] } = await db.query<{ ready: boolean }>(
    "SELECT to_regclass('public.d4u_payment_intent') IS NOT NULL AND to_regclass('public.\"order\"') IS NOT NULL AS ready",
  )
  if (!meta?.ready) return undefined
  const { rows } = await db.query<PaymentFact>(
    `SELECT u.intent_no AS source_session, NULL::text AS posting_session,
            u.provider_id, u.channel, u.target_id, u.provider_payment_id AS transaction_id,
            u.amount_cents::text, u.currency_code, coalesce(u.captured_at, u.settled_at) AS paid_at,
            o.id AS order_id, o.customer_id AS customer_id, u.status
       FROM d4u_payment_intent u
       JOIN "order" o ON o.id = u.target_id
         AND o.deleted_at IS NULL
         AND o.status <> 'canceled'
         AND o.metadata->>'is_invoice' = 'true'
         AND lower(o.currency_code) = u.currency_code
       JOIN d4u_content_record inv ON inv.key = 'invoice:' || o.display_id
         AND inv.deleted_at IS NULL
         AND inv.payload->>'order_id' = o.id
         AND round((inv.payload->>'amount')::numeric * 100) = u.amount_cents
       JOIN d4u_payment_gateway_evidence e ON e.business_env = u.business_env
         AND e.session_id = u.intent_no
         AND e.psp_transaction_id = u.provider_payment_id
         AND e.allocation_status = 'allocated'
         AND e.gateway_family = CASE WHEN u.channel = 'paypal' THEN 'paypal' ELSE 'ocean' END
         AND e.target_type = 'invoice'
         AND e.target_ref = o.id
         AND e.amount_minor = u.amount_cents
         AND e.currency_code = u.currency_code
       JOIN d4u_payment_contact f ON f.business_env = u.business_env
         AND f.session_id = u.intent_no
         AND f.target_type = 'invoice'
         AND f.target_id = o.id
         AND f.provider_id = u.provider_id
      WHERE u.business_env = $1 AND u.id = $2
        AND u.target_type = 'invoice'
        AND u.posting_session_id IS NULL
        AND u.status IN ('settled', 'captured_pending_fulfillment')
        AND (u.fulfilled_order_id IS NULL OR u.fulfilled_order_id = o.id)
        AND ($3::text IS NULL OR o.id = $3)`,
    [businessEnvironment(), intentId, orderId ?? null],
  )
  return rows.length === 1 ? rows[0] : undefined
}

export async function paidFact(db:Connection,p:Row,orderId:string) {
  if (!p.data?.unified_posting) return
  if (orderId.startsWith('inv_')) {
    const fact = await invoiceSettledFact(db, String(p.data.unified_posting))
    if (!fact || fact.status !== 'settled' || fact.order_id !== orderId || p.provider_id !== fact.provider_id ||
        minorUnits(p.amount) !== BigInt(fact.amount_cents) || fact.transaction_id !==
          (fact.channel === 'paypal' ? p.data.capture_id : p.data.ocean_payment_id)) return
    return fact
  }
  if (typeof p.payment_session_id === 'string' && p.payment_session_id.startsWith('d4u_pi_')) {
    const fact = await legacyInvoiceSettledFact(db, String(p.data.unified_posting), orderId)
    if (!fact || fact.status !== 'settled' || fact.order_id !== orderId || p.provider_id !== fact.provider_id ||
        minorUnits(p.amount) !== BigInt(fact.amount_cents) || fact.transaction_id !==
          (fact.channel === 'paypal' ? p.data.capture_id : p.data.ocean_payment_id)) return
    return fact
  }
  const fact=await postingFact(db,p.payment_session_id,orderId)
  if (!fact || fact.status!=='settled' || p.provider_id!==fact.provider_id ||
      minorUnits(p.amount)!==BigInt(fact.amount_cents) || fact.transaction_id!==
        (fact.channel==='paypal'?p.data.capture_id:p.data.ocean_payment_id)) return
  return fact
}

// Only signed plan approvals create these markers. The custom gateway's
// authorized_trades may also include query observations, so require the
// dedicated 80000 timestamp and an exact provider trade binding as well.
export async function installmentFacts(db:Connection,env:string,cutoff:string,session?:string,delivery=false) {
  if (session && !/^d4u_(pi|ci)_/.test(session)) return []
  const {rows:[schema]}=await db.query(`SELECT to_regclass('d4u_payment_intent') IS NOT NULL AS unified,
    to_regclass('d4u_custom_payment_intent') IS NOT NULL AS legacy,
    to_regclass('public.d4u_invoice') IS NOT NULL AS d4u_invoice`)
  if (!schema?.legacy || !schema.unified) return []
  const hasD4u = schema.d4u_invoice === true
  const unified=`UNION ALL
    SELECT u.target_id,u.target_type,u.intent_no,u.provider_id,u.channel,u.provider_session_id,
      u.target_display_ref,u.amount_cents,u.currency_code,u.authorized_at,u.status='failed',u.created_at,
      u.provider_id,CASE WHEN u.target_type='payment_card' THEN 'v1/'||u.id
        ELSE coalesce(u.plan_json->>'paymentVersion',u.target_revision) END
    FROM d4u_payment_intent u WHERE u.business_env=$1 AND u.channel IN ('klarna','afterpay')
      AND u.clearing_kind='ocean_80000' AND u.authorized_trade=u.provider_session_id
      AND u.status IN ('awaiting_clearing','failed') AND u.authorized_at >= $2
      AND ($3::text IS NULL OR u.intent_no=$3)`
  const newer=`AND NOT EXISTS (SELECT 1 FROM d4u_payment_intent u WHERE u.business_env=$1
    AND u.target_id=a.target_id AND u.intent_no<>a.session_id AND u.created_at>a.started)`
  const d4uInvoiceJoin = hasD4u
    ? `LEFT JOIN public.d4u_invoice dinv ON dinv.payment_target_id=a.target_id AND dinv.business_env=$1
        AND dinv.deleted_at IS NULL AND a.target_type='invoice'`
    : ''
  const invoiceTokenExpr = hasD4u
    ? `coalesce(dinv.access_token, inv.payload->>'token')`
    : `inv.payload->>'token'`
  const d4uRetryClause = hasD4u
    ? `(dinv.id IS NOT NULL AND dinv.display_id::text=a.order_no AND dinv.status='unpaid'
        AND dinv.captured_cents=0 AND dinv.paid_intent_id IS NULL
        AND dinv.amount_cents=a.amount_cents AND lower(dinv.currency_code)=a.currency_code
        AND dinv.payment_version::text=f.payment_version
        AND dinv.access_token ~ '^[a-f0-9]{64}$'
        AND NOT EXISTS (SELECT 1 FROM d4u_payment_intent other WHERE other.business_env=$1
          AND other.target_type='invoice' AND other.target_id=a.target_id AND other.intent_no<>a.session_id
          AND other.status IN ('settled','captured_pending_fulfillment','awaiting_clearing','manual_review_required'))) OR `
    : ''
  const {rows}=await db.query(`WITH approvals AS (
    SELECT i.payment_card_id target_id,'payment_card' target_type,i.intent_no session_id,
      'pp_oceanpayment-'||i.payment_method||'_oceanpayment' provider_id,i.payment_method method,
      i.provider_session_id trade,c.card_no order_no,i.amount_cents,i.currency_code,i.updated_at created_at,
      i.status='failed' failed,i.created_at started,i.payment_method contact_provider,'v1/'||i.id contact_version
    FROM d4u_custom_payment_intent i JOIN d4u_custom_payment_card c ON c.id=i.payment_card_id
      AND c.deleted_at IS NULL AND c.customer_id=i.customer_id
    WHERE i.deleted_at IS NULL AND i.payment_method IN ('klarna','afterpay') AND i.payment_provider='ocean_card'
      AND i.gateway_session_json#>>'{recovery,clearing_until}' IS NOT NULL
      AND i.gateway_session_json#>'{recovery,authorized_trades}' ? i.provider_session_id
      AND i.gateway_session_json->>'id'=i.provider_session_id
      AND (i.status='pending_gateway' OR (i.status='failed' AND i.failure_code='PAYMENT_FAILED'))
      AND i.updated_at >= $2 AND ($3::text IS NULL OR i.intent_no=$3)
    ${unified}
  ), facts AS (
    SELECT a.*,a.method||CASE WHEN a.failed THEN '_failed_email' ELSE '_approved_email' END channel,
      f.contact_json,f.contact_json->>'email' payer,f.payment_version,f.contact_json->>'amount' amount,
      upper(a.currency_code) currency,f.contact_json->'shipping_address' shipping_address,
      f.contact_json->'billing_address' billing_address,
      CASE WHEN a.target_type='invoice' THEN ${invoiceTokenExpr} ELSE card.access_token END token,
      (a.failed AND CASE a.target_type
        WHEN 'payment_card' THEN card.status='open' AND (card.expires_at IS NULL OR card.expires_at>now())
          AND lower(card.customer_email)=f.contact_json->>'email' AND card.customer_id=f.contact_json->>'customer_id'
          AND card.access_token ~ '^[a-zA-Z0-9_-]{43}$'
          AND NOT EXISTS (SELECT 1 FROM d4u_custom_payment_intent n WHERE n.payment_card_id=card.id AND n.created_at>a.started)
        WHEN 'invoice' THEN (${d4uRetryClause}(inv.payload->>'order_id'=a.target_id AND coalesce(inv.payload->>'payment_version','0')=f.payment_version
          AND inv.payload->>'payment_collection_id'=f.collection_id
          AND EXISTS (SELECT 1 FROM "order" o JOIN order_payment_collection op ON op.order_id=o.id AND op.deleted_at IS NULL
            JOIN payment_collection pc ON pc.id=op.payment_collection_id AND pc.id=f.collection_id
            WHERE o.id=a.target_id AND o.deleted_at IS NULL AND o.status='pending' AND coalesce(pc.captured_amount,0)=0
              AND coalesce(pc.authorized_amount,0)=0 AND o.metadata->>'is_invoice'='true'
              AND pc.amount*100=a.amount_cents AND lower(pc.currency_code)=a.currency_code AND pc.deleted_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM d4u_payment_intent other WHERE other.business_env=$1
            AND other.target_type='invoice' AND other.target_id=a.target_id AND other.intent_no<>a.session_id
            AND other.status IN ('settled','captured_pending_fulfillment','awaiting_clearing','manual_review_required'))))
        WHEN 'cart' THEN EXISTS (SELECT 1 FROM cart t WHERE t.id=a.target_id AND t.deleted_at IS NULL
          AND t.completed_at IS NULL AND lower(trim(t.email))=f.contact_json->>'email'
          AND t.customer_id IS NOT DISTINCT FROM (f.contact_json->>'customer_id'))
        ELSE false END ${newer}) retry_candidate
    FROM approvals a JOIN d4u_payment_contact f ON f.business_env=$1 AND f.session_id=a.session_id
      AND f.target_id=a.target_id AND f.provider_id=CASE WHEN a.target_type='payment_card' THEN a.method ELSE a.contact_provider END
      AND f.contact_json->>'currency_code'=a.currency_code AND (f.contact_json->>'amount')::numeric*100=a.amount_cents
      AND f.payment_version=a.contact_version
      AND f.target_type=CASE WHEN a.target_type='custom_order' THEN 'payment_card' ELSE a.target_type END
    LEFT JOIN d4u_custom_payment_card card ON card.id=a.target_id AND card.deleted_at IS NULL AND a.target_type='payment_card'
    LEFT JOIN d4u_content_record inv ON inv.key='invoice:'||a.order_no AND inv.deleted_at IS NULL AND a.target_type='invoice'
    ${d4uInvoiceJoin}
    WHERE NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=$1 AND
      (e.session_id=a.session_id OR (a.target_type<>'custom_order' AND e.target_ref=a.target_id)) AND e.allocation_status<>'resolved')
  ) SELECT * FROM facts a WHERE $4 OR NOT EXISTS (SELECT 1 FROM d4u_content_record n WHERE n.deleted_at IS NULL
    AND n.key='paid-notification:'||$1||':'||a.target_id||':'||a.channel||':'||a.session_id)
    ORDER BY created_at LIMIT 100`,[env,cutoff,session??null,delivery])
  return rows
}

export async function pendingFact(db:Connection,session:string) {
  if (session.startsWith('d4u_pi_')) return (await db.query(`SELECT 1 FROM d4u_payment_intent
    WHERE business_env=$1 AND intent_no=$2 AND status='captured_pending_fulfillment'`,
    [businessEnvironment(),session])).rows.length>0
  const {rows}=await db.query(`SELECT 1 FROM d4u_storefront_checkout_attempt a
    LEFT JOIN order_cart oc ON oc.cart_id=a.cart_id AND oc.deleted_at IS NULL
    WHERE a.payment_session_id=$1 AND a.deleted_at IS NULL AND a.order_id IS NULL
      AND a.state<>'completed' AND a.recovery_status='pending' AND oc.order_id IS NULL LIMIT 1`,[session])
  return rows.length>0
}
