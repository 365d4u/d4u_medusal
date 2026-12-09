import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { Pool } from "pg"

export const DEFAULT_RAW_POOL_MAX = 15
export const MAX_RAW_POOL_MAX = 50
export function rawPoolMax(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PG_RAW_POOL_MAX?.trim()
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_RAW_POOL_MAX
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed)) {
    console.warn(`PG_RAW_POOL_MAX exceeds the safe integer range; using ${DEFAULT_RAW_POOL_MAX}`)
    return DEFAULT_RAW_POOL_MAX
  }
  if (parsed <= 0) return DEFAULT_RAW_POOL_MAX
  if (parsed > MAX_RAW_POOL_MAX) {
    console.warn(`PG_RAW_POOL_MAX exceeds ${MAX_RAW_POOL_MAX}; limiting raw PostgreSQL pool size`)
    return MAX_RAW_POOL_MAX
  }
  return parsed
}

const pools = new Map<string, Pool>()
export function database(url: string): Pool {
  if (!pools.has(url)) pools.set(url, new Pool({ connectionString: url, max: rawPoolMax() }))
  return pools.get(url)!
}
export function decimal(value: unknown): string {
  const raw = String(value)
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) throw new Error("Invalid payment amount")
  const [whole, fraction = ""] = raw.split(".")
  return `${BigInt(whole)}.${fraction.padEnd(2, "0")}`
}
export function equal(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
}
export const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex")
// New sessions accept only paths relative to the configured storefront origin.
export function sameOriginReturnPath(value: unknown, fallback = '/payment/return/') {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^\/(?!\/)/.test(value) || /[\\\s\x00-\x1f\x7f]/.test(value) ||
      /%(?:2f|5c|0a|0d)/i.test(value) || new URL(value, 'https://store.invalid').origin !== 'https://store.invalid')
    throw new Error('Invalid storefront return path')
  return value
}
export function paymentReturnUrl(base:string,path:unknown,fallback:string){
  const allowed=typeof path==='string'&&(/^\/payit\/\d+\/mo_[a-z0-9]{7}(\?payment_return=1)?$/.test(path)||/^\/checkout\/order-pay\/\d+\/\?pay_for_order=true&key=[a-f0-9]{64}(&payment_return=1)?$/.test(path))
  return base+(allowed?path:fallback)
}
export function seal(data: Record<string, unknown>, secret: string): string {
  const canonical=(value:any):any=>Array.isArray(value)?value.map(canonical):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value
  return createHmac("sha256", secret).update(JSON.stringify(canonical(data))).digest("hex")
}
export async function verifySession(url: string, id: string, providerPrefix: string, amount: unknown, currency: string) {
  const { rows } = await database(url).query("SELECT id, amount, currency_code, provider_id, data FROM payment_session WHERE id=$1 AND deleted_at IS NULL", [id])
  const session = rows[0]
  if (!session || !session.provider_id.startsWith(providerPrefix) || decimal(session.amount) !== decimal(amount) || session.currency_code.toUpperCase() !== currency.toUpperCase()) throw new Error("Payment does not match the saved session")
  return session
}
