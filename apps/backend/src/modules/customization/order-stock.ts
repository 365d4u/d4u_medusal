import type { OrderCommand } from '../../shared/contracts'
import type { Connection, Row } from './store'

// Test the exact package on writes. For readiness, one unit or an entire
// component reservation suffices as a witness. Smaller partial quantities
// only relax the stock checks, except at an exact reservation boundary.
export async function executableLines(
  db: Connection,
  row: Row,
  cmd?: Extract<OrderCommand, { action: 'fulfill' }>,
) {
  const requested = cmd
    ? 'SELECT id,quantity,$4::text AS location FROM jsonb_to_recordset($3) AS x(id text,quantity numeric)'
    : `SELECT DISTINCT i.item_id AS id,x.quantity,r.location_id AS location
       FROM order_item i JOIN order_line_item l ON l.id=i.item_id
       JOIN reservation_item r ON r.line_item_id=i.item_id AND r.deleted_at IS NULL
       LEFT JOIN product_variant_inventory_item m ON m.variant_id=l.variant_id AND m.inventory_item_id=r.inventory_item_id
         AND m.deleted_at IS NULL
       CROSS JOIN LATERAL (VALUES (1::numeric),(r.quantity/nullif(coalesce(m.required_quantity,1),0))) x(quantity)
       WHERE i.order_id=$1 AND i.version=$2 AND i.deleted_at IS NULL AND x.quantity>=1 AND x.quantity=trunc(x.quantity)`
  const { rows } = await db.query(
    `WITH requested AS (${requested})
    SELECT i.item_id,max(r.created_at) AS reserved_at FROM requested x
    JOIN order_item i ON i.item_id=x.id AND i.order_id=$1 AND i.version=$2 AND i.deleted_at IS NULL
    JOIN order_line_item l ON l.id=i.item_id AND l.deleted_at IS NULL AND l.requires_shipping
    JOIN reservation_item r ON r.line_item_id=l.id AND r.deleted_at IS NULL
    LEFT JOIN product_variant_inventory_item m ON m.variant_id=l.variant_id AND m.inventory_item_id=r.inventory_item_id
      AND m.deleted_at IS NULL
    LEFT JOIN inventory_level v ON v.inventory_item_id=r.inventory_item_id AND v.location_id=r.location_id AND v.deleted_at IS NULL
    WHERE x.quantity<=i.quantity-i.fulfilled_quantity-i.written_off_quantity
    GROUP BY i.item_id,l.variant_id,x.quantity,x.location
    HAVING bool_and(r.location_id=x.location AND r.quantity>=x.quantity*coalesce(m.required_quantity,1)
      AND (l.variant_id IS NULL OR m.inventory_item_id IS NOT NULL) AND v.id IS NOT NULL
      AND v.stocked_quantity>=v.reserved_quantity AND v.reserved_quantity>=r.quantity
      -- Medusa adjusts stock before reducing a partial reservation. Its subsequent
      -- update requires nonnegative available stock at that intermediate point.
      AND (r.allow_backorder OR r.quantity=x.quantity*coalesce(m.required_quantity,1)
        OR v.stocked_quantity-v.reserved_quantity>=x.quantity*coalesce(m.required_quantity,1)))
      AND count(*)=count(DISTINCT r.inventory_item_id)
      AND (l.variant_id IS NULL OR count(*)=(SELECT count(*) FROM product_variant_inventory_item m
        WHERE m.variant_id=l.variant_id AND m.deleted_at IS NULL))`,
    [row.id, row.native_version, ...(cmd ? [JSON.stringify(cmd.items), cmd.location_id] : [])],
  )
  return rows
}

export async function availableStockSince(db: Connection, row: Row) {
  const lines = await executableLines(db, row)
  return lines.length ? Math.min(...lines.map((line) => new Date(line.reserved_at).getTime())) : null
}
