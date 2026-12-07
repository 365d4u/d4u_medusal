import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { MedusaError } from '@medusajs/framework/utils'
import { database, equal, seal } from '../modules/payment-shared/security'

const KEY = 'settings:payment-connections'
const versionKey = (revision: number) => `${KEY}:version:${revision}`
type Environment = 'sandbox' | 'production'
export type Connections = {
  revision: number
  paypal: { enabled: boolean; environment: Environment; app_name: string; client_id: string; client_secret: string; webhook_id: string }
  ocean: { enabled: boolean; environment: Environment; account: string; terminal: string; secure_code: string; public_key: string }
  applepay: { enabled: boolean; terminal: string; secure_code: string }
}
const invalid = (message: string) => new MedusaError(MedusaError.Types.INVALID_DATA, message)
export function environmentConnections(env: NodeJS.ProcessEnv = process.env): Connections {
  return {
    revision: 0,
    paypal: { enabled: env.PAYPAL_ENABLED === 'true', environment: env.PAYPAL_ENVIRONMENT === 'production' ? 'production' : 'sandbox', app_name: env.PAYPAL_APP_NAME || '', client_id: env.PAYPAL_CLIENT_ID || '', client_secret: env.PAYPAL_CLIENT_SECRET || '', webhook_id: env.PAYPAL_WEBHOOK_ID || '' },
    ocean: { enabled: env.OCEAN_ENABLED === 'true', environment: env.OCEAN_ENVIRONMENT === 'production' ? 'production' : 'sandbox', account: env.OCEAN_ACCOUNT || '', terminal: env.OCEAN_TERMINAL || '', secure_code: env.OCEAN_SECURE_CODE || '', public_key: env.OCEAN_PUBLIC_KEY || '' },
    // Snapshot the legacy fallback once; subsequent Apple Pay edits are independent.
    applepay: { enabled: env.OCEAN_ENABLED === 'true' && env.APPLEPAY_ENABLED === 'true', terminal: env.OCEAN_APPLEPAY_TERMINAL || env.OCEAN_TERMINAL || '', secure_code: env.OCEAN_APPLEPAY_SECURE_CODE || env.OCEAN_SECURE_CODE || '' },
  }
}
function encryptionKey(secret = process.env.COOKIE_SECRET) {
  if (!secret) throw new Error('Payment configuration encryption key is unavailable')
  return createHash('sha256').update('d4u-payment-connections-v1\0' + secret).digest()
}
export function encryptConnections(value: Connections, secret?: string) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey(secret), iv)
  cipher.setAAD(Buffer.from(versionKey(value.revision)))
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return { revision: value.revision, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }
}
export function decryptConnections(value: any, secret?: string): Connections {
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(secret), Buffer.from(value.iv, 'base64'))
    decipher.setAAD(Buffer.from(versionKey(value.revision)))
    decipher.setAuthTag(Buffer.from(value.tag, 'base64'))
    const result = JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]).toString('utf8'))
    if (result.revision !== value.revision) throw new Error('revision')
    return result
  } catch { throw new Error('Unable to decrypt payment configuration') }
}
async function record(client: any, key: string) {
  return (await client.query('SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL', [key])).rows[0]?.payload
}
export async function paymentConnections(url = process.env.DATABASE_URL!, revision?: number, secret?: string): Promise<Connections> {
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) throw invalid('Invalid payment configuration version.')
  const db = database(url)
  const current = revision === undefined ? await record(db, KEY) : { revision }
  if (!current) return environmentConnections()
  const snapshot = await record(db, versionKey(current.revision))
  if (!snapshot) {
    if (current.revision === 0 && !await record(db, KEY)) return environmentConnections()
    throw new Error('Payment configuration version is unavailable')
  }
  return decryptConnections(snapshot, secret)
}
export function redactConnections(value: Connections) {
  const { client_secret, ...paypal } = value.paypal
  const { secure_code: oceanSecret, ...ocean } = value.ocean
  const { secure_code: appleSecret, ...applepay } = value.applepay
  return { revision: value.revision, paypal: { ...paypal, client_secret_configured: !!client_secret }, ocean: { ...ocean, secure_code_configured: !!oceanSecret }, applepay: { ...applepay, secure_code_configured: !!appleSecret } }
}
export function validateConnections(input: any, before: Connections): Connections {
  if (!input || input.revision !== before.revision) throw invalid('Payment connections changed. Reload before saving.')
  const next = structuredClone(before)
  for (const group of ['paypal', 'ocean', 'applepay'] as const) {
    const patch = input[group]
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || typeof patch.enabled !== 'boolean') throw invalid(`Invalid ${group} settings.`)
    next[group].enabled = patch.enabled
    for (const field of Object.keys(before[group]).filter(key => key !== 'enabled')) {
      if (!(field in patch)) continue
      const value = patch[field]
      if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u001f\u007f]/.test(value)) throw invalid(`Invalid ${group} ${field}.`)
      if (field === 'environment' && !['sandbox', 'production'].includes(value)) throw invalid('Select Sandbox or Production.')
      // Secret inputs are write-only. Empty means keep the saved value.
      if (['client_secret', 'secure_code'].includes(field) && !value.trim()) continue
      ;(next[group] as any)[field] = value.trim()
    }
  }
  for (const [group, fields] of [['paypal', ['client_id', 'client_secret', 'webhook_id']], ['ocean', ['account', 'terminal', 'secure_code']], ['applepay', ['terminal', 'secure_code']]] as const) {
    if (next[group].enabled && fields.some(field => !(next[group] as any)[field])) throw invalid(`Complete the required ${group} credentials before enabling it.`)
  }
  if (next.applepay.enabled && !next.ocean.account) throw invalid('Ocean Apple Pay requires the shared Ocean account.')
  next.revision++
  return next
}
export async function savePaymentConnections(input: unknown, actor: string) {
  const client = await database(process.env.DATABASE_URL!).connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [KEY])
    const current = await record(client, KEY)
    const before = current ? decryptConnections(await record(client, versionKey(current.revision))) : environmentConnections()
    const next = validateConnections(input, before)
    const insert = async (key: string, payload: any) => client.query('INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())', ['payment_config_' + randomUUID(), key, JSON.stringify(payload)])
    if (!current) await insert(versionKey(0), encryptConnections(before))
    await insert(versionKey(next.revision), encryptConnections(next))
    await client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=EXCLUDED.payload,updated_at=now()`, ['payment_config_' + randomUUID(), KEY, JSON.stringify({ revision: next.revision })])
    // Audit field names only: no plaintext secrets or secret-derived fingerprints.
    const changed = Object.keys(before).filter(key => key !== 'revision').flatMap(group => Object.keys(before[group]).filter(field => before[group][field] !== next[group][field]).map(field => `${group}.${field}`))
    await insert('admin-event:' + randomUUID(), { actor, subject: KEY, revision: next.revision, changed, at: new Date().toISOString() })
    await client.query('COMMIT')
    return redactConnections(next)
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}
export function connectionAvailability(value: Connections) {
  return { pp_paypal_paypal: value.paypal.enabled, pp_oceanpayment_oceanpayment: value.ocean.enabled, 'pp_oceanpayment-applepay_oceanpayment': value.applepay.enabled }
}
// Every operation receives its own immutable options. Never mutate a singleton
// provider's credentials while another request might be using them.
export async function configuredPaymentOptions<T extends { database_url: string; session_secret: string; runtime_config?: boolean }>(kind: 'paypal' | 'ocean' | 'applepay', base: T, data?: Record<string, unknown>, initiate = false): Promise<T & { config_revision?: string }> {
  if (!base.runtime_config) return base
  let revision: number | undefined
  if (!initiate && data) {
    const binding = data.binding as Record<string, string>
    if (!binding || !equal(String(data.seal || ''), seal(binding, base.session_secret))) throw new Error('Invalid payment session binding')
    revision = binding.config_revision === undefined ? 0 : Number(binding.config_revision)
  }
  const saved = await paymentConnections(base.database_url, revision, base.session_secret)
  if (initiate && !saved[kind].enabled) throw invalid('This payment connection is disabled. Please choose another method.')
  const values = kind === 'paypal' ? saved.paypal : { ...saved.ocean, applepay_terminal: saved.applepay.terminal, applepay_secure_code: saved.applepay.secure_code }
  return { ...base, ...values, config_revision: String(saved.revision) }
}
