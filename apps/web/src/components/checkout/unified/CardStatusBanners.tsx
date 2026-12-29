'use client'

import { Alert } from '@/components/ui/Alert'
import { Button } from '@/components/ui/Button'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import {
  describeConflictReason,
  isInternalPaymentRef,
  resolvePaymentCardItemReference,
  resolvePaymentCardItemTitle,
  type CombinedPaymentConflictItem,
  type PublicPaymentCardItem,
} from '@/lib/store-api'
import {
  formatCardProviderName,
  isConfirmedCapturedCardAttempt,
  type PendingEmbeddedVerification,
} from './card-checkout-helpers'

export interface CardStatusBannersProps {
  isShippingConflictBlockingCurrentSelection: boolean
  allConflictedShippingMandatory: boolean
  submitting: boolean
  onCheckCardStatus: () => void
  conflicts: CombinedPaymentConflictItem[]
  conflictSummary: { hasRecoverable: boolean; hasNonRecoverable: boolean }
  itemById: Map<string, PublicPaymentCardItem>
  pendingVerification: PendingEmbeddedVerification | null
  verifyingEmbedded: boolean
  rateLimited: boolean
  onVerifyPending: (pending: PendingEmbeddedVerification, cancel?: boolean) => void
}

export function CardStatusBanners({
  isShippingConflictBlockingCurrentSelection,
  allConflictedShippingMandatory,
  submitting,
  onCheckCardStatus,
  conflicts,
  conflictSummary,
  itemById,
  pendingVerification,
  verifyingEmbedded,
  rateLimited,
  onVerifyPending,
}: CardStatusBannersProps) {
  return (
    <>
      {isShippingConflictBlockingCurrentSelection ? (
        <Alert
          variant="warning"
          title="Shipping Fee Bill No Longer Payable"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={onCheckCardStatus}
              disabled={submitting}
              data-testid="refresh-shipping-bill-card"
            >
              Refresh Card
            </Button>
          }
        >
          <p data-testid="shipping-bill-conflict-message">
            {allConflictedShippingMandatory
              ? `This shipping fee bill is no longer payable — it may have already been settled or updated. Because this shipping fee bill is required on this payment card, please contact your concierge at ${SITE_CONTACT_CONFIG.email.displayValue} for a replacement payment card.`
              : `This shipping fee bill is no longer payable — it may have already been settled or updated. You may uncheck the optional shipping fee item below to pay the remaining items, or contact ${SITE_CONTACT_CONFIG.email.displayValue} for a replacement payment card.`}
          </p>
        </Alert>
      ) : null}

      {conflicts.length > 0 ? (
        <Alert
          variant="warning"
          title="Some Order Details Changed Since This Card Was Issued"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={onCheckCardStatus}
              disabled={submitting}
            >
              Check Card Status
            </Button>
          }
        >
          <p className="mb-2">
            {conflictSummary.hasRecoverable && !conflictSummary.hasNonRecoverable
              ? 'You can uncheck the highlighted optional item(s) below and continue paying the remaining items.'
              : conflictSummary.hasRecoverable
                ? `You may uncheck optional affected items below, or contact your jewelry advisor at ${SITE_CONTACT_CONFIG.email.displayValue} for an updated payment card.`
                : `Because amounts on an issued payment card cannot be changed after issue, please contact your jewelry advisor at ${SITE_CONTACT_CONFIG.email.displayValue} for an updated payment link.`}
          </p>
          <ul className="space-y-1 text-xs sm:text-sm text-[#111111] list-disc pl-5">
            {conflicts.map((conflict, idx) => {
              const item = conflict.custom_order_id
                ? itemById.get(conflict.custom_order_id)
                : undefined
              const rawRef = item
                ? resolvePaymentCardItemReference(item)
                : conflict.custom_order_id
              const itemLabel =
                rawRef && !isInternalPaymentRef(rawRef)
                  ? rawRef
                  : item
                    ? resolvePaymentCardItemTitle(item)
                    : null
              const safeLabel =
                itemLabel && !isInternalPaymentRef(itemLabel) ? itemLabel : null
              return (
                <li key={`${conflict.custom_order_id ?? 'card'}-${idx}`}>
                  {safeLabel ? (
                    <span className="font-semibold">
                      {safeLabel}:{' '}
                    </span>
                  ) : null}
                  {describeConflictReason(conflict.reason)}
                </li>
              )
            })}
          </ul>
        </Alert>
      ) : null}

      {pendingVerification && isConfirmedCapturedCardAttempt(pendingVerification) ? (
        <div
          id="card-pending-verification"
          tabIndex={-1}
          className="outline-none"
          data-testid="card-pending-verification"
        >
          <Alert
            variant="warning"
            title={
              pendingVerification.manual_review
                ? 'We need to check your payment'
                : 'Payment Approved — Finalizing Order'
            }
            action={
              pendingVerification.manual_review ? (
                <a className="underline" href={`mailto:${SITE_CONTACT_CONFIG.email.displayValue}`}>
                  Contact us
                </a>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    loading={verifyingEmbedded}
                    disabled={verifyingEmbedded || rateLimited}
                    onClick={() => onVerifyPending(pendingVerification)}
                    data-testid="card-verify-payment-button"
                  >
                    Check Payment Status
                  </Button>
                </div>
              )
            }
          >
            {pendingVerification.method && (
              <strong>{formatCardProviderName(pendingVerification.method)}. </strong>
            )}
            {pendingVerification.manual_review
              ? 'Please do not pay again. Contact our team so we can check your payment.'
              : pendingVerification.message ||
                'Your payment has been received and is being finalized. No further payment is needed.'}
          </Alert>
        </div>
      ) : null}
    </>
  )
}
