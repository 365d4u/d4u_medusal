import { googleName } from '../modules/customer-account/customer-name'
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto'
import { accountEmail } from '../shared/contracts'
import { AccountError } from '../modules/customer-account/errors'

const invalid = () => new AccountError(401,'INVALID_GOOGLE_TOKEN')
const unavailable = () => new AccountError(503,'GOOGLE_AUTH_UNAVAILABLE')
const certsUrl = 'https://www.googleapis.com/oauth2/v3/certs'
type GoogleKey = JsonWebKey & { kid?: string; alg?: string; use?: string }

async function readKeys(response: Response) {
  const limit = 64 * 1024
  const reader = response.body?.getReader()
  if (!reader) throw unavailable()
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw unavailable()
      chunks.push(Buffer.from(value))
    }
  } finally { await reader.cancel(); reader.releaseLock() }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!Array.isArray(data?.keys) || data.keys.length > 24) throw unavailable()
  return data.keys as GoogleKey[]
}

export function googleVerifier(fetchKeys: typeof fetch = fetch, clock = Date.now) {
  let keys = new Map<string,KeyObject>()
  let expires = 0
  let lastFetch = -Infinity
  let retryAfter = 0
  let pending: Promise<void> | undefined
  async function load() {
    lastFetch = clock()
    try {
      const res = await fetchKeys(certsUrl, { signal: AbortSignal.timeout(5000), redirect: 'error' })
      if (!res.ok) throw unavailable()
      const data = await readKeys(res)
      const next = new Map<string,KeyObject>()
      for (const key of data) {
        if (key?.kty === 'RSA' && typeof key.kid === 'string' && key.kid.length <= 256 && key.kid &&
            typeof key.n === 'string' && /^[\w-]{342,1366}$/.test(key.n) && typeof key.e === 'string' && /^[\w-]{1,11}$/.test(key.e) && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig'))
          next.set(key.kid,createPublicKey({ key, format: 'jwk' }))
      }
      if (!next.size) throw unavailable()
      const policy = res.headers.get('Cache-Control') ?? ''
      const age = Number(res.headers.get('Age') ?? 0)
      const maxAge = Number(/(?:^|[,\s])max-age=(\d+)/i.exec(policy)?.[1] ?? 300)
      const ttl = /(?:^|[,\s])(?:no-store|no-cache)\b/i.test(policy) || !Number.isFinite(age)
        ? 0 : Math.max(0, Math.min(86400, maxAge - Math.max(0,age)))
      keys = next
      expires = clock() + ttl * 1000
    } catch { retryAfter = clock() + 15_000; throw unavailable() }
  }
  return async (token: string, ids = process.env.GOOGLE_OAUTH_CLIENT_IDS) => {
    const allowed = ids?.split(',').map(v => v.trim()).filter(Boolean) ?? []
    if (!allowed.length) throw unavailable()
    if (token.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw invalid()
    const [header,payload,signature] = token.split('.')
    function parse(part: string) {
      try { return JSON.parse(Buffer.from(part,'base64url').toString('utf8')) } catch { throw invalid() }
    }
    const h = parse(header)
    if (h?.alg !== 'RS256' || typeof h.kid !== 'string' || !h.kid.length || h.kid.length > 256) throw invalid()
    if (clock() >= expires || (!keys.has(h.kid) && clock() - lastFetch >= 60_000)) {
      if (clock() < retryAfter) throw unavailable()
      pending ??= load().finally(() => { pending = undefined })
      await pending
    }
    const key = keys.get(h.kid)
    if (!key || !verify('RSA-SHA256',Buffer.from(header + '.' + payload),key,Buffer.from(signature,'base64url'))) throw invalid()
    const p = parse(payload)
    if (!p || !['https://accounts.google.com','accounts.google.com'].includes(p.iss) ||
        !Number.isSafeInteger(p.exp) || p.exp <= Math.floor(clock()/1000) || p.email_verified !== true ||
        typeof p.sub !== 'string' || !p.sub.trim() || p.sub.length > 255) throw invalid()
    const audience = Array.isArray(p.aud) ? p.aud : [p.aud]
    if (!audience.some(a => allowed.includes(a)) || (audience.length > 1 && !p.azp) ||
        (p.azp !== undefined && !allowed.includes(p.azp))) throw invalid()
    if (p.nonce !== undefined && (typeof p.nonce !== 'string' || !p.nonce || p.nonce.length > 256)) throw invalid()
    // The native exception is opt-in, using only signed, single-client claims.
    // Never trust a client-provided platform field, Origin or user agent.
    const nativeClients = process.env.GOOGLE_NATIVE_NONCELESS_CLIENT_IDS?.split(',').map(id => id.trim()) ?? []
    const native = process.env.GOOGLE_REQUIRE_CHALLENGE !== 'true' && !p.nonce &&
      typeof p.aud === 'string' && nativeClients.includes(p.aud) && (!p.azp || p.azp === p.aud)
    try {
      const email = accountEmail(p.email)
      const domain = email.split('@')[1]
      const hosted_domain = typeof p.hd === 'string' && p.hd.length ? p.hd.toLowerCase() : null
      const name = googleName(p)
      return { ...(name && {name}), subject: p.sub as string, email, hosted_domain,
        ...(typeof p.nonce === 'string' && { nonce: p.nonce }),
        ...(native && { allow_nonce_less_native:true }),
        email_authoritative: domain === 'gmail.com' || domain === 'googlemail.com' || domain === hosted_domain }
    } catch { throw invalid() }
  }
}
export const verifyGoogleToken = googleVerifier()
