import { Pool } from 'pg'
import { AccountError } from '../modules/customer-account/errors'
import type { Connection } from '../modules/customization/store'

export type ChatAccount = { id: string; email: string; family: string; secret: string }
export type ChatSources = {
  flow: Connection
  crm: Connection
  workspace: string
}

const pools = new Map<string,Pool>()
const unavailable = () => new AccountError(503, 'CHAT_UNAVAILABLE')

// Dedicated read roles only. The storefront database, user cookies and operator
// credentials are never used to connect to Flow or to the messaging replica.
function readSource(variable: string, database: string): Connection {
  const url = process.env[variable]
  if (!url || new URL(url).pathname !== '/' + database) throw unavailable()
  let pool = pools.get(variable)
  if (!pool) {
    pool = new Pool({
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
    flow: readSource('ACCOUNT_CHAT_FLOW_READ_URL','feishuorders'),
    crm: readSource('ACCOUNT_CHAT_CRM_READ_URL','crm_db'),
  }
}
