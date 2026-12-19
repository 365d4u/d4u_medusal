import { Client } from 'pg'

const channel = 'd4u_invoice_payment'
type Subscription = { changed: () => void; disconnected: () => void }
type Listener = { ready: Promise<void>; subscriptions: Map<string, Set<Subscription>> }
let listener: Listener | undefined

function connect(databaseUrl: string): Listener {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000, keepAlive: true })
  const subscriptions = new Map<string, Set<Subscription>>()
  const connection: Listener = {
    subscriptions,
    ready: client.connect().then(async () => { await client.query(`LISTEN ${channel}`) }).catch(error => {
      disconnect()
      throw error
    }),
  }

  function disconnect() {
    if (listener !== connection) return
    listener = undefined
    // Close existing streams so EventSource reconnects and receives a fresh snapshot.
    for (const group of subscriptions.values()) for (const sub of group) sub.disconnected()
    subscriptions.clear()
    void client.end().catch(() => {})
  }

  client.on('error', disconnect)
  client.on('end', disconnect)
  client.on('notification', ({ channel: source, payload }) => {
    if (source !== channel || !payload) return
    for (const sub of subscriptions.get(payload) ?? []) sub.changed()
  })

  return connection
}

export async function subscribeToInvoicePayment(databaseUrl: string, collectionId: string, subscription: Subscription) {
  const connection = listener ??= connect(databaseUrl)
  await connection.ready
  if (listener !== connection) throw new Error('Invoice payment connection closed')

  const group = connection.subscriptions.get(collectionId) ?? new Set<Subscription>()
  group.add(subscription)
  connection.subscriptions.set(collectionId, group)
  return () => {
    if (group.delete(subscription) && !group.size) connection.subscriptions.delete(collectionId)
  }
}
