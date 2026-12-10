import { allPaymentRows } from './index-scopes'

const shippingColumns = {
  shipping_carrier: 'text', tracking_number: 'text', tracking_url: 'text', shipping_note: 'text',
  shipped_at: 'timestamptz', shipped_by: 'text', completed_at: 'timestamptz', completed_by: 'text', completion_note: 'text',
}
const shipping = Object.entries(shippingColumns)
const previousStatuses = "status IN ('draft','active','completed','cancelled')"
export const fulfillmentStatuses = "status IN ('draft','active','shipped','completed','cancelled')"
export const reviewStatuses = "review_status IN ('pending_review','approved','revision_requested')"
export const reviewChannels = "review_channel IN ('customer_self','staff_proxy')"
export const deliveryChannels = "delivery_channel IN ('webhook','amqp','customer_email')"
function outboxIndexes(upgrade: boolean) {
  const prefix = upgrade ? 'delivery_channel, ' : ''
  return [
    'DROP INDEX idx_custom_outbox_event_key',
    'CREATE UNIQUE INDEX idx_custom_outbox_event_key ON d4u_custom_outbox_event (' + prefix + 'event_key) WHERE ' + allPaymentRows,
    'DROP INDEX idx_custom_outbox_dispatch',
    'CREATE INDEX idx_custom_outbox_dispatch ON d4u_custom_outbox_event (' + prefix + 'status, next_retry_at) WHERE deleted_at IS NULL',
  ]
}

export const fulfillmentSchemaV5 = [
  `ALTER TABLE d4u_custom_order DROP CONSTRAINT chk_custom_order_status,
    ADD CONSTRAINT chk_custom_order_status CHECK (${fulfillmentStatuses}),
    ${shipping.map(([name, type]) => 'ADD COLUMN ' + name + ' ' + type).join(', ')}`,
  // Restore a fulfillment snapshot if this database previously rolled back to v4.
  `UPDATE d4u_custom_order SET status=spec_json->'_fulfillment_v5'->>'status',
    ${shipping.map(([name, type]) => name + "=(spec_json->'_fulfillment_v5'->>'" + name + "')::" + type).join(', ')},
    spec_json=spec_json-'_fulfillment_v5' WHERE jsonb_exists(spec_json,'_fulfillment_v5')`,
  `ALTER TABLE d4u_custom_artifact ADD COLUMN review_status text NOT NULL DEFAULT 'pending_review',
    ADD COLUMN review_channel text, ADD COLUMN reviewed_by text, ADD COLUMN reviewed_at timestamptz, ADD COLUMN review_note text,
    ADD CONSTRAINT chk_custom_artifact_review_status CHECK (${reviewStatuses}),
    ADD CONSTRAINT chk_custom_artifact_review_channel CHECK (${reviewChannels})`,
  `UPDATE d4u_custom_artifact SET
    review_status=coalesce(review_json->>'decision','approved'),
    review_channel=CASE WHEN review_json->>'actor_type'='customer' THEN 'customer_self' ELSE 'staff_proxy' END,
    reviewed_by=coalesce(review_json->>'acted_by_staff_id',review_json->>'customer_id',uploaded_by_staff_id),
    reviewed_at=coalesce((review_json->>'reviewed_at')::timestamptz,customer_confirmed_at,updated_at),
    review_note=coalesce(review_json->>'evidence_note',review_json->>'comment',review_json->>'crm_message_ref')
    WHERE review_json->>'decision' IN ('approved','revision_requested') OR customer_confirmed_at IS NOT NULL`,
  `ALTER TABLE d4u_custom_outbox_event ADD COLUMN delivery_channel text NOT NULL DEFAULT 'webhook',
    ADD CONSTRAINT chk_custom_outbox_delivery_channel CHECK (${deliveryChannels})`,
  ...outboxIndexes(true),
  `WITH archived AS (
    SELECT id, substring(event_key FROM length('v5-delivery:')+1)::jsonb AS previous
    FROM d4u_custom_outbox_event WHERE starts_with(event_key,'v5-delivery:') AND deleted_at IS NOT NULL
  ) UPDATE d4u_custom_outbox_event e SET delivery_channel=a.previous->>0, event_key=a.previous->>1,
    deleted_at=(a.previous->>2)::timestamptz FROM archived a WHERE e.id=a.id`,
]

export const revertFulfillmentSchemaV5 = [
  // Hide new deliveries from v4's HTTPS dispatcher while retaining their identities, leases and receipts for re-upgrade.
  `UPDATE d4u_custom_outbox_event SET event_key='v5-delivery:' || jsonb_build_array(delivery_channel,event_key,deleted_at)::text,
    deleted_at=coalesce(deleted_at,now()) WHERE delivery_channel <> 'webhook'`,
  ...outboxIndexes(false),
  'ALTER TABLE d4u_custom_outbox_event DROP COLUMN delivery_channel',
  'ALTER TABLE d4u_custom_artifact DROP COLUMN review_status, DROP COLUMN review_channel, DROP COLUMN reviewed_by, DROP COLUMN reviewed_at, DROP COLUMN review_note',
  // v4 can only express a closed shipment as completed. Keep its exact state and audit for re-upgrade.
  `UPDATE d4u_custom_order SET spec_json=spec_json || jsonb_build_object('_fulfillment_v5',
    jsonb_build_object('status',status,${shipping.map(([name]) => "'" + name + "'," + name).join(',')})), status='completed'
    WHERE status='shipped' OR shipped_at IS NOT NULL OR completed_at IS NOT NULL`,
  `ALTER TABLE d4u_custom_order DROP CONSTRAINT chk_custom_order_status,
    ADD CONSTRAINT chk_custom_order_status CHECK (${previousStatuses}),
    ${shipping.map(([name]) => 'DROP COLUMN ' + name).join(', ')}`,
]
