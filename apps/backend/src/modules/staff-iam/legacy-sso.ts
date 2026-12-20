import { createHmac, timingSafeEqual } from 'node:crypto'
import type { FeishuUser } from '../../lib/feishu-access'
import { pool } from './store'

export const LEGACY_SSO_ORIGIN = 'https://sso.365d4u.com'
export const LEGACY_SSO_TX_COOKIE = '__Host-d4u-staff-sso-tx'
export const LEGACY_SSO_TARGET = 'legacy_sso'
const statePattern = /^[A-Za-z0-9_-]{43}$/

function returnUrl(origin: string, state: string) {
  return `${origin}/app?staff_sso_state=${state}`
}

export function legacySsoLoginUrl(origin: string, secret: string, state: string, reauth: boolean) {
  const redirect = returnUrl(origin, state)
  const timestamp = String(Math.floor(Date.now()/1000))
  const signature = createHmac('sha256', secret).update(`${timestamp}\n${redirect}`).digest('hex')
  const url = new URL('/auth/login_ssl', LEGACY_SSO_ORIGIN)
  url.search = new URLSearchParams({ redirect_url: redirect, timestamp, signature,
    ...(reauth ? { force_login: '1' } : {}) }).toString()
  return url.href
}

export function readLegacySsoCallback(body: unknown, origin: string, secret: string, now = Date.now()) {
  if (!body || typeof body !== 'object') return null
  const { timestamp, code, message, data, signature } = body as Record<string, unknown>
  if (typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) || Math.abs(now/1000 - Number(timestamp)) > 300 ||
      typeof code !== 'string' || !/^\d{1,4}$/.test(code) ||
      typeof message !== 'string' || message.length > 1024 || /[\r\n]/.test(message) ||
      typeof data !== 'string' || data.length > 12_288 ||
      typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) return null
  const expected = createHmac('sha256', secret).update(`${timestamp}\n${code}\n${message}\n${data}`).digest()
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null

  try {
    const payload = JSON.parse(data)
    const url = typeof payload?.redirect_url === 'string' ? URL.parse(payload.redirect_url) : null
    const state = url?.searchParams.get('staff_sso_state')
    if (!state || !statePattern.test(state) || payload.redirect_url !== returnUrl(origin, state)) return null
    return { state, user: code === '0' && message === '' ? payload.user : null }
  } catch {
    return null
  }
}

function identityPart(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 200 && value.trim() === value && value ? value : null
}

export async function matchLegacySsoStaff(claim: Record<string, unknown>, now = Date.now()) {
  const tenant = identityPart(claim.tenant_key)
  const employee = identityPart(claim.feishu_user_id)
  const union = identityPart(claim.union_id)
  const expiresAt = Number(claim.expire_time)*1000
  if (!tenant || tenant !== process.env.FEISHU_TENANT_KEY || (!employee && !union) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= now) return null

  // Cross-app identity comes from the verified tenant and stable Feishu IDs.
  // Keep the original Medusa app's open_id for its existing authorization record.
  const { rows } = await pool().query(`SELECT payload->'user' AS staff FROM d4u_content_record
    WHERE key LIKE 'feishu-seen:%' AND deleted_at IS NULL AND payload->'user'->>'tenant_key'=$1
      AND (payload->'user'->>'user_id'=$2 OR payload->'user'->>'union_id'=$3) LIMIT 2`, [tenant, employee, union])
  if (rows.length !== 1 || !identityPart(rows[0].staff?.open_id)) return null
  return { staff: rows[0].staff as FeishuUser, expiresAt }
}
