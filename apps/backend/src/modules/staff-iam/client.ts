import { z } from '@medusajs/framework/zod'
import type { IamConfig } from './config'

export class IamUnavailableError extends Error {
  constructor() { super('IAM service unavailable') }
}

const text = z.string().refine(s => !!s.trim())
const https = z.string().url().refine(s => new URL(s).protocol === 'https:')
const application = z.object({
  id: text, name: text, nameZh: z.string().nullable().optional(), url: https,
  logoUrl: https.nullable(), current: z.boolean(),
})
// Explicit projections keep IAM grants, administrator and extra upstream fields
// out of Medusa's authorization decisions and application-switcher responses.
const identity = z.object({
  subject: text, sessionId: text, clientId: text, authorizationMode: z.literal('application').optional(),
  expiresAt: z.string().datetime(), localSessionExpiresAt: z.string().datetime().optional(),
  scopes: z.array(z.string()),
  user: z.object({ name: z.string(), email: z.string().nullable(), image: z.string().nullable() }),
  upstreamIdentity: z.object({ provider: z.literal('feishu'), subject: text }).nullable(),
  applications: z.array(application).optional(),
})
export type Identity = z.infer<typeof identity>
const tokens = z.object({
  access_token: text, token_type: z.literal('Bearer'), expires_in: z.number().positive().finite(),
  refresh_token: text.optional(),
})
const metadata = z.object({
  issuer: text, code_challenge_methods_supported: z.array(z.string()),
  authorization_endpoint: text, token_endpoint: text, end_session_endpoint: text.optional(),
})
type Cached<T> = { value: T, until: number }
type Machine = Cached<string>

function deadline(headers: Headers) {
  const now = Date.now()
  for (const key of ['retry-after','x-retry-after']) {
    const value = headers.get(key)?.trim()
    if (!value) continue
    if (/^\d+$/.test(value)) {
      const time = now + Number(value) * 1000
      if (Number.isSafeInteger(time)) return time
    } else if (key === 'retry-after' && /^[A-Za-z]{3}, /.test(value) && Number.isFinite(Date.parse(value))) {
      return Math.max(now, Date.parse(value))
    }
  }
  return now + 60000
}

export function createClient(config: IamConfig) {
  const { origin, issuer, clientId, clientSecret, resource, redirect } = config
  const publicOrigin = new URL(issuer).origin
  const base = new URL(issuer).pathname.replace(/\/$/, '')
  let discovery: Cached<z.infer<typeof metadata>> | undefined
  let machine: Machine | undefined
  let grant: Promise<Machine> | undefined
  let grantRetry = 0, validateRetry = 0

  async function request(url: string, init: RequestInit = {}, rejected?: (res: Response) => void) {
    try {
      const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) })
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        rejected?.(res)
        throw new IamUnavailableError()
      }
      return await res.json()
    } catch { throw new IamUnavailableError() }
  }

  async function discover() {
    if (discovery && discovery.until > Date.now()) return discovery.value
    const result = metadata.safeParse(await request(origin + '/.well-known/openid-configuration'))
    if (!result.success || result.data.issuer !== issuer ||
      !result.data.code_challenge_methods_supported.includes('S256')) throw new IamUnavailableError()
    const value = result.data
    for (const endpoint of [value.authorization_endpoint, value.token_endpoint, value.end_session_endpoint]) {
      if (!endpoint) continue
      const url = URL.parse(endpoint)
      if (!url || url.origin !== publicOrigin || url.username || url.password || url.hash || url.search ||
          url.href !== endpoint || url.pathname.startsWith('//')) throw new IamUnavailableError()
    }
    discovery = { value, until: Date.now() + 300000 }
    return value
  }

  async function issue(params: Record<string,string>) {
    const service = params.grant_type === 'client_credentials'
    const endpoint = (await discover()).token_endpoint
    // Discovery publishes public URLs. Only backend calls use the configured private origin.
    let denied = false
    try {
      const result = tokens.safeParse(await request(origin + new URL(endpoint).pathname, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
      }, res => {
        if (service && res.status === 429) grantRetry = deadline(res.headers)
        denied = !service && res.status === 400
      }))
      if (!result.success) throw new IamUnavailableError()
      return result.data
    } catch {
      if (denied) return null
      throw new IamUnavailableError()
    }
  }

  async function serviceToken() {
    if (machine && Date.now() < machine.until) return machine
    if (grant) return grant
    if (Date.now() < grantRetry) throw new IamUnavailableError()
    grant = (async () => {
      const token = await issue({ grant_type: 'client_credentials', resource: config.internalResource,
        scope: 'iam:token:validate' })
      if (!token) throw new IamUnavailableError()
      machine = { value: token.access_token, until: Date.now() + Math.max(0, token.expires_in - 30) * 1000 }
      return machine
    })()
    try { return await grant } finally { grant = undefined }
  }

  return {
    discover,
    exchange: (code: string, verifier: string) => issue({ grant_type: 'authorization_code',
      code, code_verifier: verifier, resource, redirect_uri: redirect }),
    refresh: (token: string) => issue({ grant_type: 'refresh_token', refresh_token: token, resource }),
    async validate(token: string, includeApplications = false) {
      if (Date.now() < validateRetry) throw new IamUnavailableError()
      const caller = await serviceToken()
      const result = z.object({ issuer: z.literal(issuer), data: identity.nullable() }).safeParse(
        await request(origin + base + '/iam/token/validate', {
          method: 'POST', headers: { authorization: 'Bearer ' + caller.value, 'content-type': 'application/json' },
          body: JSON.stringify({ token, resource, ...(includeApplications ? { includeApplications: true } : {}) }),
        }, res => {
          if (res.status === 401 && machine === caller) machine = undefined
          if (res.status === 429) validateRetry = Math.max(validateRetry, deadline(res.headers))
        }))
      if (!result.success) throw new IamUnavailableError()
      const data = result.data.data
      return data && data.clientId === clientId && Date.parse(data.expiresAt) > Date.now() ? data : null
    },
  }
}

let active: { config: IamConfig, client: ReturnType<typeof createClient> } | undefined
export function iamClient(config: IamConfig) {
  const prev = active?.config
  if (!active || !prev || prev.origin !== config.origin || prev.issuer !== config.issuer ||
    prev.resource !== config.resource || prev.internalResource !== config.internalResource ||
    prev.clientId !== config.clientId || prev.clientSecret !== config.clientSecret || prev.redirect !== config.redirect)
    active = { config, client: createClient(config) }
  return active.client
}
