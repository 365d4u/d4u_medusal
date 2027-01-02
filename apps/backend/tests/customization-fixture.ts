import { fundsSchema } from '../src/modules/payment-shared/schema'
import { customOutbox } from '../src/modules/customization/outbox'
import { PGlite } from '@electric-sql/pglite'
import { initializeCustomizationSchema } from '../src/modules/customization/schema-v1'
import { createDefaultGenericJewelryAnchor, assertPhysicalJewelryAnchor } from '../src/shared/contracts'
import type { CustomizationRuntime, Actor, Row } from '../src/modules/customization/store'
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
  await pg.exec(`
    CREATE SEQUENCE IF NOT EXISTS public.order_display_id_seq START WITH 210000 INCREMENT BY 1;
    ALTER TABLE public.d4u_custom_order
      ADD COLUMN IF NOT EXISTS display_id bigint CHECK (display_id IS NULL OR display_id > 0),
      ADD COLUMN IF NOT EXISTS shipping_address_json jsonb,
      ADD COLUMN IF NOT EXISTS shipping_address_updated_at timestamptz;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_d4u_custom_order_display_id
      ON public.d4u_custom_order (display_id)
      WHERE display_id IS NOT NULL AND deleted_at IS NULL;
  `)
  for (const sql of fundsSchema) await pg.query(sql)
  await pg.exec('CREATE TABLE fixture_native_order (id text PRIMARY KEY, cancelled boolean NOT NULL DEFAULT false, verified boolean DEFAULT false)')
  let failPromotion = ''
  const customers = new Map<string, string>()
  const acl: MedusaCustomizationAcl = {
    async resolvePhysicalAnchorSku(input) {
      const generic = createDefaultGenericJewelryAnchor({ physical_product_id: 'prod_generic', physical_variant_id: 'var_generic' })
      return input.sku && input.sku !== generic.physical_sku ? assertPhysicalJewelryAnchor({ ...generic, physical_sku: input.sku,
        physical_product_id: 'prod_jewel', physical_variant_id: 'var_jewel', requires_shipping: input.sku !== 'DIGITAL' }) : generic
    },
    async resolveOrEnsureCustomer(input) {
      const email = input.customer_email?.toLowerCase() ?? customers.get(input.customer_id ?? '') ?? 'customer@example.test'
      const id = input.customer_id ?? 'cus_' + email
      customers.set(id, email)
      return { id, email }
    },
    async cancelMedusaOrder(id) {
      await pg.query('UPDATE fixture_native_order SET cancelled=true WHERE id=$1', [id])
    },
  }
  const rt: CustomizationRuntime = {
    acl, returnRefSecret: 'fixture-return-key',
    reader: { query: pg.query.bind(pg), snapshot: run => pg.transaction(async tx => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      return run(tx)
    }) },
    transaction: run => pg.transaction(tx => run({ query: tx.query.bind(tx), eventSink: customOutbox,
      async checkOrder(order,action) {
        if (action==='ship' && !(await tx.query('SELECT 1 FROM fixture_native_order WHERE id=$1 AND verified',[order.medusa_order_id])).rows.length)
          throw new Error('Fixture shipping address is not verified')
      }, async promoteDraftToMedusaOrder(o) {
      const id = 'order_' + o.id
      await tx.query('INSERT INTO fixture_native_order(id) VALUES ($1)', [id])
      if (o.id === failPromotion) throw new Error('Native promotion failed')
      return id
    } })),
    gateway: { async verifyCapture(input) { return { provider_payment_id: input.receipt_reference } } },
  }
  const draft = (body: Row = {}) => createCustomDraft(rt, { actor: clerk, body: {
    title: 'Bespoke ring', product_total_cents: 150_000, shipping_fee_cents: 3500,
    customer_id: 'cus_a', customer_email: 'a@example.test', ...body } })
  const pay = (id: string, amount: number, key: string, extra: Row = {}) =>
    recordCustomPayment(rt, { id, actor: finance, body: { note: 'Cash register', amount_cents: amount, idempotency_key: key, ...extra } })
  const card = (items: Row[], extra: Row = {}) => createCombinedPaymentCard(rt, { actor: clerk, body: { items, ...extra } })
  const settle = (token: string, key: string, extra: Row = {}) => settleCombinedPaymentCard(rt, {
    id: token, actor: { type: 'card', id: 'token-holder' }, body: { idempotency_key: key, payment_provider: 'paypal_ppcp', receipt_reference: key, ...extra } })
  return { rt, pg, draft, pay, card, settle, failOn: (id: string) => { failPromotion = id } }
}
