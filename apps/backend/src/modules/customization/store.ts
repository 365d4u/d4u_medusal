import { randomUUID } from 'node:crypto'
import type { CombinedCardConflictReason, CustomOrderLedgerStatus, PhysicalJewelryAnchor, FulfillmentStageNo, StageThresholdOverrides, ThresholdPolicyTemplate, CombinedPaymentCardItemDTO } from '../../shared/contracts'
import type { MedusaCustomizationAcl, CaptureVerifier, CustomDomainEventSink } from '../../adapters/medusa-customization-acl'

export type Row = Record<string, any>
export interface CustomOrder extends Row {
  id: string
  status: CustomOrderLedgerStatus
  customer_id: string
  customer_email: string
  order_no: string
  medusa_order_id: string | null
  current_stage: FulfillmentStageNo
  stage_started: boolean
  product_total_cents: number
  shipping_fee_cents: number
  refunded_total_cents: number
  paid_total_cents: number
  currency_code: string
  version: number
  threshold_policy_snapshot_json: ThresholdPolicyTemplate
  custom_stage_thresholds_json: StageThresholdOverrides | null
}
export interface PaymentCard extends Row {
  id: string
  card_no: string
  access_token: string
  total_amount_cents: number
  ocean_over_limit: boolean
  ocean_exempt_by_staff_id: string | null
  idempotency_key: string | null
  receipt_json: Row | null
  status: 'open' | 'processing' | 'paid' | 'cancelled' | 'expired'
  customer_id: string
  customer_email: string
  currency_code: string
  expires_at: string | Date | null
  items_json: CombinedPaymentCardItemDTO[]
}
export interface Connection {
  query<T extends Row = Row>(sql: string, params?: any[]): Promise<{ rows: T[] }>
}
export interface Transaction extends Connection {
  promoteDraftToMedusaOrder(order: CustomOrder): Promise<string>
  eventSink: CustomDomainEventSink
}
export interface CustomizationRuntime {
  acl: MedusaCustomizationAcl
  reader: Connection & { snapshot<T>(run: (db: Connection) => Promise<T>): Promise<T> }
  transaction<T>(run: (tx: Transaction) => Promise<T>): Promise<T>
  gateway?: CaptureVerifier
  returnRefSecret?: string | Buffer
  intentGateway?: import('../../adapters/custom-payment-gateway').CustomPaymentGatewayAdapter
  oceanPolicy?: () => Promise<{ enabled: boolean; threshold: number; currency: string }>
}
export type Actor =
  | { type: 'staff'; id: string; role: 'staff' | 'supervisor' | 'finance' | 'admin'; is_superadmin: boolean; can_manage_payment_limit?: boolean; crm?: { agent_id?: string } }
  | { type: 'customer' | 'card'; id: string }
export class CustomizationError extends Error {
  constructor(readonly httpStatus: number, readonly code: string, message: string) { super(message) }
}
export class CardConflict extends CustomizationError {
  constructor(readonly conflicts: { custom_order_id?: string; reason: CombinedCardConflictReason }[], message = 'Refresh the payment card') {
    super(409, 'COMBINED_PAYMENT_CONFLICT', message)
  }
}
export function conflict(message: string): never { throw new CustomizationError(409, 'PAYMENT_CONFLICT', message) }
export function forbidden(): never { throw new CustomizationError(403, 'FORBIDDEN', 'Access denied') }
export function notFound(): never { throw new CustomizationError(404, 'NOT_FOUND', 'Resource not found') }
export function staff(actor: Actor) {
  if (actor.type !== 'staff' || !actor.id.trim()) forbidden()
  return actor
}
export function staffCapabilities(employee: Extract<Actor, { type: 'staff' }>) {
  const admin = employee.is_superadmin || employee.role === 'admin'
  return {
    can_override_stage_1_to_3: admin || employee.role === 'supervisor',
    can_override_stage_4: employee.is_superadmin,
    can_exempt_ocean: employee.is_superadmin || employee.can_manage_payment_limit === true,
    can_finance: admin || employee.role === 'finance',
    can_admin: admin,
  }
}
export function requireFinance(actor: Actor) {
  if (!staffCapabilities(staff(actor)).can_finance) forbidden()
}
export function owned(order: CustomOrder, actor: Actor) {
  if (actor.type === 'customer' && order.customer_id !== actor.id) notFound()
}
export function assertMutable(order: CustomOrder) {
  if (order.status === 'shipped' || order.status === 'completed' || order.status === 'cancelled') conflict('Order is closed')
}
// Unpublished sessions can be closed immediately. Pending gateway sales still need PSP readback.
export async function expireUnissuedOrderIntents(tx: Transaction, orderId: string) {
  await tx.query(`UPDATE d4u_custom_payment_intent SET status='expired', failure_code='TARGET_NOT_PAYABLE',
    updated_at=now(), version=version+1 WHERE provider_payment_id IS NULL AND status IN ('created','failed')
    AND (custom_order_id=$1 OR (payment_card_id IS NOT NULL AND selected_order_ids_json ? $1))`, [orderId])
}
export const newId = (prefix: string) => prefix + '_' + randomUUID()
export function anchorColumns(a: PhysicalJewelryAnchor) {
  return { product_id: a.physical_product_id, variant_id: a.physical_variant_id, sku: a.physical_sku,
    product_classification: a.product_classification, requires_shipping: a.requires_shipping,
    is_billable_digital_good: a.is_billable_digital_good }
}
export async function ordersById(db: Connection, ids: string[], lock = false) {
  return (await db.query<CustomOrder>(`SELECT * FROM d4u_custom_order
    WHERE id = ANY($1::text[]) AND deleted_at IS NULL ORDER BY id ${lock ? 'FOR UPDATE' : ''}`, [ids])).rows
}
export async function getOrder(db: Connection, id: string, lock = false) {
  return (await ordersById(db, [id], lock))[0] ?? notFound()
}
// Admin input only. A real primary key takes precedence over a lowercased business number.
export async function resolveCustomOrderId(db: Connection, idOrOrderNo: string): Promise<string> {
  const primaryKey = idOrOrderNo.startsWith('CO_') ? null : idOrOrderNo
  const orderNo = idOrOrderNo.replace(/^co_/, 'CO_')
  const { rows } = await db.query<{ id: string }>(`SELECT id FROM d4u_custom_order
    WHERE deleted_at IS NULL AND (id=$1 OR order_no=$2)
    ORDER BY (id=$1) DESC LIMIT 1`, [primaryKey, orderNo])
  if (!rows.length) throw new CustomizationError(404, 'ORDER_NOT_FOUND', 'Custom order not found')
  return rows[0].id
}
export async function orderForChange(db: Connection, idOrOrderNo: string, expectedVersion?: number) {
  const order = await getOrder(db, await resolveCustomOrderId(db, idOrOrderNo), true)
  assertOrderVersion(order, expectedVersion)
  return order
}
export function assertOrderVersion(order: CustomOrder, expectedVersion?: number) {
  if (expectedVersion !== undefined && expectedVersion !== order.version) conflict('Order version changed')
}
export async function getCard(db: Connection, value: string, byToken = false, lock = false): Promise<PaymentCard> {
  const card = (await db.query<PaymentCard>(`SELECT * FROM d4u_custom_payment_card
    WHERE ${byToken ? 'access_token' : 'id'} = $1 AND deleted_at IS NULL ORDER BY id ${lock ? 'FOR UPDATE' : ''}`, [value])).rows[0] ?? notFound()
  return { ...card, total_amount_cents: Number(card.total_amount_cents) }
}

type Table = 'order' | 'payment_card' | 'payment_tranche' | 'quote_revision' | 'artifact' | 'stage_override' | 'payment_intent' | 'refund'
// Column names come exclusively from call-site literals. JSON serialization is explicit for both PG drivers.
function values(fields: Row) {
  return Object.entries(fields).map(([key, value]) =>
    value != null && (key.endsWith('_json') || key === 'media_urls') ? JSON.stringify(value) : value)
}
export async function insert<T extends Row = Row>(db: Connection, table: Table, fields: Row) {
  const keys = Object.keys(fields)
  return (await db.query<T>(`INSERT INTO d4u_custom_${table} (${keys.join(', ')})
    VALUES (${keys.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING *`, values(fields))).rows[0]
}
export async function update<T extends Row = Row>(db: Connection, table: Table, id: string, fields: Row) {
  const keys = Object.keys(fields)
  const version = table === 'order' || table === 'payment_card' || table === 'payment_intent' ? ', version = version + 1' : ''
  return (await db.query<T>(`UPDATE d4u_custom_${table} SET ${keys.map((k, i) => k + ' = $' + (i + 2)).join(', ')},
    updated_at = now()${version} WHERE id = $1 RETURNING *`, [id, ...values(fields)])).rows[0]
}
