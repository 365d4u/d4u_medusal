import type { Connection } from '../../modules/customization/store'
import { entityId } from '../auth/ulid'
import { CatalogConflict } from './pg-product-writes'

// A shared dictionary value belongs to the option. Only the pivot belongs to
// this product. Never rename or remove a dictionary entry belonging to others.
export async function ensureOptionValues(
  db: Connection,
  product: string,
  title: string,
  values: string[],
  existingId?: string,
) {
  const option = existingId ?? entityId('opt')
  let pivot: string
  if (existingId) {
    const { rows } = await db.query(
      `SELECT id FROM product_product_option
      WHERE product_id=$1 AND product_option_id=$2 AND deleted_at IS NULL FOR UPDATE`,
      [product, option],
    )
    if (rows.length !== 1) throw new CatalogConflict('Ambiguous product option')
    pivot = rows[0].id
  } else {
    pivot = entityId('prodopt')
    await db.query('INSERT INTO product_option(id,title,is_exclusive) VALUES ($1,$2,true)', [option, title])
    await db.query('INSERT INTO product_product_option(id,product_id,product_option_id) VALUES ($1,$2,$3)', [
      pivot,
      product,
      option,
    ])
  }
  await db.query(
    `INSERT INTO product_option_value(id,option_id,value)
    SELECT v.id,$1,v.value FROM unnest($2::text[],$3::text[]) v(id,value)
    ON CONFLICT(option_id,value) WHERE deleted_at IS NULL DO NOTHING`,
    [option, values.map(() => entityId('optval')), values],
  )
  const { rows } = await db.query<{ id: string; value: string; link: string | null }>(
    `
    SELECT v.id,v.value,p.id AS link FROM product_option_value v
    LEFT JOIN product_product_option_value p ON p.product_option_value_id=v.id
      AND p.product_product_option_id=$2 AND p.deleted_at IS NULL
    WHERE v.option_id=$1 AND v.value=ANY($3::text[]) AND v.deleted_at IS NULL FOR UPDATE OF v`,
    [option, pivot, values],
  )
  if (rows.length !== values.length) throw new CatalogConflict('Ambiguous product option values')
  const add = rows.filter(v => !v.link)
  if (add.length)
    await db.query(
      `INSERT INTO product_product_option_value(id,product_product_option_id,product_option_value_id)
    SELECT v.id,$1,v.value FROM unnest($2::text[],$3::text[]) v(id,value)`,
      [pivot, add.map(() => entityId('prodoptval')), add.map(v => v.id)],
    )
  return { pivot, ids: new Map(rows.map(v => [v.value, v.id])) }
}

export async function applyOptionChanges(
  db: Connection,
  change: {
    productId: string
    optionId: string
    title: string
    renameTitle: boolean
    values: string[]
    remove: string[]
    variants: { variantId: string; value: string; nextVariantTitle?: string }[]
  },
) {
  const { productId, optionId, title, values, remove, variants, renameTitle } = change
  const { pivot, ids } = await ensureOptionValues(db, productId, title, values, optionId)
  for (const variant of variants) {
    const { rows } = await db.query(
      `UPDATE product_variant_option vo SET option_value_id=$3
      FROM product_option_value old WHERE vo.variant_id=$1 AND vo.option_value_id=old.id
      AND old.option_id=$2 AND old.deleted_at IS NULL RETURNING vo.variant_id`,
      [variant.variantId, optionId, ids.get(variant.value)],
    )
    if (rows.length !== 1) throw new CatalogConflict('Ambiguous variant option')
    await db.query(`UPDATE product_variant SET title=coalesce($2,title),updated_at=now() WHERE id=$1`, [
      variant.variantId,
      variant.nextVariantTitle,
    ])
  }
  if (remove.length) {
    await db.query(
      `UPDATE product_product_option_value SET deleted_at=now(),updated_at=now()
      WHERE product_product_option_id=$1 AND product_option_value_id=ANY($2::text[]) AND deleted_at IS NULL`,
      [pivot, remove],
    )
    await db.query(
      `UPDATE product_option_value v SET deleted_at=now(),updated_at=now()
      FROM product_option o WHERE v.option_id=o.id AND o.id=$1 AND o.is_exclusive AND v.id=ANY($2::text[])
        AND NOT EXISTS (SELECT FROM product_product_option_value WHERE product_option_value_id=v.id AND deleted_at IS NULL)
        AND NOT EXISTS (SELECT FROM product_variant_option WHERE option_value_id=v.id)`,
      [optionId, remove],
    )
  }
  if (renameTitle) {
    const { rows } = await db.query(
      `UPDATE product_option SET title=$2,updated_at=now() WHERE id=$1 AND is_exclusive
      AND NOT EXISTS (SELECT FROM product_product_option WHERE product_option_id=$1 AND product_id<>$3 AND deleted_at IS NULL)
      RETURNING id`,
      [optionId, title, productId],
    )
    if (!rows.length) throw new CatalogConflict('Shared option title cannot be changed')
  }
  await db.query('UPDATE product SET updated_at=now() WHERE id=$1', [productId])
}
