import { Client } from 'pg'
import { isShuttingDown, registerShutdownHook } from './graceful-shutdown'

const channel = 'd4u_invoice_payment'
type Subscription = { changed: () => void; disconnected: () => void }
type Listener = {
  ready: Promise<void>
  subscriptions: Map<string, Set<Subscription>>
  close: () => Promise<void>
}
let listener: Listener | undefined

function connect(databaseUrl: string): Listener {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000, keepAlive: true })
  const subscriptions = new Map<string, Set<Subscription>>()
  let closing: Promise<void> | undefined

  function close(): Promise<void> {
    if (closing) return closing
    if (listener === connection) listener = undefined
    // Close existing streams so EventSource reconnects and receives a fresh snapshot.
    for (const group of subscriptions.values()) for (const sub of group) sub.disconnected()
    subscriptions.clear()
    closing = Promise.resolve().then(() => client.end()).catch(() => {})
    return closing
  }

  function disconnect() {
    void close()
  }

  const connection: Listener = {
    subscriptions,
    close,
    ready: client.connect().then(async () => { await client.query(`LISTEN ${channel}`) }).catch(error => {
      disconnect()
      throw error
    }),
  }

  client.on('error', disconnect)
  client.on('end', disconnect)
  client.on('notification', ({ channel: source, payload }) => {
    if (source !== channel || !payload) return
    for (const sub of subscriptions.get(payload) ?? []) sub.changed()
  })

  registerShutdownHook('invoice-payment-events-listener', () => closeInvoicePaymentListener(), { phase: 'listeners' })
  return connection
}

export async function closeInvoicePaymentListener(): Promise<void> {
  const current = listener
  if (!current) return
  await current.close()
}

export async function subscribeToInvoicePayment(databaseUrl: string, collectionId: string, subscription: Subscription) {
  if (isShuttingDown()) throw new Error('Invoice payment connection closed')
  const connection = listener ??= connect(databaseUrl)
  await connection.ready
  if (listener !== connection || isShuttingDown()) {
    if (listener === connection) void connection.close()
    throw new Error('Invoice payment connection closed')
  }

  const group = connection.subscriptions.get(collectionId) ?? new Set<Subscription>()
  group.add(subscription)
  connection.subscriptions.set(collectionId, group)
  return () => {
    if (group.delete(subscription) && !group.size) {
      connection.subscriptions.delete(collectionId)
      if (!connection.subscriptions.size && listener === connection) {
        void connection.close()
      }
    }
  }
}
