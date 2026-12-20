import { bestEffort } from '../lib/tracking/authoritative'
import { recordOrderEvents } from '../modules/customization/order-events'
import { checkCustomOrder } from '../modules/customization/order-authority'
import { Modules } from '@medusajs/framework/utils'
import type { MedusaContainer, IOrderModuleService, ICustomerModuleService, IProductModuleService } from '@medusajs/framework/types'
import type { Pool } from 'pg'
import { database } from '../modules/payment-shared/security'
import { createCustomPaymentGateway } from './custom-payment-gateway'
import { customOutbox } from '../modules/customization/outbox'
import { paymentSettings } from '../lib/store-management'
import { ContractValidationError, assertNonEmptyString, assertPhysicalJewelryAnchor, DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU as GENERIC, PRODUCT_CLASSIFICATIONS, formatCentsToMajorString, isSimpleEmail,
  type PhysicalJewelryAnchor, type CustomOutboxEvent, type PaymentProviderCode } from '../shared/contracts'
import { conflict, CustomizationError, type CustomOrder, type Connection, type CustomizationRuntime } from '../modules/customization/store'

export interface AnchorInput { sku?: string; product_id?: string; variant_id?: string }
export interface CustomerInput { customer_id?: string; customer_email?: string }
export interface MedusaCustomizationAcl {
  resolvePhysicalAnchorSku(input: AnchorInput): Promise<PhysicalJewelryAnchor>
  resolveOrEnsureCustomer(input: CustomerInput): Promise<{ id: string; email: string }>
  shippingSource?(id: string): Promise<{ order_no: string; customer_id?: string | null; email?: string | null } | undefined>
  cancelMedusaOrder(id: string): Promise<void>
}
export interface CaptureVerifier {
  // Verify an already captured receipt bound to this resource, amount, currency and key.
  verifyCapture(input: { resource_id: string; idempotency_key: string; amount_cents: number;
    currency_code: string; provider: PaymentProviderCode; receipt_reference: string }): Promise<{ provider_payment_id: string }>
}
export interface CustomDomainEventSink {
  append(db: Connection, events: CustomOutboxEvent[], paymentCardId?: string): Promise<void>
}

function invalid(message: string): never { throw new CustomizationError(422, 'INVALID_ANCHOR_OR_CUSTOMER', message) }

function orderMetadata(customOrderId: string) {
  return { custom_order_id: customOrderId, d4u_ledger_authority: 'customization_module', order_kind: 'custom_bespoke' }
}

async function tagNativeOrder(orders: IOrderModuleService, native: { id: string; metadata?: Record<string, unknown> | null }, customOrderId: string) {
  const metadata = orderMetadata(customOrderId)
  if (native.metadata?.custom_order_id != null && native.metadata.custom_order_id !== customOrderId)
    conflict('Native order is linked to a different custom order')
  if (Object.entries(metadata).some(([key, value]) => native.metadata?.[key] !== value))
    await orders.updateOrders(native.id, { metadata: { ...native.metadata, ...metadata } })
}

export class AmbiguousCustomerEmail extends CustomizationError {
  constructor() { super(422,'INVALID_ANCHOR_OR_CUSTOMER','Select a customer ID for this email') }
}

export async function customerByEmail(customers: ICustomerModuleService, email: string) {
  const normalized = email.trim().toLowerCase()
  const rows = await customers.listCustomers({ q: normalized }, { take: null })
  const matching = rows.filter(c => !c.deleted_at && c.email?.trim().toLowerCase() === normalized)
  const members = matching.filter(c => c.has_account)
  const candidates = members.length ? members : matching
  if (candidates.length > 1) throw new AmbiguousCustomerEmail()
  return candidates[0]
}

export async function resolveOrEnsureCustomer(customers: ICustomerModuleService, input: CustomerInput) {
  if (input.customer_id !== undefined) assertNonEmptyString(input.customer_id, 'customer_id')
  if (input.customer_email !== undefined && !isSimpleEmail(input.customer_email)) invalid('Invalid customer email')
  const email = input.customer_email?.trim().toLowerCase()
  if (!input.customer_id && !email) invalid('A valid customer email is required')
  const find = async () => {
    if (!input.customer_id) return customerByEmail(customers,email!)
    return (await customers.listCustomers({ id: input.customer_id }, { take: 1 }))[0]
  }
  let customer = await find()
  if (input.customer_id && (!customer || (email && customer.email.toLowerCase() !== email))) invalid('Customer identity mismatch')
  if (!customer) {
    try {
      customer = await customers.createCustomers({ email: email! })
    } catch (error) {
      customer = await find()
      if (!customer) throw error
    }
  }
  return { id: customer.id, email: customer.email }
}

function medusaAcl(scope: MedusaContainer, orders: IOrderModuleService, pool: Pool): MedusaCustomizationAcl {
  const products = scope.resolve<IProductModuleService>(Modules.PRODUCT)
  const customers = scope.resolve<ICustomerModuleService>(Modules.CUSTOMER)
  return {
    async shippingSource(id) {
      const [order] = await orders.listOrders({ id }, { select: ['id','display_id','customer_id','email','metadata'], take: 1 })
      if (!order || order.metadata?.custom_order_id) return
      return { order_no: String(order.display_id), customer_id: order.customer_id, email: order.email }
    },
    async resolvePhysicalAnchorSku(input) {
      for (const [field, value] of Object.entries(input)) if (value !== undefined) assertNonEmptyString(value, field)
      const sku = input.sku ?? (!input.variant_id && !input.product_id ? GENERIC : undefined)
      const find = () => products.listProductVariants({ ...(sku ? { sku } : {}), ...(input.variant_id ? { id: input.variant_id } : {}),
        ...(input.product_id ? { product_id: input.product_id } : {}) }, { relations: ['product'], take: 2 })
      let variants = await find()
      if (!variants.length && sku === GENERIC && !input.variant_id && !input.product_id) {
        const metadata = { requires_shipping: true, is_billable_digital_good: false, product_classification: 'physical_custom_jewelry' }
        try {
          await products.createProducts({ title: 'Custom jewelry', handle: 'd4u-custom-jewelry-generic',
            status: 'published', is_giftcard: false, metadata, options: [{ title: 'Type', values: ['Custom'] }],
            variants: [{ title: 'Custom jewelry', sku, manage_inventory: false, options: { Type: 'Custom' }, metadata }] })
        } catch (error) {
          // Another request can win the catalog's unique handle/SKU. Only accept a visible winner.
          variants = await find()
          if (!variants.length) throw error
        }
        if (!variants.length) variants = await find()
      }
      if (variants.length > 1) invalid('Select a specific physical variant')
      const variant = variants[0]
      if (!variant || variant.deleted_at || variant.product?.deleted_at || variant.product?.status !== 'published') invalid('Refresh the SKU and select a published physical variant')
      const product = variant.product
      const facts = [variant.metadata, product.metadata]
      if (facts.some(m => m?.product_classification != null && !PRODUCT_CLASSIFICATIONS.some(c => c === m.product_classification)))
        invalid('Refresh the SKU and select a physical jewelry variant')
      const { data } = await scope.resolve('query').graph({ entity: 'variant', filters: { id: variant.id },
        fields: ['id', 'inventory_items.inventory.requires_shipping', 'product.shipping_profile.id'] })
      const item = data[0]
      if (!item) invalid('Refresh the SKU and select a current physical variant')
      const inventory = item.inventory_items ?? []
      const shippable = inventory.length ? inventory.every(link => link?.inventory?.requires_shipping === true)
        : variant.requires_shipping === true || facts.some(m => m?.requires_shipping === true) || !!item.product?.shipping_profile?.id
      return assertPhysicalJewelryAnchor({ physical_product_id: variant.product_id, physical_variant_id: variant.id,
        physical_sku: variant.sku, product_classification: variant.metadata?.product_classification ?? product.metadata?.product_classification,
        requires_shipping: variant.requires_shipping !== false && !facts.some(m => m?.requires_shipping === false) && shippable,
        is_billable_digital_good: product.is_giftcard === true || facts.some(m => m?.is_billable_digital_good === true),
        is_generic_fallback: variant.sku === GENERIC })
    },
    resolveOrEnsureCustomer: input => resolveOrEnsureCustomer(customers, input),
    async cancelMedusaOrder(id) {
      // Ledger cancellation is already committed. Serialize simultaneous delivery/retry of the native cancellation.
      await pgTransaction(pool, 'BEGIN', async db => {
        const { rows } = await db.query("SELECT id,customer_id FROM d4u_custom_order WHERE medusa_order_id=$1 AND status='cancelled' AND deleted_at IS NULL ORDER BY id FOR UPDATE", [id])
        if (!rows.length) conflict('Native cancellation requires a cancelled custom order')
        const native = await orders.retrieveOrder(id, { select: ['id', 'metadata', 'status','customer_id'] })
        if (rows.length!==1 || native.customer_id!==rows[0].customer_id || native.metadata?.custom_order_id!==rows[0].id)
          conflict('Native cancellation requires an unambiguous customer and order')
        if (native.status !== 'canceled') await orders.cancel(id)
      })
    },
  }
}

export async function currentPhysicalAnchor(acl: MedusaCustomizationAcl, order: CustomOrder) {
  try {
    return await acl.resolvePhysicalAnchorSku({ product_id: order.product_id, variant_id: order.variant_id, sku: order.sku })
  } catch (error) {
    if (error instanceof ContractValidationError || (error instanceof CustomizationError && error.httpStatus === 422))
      throw new CustomizationError(422, 'PHYSICAL_ANCHOR_UNAVAILABLE', 'Refresh the SKU and select a published, shippable physical jewelry variant')
    throw error
  }
}

async function findNativeOrder(db: Connection, order: CustomOrder) {
  // Filtering by the requested customer here would hide an identity conflict
  // and create a second anchor when the first commit is being recovered.
  const {rows:matches}=await db.query<{id:string}>(`SELECT id FROM "order"
    WHERE metadata->>'custom_order_id'=$1 AND deleted_at IS NULL LIMIT 2`,[order.id])
  if (matches.length > 1) conflict('Multiple native orders are linked to this custom order')
  return matches[0]
}

async function promoteDraftToMedusaOrder(acl: MedusaCustomizationAcl, orders: IOrderModuleService, order: CustomOrder, db: Connection) {
  await currentPhysicalAnchor(acl, order)
  const found=await findNativeOrder(db,order)
  if (order.medusa_order_id && found?.id!==order.medusa_order_id) conflict('Native order identity changed')
  if (found) {
    const existing=await orders.retrieveOrder(found.id,{relations:['items']})
    const item=existing.items?.[0]
    const meta=existing.metadata
    if (existing.status!=='pending' || existing.customer_id!==order.customer_id ||
        existing.currency_code.toLowerCase()!==order.currency_code || meta?.custom_order_id!==order.id || meta.is_invoice ||
        (meta.order_kind && meta.order_kind!=='custom_bespoke') ||
        (meta.d4u_ledger_authority && meta.d4u_ledger_authority!=='customization_module') ||
        existing.items?.length!==1 || !item?.requires_shipping || Number(item.quantity)!==1 ||
        item.variant_id!==order.variant_id || item.product_id!==order.product_id)
      conflict('Native order recovery requires a matching physical anchor')
    const {rows}=await db.query(`SELECT 1 FROM order_payment_collection WHERE order_id=$1 AND deleted_at IS NULL
      UNION ALL SELECT 1 FROM order_fulfillment WHERE order_id=$1 AND deleted_at IS NULL
      UNION ALL SELECT 1 FROM d4u_custom_order WHERE medusa_order_id=$1 AND id<>$2 LIMIT 1`,[existing.id,order.id])
    if (rows.length) conflict('Native anchor already in use')
    await tagNativeOrder(orders, existing, order.id)
    return existing.id
  }
  // The public service commits independently. On ledger rollback retain this
  // tagged, inaccessible anchor so a retry can bind the same identity.
  const native = await orders.createOrders({ customer_id: order.customer_id, email: order.customer_email,
    currency_code: order.currency_code, no_notification: true, metadata: orderMetadata(order.id),
    items: [{ title: order.title, product_id: order.product_id, variant_id: order.variant_id, variant_sku: order.sku,
      quantity: 1, requires_shipping: true, unit_price: formatCentsToMajorString(order.product_total_cents) }],
    shipping_methods: [{ name: 'Custom jewelry shipping', amount: formatCentsToMajorString(order.shipping_fee_cents) }] })
  return native.id
}

async function pgTransaction<T>(pool: Pool, begin: string, run: (db: Connection) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  let discard = false
  try {
    await client.query(begin)
    const result = await run(client)
    const commit = await client.query('COMMIT')
    if (commit.command !== 'COMMIT') throw new Error('Database rolled back the transaction')
    return result
  } catch (error) {
    try { await client.query('ROLLBACK') } catch { discard = true }
    throw error
  } finally {
    client.release(discard)
  }
}


export function customizationRuntime(scope: MedusaContainer): CustomizationRuntime {
  const injected = scope.resolve<CustomizationRuntime>('customizationRuntime', { allowUnregistered: true })
  if (injected) return injected
  const pool = database(process.env.DATABASE_URL!)
  const orders = scope.resolve<IOrderModuleService>(Modules.ORDER)
  const acl = medusaAcl(scope, orders, pool)
  const signingKey = scope.resolve('configModule').projectConfig.http.jwtSecret
  const eventSink = scope.resolve<CustomDomainEventSink>('customDomainEventSink', { allowUnregistered: true }) ?? customOutbox
  const gateway = scope.resolve<import('./custom-payment-gateway').CustomPaymentGatewayAdapter | CaptureVerifier>('customPaymentGateway', { allowUnregistered: true })
  const runtime: CustomizationRuntime = {
    reader: { query: pool.query.bind(pool), snapshot: run => pgTransaction(pool, 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', run) },
    returnRefSecret: typeof signingKey === 'string' || Buffer.isBuffer(signingKey) ? signingKey : undefined,
    acl, gateway: gateway && 'verifyCapture' in gateway ? gateway : undefined,
    intentGateway: gateway && 'createSession' in gateway ? gateway : createCustomPaymentGateway(),
    oceanPolicy: async () => (await paymentSettings(process.env.DATABASE_URL!)).ocean,
    async transaction(run) {
      const observers: ((db: Connection, runtime: CustomizationRuntime) => Promise<unknown>)[] = []
      const committed = await pgTransaction(pool, 'BEGIN', async db => {
        const changed=new Set<string>()
        const result=await run({ query: db.query.bind(db), eventSink, afterCommit: work=>observers.push(work), observeOrder:id=>changed.add(id),
          checkOrder:(order,action,amount,intent)=>checkCustomOrder(db,order,action,amount,intent),
          promoteDraftToMedusaOrder: order => promoteDraftToMedusaOrder(acl, orders, order, db) })
        for (const id of [...changed].sort()) await recordOrderEvents(db,id)
        return result
      })
      for (const work of observers) bestEffort(()=>work(pool,runtime))
      return committed
    },
  }
  return runtime
}
