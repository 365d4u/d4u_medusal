import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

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

function baseUrl(value: string) {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw new Error('Use an HTTPS API URL, or localhost for testing')
  return url.href.replace(/\/+$/, '')
}

export function configure(url?: string, token?: string) {
  if (!url || !token?.trim()) throw new Error('Provide --url and --token')
  mkdirSync(home, { mode: 0o700, recursive: true })
  saveJson(configFile, { url: baseUrl(url), token: token.trim() })
}

function config() {
  const file = existsSync(configFile) ? readJson(configFile) : {}
  const url = process.env.D4U_API_URL || file.url
  const token = process.env.D4U_CATALOG_TOKEN || file.token
  return { url: url ? baseUrl(url) : '', token: token?.trim() || '' }
}

export const asJson = process.argv.includes('--json')
export function output(value: unknown, human?: () => void) {
  if (asJson) console.log(JSON.stringify(value))
  else if (human) human()
  else console.log(JSON.stringify(value, null, 2))
}

export function showConfig() {
  const { url, token } = config()
  output({ url, token_configured: Boolean(token), config_file: configFile })
}

export function api(optional = false) {
  const { url, token } = config()
  if ((!token || !url) && !optional) throw new Error('Run d4u config set --url <api_url> --token <token> first')
  return {
    url, configured: Boolean(token && url),
    async request<T>(path: string, data?: unknown): Promise<T> {
      const response = await fetch(url + '/admin/catalog-cli/' + path, {
        method: data === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: data === undefined ? undefined : JSON.stringify(data),
        redirect: 'error', signal: AbortSignal.timeout(120_000),
      })
      const payload = await response.json().catch(() => null) as { message?: string } | null
      if (!response.ok || !payload) {
        const message = String(payload?.message || 'Invalid API response').replaceAll(token, '[redacted]')
        throw new Error(path.split('?')[0] + ' HTTP ' + response.status + ' ' + message)
      }
      return payload as T
    },
  }
}
export type Api = ReturnType<typeof api>
