import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { checkApiVersion, cliHeaders, UpgradeRequired } from './version'

export function readJson(file: string) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    throw new Error('Cannot read JSON: ' + file)
  }
}

export function saveJson(file: string, data: unknown) {
  const temp = file + '.' + randomUUID()
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  renameSync(temp, file)
}

const home = join(homedir(), '.d4u')
const configFile = join(home, 'config.json')
const credentialsFile = join(home, 'credentials.json')

function baseUrl(value: string) {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw new Error('Use an HTTPS API URL, or localhost for testing')
  return url.href.replace(/\/+$/, '')
}

export function readConfig(): Record<string, unknown> {
  if (!existsSync(configFile)) return {}
  const data = readJson(configFile)
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {}
}

export function payShortDefault(): boolean {
  const cfg = readConfig()
  if (cfg['pay.short'] === true) return true
  const pay = cfg.pay
  return Boolean(pay && typeof pay === 'object' && !Array.isArray(pay) && (pay as Record<string, unknown>).short === true)
}

export function configure(url?: string) {
  if (!url) throw new Error('Provide --url')
  mkdirSync(home, { mode: 0o700, recursive: true })
  const existing = existsSync(configFile) ? readConfig() : {}
  saveJson(configFile, { ...existing, url: baseUrl(url) })
}

export function apiUrl(override?: string): string {
  return baseUrl(override || process.env.D4U_API_URL ||
    (existsSync(configFile) && readJson(configFile).url) || 'https://madmin.365d4u.com')
}

export function saveCredentials(url: string, access_token: string, expires_at: string) {
  mkdirSync(home, { mode: 0o700, recursive: true })
  saveJson(credentialsFile, { url, access_token, expires_at })
}

function credentials() {
  const url = apiUrl()
  const saved = existsSync(credentialsFile) ? readJson(credentialsFile) : undefined
  // Never forward a saved bearer after switching the API environment.
  const token: string = process.env.D4U_TOKEN?.trim() || (saved?.url === url && saved.access_token) || ''
  return { url, token }
}

export const asJson = process.argv.includes('--json')
export function output(value: unknown, human?: () => void) {
  if (asJson) console.log(JSON.stringify(value))
  else if (human) human()
  else console.log(JSON.stringify(value, null, 2))
}

export function showConfig() {
  const { url, token } = credentials()
  output({ url, token_configured: Boolean(token), config_file: configFile })
}

export function sanitizeDiagnostic(text: string, token?: string): string {
  let result = text
  if (token) result = result.replaceAll(token, '[redacted]')
  return result
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\bAuthorization\s*:\s*[^\r\n]+/gi, 'Authorization: [redacted]')
    .replace(/pt_[A-Za-z0-9_-]{43}/g, '[redacted]')
    .replace(/(\/pay\/)[^/?#\s"'`]+/gi, '$1[redacted]')
    .replace(/(\/payit\/\d+\/)[^/?#\s"'`]+/gi, '$1[redacted]')
    .replace(/([?&])(email|token|access_token|card_token|provider_token|ref|rt|return_ref)=([^&#\s"'`]*)/gi, '$1$2=[redacted]')
}

function payPermissionFallback(path: string, data?: unknown): string {
  const clean = path.split('?')[0].replace(/\/+$/, '')
  if (clean === '/admin/catalog-cli/pay/invoices') {
    return data !== undefined ? 'pay-cli-create' : 'pay-cli-read'
  }
  if (/^\/admin\/catalog-cli\/pay\/invoices\/[^/]+\/(?:resend|void)$/.test(clean)) {
    return 'pay-cli-manage'
  }
  if (/^\/admin\/catalog-cli\/pay\/invoices\/[^/]+\/link$/.test(clean)) {
    return (data as { short?: unknown } | undefined)?.short === true ? 'pay-cli-create' : 'pay-cli-read'
  }
  return 'pay-cli-read'
}

const loginHint = '请运行 d4u login 登录 365D IAM'
let command: string
// bin.ts calls this only after an exact match against the command registry.
export function setCommand(key: string) { command = key }
const authPath = '/auth/staff/iam/cli/'
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly details: Record<string, unknown> = {}) { super(message) }
}

export interface RequestExtraOptions {
  idempotencyKey?: string
}

async function request<T>(
  url: string,
  path: string,
  data?: unknown,
  token?: string,
  timeout = 120000,
  signal?: AbortSignal,
  readOnly = false,
  method?: 'GET'|'POST'|'PUT'|'DELETE',
  extra?: RequestExtraOptions,
): Promise<T> {
  const deadline = AbortSignal.timeout(timeout)
  const actorModePath = path.startsWith('/admin/catalog-cli/tracking/') || path.startsWith('/admin/catalog-cli/pay/')
  const response = await fetch(url + path, {
    method: method ?? (data === undefined ? 'GET' : 'POST'),
    headers: {
      ...cliHeaders,
      'X-D4U-CLI-Command': command,
      ...(actorModePath && process.env.D4U_ACTOR_MODE === 'ai' && { 'x-d4u-actor-mode': 'ai' }),
      ...(extra?.idempotencyKey && { 'Idempotency-Key': extra.idempotencyKey }),
      ...(token && { Authorization: 'Bearer ' + token }),
      'Content-Type': 'application/json',
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  })
  const raw = await response.json().catch(() => null)
  const payload = readOnly && raw ? safeRead(raw, token!) : raw
  if (path !== authPath + 'logout') checkApiVersion(response, payload)
  if (!response.ok || !payload) {
    const domain = path.split('/')[3]
    const fallback = ['landing','storefront','catalog'].includes(domain) ? ''
      : domain === 'pay' ? payPermissionFallback(path, data)
      : domain === 'tracking' ? 'tracking / tracking-manage'
      : domain === 'high-custom-pins' ? 'content-read / category-edit / category-publish'
      : domain === 'banners' ? 'store-settings / store-settings-edit'
      : domain === 'reviews' ? 'reviews'
      : path === '/admin/catalog-cli/products/publish' ? 'products and products-publish' : 'products'
    let message = readOnly ? '查询失败，请检查参数和服务端版本' : String(payload?.message || 'Invalid API response')
    if (response.status === 401) message = loginHint
    if (readOnly && response.status === 404) message = '未找到记录，请检查 ID、handle 或服务端版本'
    if (readOnly && response.status === 403) message = '请联系管理员开通权限 (' + fallback + ')'
    if (!readOnly && response.status === 403) {
      const permission = payload?.permission || (path.startsWith('/admin/catalog-cli/') && domain !== 'whoami' ? fallback : '')
      if (permission && !message.includes(permission)) message += ' (缺少权限 ' + permission + ')'
    }
    message = sanitizeDiagnostic(message, token)
    const details = payload && typeof payload === 'object' ? JSON.parse(JSON.stringify(payload), (_, value) =>
      token && typeof value === 'string' ? value.replaceAll(token, '[redacted]') : value) : {}
    throw new ApiError(response.status, sanitizeDiagnostic(path.split('?')[0], token) + ' HTTP ' + response.status + ' ' + message, details)
  }
  return payload as T
}

// Login calls must never include the credentials of an earlier session.
export function loginRequest<T>(url: string, step: 'start' | 'poll', data: unknown, timeout?: number) {
  return request<T>(url, authPath + step, data, undefined, timeout)
}

export async function logout() {
  const { url, token } = credentials()
  if (!token) throw new Error(loginHint)
  try {
    await request(url, authPath + 'logout', {}, token)
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error
    forget()
    throw error
  }
  forget()
  output({ logged_out: true }, () => console.log('已退出 365D4U CLI'))
  function forget() {
    if (!existsSync(credentialsFile)) return
    const saved = readJson(credentialsFile)
    if (saved.url === url && saved.access_token === token) rmSync(credentialsFile)
  }
}

// Never relay authentication fields, signed query strings or echoed credentials in read results.
function safeRead(raw: unknown, token: string) {
  return JSON.parse(JSON.stringify(raw, (key, value) => {
    if (/^upgrade_message$|token|cookie|authorization|secret|password|api[_-]?key|private[_-]?key|signature|credential/i.test(key) || key === token || (token.length >= 8 && key.includes(token))) return
    if (typeof value !== 'string') return value
    return value.replaceAll(token, '[redacted]')
      .replace(/(https?:\/\/)[^\s\/]+@/gi, '$1')
      .replace(/https?:\/\/[^\s?#]+\?[^\s]+/gi, url => /\?product_id=[\w-]+$/.test(url) ? url : url.split('?')[0])
      .replace(/\b(?:bearer\s+|(?:cookie|authorization|[\w-]*(?:token|secret|password|api[_-]?key))\s*[:=]\s*)[^\r\n]*/gi, '[redacted]')
  }))
}

export function api(optional = false) {
  const { url, token } = credentials()
  if (!token && !optional) throw new ApiError(401, loginHint)
  const batch = new AbortController()
  return {
    url, configured: Boolean(token), signal: batch.signal,
    get<T>(path: string) {
      if (!token) throw new Error(loginHint)
      return request<T>(url, '/admin/catalog-cli/' + path, undefined, token, undefined, batch.signal, true)
    },
    async request<T>(path: string, data?: unknown, method?: 'GET'|'POST'|'PUT'|'DELETE', extra?: RequestExtraOptions) {
      batch.signal.throwIfAborted()
      try {
        return await request<T>(url, '/admin/catalog-cli/' + path, data, token, undefined, batch.signal, false, method, extra)
      } catch (error) {
        if (error instanceof UpgradeRequired) batch.abort(error)
        throw error
      }
    },
  }
}
export type Api = ReturnType<typeof api>
