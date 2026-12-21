import { Pool } from 'pg'
import { AccountError } from '../modules/customer-account/errors'
import type { Connection } from '../modules/customization/store'

export type ChatAccount = { id: string; email: string; family: string; secret: string }
export type ChatSources = {
  crmId: (email: string) => Promise<string | null>
  crm: Connection
  workspace: string
}

const pools = new Map<string,Pool>()
const unavailable = () => new AccountError(503, 'CHAT_UNAVAILABLE')

// Only the authenticated mailbox is sent to the fixed Flow service endpoint.
export async function flowCrmId(email: string, request: typeof fetch = fetch) {
  const token = process.env.FLOW_STUDIO_ORDERS_TOKEN?.trim()
  if (!token || !/^[A-Za-z0-9_-]{43,128}$/.test(token)) throw unavailable()
  try {
    const response = await request('https://flow.365d4u.cn/api/integrations/storefront/crm-id', {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({email}),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      if (response.status === 409) throw new AccountError(409,'CHAT_ACCOUNT_CONFLICT')
      throw unavailable()
    }
    const {crm_id: id} = await response.json()
    if (id === null) return null
    if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > BigInt('9223372036854775807')) throw unavailable()
    return id
  } catch (error) {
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
      connectionString: url, max: 3, connectionTimeoutMillis: 3000, idleTimeoutMillis: 15000,
      options: '-c default_transaction_read_only=on -c statement_timeout=4000 -c lock_timeout=750',
      application_name: 'storefront-chat-history',
    })
    pool.on('error', () => console.warn('Chat history reader unavailable'))
    pools.set(variable,pool)
  }
  const reader = pool
  return {
    async query(sql, params) {
      const client = await reader.connect()
      let discard = false
      try {
        await client.query('BEGIN READ ONLY')
        return await client.query(sql,params)
      } finally {
        try { await client.query('ROLLBACK') } catch { discard = true }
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
    crmId: flowCrmId,
    crm: readSource(),
  }
}
