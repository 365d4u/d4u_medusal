import { installmentMethod } from '@/lib/installments'
import {
  CARD_NETWORK_BADGE_IDS,
  COMPACT_CARD_NETWORK_BADGE_IDS,
  CardOverflowSlot,
  PaymentBrandBadge,
} from '@/components/payments/PaymentBrandBadges'

export function InstallmentBadge({
  provider,
  compact = false,
}: {
  provider: string
  compact?: boolean
}) {
  const method = installmentMethod(provider)
  if (provider === 'pp_oceanpayment_oceanpayment') {
    if (compact) {
      return (
        <span className="inline-flex items-center gap-1 sm:gap-1.5">
          {COMPACT_CARD_NETWORK_BADGE_IDS.map((id) => (
            <PaymentBrandBadge key={id} id={id} size="checkout" decorative />
          ))}
          <CardOverflowSlot size="checkout" />
        </span>
      )
    }
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {CARD_NETWORK_BADGE_IDS.map((id) => (
          <PaymentBrandBadge key={id} id={id} size="checkout" />
        ))}
      </span>
    )
  }
  if (provider === 'pp_oceanpayment-applepay_oceanpayment') {
    return (
      <PaymentBrandBadge id="apple-pay" size="checkout" decorative={compact} />
    )
  }
  if (provider === 'pp_paypal_paypal') {
    return (
      <PaymentBrandBadge id="paypal" size="checkout" decorative={compact} />
    )
  }
  if (method === 'Afterpay') {
    return (
      <PaymentBrandBadge id="afterpay" size="checkout" decorative={compact} />
    )
  }
  if (method === 'Klarna') {
    return (
      <PaymentBrandBadge id="klarna" size="checkout" decorative={compact} />
    )
  }
  return null
}
