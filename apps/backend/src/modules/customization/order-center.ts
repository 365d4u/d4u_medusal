import { createHash } from 'node:crypto'
import { orderCenterQuery, orderWindowQuery, type OrderAccess } from '../../adapters/order-center-query'
import { hasUnifiedPayments } from '../payment-shared/target'
import { approvedDifference, ContractValidationError, orderActions, orderAmounts, type OrderAlias, type OrderDetail,
  type OrderFinance, type OrderPage, type OrderQuery, type OrderSummary, type StaffOrderDetail } from '../../shared/contracts'
import { evaluateOrderProgress } from '../../shared/customization-core'
import type { Connection, Row } from './store'

function integer(raw: unknown) {
  const n = Number(raw)
  if (raw == null || !Number.isSafeInteger(n) || n < 0) throw new Error('Invalid ledger amount')
  return n
}

function refundable(row: Row) {
  if (!row.priced) return 0
  const remaining = integer(row.net) - integer(row.reserved)
  // The approved retained principal cannot be refunded, even across several tranches.
  return Math.max(0, remaining - (row.order_status === 'cancelled' ? integer(row.total) : 0))
}

export function differenceLimit(row: Row) {
  if (row.reasons.length !== 1 || row.reasons[0] !== 'OVERPAID' || !row.priced) return 0
  if (row.custom_status === 'cancelled' && row.native_status === 'canceled') {
    const issued=integer(row.refunded)-integer(row.prior_refunds??0)
    if (issued<0 || row.approved_refund==null) return 0
    return Math.max(0,Math.min(refundable(row),integer(row.approved_refund)-issued-integer(row.reserved)))
  }
  if (row.custom_status !== 'active' || !row.quote_revision || !row.approved_ceiling) return 0
  return approvedDifference(integer(row.total),integer(row.net),integer(row.reserved),Number(row.approved_ceiling))
}

export function summary(row: Row, access: OrderAccess): OrderSummary {
  const states = {
    order_kind: row.order_kind, source: row.source, order_status: row.order_status,
    payment_status: row.payment_status, refund_status: row.refund_status,
    fulfillment_status: row.fulfillment_status, risk_status: row.risk_status,
    amounts: row.priced ? orderAmounts(integer(row.total),integer(row.captured),integer(row.refunded)) : null,
  }
  const remainingReasons=row.reasons.filter((r:string)=>r!=='QUOTE_REVIEW')
  const priorAdjustment=remainingReasons.length===1 && remainingReasons[0]==='OVERPAID' &&
    differenceLimit({...row,reasons:remainingReasons})>0
  const actions = orderActions(states, {
    customer: access.customerId !== null, finance: access.finance, pendingReview: row.pending_review,
    refundable: refundable(row),
    approvedAdjustment: differenceLimit(row)>0
      ? row.custom_status === 'cancelled' ? 'cancellation' : 'confirmed_reduction'
      : undefined,
    addressVerified: row.address_verified,hasAddress:!!row.address_digest,
    busy:!!row.busy_id,manage:access.manage,nativeAdmin:access.nativeAdmin,nativeFulfillment:access.nativeFulfillment,
    productionApproved:[1,2,3].every(stage=>row.approved.includes(stage)),
    reductionsOnly:row.reductions_only===true,
    canVoidQuote:row.valid_owner && row.custom_status==='active' && row.native_status==='pending',
    pendingQuote:!!row.pending_no && !row.gap,
    approvedQuoteOnly:row.reasons.includes('QUOTE_REVIEW') && (!remainingReasons.length || priorAdjustment) &&
      (!Number(row.refunded) || row.reductions_only || Number(row.proposed_product)+Number(row.proposed_shipping)<=Number(row.net)),
    nativeCancel:!row.open_authorization,
    nativeRefund:row.single_capture && row.priced && !row.uncertain && Number(row.reserved)===0 &&
      row.order_status==='active' && row.reasons.every((r:string)=>r==='INVOICE_MANUAL'),
    hasRemaining:row.has_remaining,hasUnshipped:row.has_unshipped,hasUndelivered:row.has_undelivered,
  })
  // Keep financial history and amounts visible without offering a PSP action.
  actions.allowed_actions = actions.allowed_actions.filter(action => action !== 'refund')
  actions.blocked_actions.refund = 'FORBIDDEN'
  const updated_at = new Date(row.changed_at).toISOString()
  const version = createHash('sha256').update(JSON.stringify([row.id,row.native_version,row.custom_version,
    updated_at,states,row.reserved,row.reasons,row.custom_stage,row.quote_revision,row.pending_review,
    row.pending_no,row.proposed_product,row.proposed_shipping,row.approved_ceiling,row.approved,
    row.has_remaining,row.has_unshipped,row.has_undelivered,row.single_capture,row.open_authorization,
    row.address_digest,row.address_verified,row.busy_id,row.reductions_only])).digest('hex')
  return { order_id: row.id, order_no: row.order_no, currency_code: row.currency_code, minor_digits: row.minor_digits,
    ...states, ...actions, custom_stage: row.custom_stage, version, created_at: new Date(row.created_at).toISOString(), updated_at }
}

function customDetail(row: Row): OrderDetail['custom'] {
  if (!row.custom_id || row.bad_currency || !row.priced || !row.valid_owner || row.reasons.includes('POLICY_REVIEW')) return null
  // An unconfirmed revision can have already replaced the order's overrides.
  // Use the watermarks saved with the effective price, including original overrides.
  const stages = row.confirmed_stages
  const overrides = stages ? { stage_1_cents: stages[1], stage_2_cents: stages[2],
    stage_3_cents: stages[3], stage_4_cents: stages[4] } : row.overrides ?? undefined
  const progress = evaluateOrderProgress({
    custom_order_id: row.custom_id, status: row.custom_status, current_unlocked_stage: row.custom_stage,
    product_total_cents: row.product, shipping_fee_cents: row.shipping,
    policy: row.policy, custom_stage_thresholds_cents: overrides,
    approved_artifact_stages: row.approved, prior_captured_cents: integer(row.captured),
    tranches: [], refunded_cents: integer(row.refunded),
  })
  return { custom_order_id: row.custom_id, version: row.custom_version, quote_revision: row.quote_revision,
    product_minor: row.product, shipping_minor: row.shipping, artifacts: row.artifacts ?? [],
    ...(row.pending_no && !row.gap && {pending_quote:{revision:row.pending_no,
      product_minor:row.proposed_product,shipping_minor:row.proposed_shipping}}),
    stages: progress.stages.map(stage => ({ stage: stage.stage_no, threshold_minor: stage.unlock_threshold_cents,
      previous_approved: stage.previous_stage_artifact_approved })) }
}

function financeDetail(row: Row): OrderFinance {
  const refundable_minor = refundable(row)
  const allocations = (row.allocations ?? []).map((entry: Row) => {
    const captured_minor = integer(entry.captured_minor)
    const refunded_minor = integer(entry.refunded_minor)
    const reserved_minor = integer(entry.reserved_minor)
    return { allocation_id: entry.allocation_id, basis: row.order_kind === 'custom' ? 'custom_tranche' : 'payment',
      capture_refundable_minor: null, captured_minor, refunded_minor, reserved_minor,
      refundable_minor: Math.max(0,Math.min(refundable_minor,captured_minor-refunded_minor-reserved_minor)) }
  })
  return { reserved_minor: integer(row.reserved), refundable_minor, allocations,
    ...(row.order_kind==='custom' && {approved_difference_minor:differenceLimit(row)}) }
}

function detail(row: Row, access: OrderAccess): OrderDetail | StaffOrderDetail {
  const order = { ...summary(row,access), custom: customDetail(row) }
  if (access.customerId !== null) return order
  const aliases: OrderAlias[] = row.display_id ? [{ source: 'medusa', value: row.display_id }] : []
  if (row.custom_id) aliases.push({ source: 'custom_id', value: row.custom_id },
    { source: 'custom_number', value: row.custom_number })
  if (row.order_kind === 'invoice') aliases.push({ source: 'invoice', value: row.order_no })
  if (row.cd_no) aliases.push({ source: 'cd_no', value: row.cd_no })
  return { ...order, aliases, review_reasons: row.reasons,
    ...(access.finance && row.priced && !(row.order_kind==='custom' && access.readSelfServe) && { finance: financeDetail(row) }) }
}

function totals(row: Row): OrderPage['totals'][number] {
  return { currency_code: row.currency_code, minor_digits: integer(row.minor_digits), count: integer(row.count),
    total_minor: integer(row.total_minor), captured_minor: integer(row.captured_minor),
    refunded_minor: integer(row.refunded_minor), net_minor: integer(row.net_minor),
    due_minor: integer(row.due_minor), overpaid_minor: integer(row.overpaid_minor) }
}

export async function readStaffOrderWindow(db: Connection, access: OrderAccess, query: OrderQuery) {
  if (access.customerId !== null || Object.keys(query).some(k => k !== 'limit' && k !== 'offset'))
    throw new ContractValidationError('INVALID_ORDER_QUERY', 'Only pagination is allowed for the staff order window')
  const { sql, params } = orderWindowQuery(access,query,await hasUnifiedPayments(db))
  const { rows } = await db.query(sql,params)
  return {
    orders: rows.filter(row => row.id).map(row => summary(row,access)),
    count: integer(rows[0].count), limit: query.limit, offset: query.offset, totals_deferred: true,
  }
}

export async function readOrderCenter(db: Connection, access: OrderAccess, query: OrderQuery, id?: string):
  Promise<OrderPage | { order: OrderDetail | StaffOrderDetail }> {
  // One statement shares an MVCC snapshot across authorization, balances, totals and the page.
  const { sql, params } = orderCenterQuery(access, query, id, undefined, await hasUnifiedPayments(db))
  const { rows } = await db.query(sql,params)
  if (id !== undefined) {
    if (!rows.length) throw new ContractValidationError('ORDER_NOT_FOUND', 'Order not found')
    if (rows.length !== 1) throw new Error('Ambiguous native order')
    return { order: detail(rows[0],access) }
  }
  const [stats] = rows
  return { orders: rows.filter(row => row.id).map(row => summary(row,access)),
    count: integer(stats.count), limit: query.limit, offset: query.offset,
    totals: (stats.totals ?? []).map(totals), unpriced_count: integer(stats.unpriced_count) }
}
