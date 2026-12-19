import { randomUUID } from 'node:crypto'
import type { WishlistResult, WishlistUpdate } from '../../shared/contracts'
import type { Connection } from '../customization/store'

export function legacyFavorites(value: unknown) {
  const count = typeof value === 'string' || typeof value === 'number' ? Number(value) : 0
  return Number.isFinite(count) ? Math.max(0,Math.floor(count)) : 0
}

export function popularity(totalSales: unknown, favorites: number) {
  const sales = Number(totalSales)
  return Number.isFinite(sales) && sales > 0 ? sales : favorites
}

export async function favoriteCounts(db: Connection, ids: string[]) {
  const counts = new Map<string,number>()
  if (!ids.length) return counts
  const {rows} = await db.query(`SELECT product_id,historical_offset,wishlist_count
    FROM d4u_product_favorite_stat WHERE product_id = ANY($1::text[])`,[ids])
  for (const row of rows) counts.set(row.product_id,row.historical_offset + row.wishlist_count)
  return counts
}

// Caller holds a single transaction through membership, the counter and the response.
export async function updateWishlist(tx: Connection, customerId: string,
  {product_id:id,action='toggle'}: WishlistUpdate): Promise<WishlistResult | null> {
  // Keep removal available for an unpublished product, but never count a deleted one.
  const {rows:[product]} = await tx.query(`SELECT metadata#>'{legacy,favorites_count}' AS legacy
    FROM product WHERE id=$1 AND deleted_at IS NULL AND (status='published' OR $2='remove') FOR SHARE`,[id,action])
  if (!product) return null

  const key = 'wishlist:'+customerId
  await tx.query(`INSERT INTO d4u_content_record (id,key,payload) VALUES ($1,$2,'{"ids":[]}')
    ON CONFLICT (key) WHERE deleted_at IS NULL DO NOTHING`,['wish_'+randomUUID(),key])
  const {rows:[wishlist]} = await tx.query(`SELECT payload->'ids' AS ids FROM d4u_content_record
    WHERE key=$1 AND deleted_at IS NULL FOR UPDATE`,[key])
  const ids = new Set<string>(Array.isArray(wishlist.ids) ? wishlist.ids.filter(id=>typeof id==='string') : [])
  const before = ids.has(id)
  const saved = action === 'toggle' ? !before : action !== 'remove'
  const delta = Number(saved) - Number(before)

  // Count the pre-change state only on first use. The unique product key chooses
  // a single initializer even when different customers arrive simultaneously.
  await tx.query(`INSERT INTO d4u_product_favorite_stat (product_id,historical_offset,wishlist_count)
    SELECT $1,GREATEST(0,$2::integer-live.n),live.n FROM (
      SELECT count(*)::integer AS n FROM d4u_content_record
      WHERE key LIKE 'wishlist:%' AND deleted_at IS NULL
        AND jsonb_typeof(payload->'ids')='array' AND payload->'ids' ? $1
    ) live WHERE NOT EXISTS (SELECT 1 FROM d4u_product_favorite_stat WHERE product_id=$1)
    ON CONFLICT (product_id) DO NOTHING`,[id,legacyFavorites(product.legacy)])

  if (delta) {
    if (saved) ids.add(id)
    else ids.delete(id)
    await tx.query(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{ids}',$2::jsonb),updated_at=now()
      WHERE key=$1 AND deleted_at IS NULL`,[key,JSON.stringify([...ids])])
  }
  const {rows:[stat]} = await tx.query(`UPDATE d4u_product_favorite_stat
    SET wishlist_count=GREATEST(0,wishlist_count+$2),updated_at=now()
    WHERE product_id=$1 RETURNING historical_offset,wishlist_count`,[id,delta])
  return {ids:[...ids],saved,favorites_count:stat.historical_offset+stat.wishlist_count}
}
