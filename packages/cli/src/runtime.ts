import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'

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

export function configure(url?: string) {
  if (!url) throw new Error('Provide --url')
  mkdirSync(home, { mode: 0o700, recursive: true })
  saveJson(configFile, { url: baseUrl(url) })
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

const loginHint = '请运行 d4u login 登录 365D IAM'
const authPath = '/auth/staff/iam/cli/'
class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function request<T>(url: string, path: string, data?: unknown, token?: string, timeout = 120000): Promise<T> {
  const response = await fetch(url + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { ...(token && { Authorization: 'Bearer ' + token }), 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
    redirect: 'error', signal: AbortSignal.timeout(timeout),
  })
  const payload = await response.json().catch(() => null) as { message?: string; permission?: string } | null
  if (!response.ok || !payload) {
    let message = String(payload?.message || 'Invalid API response')
    if (response.status === 401) message = loginHint
    if (response.status === 403) {
      const permission = payload?.permission || (path.startsWith('/admin/catalog-cli/') && !path.endsWith('/whoami') ? 'products' : '')
      if (permission && !message.includes(permission)) message += ' (缺少权限 ' + permission + ')'
    }
    if (token) message = message.replaceAll(token, '[redacted]')
    throw new ApiError(response.status, path.split('?')[0] + ' HTTP ' + response.status + ' ' + message)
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

export function api(optional = false) {
  const { url, token } = credentials()
  if (!token && !optional) throw new Error(loginHint)
  return {
    url, configured: Boolean(token),
    request: <T>(path: string, data?: unknown) => request<T>(url, '/admin/catalog-cli/' + path, data, token),
  }
}
export type Api = ReturnType<typeof api>
