import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants as zlibConstants,
  deflateRawSync,
  inflateRawSync,
} from 'node:zlib'

// The browser sends these cookies only on dedicated draft requests, including
// calls made by a /payit page. Auth responses can expire/rotate them even from /account.
export const DRAFT_COOKIE = '__Secure-d4u_checkout_draft_v1'
export const CART_DRAFT_COOKIE = '__Secure-d4u_cart_draft_v1'
export const DRAFT_GEN_COOKIE = '__Secure-d4u_draft_gen_v1'
export const DRAFT_TTL_SECONDS = 900
export const DRAFT_GEN_TTL_SECONDS = 86400
export const DEFAULT_DRAFT_GEN = 'g0'

const GEN_ID_RE = /^[A-Za-z0-9_-]{16,43}$/
const MAC_RE = /^[A-Za-z0-9_-]{43}$/
const COMPRESSED_DEFLATE_MARKER = 0x01
const COMPRESSED_BROTLI_MARKER = 0x02
const MAX_DECOMPRESSED_BYTES = 64 * 1024

// Shares the exact same ephemeral dev secret symbol as cart-checkout-bff.ts
// without introducing a circular module import.
const EPHEMERAL_DEV_SECRET_SYMBOL = Symbol.for(
  'd4u.storefront.ephemeral.cookie.secret.v1'
)

export function resolveDraftCookieSecret(
  env: Record<string, string | undefined> = process.env
): string | null {
  const configured = env.STOREFRONT_COOKIE_SECRET?.trim()
  if (configured && configured.length >= 32) {
    return configured
  }
  if (env.NODE_ENV === 'production') {
    return null
  }
  const g = globalThis as Record<symbol, string | undefined>
  if (!g[EPHEMERAL_DEV_SECRET_SYMBOL]) {
    g[EPHEMERAL_DEV_SECRET_SYMBOL] = randomBytes(32).toString('hex')
  }
  return g[EPHEMERAL_DEV_SECRET_SYMBOL]!
}

export function draftCookie(value: string, maxAgeSeconds = DRAFT_TTL_SECONDS): string {
  const maxAge = value
    ? Math.max(1, Math.min(DRAFT_TTL_SECONDS, Math.floor(maxAgeSeconds)))
    : 0
  return (
    DRAFT_COOKIE +
    '=' +
    value +
    '; Path=/pay/api/checkout-draft; Max-Age=' +
    maxAge +
    '; HttpOnly; Secure; SameSite=Lax'
  )
}

export function cartDraftCookie(value: string, maxAgeSeconds = DRAFT_TTL_SECONDS): string {
  const maxAge = value
    ? Math.max(1, Math.min(DRAFT_TTL_SECONDS, Math.floor(maxAgeSeconds)))
    : 0
  return (
    CART_DRAFT_COOKIE +
    '=' +
    value +
    '; Path=/pay/api/checkout-draft; Max-Age=' +
    maxAge +
    '; HttpOnly; Secure; SameSite=Lax'
  )
}

export function draftCookieNameForKind(kind: string): string {
  return kind === 'cart' ? CART_DRAFT_COOKIE : DRAFT_COOKIE
}

export function draftCookieForKind(
  kind: string,
  value: string,
  maxAgeSeconds = DRAFT_TTL_SECONDS
): string {
  return kind === 'cart'
    ? cartDraftCookie(value, maxAgeSeconds)
    : draftCookie(value, maxAgeSeconds)
}

export function draftGenCookie(value: string): string {
  return (
    DRAFT_GEN_COOKIE +
    '=' +
    value +
    '; Path=/pay/api/checkout-draft; Max-Age=' +
    (value ? DRAFT_GEN_TTL_SECONDS : 0) +
    '; HttpOnly; Secure; SameSite=Lax'
  )
}

function computeDraftGenMac(genId: string, secret: string): Buffer {
  return createHmac('sha256', secret)
    .update('d4u.checkout-draft-gen.v1:' + genId)
    .digest()
}

export function createRotatedDraftGenCookie(secret: string): string {
  const genId = randomBytes(16).toString('base64url')
  const mac = computeDraftGenMac(genId, secret).toString('base64url')
  return draftGenCookie(`${genId}.${mac}`)
}

export function rotateDraftGenCookie(
  env?: Record<string, string | undefined>
): string | null {
  const secret = resolveDraftCookieSecret(env)
  if (!secret) return null
  return createRotatedDraftGenCookie(secret)
}

export function isValidDraftGenId(gen: unknown): gen is string {
  return typeof gen === 'string' && (gen === DEFAULT_DRAFT_GEN || GEN_ID_RE.test(gen))
}

export function readDraftGenCookieValue(
  raw: string | undefined,
  secret: string
):
  | { status: 'absent'; gen: string }
  | { status: 'valid'; gen: string }
  | { status: 'invalid'; gen: null } {
  if (!raw) {
    return { status: 'absent', gen: DEFAULT_DRAFT_GEN }
  }
  const dotIdx = raw.indexOf('.')
  if (dotIdx <= 0 || raw.indexOf('.', dotIdx + 1) !== -1) {
    return { status: 'invalid', gen: null }
  }
  const genId = raw.slice(0, dotIdx)
  const macB64 = raw.slice(dotIdx + 1)
  if (!GEN_ID_RE.test(genId) || !MAC_RE.test(macB64)) {
    return { status: 'invalid', gen: null }
  }
  try {
    const provided = Buffer.from(macB64, 'base64url')
    const expected = computeDraftGenMac(genId, secret)
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return { status: 'invalid', gen: null }
    }
    return { status: 'valid', gen: genId }
  } catch {
    return { status: 'invalid', gen: null }
  }
}

export function deriveDraftAesKey(secret: string): Buffer {
  return createHmac('sha256', secret)
    .update('d4u.checkout-draft.aes-256-gcm.v1')
    .digest()
}

export function encryptDraftEnvelope(
  payload: unknown,
  key: Buffer,
  aad: Buffer
): string {
  const rawJson = Buffer.from(JSON.stringify(payload), 'utf8')
  const deflated = deflateRawSync(rawJson)
  let plaintext: Buffer =
    deflated.length + 1 < rawJson.length
      ? Buffer.concat([Buffer.from([COMPRESSED_DEFLATE_MARKER]), deflated])
      : rawJson
  // For large Unicode payloads (e.g. 1000 distinct CJK or 4-byte Emoji + dual addresses),
  // Brotli cuts encrypted cookie size by another ~25% while staying well below 3800 bytes.
  if (plaintext.length > 2200) {
    const brotli = brotliCompressSync(rawJson, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
      },
    })
    if (brotli.length + 1 < plaintext.length) {
      plaintext = Buffer.concat([Buffer.from([COMPRESSED_BROTLI_MARKER]), brotli])
    }
  }
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad)
  return Buffer.concat([
    iv,
    cipher.update(plaintext),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64url')
}

export function decryptDraftEnvelope(
  encoded: string,
  key: Buffer,
  aad: Buffer
): Record<string, unknown> | null {
  try {
    const raw = Buffer.from(encoded, 'base64url')
    if (raw.length <= 28) return null
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
    decipher.setAAD(aad)
    decipher.setAuthTag(raw.subarray(-16))
    const plainBuf = Buffer.concat([
      decipher.update(raw.subarray(12, -16)),
      decipher.final(),
    ])
    let jsonText: string
    if (plainBuf.length > 0 && plainBuf[0] === COMPRESSED_DEFLATE_MARKER) {
      jsonText = inflateRawSync(plainBuf.subarray(1), {
        maxOutputLength: MAX_DECOMPRESSED_BYTES,
      }).toString('utf8')
    } else if (plainBuf.length > 0 && plainBuf[0] === COMPRESSED_BROTLI_MARKER) {
      jsonText = brotliDecompressSync(plainBuf.subarray(1), {
        maxOutputLength: MAX_DECOMPRESSED_BYTES,
      }).toString('utf8')
    } else {
      jsonText = plainBuf.toString('utf8')
    }
    const parsed = JSON.parse(jsonText)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

// Also covers an account change in a different tab while the payer is away
// at a provider, when no checkout component is listening for session events.
// When `options` is provided (all auth routes), also rotates the independent
// signed generation cookie `__Secure-d4u_draft_gen_v1` so any delayed in-flight
// save from a previous session/document is permanently rejected on read.
export function clearDraftOnAuthChange(
  response: Response,
  options?: { env?: Record<string, string | undefined>; secret?: string }
): Response {
  const setCookies = response.headers.getSetCookie()
  if (setCookies.some(header => header.startsWith('d4u_cust_at='))) {
    if (!setCookies.some(header => header.startsWith(DRAFT_COOKIE + '='))) {
      response.headers.append('Set-Cookie', draftCookie(''))
    }
    if (options !== undefined) {
      if (!setCookies.some(header => header.startsWith(CART_DRAFT_COOKIE + '='))) {
        response.headers.append('Set-Cookie', cartDraftCookie(''))
      }
      if (!setCookies.some(header => header.startsWith(DRAFT_GEN_COOKIE + '='))) {
        const rotated = options.secret
          ? options.secret.length >= 32
            ? createRotatedDraftGenCookie(options.secret)
            : null
          : rotateDraftGenCookie(options.env)
        if (rotated) {
          response.headers.append('Set-Cookie', rotated)
        }
      }
    }
  }
  return response
}
