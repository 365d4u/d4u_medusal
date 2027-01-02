import type { IProductModuleService } from '@medusajs/framework/types'
import { entityId } from './auth/ulid'
import type { Connection } from '../modules/customization/store'
import { DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU as sku } from '../shared/contracts'

export const genericHandle = 'd4u-custom-jewelry-generic'

const metadata = {
  requires_shipping: true,
  is_billable_digital_good: false,
  product_classification: 'physical_custom_jewelry',
  d4u_generic_custom_product: true,
  internal_only: true,
}

/**
 * Pure PostgreSQL implementation of `ensureGenericCustomProduct` (zero `@medusajs/*` imports).
 * Idempotently provisions or repairs the internal generic custom jewelry product and variant
 * (`handle = 'd4u-custom-jewelry-generic'`, `sku = DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU`).
 */
export async function ensureGenericCustomProductPg(
  db: Connection,
): Promise<{ product_id: string; variant_id: string }> {
  const findProduct = async () =>
    (
      await db.query<{
        id: string
        status: string
        metadata: Record<string, unknown> | null
      }>(
        `SELECT id, status, metadata
           FROM product
          WHERE handle = $1 AND deleted_at IS NULL
          ORDER BY created_at NULLS LAST, id
          LIMIT 1`,
        [genericHandle],
      )
    ).rows[0]

  const findVariant = async (productId: string) =>
    (
      await db.query<{ id: string }>(
        `SELECT id
           FROM product_variant
          WHERE product_id = $1 AND sku = $2 AND deleted_at IS NULL
          ORDER BY id
          LIMIT 1`,
        [productId, sku],
      )
    ).rows[0]

  // Fast path: already provisioned & valid (works even inside read-only snapshots).
  const existing = await findProduct()
  if (
    existing &&
    existing.status === 'draft' &&
    existing.metadata?.internal_only === true &&
    existing.metadata?.d4u_generic_custom_product === true
  ) {
    const existingVariant = await findVariant(existing.id)
    if (existingVariant) {
      return { product_id: existing.id, variant_id: existingVariant.id }
    }
  }

  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('d4u:generic-custom-product', 0))")

  let product = await findProduct()
  if (!product) {
    const productId = entityId('prod')
    try {
      await db.query(
        `INSERT INTO product (id, title, handle, status, metadata)
         VALUES ($1, $2, $3, 'draft', $4::jsonb)`,
        [productId, 'Custom jewelry', genericHandle, JSON.stringify(metadata)],
      )
    } catch (error) {
      // A concurrent creator may have committed the unique handle first.
      product = await findProduct()
      if (!product) throw error
    }
    product ??= await findProduct()
  }

  if (
    product &&
    (product.status !== 'draft' ||
      product.metadata?.internal_only !== true ||
      product.metadata?.d4u_generic_custom_product !== true)
  ) {
    const merged = { ...(product.metadata ?? {}), ...metadata }
    await db.query(
      `UPDATE product
          SET status = 'draft',
              metadata = $2::jsonb,
              updated_at = now()
        WHERE id = $1 AND deleted_at IS NULL`,
      [product.id, JSON.stringify(merged)],
    )
    product = await findProduct()
  }

  if (!product) {
    throw new Error('GENERIC_CUSTOM_PRODUCT_INVALID')
  }

  let variant = await findVariant(product.id)
  if (!variant) {
    const variantId = entityId('variant')
    const {
      rows: [cols],
    } = await db.query<{ has_manage: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_name = 'product_variant' AND column_name = 'manage_inventory'
            AND table_schema = ANY(current_schemas(false))
       ) AS has_manage`,
    )
    try {
      if (cols?.has_manage) {
        await db.query(
          `INSERT INTO product_variant (id, product_id, title, sku, manage_inventory, metadata)
           VALUES ($1, $2, $3, $4, false, $5::jsonb)`,
          [variantId, product.id, 'Custom jewelry', sku, JSON.stringify(metadata)],
        )
      } else {
        await db.query(
          `INSERT INTO product_variant (id, product_id, title, sku, metadata)
           VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [variantId, product.id, 'Custom jewelry', sku, JSON.stringify(metadata)],
        )
      }
    } catch (error) {
      variant = await findVariant(product.id)
      if (!variant) throw error
    }
    variant ??= await findVariant(product.id)
  }

  // Optional Medusa v2 link tables: link default shipping profile when installed.
  const {
    rows: [linkTables],
  } = await db.query<{ has_sp: boolean; has_psp: boolean }>(
    `SELECT to_regclass('shipping_profile') IS NOT NULL AS has_sp,
            to_regclass('product_shipping_profile') IS NOT NULL AS has_psp`,
  )
  if (linkTables?.has_sp && linkTables?.has_psp) {
    const { rows: profiles } = await db.query<{ id: string }>(
      `SELECT id FROM shipping_profile WHERE type = 'default' AND deleted_at IS NULL ORDER BY id LIMIT 1`,
    )
    if (profiles.length === 1) {
      const { rows: existingLinks } = await db.query(
        `SELECT 1 FROM product_shipping_profile psp
          WHERE psp.product_id = $1 AND (to_jsonb(psp)->>'deleted_at') IS NULL
          LIMIT 1`,
        [product.id],
      )
      if (!existingLinks.length) {
        await db.query(
          `INSERT INTO product_shipping_profile (id, product_id, shipping_profile_id)
           VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [entityId('prodsp'), product.id, profiles[0].id],
        )
      }
    }
  }

  if (
    !variant ||
    product.status !== 'draft' ||
    product.metadata?.internal_only !== true ||
    product.metadata?.d4u_generic_custom_product !== true
  ) {
    throw new Error('GENERIC_CUSTOM_PRODUCT_INVALID')
  }
  return { product_id: product.id, variant_id: variant.id }
}

// The original customization ACL used this exact handle and SKU. Repair that
// product through Medusa without creating a second fulfillment anchor.
export async function ensureGenericCustomProduct(products: IProductModuleService) {
  const find = async () =>
    (
      await products.listProducts(
        { handle: genericHandle },
        { relations: ['variants'], take: 1 },
      )
    )[0]
  let product = await find()
  if (!product) {
    try {
      await products.createProducts({
        title: 'Custom jewelry',
        handle: genericHandle,
        status: 'draft',
        is_giftcard: false,
        metadata,
        options: [{ title: 'Type', values: ['Custom'] }],
        variants: [
          {
            title: 'Custom jewelry',
            sku,
            manage_inventory: false,
            options: { Type: 'Custom' },
            metadata,
          },
        ],
      })
    } catch (error) {
      // A concurrent creator may have committed the unique handle first.
      product = await find()
      if (!product) throw error
    }
    product ??= await find()
  }
  if (
    product &&
    (product.status !== 'draft' ||
      !product.metadata?.internal_only ||
      !product.metadata?.d4u_generic_custom_product)
  ) {
    await products.updateProducts(product.id, {
      status: 'draft',
      metadata: { ...product.metadata, ...metadata },
    })
    product = await find()
  }
  const variant = product?.variants?.find((v) => v.sku === sku && !v.deleted_at)
  if (
    !variant ||
    product.status !== 'draft' ||
    product.metadata?.internal_only !== true ||
    product.metadata?.d4u_generic_custom_product !== true
  ) {
    throw new Error('GENERIC_CUSTOM_PRODUCT_INVALID')
  }
  return { product_id: product.id, variant_id: variant.id }
}

// Also exclude an older published anchor before the first repair run.
export const concreteProductSql = `p.deleted_at IS NULL AND p.handle<>'${genericHandle}'
  AND p.metadata->>'internal_only' IS DISTINCT FROM 'true'
  AND p.metadata->>'d4u_generic_custom_product' IS DISTINCT FROM 'true'`

export const publicProductSql = `p.status='published' AND ${concreteProductSql}`
