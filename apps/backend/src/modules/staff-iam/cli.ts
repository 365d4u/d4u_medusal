import { noteAuditActor } from './audit-actor'
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import type { CliLoginResult, CliLoginStart, CliStaffUser } from '../../shared/contracts'
import { accountIp, requestLimiter } from '../../lib/account-rate-limit'
import { AccountError } from '../customer-account/errors'
import { sha256 } from '../payment-shared/security'
import { effective, readDirectory } from './access'
import { changeCliTransaction, readCliTransaction } from './cli-transactions'
import type { IamConfig } from './config'
import { open, randomToken, seal, validateSession } from './sessions'
import { eraseTokens, pool } from './store'

const loginTtl = 300, handoffTtl = 120
const limitStarts = requestLimiter()
const tokenPattern = /^[\w-]{43}$/
const transactionKey = (config: IamConfig, idHash: string) =>
  'd4u:staff:cli:' + sha256(JSON.stringify([config.issuer, config.clientId, config.appId, idHash]))
const proof = (id: string, secret: string) => sha256(id + ':' + secret)

// Keep the underlying browser SID private. A CLI credential is never a Medusa
// JWT or a usable IAM cookie, even after decoding its wire format.
function signature(config: IamConfig, envelope: string) {
  const key = Buffer.from(hkdfSync('sha256', config.key, '', 'd4u/staff-cli-signature/v1', 32))
  return createHmac('sha256', key).update(envelope).digest('base64url')
}
export function cliBearer(config: IamConfig, sid: string) {
  const envelope = seal(config.key, 'staff-cli:sid:v1', sid)
  return 'd4u_cli_' + envelope + '.' + signature(config, envelope)
}
function bearerSid(config: IamConfig, token?: string) {
  const match = /^d4u_cli_([\w-]{95})\.([\w-]{43})$/.exec(token ?? '')
  if (!match || !timingSafeEqual(Buffer.from(signature(config, match[1])), Buffer.from(match[2]))) return
  try { return open(config.key, 'staff-cli:sid:v1', match[1]) } catch { return }
}
export const cliAuthorization = (req: MedusaRequest) => /^Bearer\s+(\S+)$/i.exec(req.get('Authorization') ?? '')?.[1]

export async function cliIdentity(config: IamConfig, token?: string) {
  const sid = bearerSid(config, token)
  if (!sid) return
  const session = await validateSession(config, sid, false, true)
  if (!session || session === 'forbidden' || !session.openId) return
  const directory = await readDirectory(pool(), config, session.openId)
  const person = directory.people.get(session.openId)
  if (!person?.userId || person.userId !== session.context.actor_id) return
  const access = effective(directory, person)
  if (person.status !== 'active' && !access.isSuperAdmin) return
  const domains: CliStaffUser['cli_domains'] = []
  const products = access.isSuperAdmin || access.permissions.includes('products')
  if (products) domains.push('catalog')
  if (access.isSuperAdmin || access.permissions.includes('reviews')) domains.push('reviews')
  if (products || access.permissions.includes('store-settings')) domains.push('daily')
  if (!access.isSuperAdmin && access.permissions.includes('content-read')) domains.push('content_read')
  const user: CliStaffUser = {
    user_id: person.userId, name: person.name, open_id: person.openId,
    department_names: person.departmentIds.flatMap(id => directory.departments.get(id)?.name ?? []),
    is_super_admin: access.isSuperAdmin, permissions: access.permissions,
    cli_domains: domains,
  }
  return { user, expires_at: session.expiresAt }
}

export async function startCli(req: MedusaRequest, res: MedusaResponse, config: IamConfig) {
  try { await limitStarts([['staff-cli:start:' + accountIp(req), 60]]) }
  catch (error) {
    if (!(error instanceof AccountError)) throw error
    return res.status(429).json({ message: 'Too many CLI login attempts. Try again in a minute.' })
  }
  const poll_id = randomToken(), poll_secret = randomToken()
  const key = transactionKey(config, sha256(poll_id))
  if (!await changeCliTransaction(key, undefined, { status: 'pending', proof: proof(poll_id, poll_secret) }, loginTtl))
    throw new Error('Duplicate CLI transaction')
  const authorize_url = config.appOrigin + '/auth/staff/iam/start?client=cli&cli_tx=' + poll_id
  return res.json({ poll_id, poll_secret, authorize_url, expires_in: loginTtl } satisfies CliLoginStart)
}

export async function claimCli(config: IamConfig, id: unknown, state: string) {
  if (typeof id !== 'string' || !tokenPattern.test(id)) return
  const hash = sha256(id), key = transactionKey(config, hash)
  const tx = await readCliTransaction(key)
  if (tx?.status !== 'pending' || tx.state) return
  if (await changeCliTransaction(key, tx, { ...tx, state })) return hash
}

export function cliPage(res: MedusaResponse, success = false) {
  const message = success ? '365D4U CLI 登录成功，可关闭此标签页返回终端' :
    '365D4U CLI 登录失败，请检查员工访问权限并在终端重新运行 d4u login'
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
  return res.status(success ? 200 : 400).type('html').send(
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<title>365D4U CLI</title><body style="background:#142336;color:#fff;font:20px system-ui;padding:15vh 8vw">' +
    '<p>' + message + '</p></body></html>')
}

export async function completeCli(res: MedusaResponse, config: IamConfig, idHash: string, state: string,
  authenticate: () => Promise<string | null>) {
  const key = transactionKey(config, idHash)
  const tx = await readCliTransaction(key)
  if (tx?.status !== 'pending' || tx.state !== state) return cliPage(res)
  const sid = await authenticate().catch(() => null)
  const saved = await changeCliTransaction(key, tx, sid ? {
    proof: tx.proof, status: 'approved', handoff: seal(config.key, 'cli-handoff:' + key, cliBearer(config, sid)),
  } : { proof: tx.proof, status: 'failed' }, handoffTtl)
  return cliPage(res, saved && !!sid)
}

export async function pollCli(req: MedusaRequest, res: MedusaResponse, config: IamConfig) {
  const { poll_id, poll_secret } = (req.body ?? {}) as Partial<CliLoginStart>
  const reply = (result: CliLoginResult) => res.json(result)
  const expired = () => reply({ status: 'expired', message: 'Login expired. Run d4u login again.' })
  const failed = () => reply({ status: 'failed', message: 'IAM login failed. Check your staff access and run d4u login.' })
  if (typeof poll_id !== 'string' || typeof poll_secret !== 'string' ||
    !tokenPattern.test(poll_id) || !tokenPattern.test(poll_secret)) return expired()
  const key = transactionKey(config, sha256(poll_id))
  const tx = await readCliTransaction(key)
  if (!timingSafeEqual(Buffer.from(proof(poll_id, poll_secret)), Buffer.from(tx?.proof ?? '0'.repeat(64))) || !tx)
    return expired()
  if (tx.status === 'pending') return reply({ status: 'pending' })
  if (!await changeCliTransaction(key, tx, undefined)) return expired()
  if (tx.status === 'failed') return failed()
  const access_token = open(config.key, 'cli-handoff:' + key, tx.handoff)
  const identity = await cliIdentity(config, access_token)
  if (!identity) return failed()
  noteAuditActor(req,identity.user)
  return reply({ status: 'approved', access_token, ...identity })
}

export async function logoutCli(req: MedusaRequest, res: MedusaResponse, config: IamConfig) {
  const sid = bearerSid(config, cliAuthorization(req))
  if (!sid) return res.status(401).json({ message: 'Run d4u login' })
  // Revoke only this local session, not other cookies with the same upstream IAM session.
  const result = await pool().query(`UPDATE d4u_staff_iam_session SET ${eraseTokens},revoked_reason='logout'
    WHERE session_token_hash=$1 AND issuer=$2 AND client_id=$3 AND revoked_at IS NULL RETURNING user_id`,
    [sha256(sid), config.issuer, config.clientId])
  if (result.rows[0]) noteAuditActor(req,result.rows[0])
  return res.json({ logged_out: true })
}
