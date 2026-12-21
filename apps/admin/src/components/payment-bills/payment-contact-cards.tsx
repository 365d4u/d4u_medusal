'use client'

import * as React from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CreditCard,
  Mail,
  MapPin,
  ShieldAlert,
} from 'lucide-react'
import type { CardPaymentSubmittedContact } from '@d4u/contracts'
import {
  getOrderShippingEmptyLabel,
  normalizeAdminAddress,
  projectCardPaymentSubmittedContact,
  resolveOrderShippingAddressBadge,
  type AnyAdminAddress,
} from '@/lib/card-payment-contact-helpers'
import { formatAddressLines, hasAddressContent, truncateId } from '@/lib/payment-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'

export interface AddressCardProps {
  title: string
  address: AnyAdminAddress
  emptyLabel: string
  badge?: React.ReactNode
  hint?: string | null
  icon?: React.ReactNode
  testId?: string
  className?: string
}

/**
 * Shared solid-surface address card (365D4U Solid-Surface Visual System: #FFFFFF card,
 * #E5E2DC hairline border, strictly opaque surfaces). Reused across payment bills, self-serve
 * deposits, and custom order fulfillment sheets.
 */
export function AddressCard({
  title,
  address,
  emptyLabel,
  badge,
  hint,
  icon,
  testId,
  className,
}: AddressCardProps) {
  const normalized = normalizeAdminAddress(address)
  const lines = formatAddressLines(normalized)
  const hasContent = hasAddressContent(normalized) && lines.length > 0

  return (
    <div
      className={cn(
        'rounded-lg border border-[#E5E2DC] dark:border-border bg-white dark:bg-background p-3.5 space-y-2',
        className
      )}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0B0B0B] dark:text-foreground min-w-0">
          {icon}
          <span className="truncate">{title}</span>
        </div>
        {badge ? <div className="shrink-0">{badge}</div> : null}
      </div>

      {hasContent ? (
        <div className="space-y-0.5 text-xs text-muted-foreground leading-relaxed break-words">
          {lines.map((line, idx) => (
            <div
              key={`${idx}-${line}`}
              className={idx === 0 ? 'font-medium text-[#0B0B0B] dark:text-foreground' : undefined}
            >
              {line}
            </div>
          ))}
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">{emptyLabel}</div>
      )}

      {hint ? (
        <div className="pt-2 border-t border-[#E5E2DC] dark:border-border text-[11px] text-muted-foreground leading-relaxed">
          {hint}
        </div>
      ) : null}
    </div>
  )
}

export interface OrderShippingAddressCardProps {
  address: AnyAdminAddress
  orderStatus?: string | null
  currentStage?: number | null
  stageStarted?: boolean | null
  canShip?: boolean | null
  shipBlockedReason?: string | null
  testId?: string
  className?: string
}

/**
 * Displays the order's current attached shipping address with an honest verification badge
 * (never mislabels an unverified auto-attached address as staff-verified).
 */
export function OrderShippingAddressCard({
  address,
  orderStatus,
  currentStage,
  stageStarted,
  canShip,
  shipBlockedReason,
  testId,
  className,
}: OrderShippingAddressCardProps) {
  const { locale, t } = useAdminI18n()
  const normalized = normalizeAdminAddress(address)
  const hasAddress = hasAddressContent(normalized)
  const verificationBadge = resolveOrderShippingAddressBadge(
    {
      hasAddress,
      orderStatus,
      currentStage,
      stageStarted,
      canShip,
      shipBlockedReason,
    },
    locale
  )

  const badgeNode = verificationBadge ? (
    <Badge
      variant={
        verificationBadge.tone === 'emerald'
          ? 'success'
          : verificationBadge.tone === 'amber'
            ? 'warning'
            : 'muted'
      }
      className="text-[11px]"
      data-testid={testId ? `${testId}-status-badge` : undefined}
    >
      {verificationBadge.label}
    </Badge>
  ) : null

  return (
    <AddressCard
      title={t('订单当前收货地址', 'Current Order Shipping Address')}
      address={normalized}
      emptyLabel={getOrderShippingEmptyLabel(locale)}
      badge={badgeNode}
      hint={verificationBadge?.hint ?? null}
      icon={<MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
      testId={testId}
      className={cn('rounded-xl p-4', className)}
    />
  )
}

export interface SubmittedPaymentContactBlockProps {
  submittedContact: CardPaymentSubmittedContact | null | undefined
  variant: 'payment_row' | 'deposit_card'
  testIdSuffix: string
}

/**
 * Renders payment-time submitted contact strictly narrowed by `submittedContact.source`.
 * Never infers or backfills payer identity from the order owner.
 */
export function SubmittedPaymentContactBlock({
  submittedContact,
  variant,
  testIdSuffix,
}: SubmittedPaymentContactBlockProps) {
  const { locale, t } = useAdminI18n()
  const view = React.useMemo(
    () => projectCardPaymentSubmittedContact(submittedContact, locale),
    [submittedContact, locale]
  )
  const [expanded, setExpanded] = React.useState(true)

  React.useEffect(() => {
    setExpanded(true)
  }, [testIdSuffix])

  const renderDiffersCallout = (text: string) => (
    <div
      role="status"
      className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200 flex items-start gap-2"
      data-testid={`payment-contact-differs-${testIdSuffix}`}
    >
      <AlertTriangle className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
      <span className="font-medium leading-relaxed">{text}</span>
    </div>
  )

  const renderConflictAlert = (title: string, description: string) => (
    <div
      role="alert"
      className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-200 flex items-start gap-2"
      data-testid={`payment-contact-conflict-${testIdSuffix}`}
    >
      <ShieldAlert className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
      <div className="space-y-0.5 min-w-0">
        <div className="font-semibold leading-snug">{title}</div>
        <div className="text-[11px] opacity-90 leading-relaxed">{description}</div>
      </div>
    </div>
  )

  const renderAddressesGrid = (
    frozen: Extract<typeof view, { kind: 'frozen' }>
  ) => (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
      <AddressCard
        title={t('付款提交收货地址', 'Submitted Shipping')}
        address={frozen.shippingAddress}
        emptyLabel="—"
        testId={`payment-contact-shipping-${testIdSuffix}`}
      />
      {frozen.sameAddress ? (
        <div
          className="rounded-lg border border-[#E5E2DC] dark:border-border bg-white dark:bg-background p-3.5 space-y-2"
          data-testid={`payment-contact-billing-${testIdSuffix}`}
        >
          <div className="text-xs font-semibold text-[#0B0B0B] dark:text-foreground">
            {t('账单地址', 'Billing Address')}
          </div>
          <div>
            <Badge
              variant="muted"
              className="text-[11px] bg-[#F7F6F3] border-[#E5E2DC] text-[#0B0B0B] dark:bg-muted dark:border-border dark:text-foreground"
              data-testid={`payment-contact-same-address-${testIdSuffix}`}
            >
              {frozen.sameAddressLabel}
            </Badge>
          </div>
        </div>
      ) : (
        <AddressCard
          title={t('账单地址', 'Billing Address')}
          address={frozen.billingAddress}
          emptyLabel="—"
          testId={`payment-contact-billing-${testIdSuffix}`}
        />
      )}
    </div>
  )

  // Path C (Self-Serve Deposit Detail Drawer) read-only solid-surface card
  if (variant === 'deposit_card') {
    return (
      <div
        className="rounded-xl border border-[#E5E2DC] dark:border-border bg-white dark:bg-background p-4 space-y-3"
        data-testid={`deposit-submitted-contact-${testIdSuffix}`}
      >
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0B0B0B] dark:text-foreground">
            <CreditCard className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <span>{t('首笔定金付款资料', 'Deposit Payer Contact')}</span>
          </div>
          <div className="text-[11px] text-muted-foreground">
            {t(
              '仅反映首笔定金付款时由付款人提交的资料，与上方订单客户归属分开管理。',
              'Submitted by the payer for the original deposit only; kept separate from the order owner above.'
            )}
          </div>
        </div>

        {view.kind === 'conflict' ? (
          renderConflictAlert(view.title, view.description)
        ) : view.kind === 'unavailable' ? (
          <div
            className="rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted px-3 py-2.5 text-xs text-muted-foreground"
            data-testid={`payment-contact-unavailable-${testIdSuffix}`}
          >
            {view.label}
          </div>
        ) : (
          <div
            className="space-y-3"
            data-testid={`payment-contact-frozen-${testIdSuffix}`}
          >
            <div className="rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted p-3 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs">
              <div className="min-w-0">
                <div className="text-[11px] text-muted-foreground">
                  {t('付款人邮箱', 'Payer Email')}
                </div>
                <div
                  className="font-medium text-[#0B0B0B] dark:text-foreground break-all mt-0.5"
                  data-testid={`payment-contact-email-${testIdSuffix}`}
                >
                  {view.email}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[11px] text-muted-foreground">
                  {t('支付渠道', 'Payment Channel')}
                </div>
                <div
                  className="font-medium text-[#0B0B0B] dark:text-foreground mt-0.5"
                  data-testid={`payment-contact-provider-${testIdSuffix}`}
                >
                  {view.providerLabel}
                </div>
              </div>
              <div className="min-w-0 tabular-nums">
                <div className="text-[11px] text-muted-foreground">
                  {t('付款入账时间 (UTC+8)', 'Captured At (UTC+8)')}
                </div>
                <div
                  className="font-medium text-[#0B0B0B] dark:text-foreground mt-0.5"
                  data-testid={`payment-contact-time-${testIdSuffix}`}
                >
                  {view.capturedAtLabel}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[11px] text-muted-foreground">
                  {t('付款单号', 'Payment Ref')}
                </div>
                <div
                  className="font-mono text-[#0B0B0B] dark:text-foreground truncate mt-0.5"
                  title={view.paymentIntentId}
                  data-testid={`payment-contact-intent-${testIdSuffix}`}
                >
                  {truncateId(view.paymentIntentId, 10, 6)}
                </div>
              </div>
            </div>

            {view.shippingAddressDiffers ? renderDiffersCallout(view.differsCalloutText) : null}

            {renderAddressesGrid(view)}
          </div>
        )}
      </div>
    )
  }

  // Custom Fulfillment Sheet per-payment compact expandable block
  if (view.kind === 'unavailable') {
    if (!view.explicit) return null
    return (
      <div
        className="rounded-md border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted px-2.5 py-1.5 text-[11px] text-muted-foreground"
        data-testid={`payment-contact-unavailable-${testIdSuffix}`}
      >
        {view.label}
      </div>
    )
  }

  if (view.kind === 'conflict') {
    return renderConflictAlert(view.title, view.description)
  }

  return (
    <div
      className="rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted p-3 space-y-2.5"
      data-testid={`payment-contact-frozen-${testIdSuffix}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-semibold text-[#0B0B0B] dark:text-foreground">
            {t('付款时提交的资料', 'Submitted at Payment')}
          </span>
          <Badge
            variant="outline"
            className="text-[10px] border-[#E5E2DC] bg-white text-[#0B0B0B] dark:border-border dark:bg-background dark:text-foreground"
            data-testid={`payment-contact-provider-${testIdSuffix}`}
          >
            {view.providerLabel}
          </Badge>
        </div>
        <button
          type="button"
          onClick={() => setExpanded(prev => !prev)}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
          aria-expanded={expanded}
          data-testid={`payment-contact-toggle-${testIdSuffix}`}
        >
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          <span>{expanded ? t('收起地址', 'Hide Addresses') : t('展开地址', 'Show Addresses')}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
        <div className="flex items-center gap-1.5 min-w-0">
          <Mail className="h-3 w-3 text-muted-foreground shrink-0" />
          <span className="text-muted-foreground shrink-0">{t('付款人邮箱', 'Payer Email')}:</span>
          <span
            className="font-medium text-[#0B0B0B] dark:text-foreground break-all"
            data-testid={`payment-contact-email-${testIdSuffix}`}
          >
            {view.email}
          </span>
        </div>
        <div className="tabular-nums text-muted-foreground min-w-0">
          <span>{t('入账时间 (UTC+8)', 'Captured At (UTC+8)')}: </span>
          <span
            className="text-[#0B0B0B] dark:text-foreground"
            data-testid={`payment-contact-time-${testIdSuffix}`}
          >
            {view.capturedAtLabel}
          </span>
        </div>
        <div className="sm:col-span-2 text-muted-foreground min-w-0 truncate">
          <span>{t('付款单号', 'Payment Ref')}: </span>
          <span
            className="font-mono text-[#0B0B0B] dark:text-foreground"
            title={view.paymentIntentId}
            data-testid={`payment-contact-intent-${testIdSuffix}`}
          >
            {truncateId(view.paymentIntentId, 10, 6)}
          </span>
        </div>
      </div>

      {view.shippingAddressDiffers ? renderDiffersCallout(view.differsCalloutText) : null}

      {expanded ? renderAddressesGrid(view) : null}
    </div>
  )
}
