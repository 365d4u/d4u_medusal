import type { Connection } from '../../modules/customization/store'
import { entityId } from '../auth/ulid'
import { CatalogConflict, CatalogValidationError } from './pg-product-writes'
import type { CatalogProduct } from './pg-catalog-reads'

const raw = (n: number) => ({ value: String(n), precision: 20 })

export async function newVariant(db: Connection, product: string, sku: string, title: string, rank: number) {
  const id = entityId('variant'),
    set = entityId('pset'),
    item = entityId('iitem')
  await db.query(`INSERT INTO product_variant(id,product_id,sku,title,variant_rank) VALUES ($1,$2,$3,$4,$5)`, [
    id,
    product,
    sku,
    title,
    rank,
  ])
  await db.query('INSERT INTO price_set(id) VALUES ($1)', [set])
  await db.query('INSERT INTO product_variant_price_set(id,variant_id,price_set_id) VALUES ($1,$2,$3)', [
    entityId('pvps'),
    id,
    set,
  ])
  await db.query('INSERT INTO inventory_item(id,sku,title,description,requires_shipping) VALUES ($1,$2,$3,$3,true)', [
    item,
    sku,
    title,
  ])
  await db.query(
    'INSERT INTO product_variant_inventory_item(id,variant_id,inventory_item_id,required_quantity) VALUES ($1,$2,$3,1)',
    [entityId('pvitem'), id, item],
  )
  return id
}

export async function writeStock(db: Connection, variant: string, sku: string, location: string, quantity: number) {
  const { rows } = await db.query(
    `SELECT l.inventory_item_id,i.id,l.required_quantity=1 AS single
    FROM product_variant_inventory_item l LEFT JOIN inventory_item i ON i.id=l.inventory_item_id AND i.deleted_at IS NULL
    WHERE l.variant_id=$1 AND l.deleted_at IS NULL FOR UPDATE OF l`,
    [variant],
  )
  const item = rows[0]?.id
  if (rows.length !== 1 || !item || !rows[0].single)
    throw new CatalogValidationError('Expected one stock item for SKU ' + sku)
  const locked = await db.query(
    `SELECT id FROM inventory_item WHERE id=$1 AND deleted_at IS NULL AND
    NOT EXISTS (SELECT FROM product_variant_inventory_item WHERE inventory_item_id=$1 AND variant_id<>$2
      AND deleted_at IS NULL) FOR UPDATE`,
    [item, variant],
  )
  if (!locked.rows.length) throw new CatalogValidationError('Missing or shared inventory item: ' + sku)
  // The conflict update locks the live level and checks the latest reservation.
  const level = await db.query(
    `INSERT INTO inventory_level(id,inventory_item_id,location_id,stocked_quantity,
      raw_stocked_quantity,raw_reserved_quantity,raw_incoming_quantity)
    VALUES ($1,$2,$3,$4,$5,$6,$6)
    ON CONFLICT(inventory_item_id,location_id) WHERE deleted_at IS NULL DO UPDATE
      SET stocked_quantity=excluded.stocked_quantity,raw_stocked_quantity=excluded.raw_stocked_quantity,updated_at=now()
      WHERE inventory_level.reserved_quantity<=excluded.stocked_quantity RETURNING id`,
    [entityId('ilev'), item, location, quantity, raw(quantity), raw(0)],
  )
  if (!level.rows.length) throw new CatalogValidationError('Stock below reserved quantity: ' + sku)
}

export async function ownedPriceSet(db: Connection, variant: string) {
  const { rows } = await db.query(
    `SELECT price_set_id FROM product_variant_price_set
    WHERE variant_id=$1 AND deleted_at IS NULL FOR UPDATE`,
    [variant],
  )
  const set = rows[0]?.price_set_id
  if (
    rows.length !== 1 ||
    !(
      await db.query(
        `SELECT id FROM price_set WHERE id=$1 AND deleted_at IS NULL
      AND NOT EXISTS (SELECT FROM product_variant_price_set WHERE price_set_id=$1 AND variant_id<>$2
        AND deleted_at IS NULL) FOR UPDATE`,
        [set, variant],
      )
    ).rows.length
  )
    throw new CatalogConflict('Missing or shared price set: ' + variant)
  return set as string
}

export async function writePrice(db: Connection, set: string, amount: number, list: string | null = null) {
  const { rows } = await db.query(
    `SELECT p.id FROM price p WHERE p.price_set_id=$1
    AND p.price_list_id IS NOT DISTINCT FROM $2::text AND p.currency_code='usd'
    AND p.min_quantity IS NULL AND p.max_quantity IS NULL AND p.rules_count=0 AND p.deleted_at IS NULL
    AND NOT EXISTS (SELECT FROM price_rule r WHERE r.price_id=p.id AND r.deleted_at IS NULL) FOR UPDATE`,
    [set, list],
  )
  if (rows.length > 1) throw new CatalogConflict('Ambiguous USD price: ' + set)
  if (rows.length)
    await db.query('UPDATE price SET amount=$2,raw_amount=$3,updated_at=now() WHERE id=$1', [
      rows[0].id,
      amount,
      raw(amount),
    ])
  else
    await db.query(
      `INSERT INTO price(id,price_set_id,currency_code,amount,raw_amount,price_list_id)
    VALUES ($1,$2,'usd',$3,$4,$5)`,
      [entityId('price'), set, amount, raw(amount), list],
    )
}

export async function writeSale(
  db: Connection,
  product: CatalogProduct,
  endsAt: Date | null,
  prices: { price_set_id: string; amount: number }[],
) {
  const saved = product.metadata?.legacy?.sale_price_list_id
  const title = '365D catalog offer ' + product.id
  const { rows } = await db.query(
    `SELECT l.*,EXISTS (SELECT FROM price_list_rule r WHERE r.price_list_id=l.id
      AND r.deleted_at IS NULL) AS ruled FROM price_list l WHERE deleted_at IS NULL
      AND (id=$1 OR title=$2 OR metadata->>'d4u_product_id'=$3) ORDER BY id FOR UPDATE`,
    [saved, title, product.id],
  )
  const list = rows[0]
  if (
    rows.length > 1 ||
    (saved && list?.id !== saved) ||
    (list &&
      (list.metadata?.d4u_product_id !== product.id ||
        list.type !== 'sale' ||
        list.rules_count !== 0 ||
        list.ruled ||
        list.starts_at))
  )
    throw new CatalogConflict('Missing, ambiguous or unmanaged sale list')
  const id = list?.id ?? entityId('plist')
  const owners = new Map(product.variants.map(v => [v.price_set?.id, v.id]))
  const desired = new Set(prices.map(price => price.price_set_id))
  if (list) {
    const existing = await db.query(
      `SELECT p.*,EXISTS (SELECT FROM price_rule r WHERE r.price_id=p.id
      AND r.deleted_at IS NULL) AS ruled FROM price p WHERE p.price_list_id=$1 AND p.deleted_at IS NULL FOR UPDATE`,
      [id],
    )
    const seen = new Set<string>()
    for (const p of existing.rows) {
      const owner = owners.get(p.price_set_id)
      if (
        !owner ||
        seen.has(p.price_set_id) ||
        p.currency_code !== 'usd' ||
        p.min_quantity != null ||
        p.max_quantity != null ||
        p.rules_count !== 0 ||
        p.ruled
      )
        throw new CatalogConflict('Unmanaged or ambiguous sale price')
      seen.add(p.price_set_id)
      if (!desired.has(p.price_set_id)) {
        await ownedPriceSet(db, owner)
        await db.query('UPDATE price SET deleted_at=now(),updated_at=now() WHERE id=$1', [p.id])
      }
    }
    await db.query('UPDATE price_list SET status=$2,ends_at=$3,updated_at=now() WHERE id=$1', [
      id,
      prices.length ? 'active' : 'draft',
      endsAt,
    ])
  } else if (prices.length) {
    await db.query(
      `INSERT INTO price_list(id,title,description,type,status,ends_at,metadata)
      VALUES ($1,$2,$2,'sale','active',$3,$4)`,
      [id, title, endsAt, { d4u_product_id: product.id }],
    )
  } else return null
  for (const price of prices) {
    const owner = owners.get(price.price_set_id)!
    await ownedPriceSet(db, owner)
    await writePrice(db, price.price_set_id, price.amount, id)
  }
  return id
}
