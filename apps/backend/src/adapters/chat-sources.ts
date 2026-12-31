import { accountDatabase, type AccountDatabase } from '../modules/customer-account/database'
import { database } from '../modules/payment-shared/security'
import { validCrmId } from '../modules/customer-account/chat-owner'
import { Pool } from 'pg'
import { AccountError } from '../modules/customer-account/errors'
import type { Connection } from '../modules/customization/store'
import { chatDbPhase, chatFailure, chatPoolError, chatStep } from './chat-diagnostics'
import { loadChatArchive } from './chat-archive'
import { registerShutdownHook } from '../lib/graceful-shutdown'

export type ChatAccount = { id: string; email: string; family: string; secret: string; audience?: 'customer' | 'staff-preview' }
export type ChatSources = {
  directory?: AccountDatabase
  crmId: (email: string) => Promise<string | null>
  crm: Connection
  workspace: string
  loadArchive?: typeof loadChatArchive
}

const pools = new Map<string,Pool>()
const opening = new WeakMap<Pool,Promise<void>>()
const unavailable = () => new AccountError(503, 'CHAT_UNAVAILABLE')

export async function closeChatSourcePools(): Promise<void> {
  const entries = [...pools.values()]
  pools.clear()
  await Promise.allSettled(entries.map(pool => pool.end().catch(() => {})))
}

// Only the authenticated mailbox is sent to the fixed Flow service endpoint.
export async function flowCrmId(email: string, request: typeof fetch = fetch) {
  const token = process.env.FLOW_STUDIO_ORDERS_TOKEN?.trim()
  if (!token || !/^[A-Za-z0-9_-]{43,128}$/.test(token)) {
    chatFailure(null,'configuration')
    throw unavailable()
  }
  try {
    const response = await request('https://flow.365d4u.cn/api/integrations/storefront/crm-id', {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({email}),
    })
    if (response.status !== 200) {
      chatFailure(null,'origin_status',response.status)
      await response.body?.cancel()
      if (response.status === 409) throw new AccountError(409,'CHAT_ACCOUNT_CONFLICT')
      if (response.status === 429) {
        const header = response.headers.get('retry-after')?.trim() ?? ''
        const seconds = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000)
        throw new AccountError(429,'RATE_LIMITED',Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 60)
      }
      throw unavailable()
    }
    chatStep('flow_response')
    const {crm_id: id} = await response.json()
    if (id === null) return null
    if (!validCrmId(id)) {
      chatFailure(null,'invalid_id')
      throw unavailable()
    }
    return id
  } catch (error) {
    chatFailure(error)
    if (error instanceof AccountError) throw error
    throw unavailable()
  }
}

function readSource(): Connection {
  const variable = 'ACCOUNT_CHAT_CRM_READ_URL'
  const url = process.env[variable]
  const cert = process.env.ACCOUNT_CHAT_CRM_CA_BASE64
  const servername = process.env.ACCOUNT_CHAT_CRM_TLS_NAME
  if (!url || !cert || !servername) throw unavailable()
  const target = new URL(url)
  if (target.protocol !== 'postgresql:' || target.pathname !== '/crm_db' || target.search || target.hash) throw unavailable()
  let pool = pools.get(variable)
  if (!pool) {
    pool = new Pool({
      ssl: { ca: Buffer.from(cert, 'base64').toString('utf8'), servername, rejectUnauthorized: true },
      connectionString: url, max: 3, connectionTimeoutMillis: 3000, idleTimeoutMillis: 60_000, keepAlive: true,
      options: '-c default_transaction_read_only=on -c statement_timeout=4000 -c lock_timeout=750',
      application_name: 'storefront-chat-history',
    })
    pool.on('error', error => chatPoolError('idle',error))
    pools.set(variable,pool)
    registerShutdownHook('chat-sources-pg-pools', () => closeChatSourcePools(), { phase: 'resources' })
  }
  const reader = pool
  // Overlap a cold TLS handshake with the owner lookup. Do not hold a connection
  // while waiting for Flow or issue SQL before resolving the authenticated owner.
  let ready = opening.get(reader)
  if (!ready && reader.totalCount === 0) {
    ready = reader.connect().then(client => client.release())
    opening.set(reader,ready)
    const clear = () => { opening.delete(reader) }
    void ready.then(clear,clear)
  }
  return {
    async query(sql, params) {
      chatDbPhase('connect')
      if (ready) await ready
      const client = await reader.connect()
      let discard = false
      try {
        chatDbPhase('begin')
        await client.query('BEGIN READ ONLY')
        chatDbPhase('query')
        return await client.query(sql,params)
      } catch (error) {
        chatFailure(error)
        throw error
      } finally {
        chatDbPhase('rollback')
        try { await client.query('ROLLBACK') } catch (error) {
          discard = true
          chatPoolError('rollback',error)
        }
        client.release(discard)
      }
    },
  }
}

export function configuredChatSources(): ChatSources {
  const workspace = process.env.ACCOUNT_CHAT_WORKSPACE_ID
  if (!workspace || !/^[1-9]\d*$/.test(workspace)) throw unavailable()
  return {
    workspace,
    directory: accountDatabase(database(process.env.DATABASE_URL!)),
    crmId: flowCrmId,
    crm: readSource(),
    loadArchive: loadChatArchive,
  }
}
