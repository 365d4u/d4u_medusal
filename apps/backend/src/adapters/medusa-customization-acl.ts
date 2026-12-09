import { Modules } from '@medusajs/framework/utils'
import type { MedusaContainer, IOrderModuleService, ICustomerModuleService, IProductModuleService } from '@medusajs/framework/types'
import type { EntityManager } from '@medusajs/framework/mikro-orm/postgresql'
import { database } from '../modules/payment-shared/security'
import { paymentSettings } from '../lib/store-management'
import { assertNonEmptyString, assertPhysicalJewelryAnchor, DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU as GENERIC, formatCentsToMajorString, isSimpleEmail,
  type PhysicalJewelryAnchor, type CustomOrderDomainWebhookEvent, type PaymentProviderCode } from '../shared/contracts'
import { CustomizationError, type CustomOrder, type Connection, type CustomizationRuntime } from '../modules/customization/store'

export interface AnchorInput { sku?: string; product_id?: string; variant_id?: string }
export interface CustomerInput { customer_id?: string; customer_email?: string }
export interface MedusaCustomizationAcl {
  resolvePhysicalAnchorSku(input: AnchorInput): Promise<PhysicalJewelryAnchor>
  resolveOrEnsureCustomer(input: CustomerInput): Promise<{ id: string; email: string }>
  promoteDraftToMedusaOrder(order: CustomOrder): Promise<string>
}
export interface CustomPaymentGatewayAdapter {
  // Verify an already captured receipt bound to this resource, amount, currency and key.
  verifyCapture(input: { resource_id: string; idempotency_key: string; amount_cents: number;
    currency_code: string; provider: PaymentProviderCode; receipt_reference?: string }): Promise<{ provider_payment_id: string }>
}
export interface CustomDomainEventSink {
  append(db: Connection, events: CustomOrderDomainWebhookEvent[]): Promise<void>
}

function invalid(message: string): never { throw new CustomizationError(422, 'INVALID_ANCHOR_OR_CUSTOMER', message) }

// Each Medusa module owns separate entity metadata. Fork its own manager and bind it
// to the same PostgreSQL transaction for atomic native writes and custom ledger writes.
type ScopedService<T> = T & { __container__: { manager: EntityManager } }
function nativeContext<T>(service: ScopedService<T>, owner: EntityManager) {
  const manager = service.__container__.manager.fork()
  manager.setTransactionContext(owner.getTransactionContext()!)
  return { transactionManager: manager, preventReleaseEvents: true }
}

function medusaAcl(scope: MedusaContainer, owner: EntityManager, db: Connection): MedusaCustomizationAcl {
  const products = scope.resolve<ScopedService<IProductModuleService>>(Modules.PRODUCT)
  const customers = scope.resolve<ScopedService<ICustomerModuleService>>(Modules.CUSTOMER)
  const orders = scope.resolve<IOrderModuleService>(Modules.ORDER)
  return {
    async resolvePhysicalAnchorSku(input) {
      for (const [field,value] of Object.entries(input)) if (value !== undefined) assertNonEmptyString(value, field)
      const sku = input.sku ?? (!input.variant_id && !input.product_id ? GENERIC : undefined)
      const context = nativeContext(products, owner)
      if (sku === GENERIC) await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [GENERIC])
      const variants = await products.listProductVariants({ ...(sku ? { sku } : {}), ...(input.variant_id ? { id: input.variant_id } : {}),
        ...(input.product_id ? { product_id: input.product_id } : {}) }, { relations: ['product'], take: 2 }, context)
      if (variants.length > 1) invalid('Select a specific physical variant')
      let variant = variants[0]
      const existingVariant = !!variant
      if (!variant && sku === GENERIC && !input.variant_id && !input.product_id) {
        const metadata = { requires_shipping: true, is_billable_digital_good: false, product_classification: 'physical_custom_jewelry' }
        const product = await products.createProducts({ title: 'Custom jewelry', handle: 'd4u-custom-jewelry-generic',
          status: 'draft', is_giftcard: false, metadata, options: [{ title: 'Type', values: ['Custom'] }],
          variants: [{ title: 'Custom jewelry', sku, manage_inventory: false, options: { Type: 'Custom' }, metadata }] }, context)
        ;[variant] = await products.listProductVariants({ product_id: product.id, sku }, { relations: ['product'] }, context)
      }
      if (!variant || (input.product_id && variant.product_id !== input.product_id)) invalid('Physical variant not found')
      const product = variant.product
      const facts = [variant.metadata, product?.metadata]
      let shippable = variant.requires_shipping === true || facts.some(m => m?.requires_shipping === true)
      if (existingVariant) {
        const linked = await scope.resolve('query').graph({ entity: 'variant', filters: { id: variant.id },
          fields: ['id', 'inventory_items.inventory.requires_shipping', 'product.shipping_profile.id'] })
        const item = linked.data[0]
        const inventory = item?.inventory_items ?? []
        shippable = inventory.length > 0 ? inventory.every(link => link?.inventory?.requires_shipping === true) : shippable || !!item?.product?.shipping_profile?.id
      }
      // Catalog metadata explicitly identifies eligible jewelry. Conflicting digital or non-shipping flags veto billing.
      return assertPhysicalJewelryAnchor({ physical_product_id: variant.product_id, physical_variant_id: variant.id,
        physical_sku: variant.sku, product_classification: variant.metadata?.product_classification ?? product?.metadata?.product_classification,
        requires_shipping: variant.requires_shipping !== false && !facts.some(m => m?.requires_shipping === false) && shippable,
        is_billable_digital_good: product?.is_giftcard === true || facts.some(m => m?.is_billable_digital_good === true),
        is_generic_fallback: variant.sku === GENERIC })
    },
    async resolveOrEnsureCustomer(input) {
      const context = nativeContext(customers, owner)
      if (input.customer_id !== undefined) assertNonEmptyString(input.customer_id, 'customer_id')
      if (input.customer_email !== undefined && !isSimpleEmail(input.customer_email)) invalid('Invalid customer email')
      const email = input.customer_email?.trim().toLowerCase()
      if (!input.customer_id && !isSimpleEmail(email)) invalid('A valid customer email is required')
      if (email) await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['custom-customer:' + email])
      const matches = await customers.listCustomers(input.customer_id ? { id: input.customer_id } : { email }, { take: 2 }, context)
      if (matches.length > 1) invalid('Select a customer ID for this email')
      if (input.customer_id && (!matches[0] || (email && matches[0].email.toLowerCase() !== email))) invalid('Customer identity mismatch')
      const customer = matches[0] ?? await customers.createCustomers({ email: email! }, context)
      return { id: customer.id, email: customer.email }
    },
    async promoteDraftToMedusaOrder(order) {
      if (order.medusa_order_id) return order.medusa_order_id
      // The caller holds the custom order lock. Read-only module links resolve these stored FKs at query time.
      const context = { transactionManager: owner, preventReleaseEvents: true }
      const filters = { customer_id: order.customer_id, metadata: { custom_order_id: order.id } }
      const [existing] = await orders.listOrders(filters, { select: ['id'], take: 1 }, context)
      if (existing) return existing.id
      const native = await orders.createOrders({ customer_id: order.customer_id, email: order.customer_email,
        currency_code: order.currency_code, no_notification: true, metadata: { custom_order_id: order.id },
        items: [{ title: order.title, product_id: order.product_id, variant_id: order.variant_id, variant_sku: order.sku,
          quantity: 1, requires_shipping: true, unit_price: formatCentsToMajorString(order.product_total_cents) }],
        shipping_methods: [{ name: 'Custom jewelry shipping', amount: formatCentsToMajorString(order.shipping_fee_cents) }] },
        context)
      return native.id
    },
  }
}
export function customizationRuntime(scope: MedusaContainer): CustomizationRuntime {
  const injected = scope.resolve<CustomizationRuntime>('customizationRuntime', { allowUnregistered: true })
  if (injected) return injected
  const orders = scope.resolve<ScopedService<IOrderModuleService>>(Modules.ORDER)
  return { reader: database(process.env.DATABASE_URL!), gateway: scope.resolve('customPaymentGateway', { allowUnregistered: true }),
    oceanPolicy: async () => (await paymentSettings(process.env.DATABASE_URL!)).ocean,
    transaction: run => orders.__container__.manager.fork().transactional(async manager => {
      const trx = manager.getTransactionContext()!
      // Knex owns this client until its transaction finishes. Never release it independently.
      const client: Connection = await trx.client.acquireConnection()
      return run({ query: client.query.bind(client), acl: medusaAcl(scope, manager, client),
        eventSink: scope.resolve<CustomDomainEventSink>('customDomainEventSink', { allowUnregistered: true }) })
    }),
  }
}
