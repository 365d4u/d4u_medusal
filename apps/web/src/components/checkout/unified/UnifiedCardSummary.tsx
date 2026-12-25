'use client'

import { isShippingFeeBillItem, isShippingUpgrade, paymentTargetId, type PublicPaymentCard } from '@/lib/store-api'
import { CardOrderSummary } from './CardOrderSummary'

export function UnifiedCardSummary({ card, selected, busy, toggle }: {
  card: PublicPaymentCard; selected?: string[]; busy: boolean; toggle: (ids: string[]) => void
}) {
  const selectedIds = selected ?? card.items.map(paymentTargetId)
  const shipping = card.items.filter(isShippingFeeBillItem)
  const hasShipping = shipping.length > 0
  const hasCustom = card.items.length > shipping.length
  const chosen = card.items.filter(item => selectedIds.includes(paymentTargetId(item)))
  const fees = chosen.filter(isShippingFeeBillItem)
  const totalCents = chosen.reduce((n, item) => n + item.amount_cents, 0)
  const shippingTotalCents = fees.reduce((n, item) => n + item.amount_cents, 0)
  return <CardOrderSummary card={card} selectedIds={selectedIds} formBusy={busy}
    cardComposition={{
      hasShipping, hasCustom, isMixed: hasCustom && hasShipping, isShippingOnly: !hasCustom,
      allShippingUpgrades: hasShipping && shipping.every(isShippingUpgrade),
      isSingleCustomDeposit: card.items.length === 1 && card.items[0].item_kind === 'new_draft_deposit',
    }}
    computedSelection={{
      totalCents, shippingTotalCents, customTotalCents: totalCents - shippingTotalCents,
      selectedShippingCount: fees.length, selectedCustomCount: chosen.length - fees.length,
    }}
    conflictByOrderId={new Map()} conflictedShippingIds={[]} isShippingConflictBlockingCurrentSelection={false}
    visibleItemsError={selectedIds.length ? null : 'Please select at least one item.'}
    onToggleItem={item => {
      if (busy || !item.allow_customer_deselect) return
      const id = paymentTargetId(item)
      toggle(selectedIds.includes(id) ? selectedIds.filter(value => value !== id) : [...selectedIds, id])
    }}
  />
}
