import { sharedPool } from '../db/pool'
import { pgCustomizationRuntime } from '../adapters/pg-customization-acl'
import { paymentIp } from './client-ip'
import { denyTransition, FlowTransitionError, requireCustomOrderAdminMutations } from './flow-transition-guards'
import { cardSubmissionClient } from '../modules/payment-shared/payment-contact'
import { trackingClient } from './tracking/client'
import { UnpaidShippingBills } from '../modules/customization/shipping-guard'
import { crmPrincipal } from './crm-integration-auth'
import { currentStaffGrant, allowsStaffRequest, type StaffGrant } from './staff-access'
import { oceanPolicy } from './payment-policy'
import { paymentSettings } from './store-management'
import {
  CardConflict,
  CustomizationError,
  forbidden,
  getCard,
  staff,
  staffCapabilities,
  type Actor,
  type CustomizationRuntime,
  type PaymentCard,
  type Row,
} from '../modules/customization/store'
import {
  listOrders,
  orderDetail,
  checkoutCard,
  publicOrder,
  requirePaidReceipt,
} from '../modules/customization/queries'
import { protectedCard } from '../modules/payment-shared/custom-protection'
import { adminCard } from '../modules/customization/workbench-queries'
import { resolveCustomStorefrontUrl } from '../modules/customization/payment-urls'
import {
  ContractValidationError,
  DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU,
  purchaseSignals,
} from '../shared/contracts'
import { purchaseEventId, recentCapture } from './tracking/authoritative'
import { cardPendingView } from '../modules/customization/card-recovery'
import { capturePaymentIntent } from '../workflows/customization/intents'
import { recordCustomPayment } from '../workflows/customization/payments'
import { cancelPaymentCard, createCombinedPaymentCard } from '../workflows/customization/cards'
import type { Command } from '../workflows/customization/orders'

export type CustomizationHttpRequest = {
  method: string
  originalUrl: string
  headers: Record<string, any>
  params: Record<string, any>
  query: Record<string, any>
  body?: unknown
  ip?: string
  socket?: { remoteAddress?: string }
  auth_context?: { actor_id?: string; actor_type?: string }
  staff_grant?: StaffGrant | null
  publishable_key_context?: { sales_channel_ids?: string[] }
  scope?: unknown
}

export type CustomizationHttpResponse = {
  setHeader(name: string, value: string | string[]): unknown
  status(code: number): { json(body: unknown): unknown }
}

export type Access = 'staff' | 'customer' | 'card' | 'return'
export type Execute = (rt: CustomizationRuntime, input: Command) => Promise<unknown>

async function verifiedActor(req: CustomizationHttpRequest, access: Access): Promise<Actor> {
  const crm = crmPrincipal(req as any)
  if (access === 'staff' && crm) return crm
  if (access === 'card' || access === 'return') return { type: 'card', id: 'token-holder' }
  const ctx = req.auth_context
  if (!ctx?.actor_id || ctx.actor_type !== (access === 'staff' ? 'user' : 'customer'))
    throw new CustomizationError(401, 'UNAUTHORIZED', 'Sign-in required')
  if (access === 'customer') return { type: 'customer', id: ctx.actor_id }
  const grant = req.staff_grant ?? (await currentStaffGrant(ctx.actor_id))
  if (!grant || !allowsStaffRequest(grant, req.method, req.originalUrl)) forbidden()
  return {
    type: 'staff',
    id: ctx.actor_id,
    role: grant.super_admin ? 'admin' : grant.custom_order_role ?? 'staff',
    is_superadmin: grant.super_admin === true,
    can_supervise: grant.can_supervise,
    can_manage_short_links: grant.super_admin || grant.pages.includes('short-links'),
    can_manage_payment_limit: grant.super_admin === true || grant.manage_payment_limit === true,
  }
}

export const paymentFields = new Set([
  'amount_cents',
  'currency_code',
  'payment_mode',
  'payment_provider',
  'payment_method',
  'receipt_reference',
  'idempotency_key',
  'expected_version',
  'selected_order_ids',
  'amount_overrides_cents',
  'installment_metadata',
])

export const sessionFields = new Set([
  'payment_provider',
  'payment_mode',
  'currency_code',
  'amount_cents',
  'expected_version',
  'idempotency_key',
  'selected_order_ids',
  'amount_overrides_cents',
  'return_path',
  'billing_address',
])

export const cardSessionFields = new Set([
  ...sessionFields,
  'contact_version',
  'email',
  'shipping_address',
  'same_address',
  'ocean_card_mode',
  'ocean_applepay_mode',
  'terms_accepted',
  'defer_wallet',
])

export function endpointWithRuntime(
  resolveRuntime: (req: CustomizationHttpRequest) => CustomizationRuntime,
  access: Access,
  execute: Execute,
  status = 200,
  acceptedFields = paymentFields,
) {
  return async (req: CustomizationHttpRequest, res: CustomizationHttpResponse) => {
    res.setHeader('Cache-Control', access === 'staff' ? 'private, no-store' : 'no-store')
    if (access !== 'staff') res.setHeader('Referrer-Policy', 'no-referrer')
    try {
      const actor = await verifiedActor(req, access)
      const body = (req.method === 'GET' ? req.query : req.body ?? {}) as Row
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw new CustomizationError(400, 'INVALID_BODY', 'Expected a JSON object')
      if (
        access !== 'staff' &&
        req.method === 'POST' &&
        Object.keys(body).some(key => !acceptedFields.has(key))
      )
        throw new CustomizationError(
          400,
          req.params.artifactId ? 'INVALID_ARTIFACT_FIELD' : 'INVALID_PAYMENT_FIELD',
          'Unsupported request field',
        )
      const run = () =>
        execute(resolveRuntime(req), {
          actor,
          id: req.params.product_id ?? req.params.intentId ?? req.params.token ?? req.params.id,
          artifactId: req.params.artifactId,
          body,
          ip: paymentIp(req as any),
          cardToken: req.params.token,
          idempotencyKey: req.headers?.['idempotency-key'],
          salesChannelIds: req.publishable_key_context?.sales_channel_ids ?? [],
        })
      const result =
        access === 'card' && acceptedFields === cardSessionFields
          ? await cardSubmissionClient.run(trackingClient(req as any), run)
          : await run()
      return res.status(status).json(result)
    } catch (e) {
      if (e instanceof FlowTransitionError) return denyTransition(req as any, res as any, e.reason)
      if (e instanceof UnpaidShippingBills) return res.status(409).json(e.response())
      if (e instanceof ContractValidationError) {
        return res
          .status(e.httpStatus)
          .json(access === 'staff' ? e.toJSON() : { code: e.code, message: e.message })
      }
      if (e instanceof CustomizationError && e.code === 'SHIPPING_BILL_NOT_PAYABLE')
        return res.status(409).json({ code: e.code, message: e.message })
      if (e instanceof CardConflict)
        return res.status(409).json({ code: e.code, message: e.message, conflicts: e.conflicts })
      if (
        access === 'card' &&
        !req.params.intentId &&
        !(e instanceof CustomizationError && e.code === 'PAYMENT_PENDING') &&
        ((e instanceof CustomizationError && e.httpStatus === 409) ||
          (e as { code?: string }).code === '23505')
      ) {
        return res.status(409).json({
          code: 'COMBINED_PAYMENT_CONFLICT',
          message: 'Payment conflicts with an existing record',
          conflicts: [{ reason: 'CARD_NOT_PAYABLE' }],
        })
      }
      if (e instanceof CustomizationError)
        return res.status(e.httpStatus).json({ code: e.code, message: e.message })
      if ((e as { code?: string }).code === '23505')
        return res.status(409).json({ code: 'CONFLICT', message: 'Resource or payment already exists' })
      return res
        .status(500)
        .json({ code: 'CUSTOMIZATION_UNAVAILABLE', message: 'Request could not be completed' })
    }
  }
}

export function pgEndpoint(
  access: Access,
  execute: Execute,
  status = 200,
  acceptedFields = paymentFields,
) {
  return endpointWithRuntime(
    () =>
      pgCustomizationRuntime({
        pool: sharedPool(),
        oceanPolicy: async () => (await paymentSettings(process.env.DATABASE_URL!)).ocean,
      }),
    access,
    execute,
    status,
    acceptedFields,
  )
}

export function pgCustomOrderMutation(execute: Execute, status = 200) {
  return pgEndpoint(
    'staff',
    (rt, command) => {
      requireCustomOrderAdminMutations()
      return execute(rt, command)
    },
    status,
  )
}

export const list: Execute = (rt, c) => rt.reader.snapshot(db => listOrders(db, c.body, c.actor))
export const detail: Execute = (rt, c) => rt.reader.snapshot(db => orderDetail(db, c.id!, c.actor))
export const policies = async (rt: CustomizationRuntime) => ({
  policies: (
    await rt.reader.query(
      'SELECT code,name,mode,stages_json,lock_final_shipment_full_payment,is_default FROM d4u_custom_threshold_policy WHERE active AND deleted_at IS NULL ORDER BY is_default DESC,code',
    )
  ).rows,
})

export const workbenchContext: Execute = async (rt, c) => {
  const employee = staff(c.actor)
  const [templates, configuredPolicy] = await Promise.all([policies(rt), rt.oceanPolicy?.()])
  const policy = configuredPolicy ?? oceanPolicy()
  const cents = Math.round(policy.threshold * 100)
  return {
    actor: {
      staff_id: employee.id,
      role: employee.role,
      is_superadmin: employee.is_superadmin,
      ...staffCapabilities(employee),
    },
    ocean_policy: {
      enabled: false,
      limit_cents: cents / 100 < policy.threshold ? cents + 1 : cents,
      currency_code: policy.currency,
    },
    ...templates,
    default_sku: DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU,
    storefront_origin: resolveCustomStorefrontUrl(),
  }
}

function adminCardDetail(card: PaymentCard, held = false) {
  const view = adminCard(card, resolveCustomStorefrontUrl(), held ? 'processing' : undefined)
  return {
    ...view,
    created_by_staff_id: card.created_by_staff_id,
    items_json: card.items_json.map(item => ({ ...item, allow_amount_edit: false })),
    version: card.version,
    updated_at: card.updated_at,
    deleted_at: card.deleted_at,
    raw_total_amount_cents: card.raw_total_amount_cents,
    idempotency_key: card.idempotency_key,
    provider: card.provider,
    provider_payment_id: card.provider_payment_id,
    ...(card.receipt_json === null && { receipt_json: null }),
    ...(view.effective_status === 'open' && { access_token: card.access_token }),
  }
}

export const issueCard: Execute = async (rt, c) =>
  adminCardDetail(await createCombinedPaymentCard(rt, c))
export const cancelCard: Execute = async (rt, c) => adminCardDetail(await cancelPaymentCard(rt, c))

export const cardDetail = async (rt: CustomizationRuntime, c: Command) => {
  const card = await getCard(rt.reader, c.id!, c.actor.type === 'card')
  const held = card.status !== 'paid' && (await protectedCard(rt.reader, card.id))
  if (c.actor.type !== 'card') return adminCardDetail(card, held)
  const view = await checkoutCard(rt.reader, card)
  if (held) return { ...view, status: 'processing', effective_status: 'processing' } as const
  const pending_attempt = await cardPendingView(rt.reader, card)
  return pending_attempt ? { ...view, pending_attempt } : view
}

function publicReceipt(r: Row) {
  return {
    tranche_id: r.tranche_id,
    order: publicOrder(r.order),
    remaining_balance_cents: r.progress.remaining_balance_cents,
    is_fully_paid: r.progress.is_fully_paid,
    highest_threshold_met_stage_no: r.progress.highest_threshold_met_stage_no,
  }
}

export const customerPayment: Execute = async (rt, c) =>
  publicReceipt(await recordCustomPayment(rt, c))

export const captureCardIntent: Execute = async (rt, c) => {
  await capturePaymentIntent(rt, c)
  const card = await getCard(rt.reader, c.cardToken!, true)
  return { status: 'settled', receipt: await requirePaidReceipt(rt.reader, card) }
}

export const capturePublicIntent: Execute = async (rt, c) => {
  const r = await capturePaymentIntent(rt, c)
  const receipt = publicReceipt(r)
  if (c.actor.type !== 'customer' || !r.tranche_id) return receipt
  try {
    const {
      rows: [payment],
    } = await rt.reader.query(
      `SELECT amount_cents,currency_code,paid_at
        FROM d4u_custom_payment_tranche
        WHERE id=$1 AND custom_order_id=$2 AND metadata_json->>'payment_intent_id'=$3
          AND payment_card_id IS NULL AND status='captured' AND deleted_at IS NULL`,
      [r.tranche_id, r.order.id, c.id],
    )
    if (!payment || !recentCapture(payment.paid_at)) return receipt
    const tracking_purchases = purchaseSignals([
      {
        event_id: purchaseEventId('custom', r.tranche_id),
        value_cents: Number(payment.amount_cents),
        currency: payment.currency_code.toUpperCase(),
        captured_at: new Date(payment.paid_at).toISOString(),
        content_ids: [r.order.sku || r.order.id],
      },
    ])
    return tracking_purchases.length ? { ...receipt, tracking_purchases } : receipt
  } catch {
    return receipt
  }
}
