import type { Connection } from '../../modules/customization/store'

export interface CatalogProduct {
  id: string
  handle: string
  title: string
  status: string
  thumbnail?: string | null
  categories?: { id: string; handle: string; name: string }[]
  images: { id: string; url: string }[]
  metadata?: Record<string, any> | null
  options: { id: string; title: string; is_exclusive: boolean; values: { value: string }[] }[]
  variants: {
    id: string; title: string; sku?: string | null; metadata?: Record<string, any> | null
    price_set?: { id: string }
    options?: { value: string; option_id: string }[]
    inventory_items?: { variant_id: string; inventory_item_id: string; required_quantity: number }[]
  }[]
}

// Only values assigned to this product may appear on a shared option. This
// pivot is also populated for exclusive options by the native product module.
const options = (preview = false, full = false) => `ARRAY(
  SELECT ${full ? 'to_jsonb(o) ||' : ''} jsonb_build_object('id',o.id,'title',o.title,'is_exclusive',o.is_exclusive,'values',ARRAY(
    SELECT ${full ? 'to_jsonb(val) ||' : ''} jsonb_build_object(${preview ? "'id',val.id," : ''}'value',val.value)
    FROM product_product_option_value link
    JOIN product_option_value val ON val.id=link.product_option_value_id AND val.deleted_at IS NULL
    WHERE link.product_product_option_id=po.id AND link.deleted_at IS NULL AND val.option_id=o.id
    ORDER BY val.id))
  FROM product_product_option po JOIN product_option o ON o.id=po.product_option_id AND o.deleted_at IS NULL
  WHERE po.product_id=p.id AND po.deleted_at IS NULL ORDER BY po.created_at,po.id
) AS options`

const variantOptions = (preview = false, full = false) => `ARRAY(
  SELECT ${full ? 'to_jsonb(val) ||' : ''} jsonb_build_object('value',val.value,'option_id',val.option_id
    ${preview ? `, 'id',val.id,'option',jsonb_build_object('id',o.id,'title',o.title)` : ''})
  FROM product_variant_option vo
  JOIN product_option_value val ON val.id=vo.option_value_id AND val.deleted_at IS NULL
  ${preview ? 'LEFT JOIN product_option o ON o.id=val.option_id AND o.deleted_at IS NULL' : ''}
  WHERE vo.variant_id=v.id ORDER BY val.option_id,val.id
)`

// Native product relations use ID order, independently of the storefront variant rank.
const variantFields = `'id',v.id,'title',v.title,'sku',v.sku,'metadata',v.metadata`

export async function catalogProductsPg(db: Connection, filters: {id: string[]} | {handle: string[]}, detail: boolean) {
  const byId = 'id' in filters
  const keys = byId ? filters.id : filters.handle
  if (!keys.length) return []
  const { rows } = await db.query<CatalogProduct>(`
    SELECT p.id,p.handle,p.title,p.status,p.thumbnail,p.metadata,${options()},
      ${detail ? `ARRAY(
        SELECT jsonb_build_object('id',c.id,'name',c.name,'handle',c.handle)
        FROM product_category_product cp JOIN product_category c ON c.id=cp.product_category_id
        WHERE cp.product_id=p.id AND c.deleted_at IS NULL
      ) AS categories,` : ''}
      ARRAY(SELECT jsonb_build_object('id',i.id,'url',i.url)
        FROM image i WHERE i.product_id=p.id AND i.deleted_at IS NULL ORDER BY i.rank,i.id) AS images,
      ARRAY(
        SELECT jsonb_build_object(${variantFields},'options',${variantOptions()},
          'inventory_items',ARRAY(
            SELECT jsonb_build_object('inventory_item_id',inv.inventory_item_id,'required_quantity',inv.required_quantity,'variant_id',v.id)
            FROM product_variant_inventory_item inv
            WHERE inv.variant_id=v.id AND inv.deleted_at IS NULL ORDER BY inv.id))
          || coalesce((SELECT jsonb_build_object('price_set',jsonb_build_object('id',ps.id))
            FROM product_variant_price_set link JOIN price_set ps ON ps.id=link.price_set_id AND ps.deleted_at IS NULL
            WHERE link.variant_id=v.id AND link.deleted_at IS NULL),'{}'::jsonb)
        FROM product_variant v WHERE v.product_id=p.id AND v.deleted_at IS NULL ORDER BY v.id
      ) AS variants
    FROM product p WHERE p.deleted_at IS NULL AND p.${byId ? 'id' : 'handle'}=ANY($1::text[]) ORDER BY p.id`, [keys])
  return rows
}

export async function legacyProductsPg(db: Connection) {
  const { rows } = await db.query<{
    id: string; title: string; handle: string; thumbnail: string | null; description: string | null
    metadata: CatalogProduct['metadata']; variants: CatalogProduct['variants']
  }>(`
    SELECT p.id,p.title,p.handle,p.thumbnail,p.description,p.metadata,
      ARRAY(SELECT jsonb_build_object(${variantFields}) FROM product_variant v
        WHERE v.product_id=p.id AND v.deleted_at IS NULL ORDER BY v.id) AS variants
    FROM product p WHERE p.status='published' AND p.deleted_at IS NULL ORDER BY p.id LIMIT 2000`)
  return rows
}

export async function optionPagePg(db: Connection, skip: number, take: number) {
  const { rows } = await db.query<Pick<CatalogProduct, 'id'|'handle'|'metadata'|'options'> & {total: number}>(`
    SELECT p.id,p.handle,p.metadata,count(*) OVER()::int AS total,${options()}
    FROM product p WHERE p.deleted_at IS NULL ORDER BY p.id LIMIT $1 OFFSET $2`, [take,skip])
  return [rows, rows[0]?.total ?? 0] as const
}

export type MergeProduct = Pick<CatalogProduct,'id'|'handle'|'title'|'metadata'> & {
  options?: {
    id: string; title: string; is_exclusive?: boolean
    values?: { id: string; value: string }[] | null
  }[] | null
  variants?: {
    id: string; title: string; sku?: string | null; metadata?: Record<string,unknown> | null
    options?: { value: string; option_id?: string | null; option?: {id: string; title: string} | null }[] | null
  }[] | null
}

export async function mergeCandidatesPg(db: Connection, ids: string[], full = false) {
  if (!ids.length) return []
  const { rows } = await db.query<MergeProduct>(`
    SELECT ${full ? 'p.*' : 'p.id,p.handle,p.title,p.metadata'},${options(true,full)},
      ARRAY(SELECT ${full ? 'to_jsonb(v) ||' : ''} jsonb_build_object(${variantFields},'options',${variantOptions(true,full)})
        FROM product_variant v WHERE v.product_id=p.id AND v.deleted_at IS NULL ORDER BY v.id) AS variants
    FROM product p WHERE p.id=ANY($1::text[]) AND p.deleted_at IS NULL ORDER BY p.id`, [ids])
  return rows
}
