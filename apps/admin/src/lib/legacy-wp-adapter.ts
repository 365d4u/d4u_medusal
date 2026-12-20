import type { LegacyWpAddressRaw, LegacyWpOrderRaw } from './admin-types'

export interface NormalizedLegacyWpItem {
  id: string
  isFee?: boolean
  name: string
  quantity: number
  total: string | number | null
}

export interface NormalizedLegacyWpOrder {
  id: string
  displayNumber: string
  status: string
  currency: string
  totalAmount: string | number | null
  billingEmail: string
  createdAtGmt: string | null
  paymentMethod: string | null
  transactionId: string | null
  customerNote: string | null
  billingAddress: LegacyWpAddressRaw | null
  shippingAddress: LegacyWpAddressRaw | null
  lineItems: NormalizedLegacyWpItem[]
}

function normalizeWpStatus(raw: string | undefined | null): string {
  if (!raw) return 'archived'
  return raw.trim().replace(/^wc-/i, '') || 'archived'
}

function pickAddress(
  raw: LegacyWpOrderRaw,
  kind: 'billing' | 'shipping'
): LegacyWpAddressRaw | null {
  if (Array.isArray(raw.addresses)) {
    const match = raw.addresses.find(
      a => typeof a?.address_type === 'string' && a.address_type.toLowerCase() === kind
    )
    if (match) return match
  }
  if (kind === 'billing' && raw.billing) return raw.billing
  if (kind === 'shipping' && raw.shipping) return raw.shipping
  return null
}

function normalizeLineItems(raw: LegacyWpOrderRaw): NormalizedLegacyWpItem[] {
  if (Array.isArray(raw.items) && raw.items.length > 0) {
    const lineItems = raw.items.filter(
      item => !item.type || ['line_item', 'fee'].includes(item.type.toLowerCase())
    )
    return lineItems.map((item, idx) => {
      const qtyRaw = item.metadata?._qty ?? item.quantity ?? 1
      const qtyNum = Number(qtyRaw)
      const isFee = item.type?.toLowerCase() === 'fee'
      const totalRaw = item.metadata?._line_total ?? item.total ?? (isFee ? item.metadata?._fee_amount : null)
      return {
        id: String(item.id ?? idx),
        ...(isFee ? { isFee: true } : {}),
        name: item.name || item.title || '—',
        quantity: Number.isFinite(qtyNum) && qtyNum > 0 ? Math.trunc(qtyNum) : 1,
        total: totalRaw !== undefined ? totalRaw : null,
      }
    })
  }
  if (Array.isArray(raw.line_items) && raw.line_items.length > 0) {
    return raw.line_items.map((item, idx) => ({
      id: String(item.id ?? idx),
      name: item.name || item.title || '—',
      quantity: Number(item.quantity || 1),
      total: item.total ?? null,
    }))
  }
  return []
}

export function normalizeLegacyWpOrder(raw: LegacyWpOrderRaw): NormalizedLegacyWpOrder {
  const billingAddress = pickAddress(raw, 'billing')
  const shippingAddress = pickAddress(raw, 'shipping')
  const email =
    (typeof raw.billing_email === 'string' && raw.billing_email.trim()) ||
    (typeof billingAddress?.email === 'string' && billingAddress.email.trim()) ||
    '—'

  const totalAmount =
    raw.total_amount !== undefined && raw.total_amount !== null && raw.total_amount !== ''
      ? raw.total_amount
      : raw.total !== undefined && raw.total !== null && raw.total !== ''
        ? raw.total
        : null

  return {
    id: String(raw.id),
    displayNumber: String(raw.number || raw.id),
    status: normalizeWpStatus(raw.status),
    currency: (raw.currency || 'USD').toUpperCase(),
    totalAmount,
    billingEmail: email,
    createdAtGmt: raw.date_created_gmt || raw.date_created || null,
    paymentMethod: raw.payment_method || null,
    transactionId: raw.transaction_id || null,
    customerNote: raw.customer_note || null,
    billingAddress,
    shippingAddress,
    lineItems: normalizeLineItems(raw),
  }
}
