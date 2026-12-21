import type {
  CardPaymentAddress,
  CardPaymentChannel,
  CardPaymentSubmittedContact,
  PaymentBillAddress,
} from '@d4u/contracts'
import type { CustomOrderShippingAddress } from './admin-types'
import type { AdminLocale } from './i18n'
import {
  formatAddressLines,
  formatShanghaiDateTime,
  hasAddressContent,
  translateBillGateway,
} from './payment-bills-helpers'

export type AnyAdminAddress =
  | PaymentBillAddress
  | CardPaymentAddress
  | CustomOrderShippingAddress
  | null
  | undefined

function cleanField(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/**
 * Normalizes nullable address columns (e.g. from PostgreSQL `order_address`) into a clean
 * `PaymentBillAddress` shape compatible with shared `AddressCard` rendering.
 */
export function normalizeAdminAddress(address: AnyAdminAddress): PaymentBillAddress | null {
  if (!address || typeof address !== 'object') return null
  const normalized: PaymentBillAddress = {
    first_name: cleanField(address.first_name),
    last_name: cleanField(address.last_name),
    company: 'company' in address ? cleanField(address.company) : undefined,
    address_1: cleanField(address.address_1),
    address_2: cleanField(address.address_2),
    city: cleanField(address.city),
    province: cleanField(address.province),
    postal_code: cleanField(address.postal_code),
    country_code: cleanField(address.country_code),
    phone: cleanField(address.phone),
    email: 'email' in address ? cleanField(address.email) : undefined,
  }
  return hasAddressContent(normalized) ? normalized : null
}

/**
 * Translates payment card channels to clean bilingual staff labels without leaking raw enum IDs.
 */
export function translateCardPaymentChannel(
  channel: CardPaymentChannel | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  if (!channel) return '—'
  const key = channel.trim().toLowerCase()
  if (!key) return '—'
  if (key === 'paypal_ppcp') return 'PayPal'
  if (key === 'paypal_pay_in_4') return 'PayPal Pay in 4'
  if (key === 'ocean_card') return locale === 'en' ? 'Card' : '银行卡'
  if (key === 'ocean_applepay') return 'Apple Pay'
  if (key === 'klarna') return 'Klarna'
  if (key === 'afterpay') return 'Afterpay'
  return translateBillGateway(channel, locale)
}

export type SubmittedPaymentContactViewModel =
  | {
      kind: 'frozen'
      source: 'payment_card_frozen'
      email: string
      providerId: CardPaymentChannel
      providerLabel: string
      capturedAtIso: string
      capturedAtLabel: string
      paymentIntentId: string
      shippingAddress: PaymentBillAddress | null
      shippingLines: string[]
      billingAddress: PaymentBillAddress | null
      billingLines: string[]
      sameAddress: boolean
      shippingAddressDiffers: boolean
      sameAddressLabel: string
      differsCalloutText: string
    }
  | {
      kind: 'conflict'
      source: 'conflict'
      title: string
      description: string
    }
  | {
      kind: 'unavailable'
      source: 'unavailable'
      explicit: boolean
      label: string
    }

/**
 * Pure projection helper for Wave 1's `CardPaymentSubmittedContact` discriminated union.
 *
 * PRIVACY & OWNERSHIP INVARIANT:
 * This helper deliberately accepts ONLY `contact` and `locale` — never `customer_email`
 * or `order.shipping_address` — so payer details can NEVER be inferred or backfilled
 * from the order owner.
 */
export function projectCardPaymentSubmittedContact(
  contact: CardPaymentSubmittedContact | null | undefined,
  locale: AdminLocale = 'zh-CN'
): SubmittedPaymentContactViewModel {
  const isEn = locale === 'en'

  if (!contact || typeof contact !== 'object') {
    return {
      kind: 'unavailable',
      source: 'unavailable',
      explicit: false,
      label: isEn ? 'Contact not collected for this payment' : '当时未采集付款地址',
    }
  }

  if (contact.source === 'conflict') {
    return {
      kind: 'conflict',
      source: 'conflict',
      title: isEn
        ? 'Payment contact conflict — manual review required'
        : '付款资料核对异常，请人工核查',
      description: isEn
        ? 'Submitted payment contact failed integrity verification. Review the payment record and confirm delivery details directly with the order owner.'
        : '该笔付款提交资料校验存在冲突，请人工核查支付记录并在发货前直接与订单客户核实收货信息。',
    }
  }

  if (contact.source === 'unavailable') {
    return {
      kind: 'unavailable',
      source: 'unavailable',
      explicit: true,
      label: isEn ? 'Contact not collected for this payment' : '当时未采集付款地址',
    }
  }

  if (contact.source === 'payment_card_frozen') {
    const email = cleanField(contact.email) ?? '—'
    const shippingAddress = normalizeAdminAddress(contact.shipping_address)
    const shippingLines = formatAddressLines(shippingAddress)
    const sameAddress = contact.same_address === true
    const billingAddress = sameAddress ? null : normalizeAdminAddress(contact.billing_address)
    const billingLines = sameAddress ? [] : formatAddressLines(billingAddress)

    return {
      kind: 'frozen',
      source: 'payment_card_frozen',
      email,
      providerId: contact.provider_id,
      providerLabel: translateCardPaymentChannel(contact.provider_id, locale),
      capturedAtIso: contact.captured_at,
      capturedAtLabel: formatShanghaiDateTime(contact.captured_at, locale, { withSeconds: true }),
      paymentIntentId: cleanField(contact.payment_intent_id) ?? '—',
      shippingAddress,
      shippingLines,
      billingAddress,
      billingLines,
      sameAddress,
      shippingAddressDiffers: contact.shipping_address_differs === true,
      sameAddressLabel: isEn ? 'Same as shipping' : '同收货地址',
      differsCalloutText: isEn
        ? 'Differs from order shipping address — verify before shipping'
        : '与订单当前收货地址不同，发货前请与客户核对',
    }
  }

  return {
    kind: 'unavailable',
    source: 'unavailable',
    explicit: false,
    label: isEn ? 'Contact not collected for this payment' : '当时未采集付款地址',
  }
}

export interface OrderShippingAddressBadge {
  state: 'pending_verification' | 'verified_for_ship' | 'shipped' | 'closed'
  tone: 'amber' | 'emerald' | 'zinc'
  label: string
  hint: string | null
}

/**
 * Resolves the verification status badge for an attached order shipping address.
 *
 * SAFETY INVARIANT:
 * Never marks an attached address as verified unless the backend explicitly attested
 * shipment readiness (`canShip === true` on an active Stage 4 order, where server
 * `orderDetail` verified `allowed_actions.includes('ship')` => `address_verified === true`).
 * All other active/draft/deposit addresses show `pending_verification`.
 */
export function resolveOrderShippingAddressBadge(
  input: {
    hasAddress: boolean
    orderStatus?: string | null
    currentStage?: number | null
    stageStarted?: boolean | null
    canShip?: boolean | null
    shipBlockedReason?: string | null
  },
  locale: AdminLocale = 'zh-CN'
): OrderShippingAddressBadge | null {
  if (!input.hasAddress) return null
  const isEn = locale === 'en'
  const status = (input.orderStatus || '').trim().toLowerCase()

  if (status === 'shipped' || status === 'completed') {
    return {
      state: 'shipped',
      tone: 'zinc',
      label: isEn ? 'Shipped Order Address' : '已发货订单地址',
      hint: null,
    }
  }

  if (status === 'cancelled' || status === 'canceled') {
    return {
      state: 'closed',
      tone: 'zinc',
      label: isEn ? 'Order Cancelled' : '订单已取消',
      hint: null,
    }
  }

  if (
    input.canShip === true &&
    status === 'active' &&
    input.stageStarted === true &&
    input.currentStage === 4 &&
    input.shipBlockedReason !== 'ADDRESS_UNVERIFIED'
  ) {
    return {
      state: 'verified_for_ship',
      tone: 'emerald',
      label: isEn ? 'Verified for Shipment' : '已核验可发货',
      hint: null,
    }
  }

  return {
    state: 'pending_verification',
    tone: 'amber',
    label: isEn ? 'Verification Pending' : '待员工核验',
    hint: isEn
      ? 'Attached address is not yet staff-verified. Confirm delivery details with the order owner before shipping.'
      : '当前地址尚未完成员工核验，发货前请与订单客户确认收货信息。',
  }
}

export function getOrderShippingEmptyLabel(locale: AdminLocale = 'zh-CN'): string {
  return locale === 'en' ? 'No shipping address on file yet' : '暂未登记收货地址'
}
