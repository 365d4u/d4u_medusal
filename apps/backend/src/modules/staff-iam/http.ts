import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { sha256 } from '../payment-shared/security'
import { iamClient } from './client'
import { iamConfig, iamEnabled, passwordEnabled, type IamConfig } from './config'
import { login, open, randomToken, seal, validateSession } from './sessions'
import { pool, revoke } from './store'

const SID = 'd4u_staff_iam_sid', TX = 'd4u_staff_iam_tx'
const cookie = (config: IamConfig) => ({
  httpOnly: true, sameSite: 'lax' as const, secure: config.appOrigin.startsWith('https:'), path: '/',
})

function sessionCookie(config: IamConfig, localSessionExpiresAt?: string, accessOnlyExpiresAt?: string) {
  const now = Date.now()
  const remaining = accessOnlyExpiresAt ? Date.parse(accessOnlyExpiresAt) - now :
    Math.min(config.cookieMaxAgeMs, localSessionExpiresAt ? Date.parse(localSessionExpiresAt) - now : Infinity)
  // Express serializes Max-Age in whole seconds.
  return { ...cookie(config), maxAge: Math.max(1000,remaining) }
}

function headers(res: MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('Referrer-Policy','no-referrer')
}

function unavailable(res: MedusaResponse) {
  res.status(503).json({ code: 'IAM_UNAVAILABLE', message: 'IAM service unavailable' })
}

function sameOrigin(req: MedusaRequest, config: IamConfig) {
  const origin = req.get('origin')
  return origin !== undefined ? origin === config.appOrigin :
    URL.parse(req.get('referer') ?? '')?.origin === config.appOrigin
}

export function endpoint(fn: (req: MedusaRequest, res: MedusaResponse, config: IamConfig) => Promise<unknown>) {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    headers(res)
    if (!iamEnabled()) return res.sendStatus(404)
    try { await fn(req,res,iamConfig()) } catch { unavailable(res) }
  }
}

export function publicConfig(_req: MedusaRequest, res: MedusaResponse) {
  headers(res)
  res.json({ enabled: iamEnabled(), password_login_enabled: passwordEnabled(),
    legacy_feishu_enabled: !iamEnabled() && process.env.FEISHU_ENABLED === 'true',
    start_path: '/auth/staff/iam/start', logout_path: '/auth/staff/iam/logout' })
}

export function safeReturn(value: unknown) {
  const fallback = '/app/order-center'
  if (typeof value !== 'string' || !/^\/app(?:\/|\?|#|$)/.test(value) ||
    /[\\\s\x00-\x1f\x7f]|\/\/|%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)) return fallback
  const url = URL.parse(value,'https://staff.invalid')
  return url && /^\/app(?:\/|$)/.test(url.pathname) ? value : fallback
}

export const start = endpoint(async (req,res,config) => {
  const url = new URL((await iamClient(config).discover()).authorization_endpoint)
  const state = randomToken(), tx = randomToken(), verifier = randomToken(), nonce = randomToken()
  const hash = sha256(state)
  await pool().query(`WITH expired AS (
      DELETE FROM d4u_staff_iam_login_state WHERE state_hash IN
        (SELECT state_hash FROM d4u_staff_iam_login_state WHERE expires_at<=now() LIMIT 100)
    ) INSERT INTO d4u_staff_iam_login_state
    (state_hash,tx_hash,code_verifier_enc,nonce,return_to,expires_at)
    VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')`,
    [hash,sha256(tx),seal(config.key,'pkce:'+hash,verifier),nonce,safeReturn(req.query.returnTo)])
  url.search = new URLSearchParams({
    response_type: 'code', client_id: config.clientId, redirect_uri: config.redirect,
    resource: config.resource, scope: config.scopes, state, nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    ...(req.query.reauth === '1' ? { prompt: 'login', max_age: '0' } : {}),
  }).toString()
  res.cookie(TX,tx,{ ...cookie(config), maxAge: 600000 })
  res.redirect(302,url.href)
})

export const callback = endpoint(async (req,res,config) => {
  res.clearCookie(TX,cookie(config))
  const fail = (code: string) => res.redirect(302,'/app/login?iam_error='+code)
  if (req.query.error !== undefined) return fail('access_denied')
  const { state, code } = req.query, tx = req.cookies?.[TX]
  if (typeof state !== 'string' || typeof tx !== 'string' || !tx || typeof code !== 'string' || !code)
    return fail('invalid_state')
  const hash = sha256(state)
  const { rows: [flow] } = await pool().query(`UPDATE d4u_staff_iam_login_state SET consumed_at=now()
    WHERE state_hash=$1 AND tx_hash=$2 AND consumed_at IS NULL AND expires_at>now() RETURNING *`, [hash,sha256(tx)])
  if (!flow) return fail('invalid_state')
  const client = iamClient(config)
  const tokens = await client.exchange(code,open(config.key,'pkce:'+hash,flow.code_verifier_enc))
  if (!tokens) return fail('access_denied')
  const data = await client.validate(tokens.access_token)
  if (!data) return fail('access_denied')
  const sid = await login(req.scope,config,data,tokens)
  if (!sid) return fail('access_denied')
  if (sid === 'pending') return fail('access_pending')
  res.cookie(SID,sid,sessionCookie(config,data.localSessionExpiresAt,tokens.refresh_token ? undefined : data.expiresAt))
  res.redirect(302,safeReturn(flow.return_to))
})

export const logout = endpoint(async (req,res,config) => {
  if (!sameOrigin(req,config)) return res.sendStatus(403)
  const sid = req.cookies?.[SID]
  if (sid) {
    const { rows: [s] } = await pool().query(`SELECT issuer,iam_session_id FROM d4u_staff_iam_session
      WHERE session_token_hash=$1`, [sha256(sid)])
    if (s) await revoke(s.issuer,s.iam_session_id,'logout')
  }
  res.clearCookie(SID,cookie(config))
  res.clearCookie(TX,cookie(config))
  res.clearCookie('connect.sid',cookie(config))
  if (req.session) await new Promise<void>((resolve,reject) =>
    req.session!.destroy(err => err ? reject(err) : resolve()))
  let end_session_url: string | null = null
  if (config.logoutRedirect) {
    const endpoint = await iamClient(config).discover().catch(() => null)
    if (endpoint?.end_session_endpoint) {
      const url = new URL(endpoint.end_session_endpoint)
      url.searchParams.set('client_id',config.clientId)
      url.searchParams.set('post_logout_redirect_uri',config.logoutRedirect)
      end_session_url = url.href
    }
  }
  res.json({ ok: true, end_session_url })
})

export async function logoutOnNativeSessionDelete(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  const sid = req.cookies?.[SID]
  if (!iamEnabled() || typeof sid !== 'string' || !sid) return next()
  headers(res)
  try {
    const config = iamConfig()
    if (!sameOrigin(req, config)) return res.sendStatus(403)
    const { rows: [s] } = await pool().query(
      `SELECT issuer,iam_session_id FROM d4u_staff_iam_session WHERE session_token_hash=$1`,
      [sha256(sid)]
    )
    if (s) await revoke(s.issuer, s.iam_session_id, 'logout')
    // Pure cookie-only IAM sessions have no express-session auth_context;
    // Medusa's core authenticate("*", ["session"]) guard would reject them with 401.
    const hasNativeSession = Boolean((req.session as { auth_context?: unknown } | undefined)?.auth_context)
    if (!hasNativeSession && req.session) {
      await new Promise<void>((resolve, reject) =>
        req.session!.destroy(err => err ? reject(err) : resolve()))
    }
    res.clearCookie(SID, cookie(config))
    res.clearCookie(TX, cookie(config))
    if (!hasNativeSession) {
      res.clearCookie('connect.sid', cookie(config))
      return res.json({ success: true })
    }
  } catch {
    return unavailable(res)
  }
  next()
}

export const receiveRevocation = endpoint(async (req,res,config) => {
  const secret = process.env.STAFF_IAM_REVOKE_SECRET
  if (!secret) return res.sendStatus(404)
  const timestamp = req.get('x-iam-revocation-time') ?? ''
  const signature = req.get('x-iam-revocation-signature') ?? ''
  if (!/^\d+$/.test(timestamp) || Math.abs(Date.now()/1000 - Number(timestamp)) > 300 ||
      !/^[a-f0-9]{64}$/.test(signature) || !Buffer.isBuffer(req.body)) return res.sendStatus(401)
  const expected = createHmac('sha256',Buffer.from(secret,'base64url'))
    .update('365d4u/iam/session-revocation/v1\nPOST\n/api/internal/iam/session-revoked\n')
    .update(config.appOrigin+'\n'+timestamp+'\n').update(req.body).digest()
  if (!timingSafeEqual(expected,Buffer.from(signature,'hex'))) return res.sendStatus(401)
  let body
  try { body = JSON.parse(req.body.toString('utf8')) } catch { return res.sendStatus(400) }
  if (body?.issuer !== config.issuer || typeof body.sessionId !== 'string' || !body.sessionId.trim())
    return res.sendStatus(400)
  await revoke(config.issuer,body.sessionId,'push')
  res.sendStatus(204)
})

export function legacyFeishu(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  if (!iamEnabled()) return next()
  headers(res)
  if (/\/config\/?$/i.test(req.originalUrl.split('?')[0])) return res.json({ enabled: false })
  res.status(403).json({ code: 'IAM_LOGIN_REQUIRED', message: 'Sign in with IAM' })
}

export function guardPassword(_req: MedusaRequest, res: MedusaResponse, next: () => void) {
  if (passwordEnabled()) return next()
  headers(res)
  res.status(403).json({ code: 'PASSWORD_LOGIN_DISABLED', message: 'Password login disabled' })
}

const verified = new WeakMap<object, Exclude<Awaited<ReturnType<typeof validateSession>>, null | 'forbidden'>>()
export const staffIam = (req: object) => verified.get(req)

export async function authenticateStaffIam(req: any, res: MedusaResponse, next: () => void) {
  if (!iamEnabled() || req.method === 'OPTIONS' || verified.has(req) ||
    req.get('x-d4u-integration-key') !== undefined || /^(bearer|basic)\s/i.test(req.headers.authorization ?? ''))
    return next()
  const sid = req.cookies?.[SID]
  if (sid === undefined) return next()
  headers(res)
  try {
    const config = iamConfig()
    const originAllowed = ['GET','HEAD'].includes(req.method) || sameOrigin(req,config)
    const apps = /^\/admin\/staff-access\/me\/?$/i.test(req.originalUrl.split('?')[0]) &&
      req.query.include_applications === 'true'
    const result = await validateSession(config,sid,apps,originAllowed)
    if (result === 'forbidden') return res.sendStatus(403)
    if (!result) {
      res.clearCookie(SID,cookie(config))
      return res.status(401).json({ message: 'Sign in with IAM' })
    }
    if (result.refreshed) res.cookie(SID,sid,sessionCookie(config,result.localSessionExpiresAt))
    verified.set(req,result)
    req.auth_context = result.context
    // Medusa 2.23 authenticates session.auth_context before file middleware.
    // Keep this view request-local. express-session hashes/saves the original
    // session, including any unrelated customer identity, never the IAM bridge.
    req.session = new Proxy(req.session ?? {}, {
      get(target,prop) {
        if (prop === 'auth_context') return result.context
        if (prop === 'toJSON' && Object.hasOwn(target,'auth_context')) return () => target
        return Reflect.get(target,prop)
      },
    })
  } catch { return unavailable(res) }
  next()
}
