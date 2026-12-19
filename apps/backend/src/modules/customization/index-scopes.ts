// Medusa DML adds a live-row predicate unless the scope explicitly includes deleted_at.
// Captures and idempotency keys remain reserved for both live and soft-deleted rows.
export const allPaymentRows = '(deleted_at IS NULL OR deleted_at IS NOT NULL)'
export const cardCaptureRows = 'provider_payment_id IS NOT NULL'
export const singleCaptureRows = 'payment_card_id IS NULL AND provider_payment_id IS NOT NULL'
