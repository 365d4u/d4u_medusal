'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'
import { computePaymentProgressPercent, formatMoney } from '@/lib/format'
import type { CustomOrderRecord, FulfillmentStageNo, OrderCenterSummary } from '@/lib/admin-types'

export interface UnifiedOrderRow {
  id: string
  orderNo: string
  kind: 'custom' | 'standard'
  customerEmail: string
  repLabel: string
  productTitle: string
  productSubtitle: string
  currencyCode: string
  paidCents: number
  totalCents: number
  status: string
  stage: FulfillmentStageNo | null
  stageStarted: boolean
  needsPayment: boolean
  readyToShip: boolean
  createdAt: string
  customRecord?: CustomOrderRecord
  orderCenterRecord?: OrderCenterSummary
}

export function normalizeCustomToUnified(o: CustomOrderRecord): UnifiedOrderRow {
  const totalCents = (o.product_total_cents || 0) + (o.shipping_fee_cents || 0)
  const paidCents = o.paid_total_cents || 0
  const specParts = [
    o.spec_json?.metal_type,
    o.spec_json?.main_stone,
    o.spec_json?.ring_size_or_dimension,
  ].filter(Boolean)
  return {
    id: o.id,
    orderNo: o.order_no,
    kind: 'custom',
    customerEmail: o.customer_email || '—',
    repLabel: o.staff_id ? o.staff_id.replace(/^staff_/, '') : 'CS',
    productTitle: o.title || o.sku,
    productSubtitle: specParts.length > 0 ? specParts.join(' · ') : o.sku,
    currencyCode: o.currency_code || 'usd',
    paidCents,
    totalCents,
    status: o.status,
    stage: o.current_stage,
    stageStarted: o.stage_started,
    needsPayment: o.status !== 'cancelled' && o.status !== 'completed' && paidCents < totalCents,
    readyToShip: o.status === 'active' && o.current_stage === 4 && paidCents >= totalCents,
    createdAt: o.created_at,
    customRecord: o,
  }
}

export function normalizeOrderCenterToUnified(o: OrderCenterSummary): UnifiedOrderRow {
  const totalCents = o.amounts?.total_minor ?? 0
  const paidCents = o.amounts?.captured_minor ?? 0
  const isCustom = o.order_kind === 'custom'
  return {
    id: o.order_id,
    orderNo: o.order_no,
    kind: isCustom ? 'custom' : 'standard',
    customerEmail: o.customer_email || '—',
    repLabel: o.staff_name || (o.source === 'storefront' ? '官网自助' : o.source),
    productTitle: o.title || (isCustom ? `定制单 ${o.order_no}` : `现货订单 ${o.order_no}`),
    productSubtitle: o.subtitle || (isCustom ? '四阶段定制履约' : 'Ready To Ship'),
    currencyCode: o.currency_code || 'usd',
    paidCents,
    totalCents,
    status: o.fulfillment_status || o.order_status,
    stage: isCustom && o.custom_stage && o.custom_stage >= 1 ? (o.custom_stage as FulfillmentStageNo) : null,
    stageStarted: Boolean(o.custom_stage && o.custom_stage >= 1),
    needsPayment: o.payment_status === 'unpaid' || o.payment_status === 'partial',
    readyToShip:
      o.fulfillment_status === 'ready_to_ship' ||
      (!isCustom && o.payment_status === 'settled' && o.fulfillment_status === 'unfulfilled'),
    createdAt: o.created_at,
    orderCenterRecord: o,
  }
}

export function StageMiniStepper({
  stage,
  stageStarted,
  status,
  locale = 'zh-CN',
}: {
  stage: FulfillmentStageNo | null
  stageStarted: boolean
  status: string
  locale?: 'zh-CN' | 'en'
}) {
  const steps: Array<{ no: FulfillmentStageNo; zh: string; activeZh: string; en: string }> = [
    { no: 1, zh: '草图', activeZh: '平面概念', en: '2D' },
    { no: 2, zh: '3D', activeZh: '3D 设计', en: '3D' },
    { no: 3, zh: '生产', activeZh: '工厂生产', en: 'Prod' },
    { no: 4, zh: '发货', activeZh: '待发货', en: 'Ship' },
  ]

  const current = stage ?? 1
  const isDoneAll = status === 'shipped' || status === 'completed'

  return (
    <div className="flex items-center gap-1 flex-nowrap whitespace-nowrap">
      {steps.map(step => {
        const completed = isDoneAll || (stageStarted && step.no < current)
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
                ? 'border-[#18181b] bg-[#18181b] text-white font-medium'
                : completed
                  ? 'border-zinc-200 bg-zinc-100 text-zinc-700 font-medium'
                  : 'border-zinc-200 bg-white text-zinc-400'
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
  paidCents,
  totalCents,
  currencyCode = 'usd',
}: {
  paidCents: number
  totalCents: number
  currencyCode?: string
}) {
  const pct = computePaymentProgressPercent(paidCents, totalCents)
  const fullyPaid = totalCents > 0 && paidCents >= totalCents

  return (
    <div className="min-w-[140px] max-w-[180px] space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
        <span className="font-semibold text-foreground">
          {formatMoney(paidCents, currencyCode, { compactWhole: true })}
        </span>
        <span className="text-muted-foreground">
          / {formatMoney(totalCents, currencyCode, { compactWhole: true })}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
        <div
          className={cn(
            'h-full rounded-full transition-all',
            fullyPaid ? 'bg-emerald-500' : 'bg-[#18181b]'
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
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
    amber: 'border-amber-200 bg-amber-50/70 text-amber-800',
    blue: 'border-blue-200 bg-blue-50/70 text-blue-700',
    emerald: 'border-emerald-200 bg-emerald-50/70 text-emerald-700',
    zinc: 'border-zinc-200 bg-zinc-50 text-zinc-700',
    red: 'border-red-200 bg-red-50 text-red-700',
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
  if (row.status === 'cancelled') {
    return { tone: 'red', label: t('已取消', 'Cancelled'), actionLabel: t('查看详情', 'View') }
  }
  if (row.status === 'completed' || row.status === 'delivered') {
    return { tone: 'emerald', label: t('已完成', 'Completed'), actionLabel: t('查看详情', 'View') }
  }
  if (row.status === 'shipped') {
    return { tone: 'emerald', label: t('已发货', 'Shipped'), actionLabel: t('查看物流', 'Tracking') }
  }

  if (row.kind === 'standard') {
    if (row.readyToShip || row.paidCents >= row.totalCents) {
      return {
        tone: 'emerald',
        label: t('已付待发货', 'Paid · Ready'),
        actionLabel: t('录入单号', 'Add Tracking'),
      }
    }
    return {
      tone: 'amber',
      label: t('待支付', 'Unpaid'),
      actionLabel: t('查看订单', 'View Order'),
    }
  }

  // Custom orders
  if (row.status === 'draft') {
    return {
      tone: 'zinc',
      label: t('定制草稿 · 待付首付', 'Draft · Awaiting Deposit'),
      actionLabel: t('发收款卡', 'Send Card'),
    }
  }
  if (!row.stageStarted) {
    return {
      tone: 'zinc',
      label: t('首付到账 · 待补规格', 'Deposit Paid · Specs Pending'),
      actionLabel: t('补录规格', 'Fill Specs'),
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
      label: t('尾款结清 · 可发货', 'Paid · Ready to Ship'),
      actionLabel: t('安排发货', 'Ship Order'),
    }
  }
  return {
    tone: 'blue',
    label: t('履约进行中', 'In Progress'),
    actionLabel: t('查看履约', 'Fulfill'),
  }
}
