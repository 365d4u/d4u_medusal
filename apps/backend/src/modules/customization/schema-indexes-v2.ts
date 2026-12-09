import { allPaymentRows, cardCaptureRows, singleCaptureRows } from './index-scopes'

// Each entry includes the original predicate so a rollback restores the deployed v1 schema.
const changes = [
  ['IDX_d4u_custom_order_order_no_unique', 'd4u_custom_order (order_no)', '', 'deleted_at IS NULL'],
  ['IDX_d4u_custom_order_medusa_order_id_unique', 'd4u_custom_order (medusa_order_id)', '', 'deleted_at IS NULL'],
  ['IDX_d4u_custom_payment_card_card_no_unique', 'd4u_custom_payment_card (card_no)', '', 'deleted_at IS NULL'],
  ['IDX_d4u_custom_payment_card_access_token_unique', 'd4u_custom_payment_card (access_token)', '', 'deleted_at IS NULL'],
  ['idx_custom_quote_revision_custom_order_id_revision_no', 'd4u_custom_quote_revision (custom_order_id, revision_no)', '', 'deleted_at IS NULL'],
  ['IDX_d4u_custom_threshold_policy_code_unique', 'd4u_custom_threshold_policy (code)', '', 'deleted_at IS NULL'],
  ['idx_custom_payment_tranche_custom_order_id_idempotency_key', 'd4u_custom_payment_tranche (custom_order_id, idempotency_key)', '', allPaymentRows],
  ['idx_custom_payment_card_provider_provider_payment_id', 'd4u_custom_payment_card (provider, provider_payment_id)', cardCaptureRows, cardCaptureRows + ' AND ' + allPaymentRows],
  ['idx_custom_payment_tranche_provider_provider_payment_id', 'd4u_custom_payment_tranche (provider, provider_payment_id)', singleCaptureRows, singleCaptureRows + ' AND ' + allPaymentRows],
]

export function migrateUniqueIndexes(direction: 'up' | 'down') {
  return changes.flatMap(([name, target, original, current]) => {
    const where = direction === 'up' ? current : original
    return ['DROP INDEX "' + name + '"', 'CREATE UNIQUE INDEX "' + name + '" ON ' + target + (where ? ' WHERE ' + where : '')]
  })
}
