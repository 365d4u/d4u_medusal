import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { guestFavoriteLimit, type GuestFavoriteMergeResult, type GuestFavoriteResult,
  type GuestFavoriteSession, type GuestFavoriteUpdate, type GuestFavorites } from '../../shared/contracts'
import { AccountError } from '../customer-account/errors'
import type { Connection } from '../customization/store'
import { ensureFavoriteStat, favoriteTotal, type FavoriteStat, lockWishlist, writeWishlist } from './product-favorites'

const invalidToken = () => new AccountError(401,'INVALID_GUEST_TOKEN')
const expiry = "clock_timestamp() + interval '30 days'"

export function guestTokenHash(token: unknown) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw invalidToken()
  return createHash('sha256').update(token).digest('hex')
}

export async function issueGuestSession(tx: Connection): Promise<GuestFavoriteSession> {
  const token = randomBytes(32).toString('hex')
  const {rows:[session]} = await tx.query(`INSERT INTO d4u_guest_favorite_session(id,token_hash,expires_at)
    VALUES ($1,$2,${expiry}) RETURNING expires_at`,[randomUUID(),guestTokenHash(token)])
  return {token,expires_at:session.expires_at.toISOString()}
}

// Each operation holds the session lock until commit. Recheck expiry after
// waiting for the lock so a queued request cannot resurrect an expired token.
async function lockGuest(tx: Connection, hash: string) {
  const {rows:[session]} = await tx.query<{id:string}>(`SELECT id FROM d4u_guest_favorite_session
    WHERE token_hash=$1 AND merged_at IS NULL AND revoked_at IS NULL FOR UPDATE`,[hash])
  if (!session) throw invalidToken()
  const {rows:[renewed]} = await tx.query<{expires_at:Date}>(`UPDATE d4u_guest_favorite_session SET expires_at=${expiry}
    WHERE id=$1 AND expires_at>clock_timestamp() RETURNING expires_at`,[session.id])
  if (!renewed) throw invalidToken()
  return {id:session.id,expires_at:renewed.expires_at.toISOString()}
}

async function guestItems(tx: Connection, sessionId: string) {
  const {rows} = await tx.query<{product_id:string}>(`SELECT product_id FROM d4u_guest_favorite_item
    WHERE session_id=$1 ORDER BY product_id`,[sessionId])
  return rows.map(row=>row.product_id)
}

export async function listGuestFavorites(tx: Connection, hash: string): Promise<GuestFavorites> {
  const session = await lockGuest(tx,hash)
  return {product_ids:await guestItems(tx,session.id),expires_at:session.expires_at}
}

export async function updateGuestFavorite(tx: Connection, hash: string, channels: string[],
  input: GuestFavoriteUpdate): Promise<GuestFavoriteResult> {
  const session = await lockGuest(tx,hash)
  const id = input.product_id
  const {rows:[product]} = await tx.query(`SELECT p.metadata#>'{legacy,favorites_count}' AS legacy
    FROM product p WHERE p.id=$1 AND p.status='published' AND p.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM product_sales_channel sc JOIN sales_channel c ON c.id=sc.sales_channel_id
      WHERE sc.product_id=p.id AND sc.sales_channel_id=ANY($2::text[])
        AND sc.deleted_at IS NULL AND c.deleted_at IS NULL AND NOT c.is_disabled
    ) FOR SHARE OF p`,[id,channels])
  if (!product) throw new AccountError(404,'PRODUCT_NOT_FOUND')

  // A retry always carries the same pre-click state, even after the first commit.
  const saved = input.action === 'toggle' ? !input.expected_saved : input.action === 'save'
  if (saved) {
    const {rows:[capacity]} = await tx.query(`SELECT count(*) >= $3 AS full
      FROM d4u_guest_favorite_item WHERE session_id=$1 AND product_id<>$2`,[session.id,id,guestFavoriteLimit])
    if (capacity.full) throw new AccountError(409,'GUEST_FAVORITE_LIMIT')
  }
  await ensureFavoriteStat(tx,id,product.legacy)
  const change = saved
    ? `INSERT INTO d4u_guest_favorite_item(session_id,product_id) VALUES ($1,$2)
        ON CONFLICT (session_id,product_id) DO NOTHING RETURNING product_id`
    : 'DELETE FROM d4u_guest_favorite_item WHERE session_id=$1 AND product_id=$2 RETURNING product_id'
  const {rows} = await tx.query(change,[session.id,id])
  const delta = saved ? rows.length : -rows.length
  const {rows:[stat]} = await tx.query<FavoriteStat>(`UPDATE d4u_product_favorite_stat
    SET guest_count=GREATEST(0,guest_count+$2),updated_at=now()
    WHERE product_id=$1 RETURNING historical_offset,wishlist_count,guest_count`,[id,delta])
  return {saved,favorites_count:favoriteTotal(stat),expires_at:session.expires_at}
}

export async function mergeGuestFavorites(tx: Connection, hash: string, customerId: string): Promise<GuestFavoriteMergeResult> {
  const session = await lockGuest(tx,hash)
  const {key,ids} = await lockWishlist(tx,customerId)
  const products = await guestItems(tx,session.id)
  const added = products.filter(id=>!ids.has(id))
  // Match normal writers' table lock before taking row locks. This also
  // serializes reconciliation's SHARE ROW EXCLUSIVE snapshot with the merge.
  await tx.query('LOCK TABLE d4u_product_favorite_stat IN ROW EXCLUSIVE MODE')
  // Counters never change product_id. Allow concurrent FK checks (KEY SHARE)
  // from guest inserts while serializing all writers in product_id order.
  await tx.query(`SELECT product_id FROM d4u_product_favorite_stat
    WHERE product_id=ANY($1::text[]) ORDER BY product_id FOR NO KEY UPDATE`,[products])
  const {rows} = await tx.query<FavoriteStat & {product_id:string}>(`UPDATE d4u_product_favorite_stat SET
    guest_count=GREATEST(0,guest_count-1),
    wishlist_count=wishlist_count+CASE WHEN product_id=ANY($2::text[]) THEN 1 ELSE 0 END,updated_at=now()
    WHERE product_id=ANY($1::text[]) RETURNING product_id,historical_offset,wishlist_count,guest_count`,[products,added])
  if (rows.length !== products.length) throw new Error('Missing favorite counters')
  for (const id of added) ids.add(id)
  if (added.length) await writeWishlist(tx,key,ids)
  await tx.query('DELETE FROM d4u_guest_favorite_item WHERE session_id=$1',[session.id])
  await tx.query(`UPDATE d4u_guest_favorite_session SET merged_customer_id=$2,merged_at=now(),revoked_at=now()
    WHERE id=$1`,[session.id,customerId])
  const counts = rows.map(row=>({product_id:row.product_id,favorites_count:favoriteTotal(row)}))
  return {merged_count:added.length,product_ids:[...ids],counts}
}
