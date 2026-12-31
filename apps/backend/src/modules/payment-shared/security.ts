import { decimal } from './money-amount'
import { seal as encrypt } from '../customer-account/cipher'
import { isUnifiedInvoiceToken, type CheckoutAction } from '../../shared/contracts'
import { registerShutdownHook } from '../../lib/graceful-shutdown'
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
export async function closePaymentPools(): Promise<void> {
  const entries = [...pools.values()]
  pools.clear()
  await Promise.allSettled(entries.map(pool => pool.end().catch(() => {})))
}
export function database(url: string): Pool {
  if (!pools.has(url)) {
    pools.set(url, new Pool({ connectionString: url, max: rawPoolMax() }))
    registerShutdownHook('payment-shared-pg-pools', () => closePaymentPools(), { phase: 'resources' })
  }
  return pools.get(url)!
}
export { decimal }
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
  if (typeof path === 'string' && path.startsWith('/pay/') &&
      isUnifiedInvoiceToken(path.slice('/pay/'.length).replace(/\?payment_return=1$/, '')))
    return base.replace(/\/+$/, '') + path
  const allowed=typeof path==='string'&&(/^\/payit\/\d+\/mo_[a-z0-9]{7}(\?payment_return=1)?$/.test(path)||/^\/checkout\/order-pay\/\d+\/\?pay_for_order=true&key=[a-f0-9]{64}(&payment_return=1)?$/.test(path))
  return base+(allowed?path:fallback)
}
// Derive an independent 256-bit bearer from the random 32-byte attempt ref.
// This keeps raw return credentials out of Medusa workflow inputs and session data.
export function storefrontReturnToken(ref: string, secret: string) {
  return 'rt_' + createHmac('sha256',secret).update('storefront-return:v1:'+ref).digest('base64url')
}
export const storefrontTokenPattern = /^rt_[A-Za-z0-9_-]{43}$/
export function storefrontReturnUrls(ref: string, configured = process.env.CUSTOM_STOREFRONT_URL, rt?: string) {
  if (rt !== undefined && !storefrontTokenPattern.test(rt)) throw new Error('Invalid checkout return')
  if (!/^chk_[A-Za-z0-9_-]{24,80}$/.test(ref) || !configured) throw new Error('Invalid storefront checkout configuration')
  const origin = new URL(configured)
  const loopback = process.env.NODE_ENV !== 'production' && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname)
  if ((origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback)) ||
      origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
    throw new Error('Invalid storefront checkout origin')
  return {success:origin.origin+'/checkout/callback?target=storefront&ref='+ref+(rt ? '&rt='+rt : ''),cancel:origin.origin+'/checkout?cancelled=1'}
}

// Native Store payment-session creation also accepts data. Bind a new-site
// profile to the saved collection and the one Medusa-generated session.
export async function bindStorefrontProfile(url: string, secret: string, sessionId: string, data?: Record<string,unknown>) {
  if (data?.return_profile !== 'next_storefront') return null
  const ref = String(data.attempt_ref)
  const token = storefrontReturnToken(ref,secret)
  const binding = {attempt_ref:ref,payment_collection_id:data.payment_collection_id,provider_id:data.provider_id}
  if (!equal(sha256(String(data.profile_proof ?? '')),sha256(seal(binding,secret)))) throw new Error('Invalid storefront profile')
  const saved = await database(url).query(`UPDATE d4u_storefront_checkout_attempt a SET payment_session_id=s.id,updated_at=now()
    FROM payment_session s, cart_payment_collection c WHERE a.attempt_ref=$1 AND a.state='initiating'
      AND a.return_profile='next_storefront' AND a.deleted_at IS NULL AND a.expires_at>now()
      AND (a.payment_session_id IS NULL OR a.payment_session_id=s.id) AND a.payment_collection_id=$3 AND a.provider_id=$4
      AND s.id=$2 AND s.deleted_at IS NULL AND s.provider_id=a.provider_id AND s.payment_collection_id=a.payment_collection_id
      AND c.cart_id=a.cart_id AND c.payment_collection_id=a.payment_collection_id AND c.deleted_at IS NULL
    RETURNING a.id,a.return_token_hash`,[ref,sessionId,binding.payment_collection_id,binding.provider_id])
  if (!saved.rows.length) throw new Error('Invalid storefront session')
  const hash = saved.rows[0].return_token_hash
  if (hash && !equal(sha256(token),hash)) throw new Error('Invalid checkout return')
  return {ref,...storefrontReturnUrls(ref,undefined,hash ? token : undefined)}
}

export async function saveStorefrontAction(url: string, secret: string, ref: string, sessionId: string, action: CheckoutAction, binding?: Record<string,unknown>) {
  const result = await database(url).query(`UPDATE d4u_storefront_checkout_attempt SET action_ciphertext=$3,
    gateway_binding=$4,updated_at=now()
    WHERE attempt_ref=$1 AND payment_session_id=$2 AND state='initiating' AND deleted_at IS NULL RETURNING id`,
    [ref,sessionId,encrypt(secret,'storefront-action:'+ref,action),binding ? {binding,seal:seal(binding,secret)} : null])
  if (!result.rows.length) throw new Error('Storefront session no longer active')
}

export function seal(data: Record<string, unknown>, secret: string): string {
  const canonical=(value:any):any=>Array.isArray(value)?value.map(canonical):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value
  return createHmac("sha256", secret).update(JSON.stringify(canonical(data))).digest("hex")
}
export async function verifySession(url: string, id: string, providerPrefix: string, amount: unknown, currency: string) {
  const { rows } = await database(url).query("SELECT id, amount, currency_code, provider_id, data FROM payment_session WHERE id=$1", [id])
  // Medusa can delete a previous session while switching payment methods.
  // Keep only the signed binding, never a checkout action, for late notices.
  const session = rows[0] ?? (await database(url).query(`SELECT payment_session_id AS id,amount_major AS amount,
    currency_code,provider_id,gateway_binding AS data FROM d4u_storefront_checkout_attempt
    WHERE payment_session_id=$1 AND gateway_binding IS NOT NULL`,[id])).rows[0]
  if (!session || !session.provider_id.startsWith(providerPrefix) || decimal(session.amount) !== decimal(amount) || session.currency_code.toUpperCase() !== currency.toUpperCase()) throw new Error("Payment does not match the saved session")
  return session
}
