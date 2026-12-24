import { noteAuditActor } from './audit-actor'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { sha256 } from '../payment-shared/security'
import { iamClient } from './client'
import { claimCli, cliPage, completeCli } from './cli'
import { iamConfig, iamEnabled, passwordEnabled, type IamConfig } from './config'
import { login, open, randomToken, seal, validateSession } from './sessions'
import { pool, revoke } from './store'

const SID = 'd4u_staff_iam_sid', TX = 'd4u_staff_iam_tx', CLI_TX = 'd4u_staff_iam_cli_tx'
const cookie = (config: IamConfig) => ({
  httpOnly: true, sameSite: 'lax' as const, secure: config.appOrigin.startsWith('https:'), path: '/',
})

function sessionCookie(config: IamConfig, localSessionExpiresAt?: string, accessOnlyExpiresAt?: string) {
  const now = Date.now()
  const remaining = Math.min(config.cookieMaxAgeMs,
    accessOnlyExpiresAt ? Date.parse(accessOnlyExpiresAt) - now : Infinity,
    localSessionExpiresAt ? Date.parse(localSessionExpiresAt) - now : Infinity)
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

function hasConsoleSecret(req: MedusaRequest, config: IamConfig) {
  const secret = req.get('x-d4u-console-bff-secret')
  if (!config.consoleOrigin || !config.consoleBffSecret || !secret) return false
  const actual = Buffer.from(secret), expected = Buffer.from(config.consoleBffSecret)
  return actual.length === expected.length && timingSafeEqual(actual,expected)
}

export function isTrustedConsoleBff(req: MedusaRequest, config: IamConfig) {
  const origin = req.get('origin')
  return hasConsoleSecret(req,config) && (origin === config.consoleOrigin ||
    (origin === undefined && ['GET','HEAD'].includes(req.method)))
}

function isAppOrigin(req: MedusaRequest, config: IamConfig) {
  const origin = req.get('origin')
  return origin !== undefined ? origin === config.appOrigin :
    URL.parse(req.get('referer') ?? '')?.origin === config.appOrigin
}

function sameOrigin(req: MedusaRequest, config: IamConfig) {
  return isAppOrigin(req,config) || isTrustedConsoleBff(req,config)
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
  let consoleEnabled = false
  if (iamEnabled() && process.env.STAFF_CONSOLE_ORIGIN) {
    try { consoleEnabled = !!iamConfig().consoleOrigin } catch { /* Invalid configuration disables the console. */ }
  }
  res.json({ enabled: iamEnabled(), console_iam_enabled: consoleEnabled, password_login_enabled: passwordEnabled(),
    legacy_feishu_enabled: !iamEnabled() && process.env.FEISHU_ENABLED === 'true',
    start_path: '/auth/staff/iam/start', logout_path: '/auth/staff/iam/logout' })
}

// Explicit legacy return paths remain scoped to /app. Only the configured
// console login may be used as an external fallback without a BFF transaction.
export function safeReturn(value: unknown, config?: Pick<IamConfig,'consoleLoginUrl'>) {
  const fallback = config?.consoleLoginUrl || '/app/order-center'
  if (typeof value !== 'string' || !/^\/app(?:\/|\?|#|$)/.test(value) ||
    /[\\\s\x00-\x1f\x7f]|\/\/|%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)) return fallback
  const url = URL.parse(value,'https://staff.invalid')
  return url && /^\/app(?:\/|$)/.test(url.pathname) ? value : fallback
}

export function safeConsoleReturn(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || /\/\/|%(?:2f|5c)/i.test(value)) return '/'
  const base = 'https://console.invalid'
  const url = URL.parse(value,base)
  if (!url || url.origin !== base || !url.pathname.startsWith('/')) return '/'
  try {
    // Check normalized dot segments and encoded route names, and reject nested escapes.
    if (/[\\\s\x00-\x1f\x7f-\x9f]|%[0-9a-f]{2}/i.test(decodeURIComponent(value)) ||
      /^\/(?:login|api)(?:[/?#]|$)/i.test(decodeURIComponent(url.pathname))) return '/'
  } catch { return '/' }
  return value
}

export const start = endpoint(async (req,res,config) => {
  const { client = 'medusa_admin', console_tx, cli_tx, returnTo } = req.query
  const cli = client === 'cli'
  const state = (cli ? 'cli.' : '') + randomToken(), hash = sha256(state)
  let consoleTxHash: string | null = null
  if (cli) {
    // The existing transaction column holds a client-specific hash, never the poll secret.
    const idHash = await claimCli(config, cli_tx, hash)
    if (!idHash) return cliPage(res)
    consoleTxHash = idHash
  } else if (client === 'console') {
    if (!config.consoleOrigin)
      return res.status(400).json({ code: 'CONSOLE_IAM_DISABLED', message: 'Console IAM is not configured' })
    if (typeof console_tx !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(console_tx))
      return res.status(400).json({ code: 'INVALID_CONSOLE_TX', message: 'Invalid console_tx' })
    consoleTxHash = sha256(console_tx)
  } else if (client !== 'medusa_admin') {
    return res.status(400).json({ code: 'INVALID_CLIENT', message: 'Invalid client' })
  }
  const url = new URL((await iamClient(config).discover()).authorization_endpoint)
  const tx = randomToken(), verifier = randomToken(), nonce = randomToken()
  await pool().query(`WITH expired AS (
      DELETE FROM d4u_staff_iam_login_state WHERE state_hash IN
        (SELECT state_hash FROM d4u_staff_iam_login_state WHERE expires_at<=now() LIMIT 100)
    ) INSERT INTO d4u_staff_iam_login_state
    (state_hash,tx_hash,code_verifier_enc,nonce,return_to,target,console_tx_hash,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '10 minutes')`,
    [hash,sha256(tx),seal(config.key,'pkce:'+hash,verifier),nonce,
      cli ? '/' : client === 'console' ? safeConsoleReturn(returnTo) : safeReturn(returnTo,config),client,consoleTxHash])
  url.search = new URLSearchParams({
    response_type: 'code', client_id: config.clientId, redirect_uri: config.redirect,
    resource: config.resource, scope: config.scopes, state, nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    ...(cli || req.query.reauth === '1' ? { prompt: 'login', max_age: '0' } : {}),
  }).toString()
  res.cookie(cli ? CLI_TX : TX,tx,{ ...cookie(config), maxAge: cli ? 300000 : 600000 })
  res.redirect(302,url.href)
})

export const callback = endpoint(async (req,res,config) => {
  const { state, code } = req.query
  const cli = typeof state === 'string' && state.startsWith('cli.')
  const txName = cli ? CLI_TX : TX, tx = req.cookies?.[txName]
  res.clearCookie(txName,cookie(config))
  const fail = (reason: string) => res.redirect(302,(config.consoleLoginUrl || '/app/login')+'?iam_error='+reason)
  const invalid = () => cli ? cliPage(res) : fail('invalid_state')
  if (typeof state !== 'string' || typeof tx !== 'string' || !tx) return invalid()
  const hash = sha256(state)
  const { rows: [flow] } = await pool().query(`UPDATE d4u_staff_iam_login_state SET consumed_at=now()
    WHERE state_hash=$1 AND tx_hash=$2 AND consumed_at IS NULL AND expires_at>now() RETURNING *`, [hash,sha256(tx)])
  if (!flow || (cli ? flow.target !== 'cli' || !flow.console_tx_hash : !['medusa_admin','console'].includes(flow.target)))
    return invalid()
  async function authenticate() {
    if (req.query.error !== undefined || typeof code !== 'string' || !code) return null
    const client = iamClient(config)
    const tokens = await client.exchange(code,open(config.key,'pkce:'+hash,flow.code_verifier_enc))
    if (!tokens) return null
    const data = await client.validate(tokens.access_token,true)
    if (!data) return null
    const sid = await login(req.scope,config,data,tokens,cli)
    if (!sid) return null
    return { sid, options: sessionCookie(config,data.localSessionExpiresAt,tokens.refresh_token ? undefined : data.expiresAt) }
  }
  if (cli) return completeCli(res,config,flow.console_tx_hash,hash,async () => (await authenticate())?.sid ?? null)
  // Only a consumed console transaction can issue a handoff.
  const consoleBaseUrl = flow.target === 'console' ? config.consoleBaseUrl : undefined
  if (flow.target === 'console' && (!consoleBaseUrl || !flow.console_tx_hash)) return invalid()
  if (req.query.error !== undefined) return fail('access_denied')
  if (typeof code !== 'string' || !code) return invalid()
  const result = await authenticate()
  if (!result) return fail('access_denied')
  const { sid, options } = result
  if (consoleBaseUrl) {
    const handoffCode = randomToken(), codeHash = sha256(handoffCode)
    await pool().query(`WITH expired AS (
        DELETE FROM d4u_staff_iam_console_handoff WHERE code_hash IN
          (SELECT code_hash FROM d4u_staff_iam_console_handoff WHERE expires_at<=now() LIMIT 100)
      ) INSERT INTO d4u_staff_iam_console_handoff
      (code_hash,sid_enc,console_tx_hash,return_to,max_age_ms,expires_at)
      VALUES($1,$2,$3,$4,$5,now()+interval '30 seconds')`,
      [codeHash,seal(config.key,'console-handoff:'+codeHash,sid),flow.console_tx_hash,flow.return_to,options.maxAge])
    return res.redirect(302,consoleBaseUrl+'/api/auth/iam/callback?code='+encodeURIComponent(handoffCode))
  }
  res.cookie(SID,sid,options)
  res.redirect(302,safeReturn(flow.return_to,config))
})

export const exchangeConsoleHandoff = endpoint(async (req,res,config) => {
  if (!hasConsoleSecret(req,config)) return res.sendStatus(401)
  const invalid = () => res.status(401).json({ code: 'INVALID_HANDOFF', message: 'Invalid or expired handoff code' })
  const { code, console_tx } = (req.body ?? {}) as { code?: unknown, console_tx?: unknown }
  if (typeof code !== 'string' || !code || typeof console_tx !== 'string' || !console_tx) return invalid()
  const codeHash = sha256(code)
  const { rows: [row] } = await pool().query(`UPDATE d4u_staff_iam_console_handoff SET consumed_at=now()
    WHERE code_hash=$1 AND console_tx_hash=$2 AND consumed_at IS NULL AND expires_at>now()
    RETURNING sid_enc,return_to,max_age_ms`, [codeHash,sha256(console_tx)])
  if (!row) return invalid()
  const sid = open(config.key,'console-handoff:'+codeHash,row.sid_enc)
  res.json({ sid,return_to:safeConsoleReturn(row.return_to),max_age_ms:Number(row.max_age_ms) })
})

export const logout = endpoint(async (req,res,config) => {
  if (!sameOrigin(req,config)) return res.sendStatus(403)
  const consoleBff = isTrustedConsoleBff(req,config)
  const sid = req.cookies?.[SID]
  if (sid) {
    const { rows: [s] } = await pool().query(`SELECT issuer,iam_session_id,user_id FROM d4u_staff_iam_session
      WHERE session_token_hash=$1`, [sha256(sid)])
    if (s) {
      noteAuditActor(req,s)
      await revoke(s.issuer,s.iam_session_id,'logout')
    }
  }
  // The BFF owns its cookies. Never destroy a customer session accompanying a staff logout.
  if (!consoleBff) {
    res.clearCookie(SID,cookie(config))
    res.clearCookie(TX,cookie(config))
    if (!hasCustomerSession(req)) {
      res.clearCookie('connect.sid',cookie(config))
      if (req.session) await new Promise<void>((resolve,reject) =>
        req.session!.destroy(err => err ? reject(err) : resolve()))
    }
  }
  let end_session_url: string | null = null
  const redirect = consoleBff ? config.consoleLogoutRedirect : config.logoutRedirect
  if (redirect) {
    const endpoint = await iamClient(config).discover().catch(() => null)
    if (endpoint?.end_session_endpoint) {
      const url = new URL(endpoint.end_session_endpoint)
      url.searchParams.set('client_id',config.clientId)
      url.searchParams.set('post_logout_redirect_uri',redirect)
      end_session_url = url.href
    }
  }
  res.json({ ok: true, end_session_url })
})

function hasCustomerSession(req: MedusaRequest) {
  const session = req.session as { auth_context?: { actor_type?: string } } | undefined
  return session?.auth_context?.actor_type === 'customer'
}

export async function logoutOnNativeSessionDelete(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  const sid = req.cookies?.[SID]
  if (!iamEnabled() || typeof sid !== 'string' || !sid) return next()
  headers(res)
  try {
    const config = iamConfig()
    if (!isAppOrigin(req, config)) return res.sendStatus(403)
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
    if (hasCustomerSession(req)) return res.json({ success: true })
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
    req.get('x-d4u-integration-key') !== undefined)
    return next()
  const sid = req.cookies?.[SID]
  if (sid === undefined) return next()
  const otherAuth = /^(bearer|basic)\s/i.test(req.headers.authorization ?? '')
  if (otherAuth && !process.env.STAFF_CONSOLE_ORIGIN) return next()
  try {
    const config = iamConfig()
    const read = ['GET','HEAD'].includes(req.method)
    if (otherAuth) {
      // Medusa checks Basic API keys before the session. A trusted BFF uses only its IAM SID.
      if (isTrustedConsoleBff(req,config)) delete req.headers.authorization
      // Console writes still need the origin check even with a conflicting Authorization header.
      else if (read || req.get('origin') !== config.consoleOrigin) return next()
    }
    headers(res)
    const originAllowed = read || sameOrigin(req,config)
    const apps = /^\/admin\/staff-access\/me\/?$/i.test(req.originalUrl.split('?')[0]) &&
      req.query.include_applications === 'true'
    const result = await validateSession(config,sid,apps,originAllowed)
    if (result === 'forbidden') return res.sendStatus(403)
    if (!result) {
      res.clearCookie(SID,cookie(config))
      return res.status(401).json({ message: 'Sign in with IAM' })
    }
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
