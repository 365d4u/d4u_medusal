import { PGlite } from '@electric-sql/pglite'
import { initializeCustomizationSchema } from '../src/modules/customization/schema-v1'
import { createDefaultGenericJewelryAnchor, assertPhysicalJewelryAnchor } from '../src/shared/contracts'
import type { CustomizationRuntime, Actor, Connection, Row } from '../src/modules/customization/store'
import type { MedusaCustomizationAcl } from '../src/adapters/medusa-customization-acl'
import { createCustomDraft } from '../src/workflows/customization/orders'
import { recordCustomPayment } from '../src/workflows/customization/payments'
import { createCombinedPaymentCard, settleCombinedPaymentCard } from '../src/workflows/customization/cards'

export const clerk: Actor = { type: 'staff', id: 'staff_1', role: 'staff', is_superadmin: false }
export const supervisor: Actor = { type: 'staff', id: 'staff_2', role: 'supervisor', is_superadmin: false }
export const admin: Actor = { type: 'staff', id: 'staff_admin', role: 'admin', is_superadmin: true }
export const finance: Actor = { type: 'staff', id: 'staff_fin', role: 'finance', is_superadmin: false }
export async function fixture() {
  const pg = new PGlite()
  await initializeCustomizationSchema(pg)
  await pg.exec('CREATE TABLE fixture_native_order (id text PRIMARY KEY)')
  let failPromotion = ''
  const acl = (db: Connection): MedusaCustomizationAcl => ({
    async resolvePhysicalAnchorSku(input) {
      const generic = createDefaultGenericJewelryAnchor({ physical_product_id: 'prod_generic', physical_variant_id: 'var_generic' })
      return input.sku ? assertPhysicalJewelryAnchor({ ...generic, physical_sku: input.sku,
        physical_product_id: 'prod_jewel', physical_variant_id: 'var_jewel', requires_shipping: input.sku !== 'DIGITAL' }) : generic
    },
    async resolveOrEnsureCustomer(input) {
      const email = input.customer_email ?? 'customer@example.test'
      return { id: input.customer_id ?? 'cus_' + email, email }
    },
    async promoteDraftToMedusaOrder(o) {
      const id = 'order_' + o.id
      await db.query('INSERT INTO fixture_native_order VALUES ($1)', [id])
      if (o.id === failPromotion) throw new Error('Native promotion failed')
      return id
    },
  })
  const rt: CustomizationRuntime = {
    reader: pg, transaction: run => pg.transaction(tx => run({ query: tx.query.bind(tx), acl: acl(tx) })),
    gateway: { async verifyCapture(input) { return { provider_payment_id: input.resource_id + '/' + input.idempotency_key } } },
  }
  const draft = (body: Row = {}) => createCustomDraft(rt, { actor: clerk, body: {
    title: 'Bespoke ring', product_total_cents: 150_000, shipping_fee_cents: 3500,
    customer_id: 'cus_a', customer_email: 'a@example.test', ...body } })
  const pay = (id: string, amount: number, key: string, extra: Row = {}) =>
    recordCustomPayment(rt, { id, actor: clerk, body: { amount_cents: amount, idempotency_key: key, ...extra } })
  const card = (items: Row[], extra: Row = {}) => createCombinedPaymentCard(rt, { actor: clerk, body: { items, ...extra } })
  const settle = (token: string, key: string, extra: Row = {}) => settleCombinedPaymentCard(rt, {
    id: token, actor: { type: 'card', id: 'token-holder' }, body: { idempotency_key: key, payment_provider: 'paypal_ppcp', ...extra } })
  return { rt, pg, draft, pay, card, settle, failOn: (id: string) => { failPromotion = id } }
}
