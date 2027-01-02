import type { Pool } from 'pg'
import {
  AmbiguousCustomerEmail,
  customerByEmailPg,
  resolveOrEnsureCustomerPg,
  type PgQueryable,
} from '../lib/auth/pg-customer-master'
import { ensureGenericCustomProductPg, genericHandle } from '../lib/generic-custom-product-sql'
import { bestEffort } from '../lib/tracking/authoritative'
import { canAttachShipping, contactSavepoint } from '../modules/customization/card-contact'
import { checkCustomOrder } from '../modules/customization/order-authority'
import { recordOrderEvents } from '../modules/customization/order-events'
import { customOutbox } from '../modules/customization/outbox'
import {
  conflict,
  CustomizationError,
  newId,
  type Connection,
  type CustomizationRuntime,
  type CustomOrder,
} from '../modules/customization/store'
import { database } from '../modules/payment-shared/security'
import {
  assertNonEmptyString,
  assertPhysicalJewelryAnchor,
  ContractValidationError,
  DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU as GENERIC,
  PRODUCT_CLASSIFICATIONS,
  type CardPaymentAddress,
  type CustomOutboxEvent,
  type PaymentProviderCode,
  type PhysicalJewelryAnchor,
} from '../shared/contracts'
import { createCustomPaymentGateway } from './custom-payment-gateway'

export interface AnchorInput {
  sku?: string
  product_id?: string
  variant_id?: string
}
export interface CustomerInput {
  customer_id?: string
  customer_email?: string
}
export interface MedusaCustomizationAcl {
  resolvePhysicalAnchorSku(input: AnchorInput): Promise<PhysicalJewelryAnchor>
  resolveOrEnsureCustomer(input: CustomerInput): Promise<{ id: string; email: string }>
  shippingSource?(
    id: string,
  ): Promise<{ order_no: string; customer_id?: string | null; email?: string | null } | undefined>
  cancelMedusaOrder(id: string): Promise<void>
}
export interface CaptureVerifier {
  // Verify an already captured receipt bound to this resource, amount, currency and key.
  verifyCapture(input: {
    resource_id: string
    idempotency_key: string
    amount_cents: number
    currency_code: string
    provider: PaymentProviderCode
    receipt_reference: string
  }): Promise<{ provider_payment_id: string }>
}
export interface CustomDomainEventSink {
  append(db: Connection, events: CustomOutboxEvent[], paymentCardId?: string): Promise<void>
}

/**
 * Runtime switch controlling whether custom order promotion still creates a legacy
 * native Medusa `"order"` anchor.
 *
 * Strictly defaults to `true` (safe rollback mode: creates native anchor AND populates
 * `d4u_custom_order.display_id` + `shipping_address_json`). Only returns `false` when
 * `CUSTOM_NATIVE_ANCHOR_ENABLED` is explicitly `'false'` or `'0'`.
 */
export function isCustomNativeAnchorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.CUSTOM_NATIVE_ANCHOR_ENABLED ?? '').trim().toLowerCase()
  return raw !== 'false' && raw !== '0'
}

export class NativeAnchorRequiredError extends Error {
  readonly retryable = true
  constructor(message = 'Native Medusa anchor requires container while CUSTOM_NATIVE_ANCHOR_ENABLED=true') {
    super(message)
    this.name = 'NativeAnchorRequiredError'
  }
}

export { AmbiguousCustomerEmail }

export async function customerByEmail(db: PgQueryable, email: string) {
  return customerByEmailPg(db, email)
}

export async function resolveOrEnsureCustomer(db: PgQueryable, input: CustomerInput) {
  return resolveOrEnsureCustomerPg(db, input)
}

function invalid(message: string): never {
  throw new CustomizationError(422, 'INVALID_ANCHOR_OR_CUSTOMER', message)
}

export async function pgTransaction<T>(
  pool: Pool,
  begin: string,
  run: (db: Connection) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  let discard = false
  try {
    await client.query(begin)
    const result = await run(client)
    const commit = await client.query('COMMIT')
    if (commit.command !== 'COMMIT') throw new Error('Database rolled back the transaction')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      discard = true
    }
    throw error
  } finally {
    client.release(discard)
  }
}

/**
 * 100% pure-PG physical anchor SKU resolution (zero `scope.resolve(Modules.PRODUCT)` or Query graph).
 */
export async function resolvePhysicalAnchorSkuPg(
  db: Connection,
  input: AnchorInput,
): Promise<PhysicalJewelryAnchor> {
  for (const [field, value] of Object.entries(input)) {
    if (value !== undefined) assertNonEmptyString(value, field)
  }
  const sku = input.sku ?? (!input.variant_id && !input.product_id ? GENERIC : undefined)
  if (sku === GENERIC) {
    await ensureGenericCustomProductPg(db)
  }

  const params: unknown[] = []
  const where: string[] = ['v.deleted_at IS NULL', 'p.deleted_at IS NULL']
  if (sku) {
    params.push(sku)
    where.push(`v.sku = $${params.length}`)
  }
  if (input.variant_id) {
    params.push(input.variant_id)
    where.push(`v.id = $${params.length}`)
  }
  if (input.product_id) {
    params.push(input.product_id)
    where.push(`v.product_id = $${params.length}`)
  }

  const { rows: variants } = await db.query<{
    id: string
    product_id: string
    sku: string | null
    metadata: Record<string, unknown> | null
    deleted_at: string | Date | null
    variant_requires_shipping: string | null
    product_handle: string | null
    product_status: string | null
    product_metadata: Record<string, unknown> | null
    product_deleted_at: string | Date | null
    product_is_giftcard: string | null
  }>(
    `SELECT v.id, v.product_id, v.sku, v.metadata, v.deleted_at,
            to_jsonb(v)->>'requires_shipping' AS variant_requires_shipping,
            p.handle AS product_handle, p.status AS product_status,
            p.metadata AS product_metadata, p.deleted_at AS product_deleted_at,
            to_jsonb(p)->>'is_giftcard' AS product_is_giftcard
       FROM product_variant v
       JOIN product p ON p.id = v.product_id
      WHERE ${where.join(' AND ')}
      ORDER BY v.id
      LIMIT 2`,
    params,
  )

  if (variants.length > 1) invalid('Select a specific physical variant')
  const variant = variants[0]
  if (
    !variant ||
    variant.deleted_at ||
    variant.product_deleted_at ||
    (variant.product_handle === genericHandle
      ? variant.product_status !== 'draft' ||
        variant.sku !== GENERIC ||
        variant.product_metadata?.internal_only !== true
      : variant.product_status !== 'published' || variant.sku === GENERIC)
  ) {
    invalid('Refresh the SKU and select a published physical variant')
  }

  const facts = [variant.metadata, variant.product_metadata]
  if (
    facts.some(
      m => m?.product_classification != null && !PRODUCT_CLASSIFICATIONS.some(c => c === m.product_classification),
    )
  ) {
    invalid('Refresh the SKU and select a physical jewelry variant')
  }

  const {
    rows: [tables],
  } = await db.query<{ has_pvii: boolean; has_ii: boolean; has_psp: boolean }>(
    `SELECT to_regclass('product_variant_inventory_item') IS NOT NULL AS has_pvii,
            to_regclass('inventory_item') IS NOT NULL AS has_ii,
            to_regclass('product_shipping_profile') IS NOT NULL AS has_psp`,
  )

  let inventory: Array<{ requires_shipping: boolean | null }> = []
  if (tables?.has_pvii && tables?.has_ii) {
    inventory = (
      await db.query<{ requires_shipping: boolean | null }>(
        `SELECT ii.requires_shipping
           FROM product_variant_inventory_item pvii
           LEFT JOIN inventory_item ii
             ON ii.id = pvii.inventory_item_id AND ii.deleted_at IS NULL
          WHERE pvii.variant_id = $1 AND pvii.deleted_at IS NULL`,
        [variant.id],
      )
    ).rows
  }

  let hasShippingProfile = false
  if (tables?.has_psp) {
    const { rows: spRows } = await db.query(
      `SELECT 1 FROM product_shipping_profile psp
        WHERE psp.product_id = $1 AND (to_jsonb(psp)->>'deleted_at') IS NULL
        LIMIT 1`,
      [variant.product_id],
    )
    hasShippingProfile = spRows.length > 0
  }

  const variantReqShip =
    variant.variant_requires_shipping === 'true'
      ? true
      : variant.variant_requires_shipping === 'false'
        ? false
        : undefined
  const shippable = inventory.length
    ? inventory.every(link => link.requires_shipping === true)
    : variantReqShip === true || facts.some(m => m?.requires_shipping === true) || hasShippingProfile

  return assertPhysicalJewelryAnchor({
    physical_product_id: variant.product_id,
    physical_variant_id: variant.id,
    physical_sku: variant.sku,
    product_classification:
      variant.metadata?.product_classification ?? variant.product_metadata?.product_classification,
    requires_shipping:
      variantReqShip !== false && !facts.some(m => m?.requires_shipping === false) && shippable,
    is_billable_digital_good:
      variant.product_is_giftcard === 'true' || facts.some(m => m?.is_billable_digital_good === true),
    is_generic_fallback: variant.sku === GENERIC,
  })
}

/**
 * 100% pure-PG shipping source lookup (reads `public."order"`, `public.d4u_order`, `public.d4u_custom_order`).
 */
export async function shippingSourcePg(
  db: Connection,
  id: string,
): Promise<{ order_no: string; customer_id?: string | null; email?: string | null } | undefined> {
  const {
    rows: [tables],
  } = await db.query<{
    has_order: boolean
    has_d4u_order: boolean
    has_profile: boolean
    has_identity: boolean
    has_customer: boolean
  }>(
    `SELECT to_regclass('public."order"') IS NOT NULL OR to_regclass('"order"') IS NOT NULL AS has_order,
            to_regclass('public.d4u_order') IS NOT NULL OR to_regclass('d4u_order') IS NOT NULL AS has_d4u_order,
            to_regclass('public.d4u_customer_profile') IS NOT NULL AS has_profile,
            to_regclass('public.d4u_customer_identity') IS NOT NULL AS has_identity,
            to_regclass('public.customer') IS NOT NULL OR to_regclass('customer') IS NOT NULL AS has_customer`,
  )

  if (tables?.has_order) {
    const {
      rows: [order],
    } = await db.query<{
      id: string
      display_id: string | number
      customer_id: string | null
      email: string | null
      metadata: Record<string, unknown> | null
    }>(
      `SELECT id, display_id, customer_id, email, metadata
         FROM "order"
        WHERE id = $1 AND deleted_at IS NULL
        LIMIT 1`,
      [id],
    )
    if (order) {
      if (order.metadata?.custom_order_id) return undefined
      return {
        order_no: String(order.display_id),
        customer_id: order.customer_id,
        email: order.email,
      }
    }
  }

  if (tables?.has_d4u_order && id.startsWith('ORD_')) {
    const {
      rows: [uOrder],
    } = await db.query<{
      order_no: string
      customer_no: string | null
      medusa_order_id: string | null
    }>(
      `SELECT o.order_no, o.customer_no, o.medusa_order_id
         FROM public.d4u_order o
        WHERE o.id = $1 AND o.deleted_at IS NULL
        LIMIT 1`,
      [id],
    )
    if (!uOrder) return undefined

    let customerId: string | null = null
    let email: string | null = null

    if (uOrder.customer_no) {
      let rootCustomerNo = uOrder.customer_no
      if (tables.has_profile) {
        const {
          rows: [prof],
        } = await db.query<{
          customer_no: string
          primary_medusa_customer_id: string | null
        }>(
          `WITH RECURSIVE lineage AS (
             SELECT customer_no, merged_into_customer_no, primary_medusa_customer_id, 0 AS depth
               FROM public.d4u_customer_profile
              WHERE customer_no = $1
             UNION ALL
             SELECT p.customer_no, p.merged_into_customer_no, p.primary_medusa_customer_id, l.depth + 1
               FROM public.d4u_customer_profile p
               JOIN lineage l ON p.customer_no = l.merged_into_customer_no
              WHERE l.merged_into_customer_no IS NOT NULL AND l.depth < 16
           )
           SELECT customer_no, primary_medusa_customer_id
             FROM lineage
            WHERE merged_into_customer_no IS NULL
            ORDER BY depth DESC
            LIMIT 1`,
          [uOrder.customer_no],
        )
        if (prof) {
          rootCustomerNo = prof.customer_no
          customerId = prof.primary_medusa_customer_id ?? null
        }
      }

      if (tables.has_identity) {
        const {
          rows: [ident],
        } = await db.query<{
          medusa_customer_id: string | null
          email_normalized: string | null
        }>(
          `SELECT i.medusa_customer_id, i.email_normalized
             FROM public.d4u_customer_identity i
            WHERE i.customer_no = ANY($1::text[]) AND i.status = 'active'
            ORDER BY (i.customer_no = $2) DESC, i.is_primary DESC,
                     (i.medusa_customer_id IS NOT NULL) DESC, i.created_at, i.id
            LIMIT 1`,
          [
            rootCustomerNo === uOrder.customer_no
              ? [rootCustomerNo]
              : [rootCustomerNo, uOrder.customer_no],
            rootCustomerNo,
          ],
        )
        if (ident) {
          customerId ??= ident.medusa_customer_id ?? null
          email ??= ident.email_normalized ?? null
        }
      }

      if (!email && customerId && tables.has_customer) {
        const {
          rows: [cus],
        } = await db.query<{ email: string | null }>(
          `SELECT email FROM customer WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
          [customerId],
        )
        email = cus?.email ?? null
      }
    }

    if ((!customerId || !email) && uOrder.medusa_order_id && tables.has_order) {
      const {
        rows: [linkedNative],
      } = await db.query<{ customer_id: string | null; email: string | null }>(
        `SELECT customer_id, email FROM "order" WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
        [uOrder.medusa_order_id],
      )
      if (linkedNative) {
        customerId ??= linkedNative.customer_id ?? null
        email ??= linkedNative.email ?? null
      }
    }

    return {
      order_no: uOrder.order_no,
      customer_id: customerId,
      email,
    }
  }

  return undefined
}

export async function currentPhysicalAnchor(acl: MedusaCustomizationAcl, order: CustomOrder) {
  try {
    return await acl.resolvePhysicalAnchorSku({
      product_id: order.product_id,
      variant_id: order.variant_id,
      sku: order.sku,
    })
  } catch (error) {
    if (
      error instanceof ContractValidationError ||
      (error instanceof CustomizationError && error.httpStatus === 422)
    ) {
      throw new CustomizationError(
        422,
        'PHYSICAL_ANCHOR_UNAVAILABLE',
        'Refresh the SKU and select a published, shippable physical jewelry variant',
      )
    }
    throw error
  }
}

/**
 * Attach shipping address captured on a payment card to `d4u_custom_order.shipping_address_json`
 * (always, whether anchored or unbound) AND, when a legacy native `"order"` anchor exists,
 * mirror into `order_address` + `"order".shipping_address_id` under the original safety checks.
 */
export async function attachCardShipping(
  db: Connection,
  order: CustomOrder,
  nativeId: string | null | undefined,
  address: CardPaymentAddress,
) {
  if (order.shipped_at || !['draft', 'active'].includes(order.status)) return
  await contactSavepoint(db, async () => {
    const actionOrderId = nativeId || order.medusa_order_id || order.id
    const {
      rows: [custom],
    } = await db.query<{
      id: string
      shipping_address_json: Record<string, unknown> | null
    }>(
      `SELECT c.id, c.shipping_address_json
         FROM d4u_custom_order c
        WHERE c.id = $1 AND c.deleted_at IS NULL
          AND c.status IN ('draft', 'active') AND c.shipped_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM d4u_order_action a
             WHERE a.order_id = $2 AND a.state IN ('running', 'uncertain')
          )
        FOR UPDATE OF c NOWAIT`,
      [order.id, actionOrderId],
    )
    if (!custom) return

    let allowJsonUpdate =
      !custom.shipping_address_json || canAttachShipping(custom.shipping_address_json, address)

    const effectiveNativeId = nativeId || order.medusa_order_id || null
    let nativeRow: { shipping_address_id: string | null } | undefined
    if (effectiveNativeId) {
      const {
        rows: [hasNative],
      } = await db.query<{ ready: boolean }>(
        `SELECT to_regclass('order_address') IS NOT NULL AND to_regclass('"order"') IS NOT NULL AS ready`,
      )
      if (hasNative?.ready) {
        const {
          rows: [native],
        } = await db.query<{ shipping_address_id: string | null }>(
          `SELECT o.shipping_address_id FROM "order" o
            WHERE o.id=$1 AND o.deleted_at IS NULL AND o.status='pending' AND o.customer_id=$2
              AND o.metadata->>'custom_order_id'=$3 AND o.metadata->>'is_invoice' IS DISTINCT FROM 'true'
              AND NOT EXISTS (SELECT 1 FROM order_fulfillment l JOIN fulfillment f ON f.id=l.fulfillment_id
                WHERE l.order_id=o.id AND l.deleted_at IS NULL AND f.deleted_at IS NULL AND f.canceled_at IS NULL
                  AND (f.shipped_at IS NOT NULL OR f.delivered_at IS NOT NULL))
              AND NOT EXISTS (SELECT 1 FROM order_item line WHERE line.order_id=o.id AND line.version=o.version
                AND line.deleted_at IS NULL AND (line.shipped_quantity>0 OR line.delivered_quantity>0))
              AND NOT EXISTS (SELECT 1 FROM d4u_order_action a WHERE a.order_id=o.id AND a.state IN ('running','uncertain'))
            FOR UPDATE OF o NOWAIT`,
          [effectiveNativeId, order.customer_id, order.id],
        )
        if (native) {
          let allowNativeUpdate = true
          if (native.shipping_address_id) {
            const {
              rows: [prior],
            } = await db.query(
              'SELECT * FROM order_address WHERE id=$1 AND deleted_at IS NULL FOR UPDATE NOWAIT',
              [native.shipping_address_id],
            )
            if (!prior || !canAttachShipping(prior, address)) {
              allowNativeUpdate = false
              if (!custom.shipping_address_json) allowJsonUpdate = false
            }
          }
          if (allowNativeUpdate) nativeRow = native
        }
      }
    }

    if (allowJsonUpdate) {
      await db.query(
        `UPDATE d4u_custom_order
            SET shipping_address_json = $2::jsonb,
                shipping_address_updated_at = now(),
                updated_at = now()
          WHERE id = $1`,
        [order.id, JSON.stringify(address)],
      )
    }

    if (effectiveNativeId && nativeRow) {
      const id = newId('ordaddr')
      await db.query(
        `INSERT INTO order_address
          (id,first_name,last_name,address_1,address_2,city,province,postal_code,country_code,phone)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          id,
          address.first_name,
          address.last_name,
          address.address_1,
          address.address_2,
          address.city,
          address.province,
          address.postal_code,
          address.country_code,
          address.phone,
        ],
      )
      await db.query('UPDATE "order" SET shipping_address_id=$2,updated_at=now() WHERE id=$1', [
        effectiveNativeId,
        id,
      ])
    }
  })
}

export async function persistCustomDisplayId(
  db: Connection,
  orderId: string,
  displayId: number | string | null | undefined,
): Promise<string | null> {
  const num = Number(displayId)
  if (!Number.isSafeInteger(num) || num <= 0) return null
  const {
    rows: [updated],
  } = await db.query<{ display_id: string }>(
    `UPDATE d4u_custom_order
        SET display_id = coalesce(display_id, $2::bigint),
            updated_at = now()
      WHERE id = $1
      RETURNING display_id::text AS display_id`,
    [orderId, num],
  )
  return updated?.display_id ?? String(num)
}

/**
 * Unbound promotion (`CUSTOM_NATIVE_ANCHOR_ENABLED=false`):
 * - Zero Medusa `orders.createOrders()` calls, zero rows inserted into `"order"`.
 * - Allocates `display_id` from shared `public.order_display_id_seq` (if not yet set).
 * - Persists `display_id` and `shipping_address_json` on `d4u_custom_order` inside `db` tx.
 * - Returns `null` (`medusa_order_id` remains `NULL`).
 */
export async function promoteDraftUnboundPg(
  acl: MedusaCustomizationAcl,
  order: CustomOrder,
  db: Connection,
  shipping?: CardPaymentAddress,
): Promise<null> {
  await currentPhysicalAnchor(acl, order)
  if (order.medusa_order_id) conflict('Native order identity changed')
  const {
    rows: [existingNative],
  } = await db.query<{ ready: boolean }>(
    `SELECT to_regclass('"order"') IS NOT NULL AS ready`,
  )
  if (existingNative?.ready) {
    const { rows: matches } = await db.query<{ id: string }>(
      `SELECT id FROM "order" WHERE metadata->>'custom_order_id'=$1 AND deleted_at IS NULL LIMIT 1`,
      [order.id],
    )
    if (matches.length) conflict('Native anchor already exists for custom order')
  }

  let displayId = order.display_id
  if (displayId == null) {
    const {
      rows: [seq],
    } = await db.query<{ display_id: string }>(
      `SELECT nextval('public.order_display_id_seq')::bigint::text AS display_id`,
    )
    displayId = seq.display_id
  }
  await persistCustomDisplayId(db, order.id, displayId)
  if (shipping) {
    await attachCardShipping(db, order, null, shipping)
  }
  return null
}

export function createPgCustomizationAcl(pool: Pool): MedusaCustomizationAcl {
  return {
    resolvePhysicalAnchorSku: input => resolvePhysicalAnchorSkuPg(pool, input),
    resolveOrEnsureCustomer: input => resolveOrEnsureCustomerPg(pool, input),
    shippingSource: id => shippingSourcePg(pool, id),
    async cancelMedusaOrder(id) {
      // Unbound orders never invoke cancelMedusaOrder. Cancelling a legacy anchored native order
      // requires the Medusa order module container on Express.
      throw new NativeAnchorRequiredError(
        `Cancelling legacy anchored native order ${id} requires Medusa container`,
      )
    },
  }
}

export interface PgCustomizationRuntimeOptions {
  pool?: Pool
  returnRefSecret?: string | Buffer
  eventSink?: CustomDomainEventSink
  oceanPolicy?: CustomizationRuntime['oceanPolicy']
  env?: NodeJS.ProcessEnv
}

/**
 * Pure PostgreSQL CustomizationRuntime for Fastify 5 and Worker 69 (zero `@medusajs/*` imports).
 *
 * When `CUSTOM_NATIVE_ANCHOR_ENABLED=false`, full lifecycle including draft promotion works
 * 100% natively in PostgreSQL. When `CUSTOM_NATIVE_ANCHOR_ENABLED=true`, draft promotion
 * requires a Medusa container and throws a retryable `NativeAnchorRequiredError` so worker
 * recovery defers to `165` without poisoning intents.
 */
export function pgCustomizationRuntime(
  options: PgCustomizationRuntimeOptions = {},
): CustomizationRuntime {
  const env = options.env ?? process.env
  const pool = options.pool ?? database(env.DATABASE_URL!)
  const acl = createPgCustomizationAcl(pool)
  const secret = options.returnRefSecret ?? env.JWT_SECRET
  const eventSink = options.eventSink ?? customOutbox

  const runtime: CustomizationRuntime = {
    reader: {
      query: pool.query.bind(pool),
      snapshot: run =>
        pgTransaction(pool, 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', run),
    },
    returnRefSecret: typeof secret === 'string' || Buffer.isBuffer(secret) ? secret : undefined,
    acl,
    intentGateway: createCustomPaymentGateway(),
    oceanPolicy: options.oceanPolicy,
    async transaction(run) {
      const observers: ((db: Connection, runtime: CustomizationRuntime) => Promise<unknown>)[] = []
      const committed = await pgTransaction(pool, 'BEGIN', async db => {
        const changed = new Set<string>()
        const result = await run({
          query: db.query.bind(db),
          eventSink,
          afterCommit: work => observers.push(work),
          observeOrder: id => changed.add(id),
          checkOrder: (order, action, amount, intent) =>
            checkCustomOrder(db, order, action, amount, intent),
          promoteDraftToMedusaOrder: (order, shipping) => {
            if (isCustomNativeAnchorEnabled(env)) {
              throw new NativeAnchorRequiredError()
            }
            return promoteDraftUnboundPg(acl, order, db, shipping)
          },
        })
        for (const id of [...changed].sort()) await recordOrderEvents(db, id)
        return result
      })
      for (const work of observers) bestEffort(() => work(pool, runtime))
      return committed
    },
  }
  return runtime
}
