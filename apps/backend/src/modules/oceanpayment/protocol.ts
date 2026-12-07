import { equal, sha256 } from "../payment-shared/security"

export const REQUEST_FIELDS = ["account", "terminal", "order_number", "order_currency", "order_amount", "billing_firstName", "billing_lastName", "billing_email"]
export const RESPONSE_FIELDS = ["account", "terminal", "order_number", "order_currency", "order_amount", "order_notes", "card_number", "payment_id", "payment_authType", "payment_status", "payment_details", "payment_risk"]
export const signRequest = (fields: Record<string, unknown>, secureCode: string) => sha256(REQUEST_FIELDS.map(key => String(fields[key] ?? "")).join("") + secureCode)
export function verifyNotification(fields: Record<string, unknown>, account: string, terminal: string, secureCode: string) {
  if (String(fields.account) !== account || String(fields.terminal) !== terminal || !fields.order_number || !fields.payment_id) throw new Error("Unknown Oceanpayment account, terminal or transaction")
  const actual = String(fields.signValue || "").toLowerCase()
  const expected = sha256(RESPONSE_FIELDS.map(key => String(fields[key] ?? "")).join("") + secureCode)
  if (!/^[a-f0-9]{64}$/.test(actual) || !equal(expected, actual)) throw new Error("Invalid Oceanpayment signature")
  if (!["-1", "0", "1"].includes(String(fields.payment_status))) throw new Error("Unsupported Oceanpayment status")
}
