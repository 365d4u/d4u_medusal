import type { Connection } from '../../modules/customization/store'
import { entityId } from '../auth/ulid'
import { CATALOG_CLI_CHANNEL, type CatalogCliUpsertPayload } from '../../shared/contracts'
import type { CatalogProduct } from './pg-catalog-reads'

export class CatalogValidationError extends Error {}
export class CatalogConflict extends Error {}

// Always acquire absent-key locks before the product locks, never the reverse.
export async function catalogLocks(db: Connection, keys: string[]) {
  for (const key of [...new Set(keys)].sort()) {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
  }
}

export async function lockProduct(db: Connection, id: string) {
  await catalogLocks(db, ['catalog-metadata:' + id, 'catalog-product:' + id])
  const { rows } = await db.query('SELECT id FROM product WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [id])
  if (!rows.length) return
  await db.query('SELECT id FROM product_variant WHERE product_id=$1 AND deleted_at IS NULL ORDER BY id FOR UPDATE', [
    id,
  ])
  // Options may be shared across products. Lock in the same order for all owners.
  await db.query(
    `SELECT o.id FROM product_product_option po JOIN product_option o ON o.id=po.product_option_id
    WHERE po.product_id=$1 AND po.deleted_at IS NULL AND o.deleted_at IS NULL ORDER BY o.id FOR UPDATE OF o,po`,
    [id],
  )
}

export async function linkChannel(db: Connection, product: string) {
  const { rows } = await db.query(
    `SELECT id FROM sales_channel WHERE name=$1 AND NOT is_disabled
    AND deleted_at IS NULL FOR SHARE`,
    [CATALOG_CLI_CHANNEL],
  )
  if (rows.length !== 1)
    throw new CatalogValidationError('Expected one active ' + CATALOG_CLI_CHANNEL + ' sales channel')
  await db.query(
    `INSERT INTO product_sales_channel(id,product_id,sales_channel_id) VALUES ($1,$2,$3)
    ON CONFLICT (product_id,sales_channel_id) DO UPDATE SET deleted_at=NULL,updated_at=now()
    WHERE product_sales_channel.deleted_at IS NOT NULL`,
    [entityId('prodsc'), product, rows[0].id],
  )
}

export async function defaultLocation(db: Connection) {
  const { rows } = await db.query(`SELECT default_location_id FROM store WHERE deleted_at IS NULL
    ORDER BY created_at,id LIMIT 1 FOR SHARE`)
  const location = rows[0]?.default_location_id
  if (
    !location ||
    !(await db.query('SELECT id FROM stock_location WHERE id=$1 AND deleted_at IS NULL FOR SHARE', [location])).rows
      .length
  )
    throw new CatalogValidationError('The store has no default stock location')
  return location as string
}

async function references(db: Connection, type: 'category' | 'tag' | 'collection', keys: string[]) {
  const sql = {
    category: 'SELECT id,handle AS key FROM product_category WHERE is_active AND handle=ANY($1::text[])',
    tag: 'SELECT id,value AS key FROM product_tag WHERE value=ANY($1::text[])',
    collection: 'SELECT id,handle AS key FROM product_collection WHERE handle=ANY($1::text[])',
  }
  const { rows } = await db.query<{ id: string; key: string }>(sql[type] + ' AND deleted_at IS NULL FOR SHARE', [keys])
  return keys.map(key => {
    const found = rows.filter(r => r.key === key)
    if (found.length !== 1) throw new CatalogValidationError('Unknown or ambiguous catalog reference: ' + key)
    return found[0].id
  })
}

export async function writeProduct(db: Connection, input: CatalogCliUpsertPayload, current?: CatalogProduct) {
  const { handle, title, description, subtitle, categories, tags, collection, images } = input
  const id = current?.id ?? entityId('prod')
  const thumbnail = input.thumbnail !== undefined ? input.thumbnail : (images?.[0] ?? null)
  const collectionId = collection ? (await references(db, 'collection', [collection]))[0] : null
  if (current) {
    await db.query(
      `UPDATE product SET title=$2,description=coalesce($3,description),subtitle=coalesce($4,subtitle),
      collection_id=CASE WHEN $5 THEN $6 ELSE collection_id END, thumbnail=CASE WHEN $7 THEN $8 ELSE thumbnail END,
      status=coalesce($9,status),updated_at=now() WHERE id=$1`,
      [
        id,
        title,
        description,
        subtitle,
        collection !== undefined,
        collectionId,
        input.thumbnail !== undefined || !!images,
        thumbnail,
        input.status,
      ],
    )
  } else {
    const { rows } = await db.query(
      "SELECT id FROM shipping_profile WHERE type='default' AND deleted_at IS NULL FOR SHARE",
    )
    if (rows.length !== 1) throw new CatalogValidationError('Missing or ambiguous default shipping profile')
    await db.query(
      `INSERT INTO product(id,handle,title,description,subtitle,collection_id,thumbnail,status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'draft')`,
      [id, handle, title, description, subtitle, collectionId, thumbnail],
    )
    await db.query(`INSERT INTO product_shipping_profile(id,product_id,shipping_profile_id) VALUES ($1,$2,$3)`, [
      entityId('prodsp'),
      id,
      rows[0].id,
    ])
  }
  if (categories) {
    const ids = await references(db, 'category', categories)
    await db.query(
      'DELETE FROM product_category_product WHERE product_id=$1 AND NOT product_category_id=ANY($2::text[])',
      [id, ids],
    )
    await db.query(
      'INSERT INTO product_category_product(product_id,product_category_id) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING',
      [id, ids],
    )
  }
  if (tags) {
    const ids = await references(db, 'tag', tags)
    await db.query('DELETE FROM product_tags WHERE product_id=$1 AND NOT product_tag_id=ANY($2::text[])', [id, ids])
    await db.query(
      'INSERT INTO product_tags(product_id,product_tag_id) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING',
      [id, ids],
    )
  }
  if (images) {
    const ids = images.map(url => current?.images.find(i => i.url === url)?.id ?? entityId('img'))
    await db.query(
      `UPDATE image SET deleted_at=now(),updated_at=now()
      WHERE product_id=$1 AND deleted_at IS NULL AND NOT id=ANY($2::text[])`,
      [id, ids],
    )
    await db.query(
      `INSERT INTO image(id,product_id,url,rank)
      SELECT i.id,$1,i.url,i.pos-1 FROM unnest($2::text[],$3::text[]) WITH ORDINALITY i(id,url,pos)
      ON CONFLICT(id) DO UPDATE SET rank=excluded.rank,updated_at=now() WHERE image.product_id=$1`,
      [id, ids, images],
    )
  }
  return id
}
