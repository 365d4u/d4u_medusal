import {paymentSettings} from './store-management'
import { MedusaError } from "@medusajs/framework/utils"
import { database, decimal } from "../modules/payment-shared/security"
import { installmentProvider } from '../modules/oceanpayment/installments'

// The archived Woo issuer is assigned by resolveWooInvoice, never by a payer.
// A legacy installment approval does not lift the card or Apple Pay limit.
export function legacyInstallments(record: { created_by?: unknown; display_id?: unknown; currency_code?: unknown }) {
  return record.created_by === 'api:woo-bill' && /^1\d{5}$/.test(String(record.display_id))
    && String(record.currency_code).toLowerCase() === 'usd'
}

export function oceanPolicy(env: NodeJS.ProcessEnv = process.env) {
  const threshold = decimal(env.OCEAN_ORDER_LIMIT || "1000")
  if (Number(threshold) <= 0) throw new Error("Invalid Oceanpayment order limit")
  return { enabled: env.OCEAN_LIMIT_ENABLED !== "false", threshold: Number(threshold), currency: "usd" }
}
export function oceanAllowed(amount: unknown, currency: string, exempt = false, policy = oceanPolicy()) {
  return !policy.enabled || exempt || (currency.toLowerCase() === policy.currency && Number(decimal(amount)) < policy.threshold)
}
export function assertOceanAllowed(amount: unknown, currency: string, exempt = false, policy = oceanPolicy()) {
  if (!oceanAllowed(amount, currency, exempt, policy)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Credit card and Apple Pay are unavailable for this order. Please use PayPal.")
}
// A browser cannot grant an exemption via payment-session data. Resolve the order
// from the persisted session/collection link and its staff-controlled metadata.
export async function assertOceanSessionAllowed(url: string, sessionId: string, amount: unknown, currency: string) {
  const policy=(await paymentSettings(url)).ocean
  if (oceanAllowed(amount, currency, false, policy)) return
  const { rows } = await database(url).query(`SELECT o.metadata, o.display_id, s.provider_id FROM payment_session s
    JOIN order_payment_collection l ON l.payment_collection_id=s.payment_collection_id AND l.deleted_at IS NULL
    JOIN "order" o ON o.id=l.order_id AND o.deleted_at IS NULL
    WHERE s.id=$1 AND s.deleted_at IS NULL`, [sessionId])
  const exempt = rows.some(r => r.metadata?.no_ocean_limit === true || (
    installmentProvider(r.provider_id) && r.metadata?.woo_bill_number === String(r.display_id)
    && legacyInstallments({created_by:r.metadata?.invoice_created_by,display_id:r.display_id,currency_code:currency})
  ))
  assertOceanAllowed(amount, currency, exempt, policy)
}
