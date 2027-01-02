import { createHmac, timingSafeEqual } from 'node:crypto'

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/
const HS256_HEADER_B64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString('base64url')

export interface SignHs256Options {
  expiresInSeconds?: number
}

export interface VerifyHs256Options {
  nowSeconds?: number
  clockToleranceSeconds?: number
}

export interface CustomerBearerClaims extends Record<string, unknown> {
  actor_id: string
  actor_type: 'customer'
  auth_identity_id?: string
  auth_provider?: string
  d4u_account_access?: boolean
  app_metadata?: Record<string, unknown>
  user_metadata?: Record<string, unknown>
  mfa_enabled?: boolean
  mfa_challenge_completed_at?: string | number
  jti?: string
  iat?: number
  exp?: number
  nbf?: number
}

function isNonEmptySecret(secret: unknown): secret is string | Buffer {
  return (typeof secret === 'string' && secret.length > 0) || (Buffer.isBuffer(secret) && secret.length > 0)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function signHs256Jwt(
  payload: Record<string, unknown>,
  secret: string | Buffer,
  options: SignHs256Options = {}
): string {
  if (!isNonEmptySecret(secret)) {
    throw new TypeError('JWT secret must be a non-empty string or Buffer')
  }
  if (!isPlainObject(payload)) {
    throw new TypeError('JWT payload must be a plain object')
  }

  const claims: Record<string, unknown> = { ...payload }
  const now = Math.floor(Date.now() / 1000)
  if (claims.iat === undefined) {
    claims.iat = now
  }
  if (options.expiresInSeconds !== undefined) {
    if (
      typeof options.expiresInSeconds !== 'number' ||
      !Number.isFinite(options.expiresInSeconds) ||
      options.expiresInSeconds < 0
    ) {
      throw new RangeError('expiresInSeconds must be a non-negative finite number')
    }
    const baseIat = typeof claims.iat === 'number' && Number.isFinite(claims.iat) ? Math.floor(claims.iat) : now
    claims.exp = baseIat + Math.floor(options.expiresInSeconds)
  }

  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  const signingInput = `${HS256_HEADER_B64}.${payloadB64}`
  const signatureB64 = createHmac('sha256', secret).update(signingInput).digest('base64url')
  return `${signingInput}.${signatureB64}`
}

export function verifyHs256Jwt<T extends Record<string, unknown> = Record<string, unknown>>(
  token: string,
  secret: string | Buffer,
  options: VerifyHs256Options = {}
): T | null {
  if (typeof token !== 'string' || !isNonEmptySecret(secret)) {
    return null
  }
  const parts = token.split('.')
  if (parts.length !== 3) {
    return null
  }
  const [headerB64, payloadB64, sigB64] = parts
  if (
    !headerB64 ||
    !payloadB64 ||
    !sigB64 ||
    !BASE64URL_RE.test(headerB64) ||
    !BASE64URL_RE.test(payloadB64) ||
    !BASE64URL_RE.test(sigB64)
  ) {
    return null
  }

  let header: unknown
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!isPlainObject(header) || header.alg !== 'HS256') {
    return null
  }

  const actualSig = Buffer.from(sigB64, 'base64url')
  if (actualSig.toString('base64url') !== sigB64) {
    return null
  }
  const expectedSig = createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest()
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null
  }

  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!isPlainObject(payload)) {
    return null
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  const tolerance = options.clockToleranceSeconds ?? 0

  if (payload.exp !== undefined) {
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
      return null
    }
    if (now >= payload.exp + tolerance) {
      return null
    }
  }
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) {
      return null
    }
    if (now + tolerance < payload.nbf) {
      return null
    }
  }

  return payload as T
}

export function verifyCustomerBearerToken(
  authorizationHeader: string | undefined,
  secret: string | Buffer,
  options?: VerifyHs256Options & { requireMfa?: boolean }
): CustomerBearerClaims | null {
  if (typeof authorizationHeader !== 'string') {
    return null
  }
  const match = /^\s*(\S+)\s+(\S+)\s*$/.exec(authorizationHeader)
  if (!match || match[1].toLowerCase() !== 'bearer') {
    return null
  }
  const claims = verifyHs256Jwt<CustomerBearerClaims>(match[2], secret, options)
  if (!claims || claims.actor_type !== 'customer') {
    return null
  }
  if (typeof claims.actor_id !== 'string' || !claims.actor_id) {
    return null
  }
  if (options?.requireMfa !== false && claims.mfa_enabled && !claims.mfa_challenge_completed_at) {
    return null
  }
  return claims
}

export interface InvoiceStaffBearerClaims extends Record<string, unknown> {
  actor_id: string
  actor_type: 'invoice_staff'
  auth_identity_id?: string
  auth_provider?: string
  app_metadata?: Record<string, unknown>
  user_metadata?: Record<string, unknown>
  iat?: number
  exp?: number
  nbf?: number
}

export function verifyInvoiceStaffBearerToken(
  authorizationHeader: string | undefined,
  secret: string | Buffer,
  options?: VerifyHs256Options
): InvoiceStaffBearerClaims | null {
  if (typeof authorizationHeader !== 'string') {
    return null
  }
  const match = /^\s*(\S+)\s+(\S+)\s*$/.exec(authorizationHeader)
  if (!match || match[1].toLowerCase() !== 'bearer') {
    return null
  }
  const claims = verifyHs256Jwt<InvoiceStaffBearerClaims>(match[2], secret, options)
  if (!claims || claims.actor_type !== 'invoice_staff') {
    return null
  }
  if (typeof claims.actor_id !== 'string' || !claims.actor_id) {
    return null
  }
  return claims
}
