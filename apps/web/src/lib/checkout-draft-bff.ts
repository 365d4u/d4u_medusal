import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { isUnifiedInvoiceToken } from '../../../../packages/contracts/src/invoice-token.ts'
import {
  MAX_UPSTREAM_PROXY_RESPONSE_BYTES, parseCookieHeader, readBoundedJson, readJsonObjectBody,
  resolveBffUpstreamConfig, validateMutationRequest, type BffRuntimeOptions,
} from './bff-auth.ts'
import { resolveCookieSigningSecret } from './cart-checkout-bff.ts'
import { DRAFT_COOKIE, DRAFT_TTL_SECONDS, draftCookie } from './checkout-draft-cookie.ts'
import {
  ADDRESS_FIELD_ORDER, validateCheckoutAddress, validateCheckoutEmail, type CheckoutAddressShape,
} from './checkout-validation.ts'
import type { CheckoutDraft } from './checkout-draft.ts'

const TTL = DRAFT_TTL_SECONDS * 1000
const MAX_COOKIE_BYTES = 3800
const digest = (value: string) => createHash('sha256').update(value).digest()
const equal = (a: unknown, b: unknown) =>
  timingSafeEqual(digest(JSON.stringify(a)), digest(JSON.stringify(b)))

// Cookie deletion alone cannot serialize two concurrent restores. Keep only
// ciphertext digests and deadlines on the issuing worker. No shared database:
// process restarts, worker changes and capacity eviction fail closed.
const grants = new Map<string, number>()
const grantId = (value: string) => digest(value).toString('hex')
function issue(value: string, exp: number) {
  for (const [id, deadline] of grants) {
    if (deadline > Date.now() && grants.size < 8192) break
    grants.delete(id)
  }
  grants.set(grantId(value), exp)
}

function reply(body: unknown = null, cookie?: string, status = 200) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  if (cookie !== undefined) headers.set('Set-Cookie', draftCookie(cookie))
  return body === null && status === 200
    ? new Response(null, { status: 204, headers })
    : Response.json(body, { status, headers })
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function address(value: unknown): value is CheckoutAddressShape {
  return record(value) && Object.keys(value).length === ADDRESS_FIELD_ORDER.length &&
    ADDRESS_FIELD_ORDER.every(key => typeof value[key] === 'string' && value[key].length <= 200) &&
    !Object.keys(validateCheckoutAddress(value)).length
}

function validContact(value: unknown): value is CheckoutDraft {
  return record(value) && typeof value.email === 'string' && !validateCheckoutEmail(value.email) &&
    address(value.shipping) && typeof value.sameAddress === 'boolean' &&
    (value.sameAddress ? !('billing' in value) : address(value.billing)) &&
    Object.keys(value).length === (value.sameAddress ? 3 : 4)
}

function validTarget(kind: unknown, target: unknown): target is string {
  return typeof target === 'string' && (kind === 'invoice'
    ? isUnifiedInvoiceToken(target)
    : kind === 'card' && /^[A-Za-z0-9_-]{12,128}$/.test(target))
}

// An anonymous status read only. Do not forward browser credentials, call
// payment/complete, or allow a client-supplied status to unlock a draft.
async function payable(kind: unknown, target: string, options: BffRuntimeOptions) {
  const upstream = resolveBffUpstreamConfig(options.env)
  if (!upstream.ok) return false
  const { backendUrl, publishableKey } = upstream.config
  const path = kind === 'invoice' ? '/store/invoices/by-token/' : '/store/payment-cards/'
  const signal = AbortSignal.timeout(2500)
  const response = await (options.fetchImpl ?? fetch)(backendUrl + path + encodeURIComponent(target), {
    method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
    headers: { 'x-publishable-api-key': publishableKey, Accept: 'application/json' },
  })
  if (!response.ok) return false
  const data = await readBoundedJson(response, MAX_UPSTREAM_PROXY_RESPONSE_BYTES, { signal })
  if (!record(data)) return false
  if (kind === 'invoice') return record(data.invoice) &&
    (data.invoice.status === 'unpaid' || data.invoice.status === 'failed') && !data.invoice.receipt_payment
  return data.effective_status === 'open' && data.status === 'open' && !data.receipt &&
    (data.expires_at === null || (typeof data.expires_at === 'string' && Date.parse(data.expires_at) > Date.now()))
}

export async function handleCheckoutDraft(request: Request, options: BffRuntimeOptions = {}) {
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if (request.method !== 'POST' || !origin || (site && site !== 'same-origin') ||
      validateMutationRequest(request, { env: options.env })) return reply(null, undefined, 403)
  const originUrl = new URL(origin)
  const host = request.headers.get('host') || new URL(request.url).host
  if (originUrl.origin !== origin || originUrl.host !== host.toLowerCase()) return reply(null, undefined, 403)
  const now = options.nowMs ?? Date.now
  const parsed = await readJsonObjectBody(request)
  if (!parsed.ok) return reply(null, undefined, 400)
  const { action, kind, target, nonce, contact } = parsed.body
  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return reply()
  const key = createHmac('sha256', secret).update('d4u.checkout-draft.aes-256-gcm.v1').digest()
  const aad = Buffer.from(DRAFT_COOKIE + '|' + origin)
  const previous = parseCookieHeader(request.headers.get('cookie'))[DRAFT_COOKIE]
  if (action === 'save') {
    if (!validTarget(kind, target) || !validContact(contact) || Object.keys(parsed.body).length !== 4)
      return reply(null, undefined, 400)
    const index = { nonce: randomBytes(32).toString('base64url'), exp: now() + TTL }
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(aad)
    const plaintext = JSON.stringify({ kind, target, ...index, contact })
    const value = Buffer.concat([iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]).toString('base64url')
    if (previous) grants.delete(grantId(previous))
    if (value.length > MAX_COOKIE_BYTES) return reply(null, '')
    issue(value, index.exp)
    return reply(index, value)
  }

  if (!previous || (action !== 'restore' && action !== 'discard') ||
      typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) return reply()
  const id = grantId(previous)
  const deadline = grants.get(id)
  if (!deadline || deadline <= now()) {
    grants.delete(id)
    return reply(null, '')
  }
  try {
    const raw = Buffer.from(previous, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
    decipher.setAAD(aad)
    decipher.setAuthTag(raw.subarray(-16))
    const saved = JSON.parse(Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]).toString())
    // A different tab must not be able to consume the latest tab's cookie.
    if (!equal(saved.nonce, nonce)) return reply()
    if (!grants.delete(id) || action !== 'restore' || !validTarget(kind, target) ||
        !equal([kind, target, nonce, deadline], [saved.kind, saved.target, saved.nonce, saved.exp]) ||
        !validContact(saved.contact) || !await payable(kind, target, options) || deadline <= now())
      return reply(null, '')
    return reply(saved.contact, '')
  } catch {
    grants.delete(id)
    return reply(null, '')
  }
}
