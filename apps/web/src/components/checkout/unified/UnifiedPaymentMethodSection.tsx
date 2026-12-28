'use client'

import type { ReactNode } from 'react'
import { Alert } from '@/components/ui/Alert'
import { InstallmentBadge } from '../InstallmentBadge'
import { OceanEmbeddedPanel, type InlineCardControl } from '../OceanEmbeddedPanel'
import { checkoutUI } from '../CheckoutLayout'
import styles from '@/components/invoice/OrderPay.module.css'

export interface UnifiedPaymentOptionItem {
  id: string
  label: string
  logoProvider: string
  isCard?: boolean
  isApplePay?: boolean
  available: boolean
  unavailableReason?: string
  optionTestId?: string
  radioTestId: string
  detailNote: string
}

export interface UnifiedOceanEmbeddedConfig {
  panelId: string
  brandWrapperClassName?: string
  card?: {
    enabled: boolean
    panelKey?: string | number
    attemptRef: string
    sandbox: boolean
    fields: Record<string, string>
    blockedMessage?: string | null
    inlineErrorMessage?: string | null
    fallbackCopy?: string
    onInlineCardChange: (control: InlineCardControl | null) => void
    onSdkErrorChange?: (hasError: boolean) => void
    onBeforeDispatchError?: () => void
    onGatewayRedirect?: () => void
    onProcessingChange: (processing: boolean) => void
    onDeclinedOrError: (message: string, options?: { clearAttempt?: boolean }) => void
    onPaymentComplete: () => void
  }
  applePay?: {
    attemptRef: string
    sandbox: boolean
    fields: Record<string, string>
    canSubmitApplePay?: (attemptRef: string) => boolean
    walletSignature?: () => Promise<string>
    onGatewayRedirect?: () => void
    onProcessingChange: (processing: boolean) => void
    onDeclinedOrError: (message: string, options?: { clearAttempt?: boolean }) => void
    onPaymentComplete?: () => void
  } | null
}

export interface UnifiedPaymentMethodSectionProps {
  sectionId?: string
  groupTestId?: string
  radioName?: string
  variant: 'native-radio' | 'button-radio'
  methods: UnifiedPaymentOptionItem[]
  selectedId: string | null
  onSelect: (id: string) => void
  loading?: boolean
  disabled?: boolean
  isProcessing?: boolean
  topNotice?: ReactNode
  fallbackNotice?: string | null
  fallbackNoticeTestId?: string
  emptyNotice?: ReactNode
  oceanEmbedded?: UnifiedOceanEmbeddedConfig
  renderSelectedDetail?: (method: UnifiedPaymentOptionItem) => ReactNode
  afterMethodsSlot?: ReactNode
  className?: string
}

/**
 * Shared 5-channel payment method selector (PayPal, Debit/Credit Card,
 * Apple Pay, Klarna, Afterpay) + unified OceanEmbeddedPanel mounting across
 * all 3 checkout surfaces. Solid monochrome surfaces only; unpaid switching
 * is always non-blocking.
 */
export function UnifiedPaymentMethodSection({
  sectionId,
  groupTestId,
  radioName = 'payment_method',
  variant,
  methods,
  selectedId,
  onSelect,
  loading = false,
  disabled = false,
  isProcessing = false,
  topNotice,
  fallbackNotice,
  fallbackNoticeTestId,
  emptyNotice,
  oceanEmbedded,
  renderSelectedDetail,
  afterMethodsSlot,
  className = 'space-y-4',
}: UnifiedPaymentMethodSectionProps) {
  const hasAnyAvailable = methods.some((m) => m.available)

  const renderDetailContent = (method: UnifiedPaymentOptionItem): ReactNode => {
    if (renderSelectedDetail) return renderSelectedDetail(method)
    if (oceanEmbedded) {
      if (method.isCard && oceanEmbedded.card) {
        const cardCfg = oceanEmbedded.card
        return (
          <div id={oceanEmbedded.panelId} tabIndex={-1} className="min-w-0">
            <div className={oceanEmbedded.brandWrapperClassName ?? 'mb-2.5'}>
              <InstallmentBadge provider={method.logoProvider} />
            </div>
            {cardCfg.inlineErrorMessage ? (
              <p role="alert" className="text-sm text-red-700">
                {cardCfg.inlineErrorMessage}
              </p>
            ) : null}
            {cardCfg.blockedMessage ? (
              <p className="m-0">{cardCfg.blockedMessage}</p>
            ) : cardCfg.enabled ? (
              <OceanEmbeddedPanel
                key={cardCfg.panelKey}
                attemptRef={cardCfg.attemptRef}
                method="Credit Card"
                sandbox={cardCfg.sandbox}
                fields={cardCfg.fields}
                onInlineCardChange={cardCfg.onInlineCardChange}
                onSdkErrorChange={cardCfg.onSdkErrorChange}
                onBeforeDispatchError={cardCfg.onBeforeDispatchError}
                onGatewayRedirect={cardCfg.onGatewayRedirect}
                onProcessingChange={cardCfg.onProcessingChange}
                onDeclinedOrError={cardCfg.onDeclinedOrError}
                onPaymentComplete={cardCfg.onPaymentComplete}
              />
            ) : (
              <p className="m-0">{cardCfg.fallbackCopy ?? method.detailNote}</p>
            )}
          </div>
        )
      }
      if (method.isApplePay && oceanEmbedded.applePay) {
        const apCfg = oceanEmbedded.applePay
        return (
          <div id={oceanEmbedded.panelId} tabIndex={-1} className="min-w-0">
            <OceanEmbeddedPanel
              attemptRef={apCfg.attemptRef}
              method="ApplePay"
              sandbox={apCfg.sandbox}
              fields={apCfg.fields}
              canSubmitApplePay={apCfg.canSubmitApplePay}
              walletSignature={apCfg.walletSignature}
              onGatewayRedirect={apCfg.onGatewayRedirect}
              onProcessingChange={apCfg.onProcessingChange}
              onDeclinedOrError={apCfg.onDeclinedOrError}
              onPaymentComplete={apCfg.onPaymentComplete}
            />
          </div>
        )
      }
    }
    if (variant === 'button-radio') {
      return (
        <>
          {method.isCard ? (
            <div className="mb-2.5">
              <InstallmentBadge provider={method.logoProvider} />
            </div>
          ) : null}
          <p className="m-0">{method.detailNote}</p>
        </>
      )
    }
    return (
      <>
        {method.isCard ? (
          <div className={styles.brands}>
            <InstallmentBadge provider={method.logoProvider} />
          </div>
        ) : null}
        <p>{method.detailNote}</p>
      </>
    )
  }

  return (
    <section id={sectionId} className={className}>
      <h2 className={checkoutUI.heading}>Payment</h2>

      {topNotice}


      {fallbackNotice ? (
        <div data-testid={fallbackNoticeTestId}>
          <Alert variant="info">{fallbackNotice}</Alert>
        </div>
      ) : null}

      {loading ? (
        <div className="space-y-2.5">
          <div className="h-16 rounded-xl bg-[#f3f4f6] animate-pulse" />
          <div className="h-16 rounded-xl bg-[#f3f4f6] animate-pulse" />
        </div>
      ) : methods.length === 0 || !hasAnyAvailable ? (
        emptyNotice ?? (
          <Alert variant="warning" title="Online Payment Unavailable">
            No online payment methods are currently available.
          </Alert>
        )
      ) : variant === 'button-radio' ? (
        <div
          role="radiogroup"
          aria-label="Payment method"
          data-testid={groupTestId}
          className={checkoutUI.methods}
        >
          {methods.map((method) => {
            const selected = selectedId === method.id
            const isCard = Boolean(method.isCard)
            const rowDisabled = disabled || !method.available
            return (
              <div
                key={method.id}
                data-selected={selected}
                data-testid={method.optionTestId}
                className={
                  'bg-white ' +
                  (selected
                    ? 'relative z-[1] rounded-lg outline-1 outline-[#111] -outline-offset-1'
                    : 'first:rounded-t-lg last:rounded-b-lg hover:bg-[#fafafa]')
                }
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={method.radioTestId}
                  disabled={rowDisabled}
                  onClick={() => onSelect(method.id)}
                  className={
                    'flex w-full items-center gap-3 p-3 sm:p-4 text-left disabled:cursor-not-allowed cursor-pointer ' +
                    (!selected || isProcessing ? 'disabled:opacity-50' : '')
                  }
                >
                  <span
                    className={
                      'size-4 shrink-0 rounded-full border ' +
                      (selected
                        ? 'border-[#111] bg-[radial-gradient(circle,#fff_3px,#111_3.5px)]'
                        : 'border-[#aaa]')
                    }
                  />
                  <span className="flex-1 min-w-0 text-sm sm:text-base font-medium">
                    {method.label}
                    {!method.available && method.unavailableReason ? (
                      <small className="mt-0.5 block text-xs font-normal text-[#737373]">
                        {method.unavailableReason}
                      </small>
                    ) : null}
                  </span>
                  {(!isCard || !selected) && (
                    <span className="flex shrink-0 justify-end" aria-hidden="true">
                      <InstallmentBadge provider={method.logoProvider} compact />
                    </span>
                  )}
                </button>
                {selected && method.available && (
                  <div className="min-w-0 px-2.5 pb-4 sm:px-4 sm:pb-4 sm:pl-11 text-sm text-[#595959] leading-5">
                    {renderDetailContent(method)}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <div
          className={checkoutUI.methods}
          role="radiogroup"
          aria-label="Payment method"
          data-testid={groupTestId}
        >
          {methods.map((method) => {
            const selected = selectedId === method.id
            const isCard = Boolean(method.isCard)
            const rowDisabled = disabled || !method.available
            return (
              <div
                key={method.id}
                className={styles.option}
                data-selected={selected}
                data-testid={method.optionTestId}
              >
                <label>
                  <input
                    type="radio"
                    name={radioName}
                    value={method.id}
                    aria-checked={selected}
                    checked={selected}
                    disabled={rowDisabled}
                    data-testid={method.radioTestId}
                    onChange={() => onSelect(method.id)}
                  />
                  <span>{method.label}</span>
                  {(!isCard || !selected) && (
                    <span className={styles.methodLogo} aria-hidden="true">
                      <InstallmentBadge provider={method.logoProvider} compact />
                    </span>
                  )}
                  {!method.available && method.unavailableReason ? (
                    <small>{method.unavailableReason}</small>
                  ) : null}
                </label>
                {selected && method.available ? (
                  <div className={styles.detail}>
                    {renderDetailContent(method)}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
      {afterMethodsSlot}
    </section>
  )
}
;(UnifiedPaymentMethodSection as unknown as { __expandInTestHarness?: boolean }).__expandInTestHarness = true
