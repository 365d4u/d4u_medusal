// Include resolved/failed, detached and soft-deleted records: filtering to
// live conflicts would lose the very transition that clears a quarantine.
// The per-order fingerprint includes each source's revision, not just the
// maximum clock (a later, unrelated write must not mask a correction).
const inputs = [
  ['"order"', 's.id=o.id OR (c.id IS NOT NULL AND s.metadata->>\'custom_order_id\'=c.id)'],
  ['currency','s.code=lower(o.currency_code)'],
  ['order_address','s.id=o.shipping_address_id'],
  ['order_summary','s.order_id=o.id'],
  ['order_change','s.order_id=o.id'],
  ['order_credit_line','s.order_id=o.id'],
  ['order_transaction','s.order_id=o.id'],
  ['order_item','s.order_id=o.id'],
  ['order_line_item','s.id IN (SELECT item_id FROM items)'],
  ['reservation_item','s.line_item_id IN (SELECT item_id FROM items)'],
  ['inventory_level',`(s.inventory_item_id,s.location_id) IN (SELECT inventory_item_id,location_id
    FROM reservation_item WHERE line_item_id IN (SELECT item_id FROM items))`],
  ['product_variant_inventory_item','s.variant_id IN (SELECT variant_id FROM order_line_item WHERE id IN (SELECT item_id FROM items))'],
  ['order_fulfillment','s.order_id=o.id'],
  ['fulfillment','s.id IN (SELECT fulfillment_id FROM order_fulfillment WHERE order_id=o.id)'],
  ['order_payment_collection','s.order_id=o.id OR s.payment_collection_id IN (SELECT id FROM collections)'],
  ['payment_collection','s.id IN (SELECT id FROM collections)'],
  ['payment','s.payment_collection_id IN (SELECT id FROM collections)'],
  ['payment_session','s.payment_collection_id IN (SELECT id FROM collections)'],
  ['capture','s.payment_id IN (SELECT id FROM payments)'],
  ['refund','s.payment_id IN (SELECT id FROM payments)'],
  ['refund_reason','s.id IN (SELECT refund_reason_id FROM refund WHERE payment_id IN (SELECT id FROM payments))'],
  ['order_cart','s.order_id=o.id'],
  ['cart_payment_collection','s.payment_collection_id IN (SELECT id FROM collections)'],
  ['d4u_storefront_checkout_attempt','s.order_id=o.id OR s.payment_collection_id IN (SELECT id FROM collections)'],
  ['d4u_content_record',`s.key='invoice:'||o.display_id OR s.key IN (SELECT 'ocean-receipt:'||session FROM payments)`],
  ['d4u_order_action','s.business_env=$1 AND s.order_id=o.id'],
  ['d4u_payment_refund_guard',`s.business_env=$1 AND (s.session_id IN (SELECT session FROM payments)
    OR s.capture_id IN (SELECT capture FROM payments))`],
  ['d4u_payment_gateway_evidence',`s.business_env=$1 AND (s.target_ref=o.id OR s.target_ref IN (SELECT id FROM collections)
    OR s.target_ref IN (SELECT cart_id FROM carts) OR s.session_id IN (SELECT session FROM payments)
    OR s.session_id IN (SELECT id FROM payment_session WHERE payment_collection_id IN (SELECT id FROM collections))
    OR s.target_ref=c.id OR s.target_ref IN (SELECT id FROM cards) OR s.session_id IN (SELECT intent_no FROM intents))`],
  ['d4u_custom_order','s.medusa_order_id=o.id OR s.id IN (SELECT custom_order_id FROM tranches)'],
  ['d4u_custom_quote_revision','s.custom_order_id=c.id'],
  ['d4u_custom_artifact','s.custom_order_id=c.id'],
  ['d4u_custom_payment_tranche','s.custom_order_id=c.id OR s.payment_card_id IN (SELECT id FROM cards)'],
  ['d4u_custom_payment_card','s.id IN (SELECT id FROM cards)'],
  ['d4u_custom_payment_intent','s.id IN (SELECT id FROM intents)'],
  ['d4u_custom_refund',`s.custom_order_id=c.id OR s.tranche_id IN (SELECT id FROM tranches)
    OR s.payment_intent_id IN (SELECT id FROM intents)`],
]

const unboundInputs = [
  ['"order"', "s.metadata->>'custom_order_id'=c.id"],
  ['currency', 's.code=lower(c.currency_code)'],
  ['d4u_order_action', 's.business_env=$1 AND s.order_id=c.id'],
  ['d4u_payment_gateway_evidence', `s.business_env=$1 AND (s.target_ref=c.id
    OR s.target_ref IN (SELECT id FROM cards) OR s.session_id IN (SELECT intent_no FROM intents))`],
  ['d4u_custom_order', 's.id=c.id OR s.id IN (SELECT custom_order_id FROM tranches)'],
  ['d4u_custom_quote_revision', 's.custom_order_id=c.id'],
  ['d4u_custom_artifact', 's.custom_order_id=c.id'],
  ['d4u_custom_payment_tranche', 's.custom_order_id=c.id OR s.payment_card_id IN (SELECT id FROM cards)'],
  ['d4u_custom_payment_card', 's.id IN (SELECT id FROM cards)'],
  ['d4u_custom_payment_intent', 's.id IN (SELECT id FROM intents)'],
  ['d4u_custom_refund', `s.custom_order_id=c.id OR s.tranche_id IN (SELECT id FROM tranches)
    OR s.payment_intent_id IN (SELECT id FROM intents)`],
]

export const orderEventSources=`SELECT o.id,o.created_at,history.revision
  FROM "order" o LEFT JOIN d4u_custom_order c ON c.medusa_order_id=o.id AND c.deleted_at IS NULL
  CROSS JOIN LATERAL (
    WITH items AS (SELECT item_id FROM order_item WHERE order_id=o.id AND version=o.version),
    collections AS (SELECT payment_collection_id AS id FROM order_payment_collection WHERE order_id=o.id),
    payments AS (SELECT id,payment_session_id AS session,data->>'capture_id' AS capture FROM payment
      WHERE payment_collection_id IN (SELECT id FROM collections)),
    carts AS (
      SELECT cart_id FROM order_cart WHERE order_id=o.id
      UNION ALL SELECT cart_id FROM cart_payment_collection WHERE payment_collection_id IN (SELECT id FROM collections)
      UNION ALL SELECT cart_id FROM d4u_storefront_checkout_attempt
        WHERE order_id=o.id OR payment_collection_id IN (SELECT id FROM collections)
    ), cards AS (SELECT id FROM d4u_custom_payment_card WHERE customer_id=c.customer_id
      UNION ALL SELECT payment_card_id FROM d4u_custom_payment_tranche WHERE custom_order_id=c.id),
    tranches AS (SELECT id,custom_order_id FROM d4u_custom_payment_tranche
      WHERE custom_order_id=c.id OR payment_card_id IN (SELECT id FROM cards)),
    intents AS (SELECT id,intent_no FROM d4u_custom_payment_intent
      WHERE custom_order_id=c.id OR customer_id=c.customer_id OR payment_card_id IN (SELECT id FROM cards)),
    changes AS (
      ${inputs.map(([table,predicate],i)=>`SELECT ${i} AS source,s.updated_at,s.xmin::text AS revision
        FROM ${table} s WHERE ${predicate}`).join('\n      UNION ALL ')}
    )
    SELECT max(updated_at) AS changed,md5(string_agg(source||':'||updated_at||':'||revision,','
      ORDER BY source,updated_at,revision)) AS revision FROM changes
  ) history
  WHERE o.deleted_at IS NULL AND NOT o.is_draft_order AND o.status<>'draft'
    AND (history.changed>=$5::timestamptz OR EXISTS (
      SELECT 1 FROM d4u_notification_review r WHERE r.business_env=$1 AND r.job=$2 AND r.source_id=o.id
        AND r.state IN ('quarantined','retry') AND r.revision<>history.revision))
  UNION ALL
  SELECT c.id,c.created_at,history.revision
  FROM d4u_custom_order c
  CROSS JOIN LATERAL (
    WITH cards AS (SELECT id FROM d4u_custom_payment_card WHERE customer_id=c.customer_id
      UNION ALL SELECT payment_card_id FROM d4u_custom_payment_tranche WHERE custom_order_id=c.id),
    tranches AS (SELECT id,custom_order_id FROM d4u_custom_payment_tranche
      WHERE custom_order_id=c.id OR payment_card_id IN (SELECT id FROM cards)),
    intents AS (SELECT id,intent_no FROM d4u_custom_payment_intent
      WHERE custom_order_id=c.id OR customer_id=c.customer_id OR payment_card_id IN (SELECT id FROM cards)),
    changes AS (
      ${unboundInputs.map(([table,predicate],i)=>`SELECT ${i} AS source,s.updated_at,s.xmin::text AS revision
        FROM ${table} s WHERE ${predicate}`).join('\n      UNION ALL ')}
    )
    SELECT max(updated_at) AS changed,md5(string_agg(source||':'||updated_at||':'||revision,','
      ORDER BY source,updated_at,revision)) AS revision FROM changes
  ) history
  WHERE c.deleted_at IS NULL AND c.medusa_order_id IS NULL AND c.promoted_at IS NOT NULL AND c.status<>'draft'
    AND (history.changed>=$5::timestamptz OR EXISTS (
      SELECT 1 FROM d4u_notification_review r WHERE r.business_env=$1 AND r.job=$2 AND r.source_id=c.id
        AND r.state IN ('quarantined','retry') AND r.revision<>history.revision))`
