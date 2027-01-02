import { STORE_PAYMENT_METHODS, storePaymentMethodById, type PaymentCardChannel, type PaymentCardPolicy } from '../shared/contracts'
import { plans } from '../modules/oceanpayment/installments'
import { hasOceanCredentials } from '../modules/oceanpayment/protocol'
import { paymentConnections, type Connections } from './payment-connections'
import { checkoutPaymentSettings } from './payment-settings-store'

export const customPlan = (provider: string) => plans.find(plan => plan.method.toLowerCase() === provider)

export function checkoutProviderId(provider: string) {
  return customPlan(provider)?.id ?? (provider.startsWith('paypal_') ? 'pp_paypal_paypal' :
    provider === 'ocean_applepay' ? 'pp_oceanpayment-applepay_oceanpayment' : 'pp_oceanpayment_oceanpayment')
}

export function completePaypal(paypal: Connections['paypal']) {
  return [paypal.client_id, paypal.client_secret, paypal.webhook_id].every(value => !!value?.trim())
}

// The Apple Pay SDK initializes with its own terminal and signed fields. Only
// the credit card SDK needs the public key. Neither needs credentials on GET.
export function canEmbedOcean(provider: string, c: Connections) {
  return provider === 'ocean_card' ? !!c.ocean.public_key?.trim()
    : provider === 'ocean_applepay' && process.env.OCEAN_APPLEPAY_MODE !== 'hosted'
}

export async function paymentPolicySnapshot() {
  const snapshot = paymentConnections()
  const [settings, connections] = await Promise.all([checkoutPaymentSettings(undefined, snapshot), snapshot])
  return { settings, card: cardPolicy(settings, connections) }
}

export async function paymentCardPolicy(): Promise<PaymentCardPolicy> {
  return (await paymentPolicySnapshot()).card
}

export function cardPolicy(settings: Awaited<ReturnType<typeof checkoutPaymentSettings>>, connections: Connections): PaymentCardPolicy {
  // checkoutPaymentSettings already gates plans on the connection, flags and their
  // own credentials. Environment defaults for the other methods can be partial.
  const { paypal, ocean, applepay } = connections
  const method = (channel: PaymentCardChannel, ready: boolean) => ({
    enabled: ready && settings.methods.some(m => m.id === checkoutProviderId(channel) && m.enabled === true),
  })
  const card = method('ocean_card', ocean.enabled && hasOceanCredentials(ocean.account, ocean.terminal, ocean.secure_code))
  const apple = method('ocean_applepay', applepay.enabled && hasOceanCredentials(ocean.account, applepay.terminal, applepay.secure_code))
  const order: PaymentCardChannel[] = []
  const labels: Partial<Record<PaymentCardChannel, string>> = {}
  for (const entry of settings.methods) {
    const def = storePaymentMethodById(entry.id)
    if (!def) continue
    if (!order.includes(def.cardProvider)) order.push(def.cardProvider)
    const label = typeof entry.label === 'string' ? entry.label.trim() : ''
    if (label) labels[def.cardProvider] = label
  }
  for (const def of STORE_PAYMENT_METHODS) {
    if (!order.includes(def.cardProvider)) order.push(def.cardProvider)
    if (!labels[def.cardProvider]) labels[def.cardProvider] = def.defaultLabel
  }
  return {
    methods: {
      paypal_ppcp: method('paypal_ppcp', paypal.enabled && completePaypal(paypal)),
      ocean_card: card,
      ocean_applepay: apple,
      klarna: method('klarna', ocean.enabled),
      afterpay: method('afterpay', ocean.enabled),
    },
    order,
    labels,
    ocean_embedded: {
      enabled: card.enabled && canEmbedOcean('ocean_card', connections),
      applepay_enabled: apple.enabled && canEmbedOcean('ocean_applepay', connections),
      sandbox: settings.ocean_sandbox,
    },
    applepay_hosted: settings.applepay_hosted,
    ocean_sandbox: settings.ocean_sandbox,
    ocean: { enabled: settings.ocean.enabled, threshold: settings.ocean.threshold, currency: settings.ocean.currency },
    installment_currencies: ['USD'], installment_countries: ['US'],
  }
}
