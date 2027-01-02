import { Modules } from '@medusajs/framework/utils'
import type { MedusaContainer, IOrderModuleService } from '@medusajs/framework/types'
import type { Pool } from 'pg'
import { paymentSettings } from '../lib/store-management'
import { bestEffort } from '../lib/tracking/authoritative'
import { checkCustomOrder } from '../modules/customization/order-authority'
import { recordOrderEvents } from '../modules/customization/order-events'
import { customOutbox } from '../modules/customization/outbox'
import {
  conflict,
  type Connection,
  type CustomizationRuntime,
  type CustomOrder,
} from '../modules/customization/store'
import { database } from '../modules/payment-shared/security'
import {
  formatCentsToMajorString,
  type CardPaymentAddress,
} from '../shared/contracts'
import { createCustomPaymentGateway } from './custom-payment-gateway'
import {
  AmbiguousCustomerEmail,
  attachCardShipping,
  currentPhysicalAnchor,
  customerByEmail,
  isCustomNativeAnchorEnabled,
  persistCustomDisplayId,
  pgTransaction,
  promoteDraftUnboundPg,
  resolveOrEnsureCustomer,
  resolvePhysicalAnchorSkuPg,
  shippingSourcePg,
  type AnchorInput,
  type CaptureVerifier,
  type CustomDomainEventSink,
  type CustomerInput,
  type MedusaCustomizationAcl,
} from './pg-customization-acl'

export {
  AmbiguousCustomerEmail,
  attachCardShipping,
  currentPhysicalAnchor,
  customerByEmail,
  isCustomNativeAnchorEnabled,
  resolveOrEnsureCustomer,
  type AnchorInput,
  type CaptureVerifier,
  type CustomDomainEventSink,
  type CustomerInput,
  type MedusaCustomizationAcl,
}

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

function medusaAcl(_scope: MedusaContainer, getOrders: () => IOrderModuleService, pool: Pool): MedusaCustomizationAcl {
  return {
    shippingSource: id => shippingSourcePg(pool, id),
    resolvePhysicalAnchorSku: input => resolvePhysicalAnchorSkuPg(pool, input),
    resolveOrEnsureCustomer: input => resolveOrEnsureCustomer(pool, input),
    async cancelMedusaOrder(id) {
      // Ledger cancellation is already committed. Serialize simultaneous delivery/retry of the native cancellation.
      await pgTransaction(pool, 'BEGIN', async db => {
        const { rows } = await db.query("SELECT id,customer_id FROM d4u_custom_order WHERE medusa_order_id=$1 AND status='cancelled' AND deleted_at IS NULL ORDER BY id FOR UPDATE", [id])
        if (!rows.length) conflict('Native cancellation requires a cancelled custom order')
        const orders = getOrders()
        const native = await orders.retrieveOrder(id, { select: ['id', 'metadata', 'status','customer_id'] })
        if (rows.length!==1 || native.customer_id!==rows[0].customer_id || native.metadata?.custom_order_id!==rows[0].id)
          conflict('Native cancellation requires an unambiguous customer and order')
        if (native.status !== 'canceled') await orders.cancel(id)
      })
    },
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

async function promoteDraftToMedusaOrder(acl: MedusaCustomizationAcl, getOrders: () => IOrderModuleService, order: CustomOrder, db: Connection,
  shipping?: CardPaymentAddress): Promise<string | null> {
  if (!isCustomNativeAnchorEnabled()) {
    return promoteDraftUnboundPg(acl, order, db, shipping)
  }
  const orders = getOrders()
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
    await persistCustomDisplayId(db, order.id, existing.display_id)
    if (shipping) await attachCardShipping(db, order, existing.id, shipping)
    return existing.id
  }
  // The public service commits independently. On ledger rollback retain this
  // tagged, inaccessible anchor so a retry can bind the same identity.
  const native = await orders.createOrders({ customer_id: order.customer_id, email: order.customer_email,
    currency_code: order.currency_code, no_notification: true, metadata: orderMetadata(order.id),
    items: [{ title: order.title, product_id: order.product_id, variant_id: order.variant_id, variant_sku: order.sku,
      quantity: 1, requires_shipping: true, unit_price: formatCentsToMajorString(order.product_total_cents) }],
    shipping_methods: [{ name: 'Custom jewelry shipping', amount: formatCentsToMajorString(order.shipping_fee_cents) }] })
  await persistCustomDisplayId(db, order.id, native.display_id)
  if (shipping) await attachCardShipping(db, order, native.id, shipping)
  return native.id
}


export function customizationRuntime(scope: MedusaContainer): CustomizationRuntime {
  const injected = scope.resolve<CustomizationRuntime>('customizationRuntime', { allowUnregistered: true })
  if (injected) return injected
  const pool = database(process.env.DATABASE_URL!)
  let ordersService: IOrderModuleService | undefined
  const getOrders = () => (ordersService ??= scope.resolve<IOrderModuleService>(Modules.ORDER))
  const acl = medusaAcl(scope, getOrders, pool)
  const signingKey = scope.resolve('configModule', { allowUnregistered: true })?.projectConfig?.http?.jwtSecret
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
          promoteDraftToMedusaOrder: (order,shipping) => promoteDraftToMedusaOrder(acl, getOrders, order, db, shipping) })
        for (const id of [...changed].sort()) await recordOrderEvents(db,id)
        return result
      })
      for (const work of observers) bestEffort(()=>work(pool,runtime))
      return committed
    },
  }
  return runtime
}
