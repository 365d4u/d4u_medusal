'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'
import {
  computeNetPaidCents,
  computePaymentProgressPercent,
  formatMinorAmount,
} from '@/lib/format'
import type {
  CustomOrderRecord,
  FulfillmentStageNo,
  OrderCenterSummary,
} from '@/lib/admin-types'

export interface UnifiedOrderRow {
  id: string
  /** Authoritative customization primary key (`co_*`), strictly separate from native Medusa `id`. */
  customOrderId: string | null
  orderNo: string
  kind: 'custom' | 'standard' | 'invoice'
  source: string
  customerEmail: string | null
  repLabel: string | null
  productTitle: string | null
  productSubtitle: string | null
  currencyCode: string
  minorDigits: number | null
  totalMinor: number | null
  capturedMinor: number | null
  refundedMinor: number | null
  netMinor: number | null
  dueMinor: number | null
  orderStatus: string
  paymentStatus: string
  refundStatus: string
  fulfillmentStatus: string
  riskStatus: string
  stage: FulfillmentStageNo | null
  stageStarted: boolean
  needsPayment: boolean
  readyToShip: boolean
  createdAt: string
  customRecord?: CustomOrderRecord
  orderCenterRecord?: OrderCenterSummary
}

export function normalizeCustomToUnified(o: CustomOrderRecord): UnifiedOrderRow {
  const totalMinor = (o.product_total_cents || 0) + (o.shipping_fee_cents || 0)
  const capturedMinor = o.paid_total_cents || 0
  const refundedMinor = o.refunded_total_cents || 0
  const netMinor = computeNetPaidCents(capturedMinor, refundedMinor)
  const dueMinor = Math.max(0, totalMinor - netMinor)
  const specParts = [
    o.spec_json?.metal_type,
    o.spec_json?.main_stone,
    o.spec_json?.ring_size_or_dimension,
  ].filter(Boolean)

  const paymentStatus =
    netMinor <= 0 ? 'unpaid' : dueMinor === 0 ? 'settled' : 'partial'
  const refundStatus =
    refundedMinor <= 0 ? 'none' : refundedMinor >= capturedMinor ? 'full' : 'partial'
  const fulfillmentStatus =
    o.status === 'shipped'
      ? 'shipped'
      : o.status === 'completed'
        ? 'delivered'
        : o.current_stage === 4 && o.stage_started
          ? 'ready_to_ship'
          : o.current_stage === 3 && o.stage_started
            ? 'production'
            : 'design'

  return {
    id: o.medusa_order_id || o.id,
    customOrderId: o.id,
    orderNo: o.order_no,
    kind: 'custom',
    source: 'customization',
    customerEmail: o.customer_email || null,
    repLabel: o.staff_id ? o.staff_id.replace(/^staff_/, '') : null,
    productTitle: o.title || null,
    productSubtitle: specParts.length > 0 ? specParts.join(' · ') : o.sku || null,
    currencyCode: o.currency_code || 'usd',
    minorDigits: 2,
    totalMinor,
    capturedMinor,
    refundedMinor,
    netMinor,
    dueMinor,
    orderStatus: o.status,
    paymentStatus,
    refundStatus,
    fulfillmentStatus,
    riskStatus: 'clear',
    stage: o.stage_started ? o.current_stage : null,
    stageStarted: o.stage_started,
    needsPayment:
      o.status !== 'cancelled' && o.status !== 'completed' && dueMinor > 0,
    readyToShip:
      o.status === 'active' && o.stage_started && o.current_stage === 4 && dueMinor === 0,
    createdAt: o.created_at,
    customRecord: o,
  }
}

export function normalizeOrderCenterToUnified(
  o: OrderCenterSummary,
  customEnrich?: CustomOrderRecord
): UnifiedOrderRow {
  const isCustom = o.order_kind === 'custom'
  const amounts = o.amounts
  const priced = Boolean(amounts && o.minor_digits !== null && Number.isSafeInteger(o.minor_digits))
  const totalMinor = priced ? amounts!.total_minor : null
  const capturedMinor = priced ? amounts!.captured_minor : null
  const refundedMinor = priced ? amounts!.refunded_minor : null
  const netMinor = priced ? amounts!.net_minor : null
  const dueMinor = priced ? amounts!.due_minor : null

  const specParts = customEnrich
    ? [
        customEnrich.spec_json?.metal_type,
        customEnrich.spec_json?.main_stone,
        customEnrich.spec_json?.ring_size_or_dimension,
      ].filter(Boolean)
    : []

  const isClosed = o.order_status === 'cancelled' || o.order_status === 'completed'
  const isAlreadyShipped = ['shipped', 'delivered', 'fulfilled', 'partially_shipped', 'partially_delivered'].includes(
    o.fulfillment_status
  )
  const readyToShip =
    !isClosed &&
    !isAlreadyShipped &&
    o.order_status === 'active' &&
    (o.fulfillment_status === 'ready_to_ship' ||
      (!isCustom &&
        o.payment_status === 'settled' &&
        o.fulfillment_status === 'unfulfilled'))

  return {
    id: o.order_id,
    customOrderId: customEnrich?.id || null,
    orderNo: o.order_no,
    kind: o.order_kind,
    source: o.source,
    customerEmail: customEnrich?.customer_email || null,
    repLabel: customEnrich?.staff_id ? customEnrich.staff_id.replace(/^staff_/, '') : null,
    productTitle: customEnrich?.title || null,
    productSubtitle: specParts.length > 0 ? specParts.join(' · ') : customEnrich?.sku || null,
    currencyCode: o.currency_code || 'usd',
    minorDigits: o.minor_digits,
    totalMinor,
    capturedMinor,
    refundedMinor,
    netMinor,
    dueMinor,
    orderStatus: o.order_status,
    paymentStatus: o.payment_status,
    refundStatus: o.refund_status,
    fulfillmentStatus: o.fulfillment_status,
    riskStatus: o.risk_status,
    stage:
      isCustom && o.custom_stage && o.custom_stage >= 1
        ? (o.custom_stage as FulfillmentStageNo)
        : null,
    stageStarted: Boolean(isCustom && o.custom_stage && o.custom_stage >= 1),
    needsPayment:
      !isClosed &&
      (o.payment_status === 'unpaid' ||
        o.payment_status === 'partial' ||
        (dueMinor !== null && dueMinor > 0)),
    readyToShip,
    createdAt: o.created_at,
    customRecord: customEnrich,
    orderCenterRecord: o,
  }
}

export function formatOrderSourceLabel(
  source: string,
  t: (zh: string, en: string) => string
): string {
  switch (source) {
    case 'storefront':
      return t('官网自助', 'Storefront')
    case 'admin_workbench':
      return t('运营工作台', 'Admin Workbench')
    case 'crm_inbox':
      return t('CRM 会话', 'CRM Inbox')
    case 'customization':
      return t('定制中心', 'Customization')
    case 'manual_invoice':
      return t('历史账单', 'Manual Invoice')
    default:
      return source || '—'
  }
}

export function StageMiniStepper({
  stage,
  stageStarted,
  orderStatus,
  fulfillmentStatus,
  locale = 'zh-CN',
}: {
  stage: FulfillmentStageNo | null
  stageStarted: boolean
  orderStatus: string
  fulfillmentStatus?: string
  locale?: 'zh-CN' | 'en'
}) {
  const steps: Array<{ no: FulfillmentStageNo; zh: string; activeZh: string; en: string }> = [
    { no: 1, zh: '草图', activeZh: '平面概念', en: '2D' },
    { no: 2, zh: '3D', activeZh: '3D 设计', en: '3D' },
    { no: 3, zh: '生产', activeZh: '工厂生产', en: 'Prod' },
    { no: 4, zh: '发货', activeZh: '待发货', en: 'Ship' },
  ]

  if (!stageStarted && orderStatus === 'draft') {
    return (
      <span className="inline-flex items-center rounded border border-border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground whitespace-nowrap">
        {locale === 'en' ? 'Draft · Not Started' : '草稿 · 未启动履约'}
      </span>
    )
  }

  const current = stage ?? 0
  const isDoneAll =
    orderStatus === 'shipped' ||
    orderStatus === 'completed' ||
    fulfillmentStatus === 'shipped' ||
    fulfillmentStatus === 'delivered'

  return (
    <div className="flex items-center gap-1 flex-nowrap whitespace-nowrap">
      {steps.map(step => {
        const completed = isDoneAll || (stageStarted && current > 0 && step.no < current)
        const active = !isDoneAll && stageStarted && step.no === current
        const label =
          locale === 'en'
            ? completed
              ? `${step.en} ✓`
              : step.en
            : completed
              ? `${step.zh} ✓`
              : active
                ? step.activeZh
                : step.zh

        return (
          <span
            key={step.no}
            className={cn(
              'inline-flex items-center rounded px-1.5 py-0.5 text-[11px] leading-tight whitespace-nowrap border',
              active
                ? 'border-primary bg-primary text-primary-foreground font-medium'
                : completed
                  ? 'border-border bg-muted text-foreground font-medium'
                  : 'border-border bg-card text-muted-foreground'
            )}
          >
            {label}
          </span>
        )
      })}
    </div>
  )
}

export function PaymentPoolBar({
  netMinor,
  totalMinor,
  refundedMinor,
  currencyCode = 'usd',
  minorDigits = 2,
  unpricedLabel = '待核对',
  refundedLabelPrefix = '已退',
}: {
  netMinor: number | null | undefined
  totalMinor: number | null | undefined
  refundedMinor?: number | null
  currencyCode?: string
  minorDigits?: number | null
  unpricedLabel?: string
  refundedLabelPrefix?: string
}) {
  const pct = computePaymentProgressPercent(netMinor, totalMinor)
  if (pct === null || minorDigits === null || minorDigits === undefined) {
    return (
      <div className="min-w-[140px] max-w-[190px] text-xs text-amber-700 font-medium">
        {unpricedLabel}
      </div>
    )
  }

  const fullyPaid = totalMinor! > 0 && netMinor! >= totalMinor!

  return (
    <div className="min-w-[140px] max-w-[190px] space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
        <span className="font-semibold text-foreground">
          {formatMinorAmount(netMinor, currencyCode, minorDigits, {
            compactWhole: true,
            unpricedLabel,
          })}
        </span>
        <span className="text-muted-foreground">
          /{' '}
          {formatMinorAmount(totalMinor, currencyCode, minorDigits, {
            compactWhole: true,
            unpricedLabel,
          })}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            'h-full rounded-full transition-all',
            fullyPaid ? 'bg-emerald-500' : 'bg-primary'
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      {typeof refundedMinor === 'number' && refundedMinor > 0 && (
        <div className="text-[10px] text-amber-700 tabular-nums">
          {refundedLabelPrefix}{' '}
          {formatMinorAmount(refundedMinor, currencyCode, minorDigits, { compactWhole: true })}
        </div>
      )}
    </div>
  )
}

export function StatusDotPill({
  tone,
  label,
}: {
  tone: 'amber' | 'blue' | 'emerald' | 'zinc' | 'red'
  label: string
}) {
  const dotClass = {
    amber: 'bg-amber-500',
    blue: 'bg-blue-500',
    emerald: 'bg-emerald-500',
    zinc: 'bg-zinc-500',
    red: 'bg-red-500',
  }[tone]

  const boxClass = {
    amber:
      'border-amber-200 bg-amber-50/70 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-300',
    blue: 'border-blue-200 bg-blue-50/70 text-blue-700 dark:border-blue-900/60 dark:bg-blue-950/50 dark:text-blue-300',
    emerald:
      'border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-300',
    zinc: 'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300',
    red: 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300',
  }[tone]

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap',
        boxClass
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', dotClass)} />
      <span>{label}</span>
    </span>
  )
}

export function resolveUnifiedOrderBadge(
  row: UnifiedOrderRow,
  t: (zh: string, en: string) => string
): { tone: 'amber' | 'blue' | 'emerald' | 'zinc' | 'red'; label: string; actionLabel: string } {
  // Always honor order_status terminal / review states first (never overwritten by fulfillment_status)
  if (row.orderStatus === 'cancelled') {
    return { tone: 'red', label: t('已取消', 'Cancelled'), actionLabel: t('查看详情', 'View') }
  }
  if (row.orderStatus === 'review' || row.riskStatus === 'review' || row.paymentStatus === 'review') {
    return { tone: 'amber', label: t('待人工复核', 'Needs Review'), actionLabel: t('核查详情', 'Inspect') }
  }
  if (row.orderStatus === 'completed' || row.fulfillmentStatus === 'delivered') {
    return { tone: 'emerald', label: t('已完成', 'Completed'), actionLabel: t('查看详情', 'View') }
  }
  if (row.orderStatus === 'shipped' || row.fulfillmentStatus === 'shipped') {
    return { tone: 'emerald', label: t('已发货', 'Shipped'), actionLabel: t('查看物流', 'Tracking') }
  }

  // Unpriced / unknown amounts must NEVER be treated as paid
  if (row.totalMinor === null || row.netMinor === null) {
    return {
      tone: 'amber',
      label: t('金额待核对', 'Amount Unpriced'),
      actionLabel: t('核查详情', 'Inspect'),
    }
  }

  if (row.kind === 'invoice') {
    return {
      tone: row.paymentStatus === 'settled' ? 'emerald' : 'amber',
      label: row.paymentStatus === 'settled' ? t('老账单已付', 'Legacy Paid') : t('老账单未付', 'Legacy Unpaid'),
      actionLabel: t('查看详情', 'View'),
    }
  }

  if (row.kind === 'standard') {
    if (row.readyToShip) {
      return {
        tone: 'emerald',
        label: t('已付待发货', 'Paid · Ready'),
        actionLabel: t('查看订单', 'View Order'),
      }
    }
    if (row.paymentStatus === 'settled') {
      return {
        tone: 'blue',
        label: t('已结清 · 履约中', 'Settled · Fulfilling'),
        actionLabel: t('查看订单', 'View Order'),
      }
    }
    return {
      tone: 'amber',
      label: row.paymentStatus === 'partial' ? t('部分支付', 'Partial Paid') : t('待支付', 'Unpaid'),
      actionLabel: t('查看订单', 'View Order'),
    }
  }

  // Custom orders
  if (row.orderStatus === 'draft') {
    return {
      tone: 'zinc',
      label: t('定制草稿 · 待付首付', 'Draft · Awaiting Deposit'),
      actionLabel: t('发收款卡', 'Send Card'),
    }
  }
  if (!row.stageStarted) {
    return {
      tone: 'zinc',
      label: t('已激活 · 待启动阶段', 'Active · Stage Pending'),
      actionLabel: t('查看履约', 'Fulfill'),
    }
  }
  if (row.stage === 1) {
    return {
      tone: 'amber',
      label: t('平面概念进行中', '2D Concept'),
      actionLabel: t('查看履约', 'Fulfill'),
    }
  }
  if (row.stage === 2) {
    return {
      tone: 'amber',
      label: t('待客户确认 3D', 'Awaiting 3D Approval'),
      actionLabel: t('查看履约', 'Fulfill'),
    }
  }
  if (row.stage === 3) {
    return {
      tone: 'blue',
      label: t('工厂生产中', 'In Production'),
      actionLabel: row.needsPayment ? t('发尾款卡', 'Balance Card') : t('查看履约', 'Fulfill'),
    }
  }
  if (row.stage === 4) {
    if (row.needsPayment) {
      return {
        tone: 'amber',
        label: t('待结清尾款', 'Balance Due'),
        actionLabel: t('发尾款卡', 'Balance Card'),
      }
    }
    return {
      tone: 'emerald',
      label: t('尾款结清 · 待发货', 'Paid · Ready to Ship'),
      actionLabel: t('安排发货', 'Ship Order'),
    }
  }
  return {
    tone: 'blue',
    label: t('履约进行中', 'In Progress'),
    actionLabel: t('查看履约', 'Fulfill'),
  }
}
