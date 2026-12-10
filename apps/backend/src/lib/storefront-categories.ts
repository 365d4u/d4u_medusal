import type { Connection } from '../modules/customization/store'

// UNION also terminates if imported category data contains a cycle.
export const highCustomTree = `high_custom(id) AS (
  SELECT id FROM product_category WHERE handle='high-custom' AND is_active AND deleted_at IS NULL
  UNION SELECT c.id FROM product_category c JOIN high_custom h ON c.parent_category_id=h.id
    WHERE c.is_active AND c.deleted_at IS NULL
)`

export async function highCustomProducts(db: Connection, ids: string[]) {
  const {rows} = await db.query(`WITH RECURSIVE ${highCustomTree}
    SELECT DISTINCT pc.product_id FROM product_category_product pc JOIN high_custom h ON h.id=pc.product_category_id
    WHERE pc.product_id=ANY($1::text[])`,[ids])
  return new Set<string>(rows.map(r=>r.product_id))
}
