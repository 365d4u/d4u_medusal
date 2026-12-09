import { allPaymentRows } from './index-scopes'
import { refundFamilyExpression } from './refund-provider'

const refundIndex = 'idx_custom_refund_external_id'
const refundIndexPredicate = ' WHERE provider_refund_id IS NOT NULL AND ' + allPaymentRows

export const paymentSchemaV4 = [
  `ALTER TABLE d4u_custom_payment_intent ADD COLUMN captured_at timestamptz,
    ADD COLUMN capture_lease_until timestamptz, ADD COLUMN source_intent_no text`,
  // An old failed retry overwrote updated_at. If that moved a pending receipt past expiry,
  // recover its timestamp from the original capture instead of dating the debit to the retry.
  `UPDATE d4u_custom_payment_intent SET captured_at=coalesce(settled_at, updated_at) WHERE provider_payment_id IS NOT NULL
    AND NOT (status='captured_pending_allocation' AND failure_code IS NOT DISTINCT FROM 'ALLOCATION_RETRY' AND updated_at >= expires_at)`,
  'ALTER TABLE d4u_custom_refund ADD COLUMN provider_family text',
  'UPDATE d4u_custom_refund SET provider_family = ' + refundFamilyExpression,
  `ALTER TABLE d4u_custom_refund ALTER COLUMN provider_family SET NOT NULL,
    ADD CONSTRAINT chk_custom_refund_family CHECK (provider_family = (${refundFamilyExpression}))`,
  'DROP INDEX ' + refundIndex,
  'CREATE UNIQUE INDEX ' + refundIndex + ' ON d4u_custom_refund (provider_family, provider_refund_id)' + refundIndexPredicate,
]

export const revertPaymentSchemaV4 = [
  'DROP INDEX ' + refundIndex,
  // A rollback with cross-PSP duplicates fails atomically, preserving both financial records.
  'CREATE UNIQUE INDEX ' + refundIndex + ' ON d4u_custom_refund (provider_refund_id)' + refundIndexPredicate,
  'ALTER TABLE d4u_custom_refund DROP COLUMN provider_family',
  'ALTER TABLE d4u_custom_payment_intent DROP COLUMN captured_at, DROP COLUMN capture_lease_until, DROP COLUMN source_intent_no',
]
