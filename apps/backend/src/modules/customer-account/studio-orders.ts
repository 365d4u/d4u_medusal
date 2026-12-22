import { orderKey } from '../../adapters/flow-studio-orders'
import type { Connection } from '../customization/store'
import type { StudioOrder } from '../../shared/contracts/studio-order'

// Check all local orders (including drafts) independently of order-center pagination.
export async function excludeLocalCustomOrders<T extends StudioOrder>(db: Connection, customerId: string, studio: T[]) {
  if (!studio.length) return []
  const { rows } = await db.query<{ order_no: string }>(`SELECT order_no FROM d4u_custom_order
    WHERE customer_id=$1 AND deleted_at IS NULL`, [customerId])
  const localNumbers = new Set(rows.map(row => orderKey(row.order_no)))
  return studio.filter(order => !localNumbers.has(order.order_no))
}
