import {paymentSettings} from './store-management'
import { MedusaError } from "@medusajs/framework/utils"
import { database, decimal } from "../modules/payment-shared/security"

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
  const { rows } = await database(url).query(`SELECT o.metadata FROM payment_session s
    JOIN order_payment_collection l ON l.payment_collection_id=s.payment_collection_id AND l.deleted_at IS NULL
    JOIN "order" o ON o.id=l.order_id AND o.deleted_at IS NULL
    WHERE s.id=$1 AND s.deleted_at IS NULL`, [sessionId])
  assertOceanAllowed(amount, currency, rows.some(r => r.metadata?.no_ocean_limit === true), policy)
}
