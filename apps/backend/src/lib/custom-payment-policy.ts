import type { PaymentCardChannel, PaymentCardPolicy } from '../shared/contracts'
import { plans } from '../modules/oceanpayment/installments'
import { hasOceanCredentials } from '../modules/oceanpayment/protocol'
import { paymentConnections, type Connections } from './payment-connections'
import { checkoutPaymentSettings } from './store-management'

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

function cardPolicy(settings: Awaited<ReturnType<typeof checkoutPaymentSettings>>, connections: Connections): PaymentCardPolicy {
  // checkoutPaymentSettings already gates plans on live mode, flags and their
  // own credentials. Environment defaults for the other methods can be partial.
  const { paypal, ocean, applepay } = connections
  const method = (channel: PaymentCardChannel, ready: boolean) => ({
    enabled: ready && settings.methods.some(m => m.id === checkoutProviderId(channel) && m.enabled === true),
  })
  const live = ocean.enabled && ocean.environment === 'production'
  const card = method('ocean_card', ocean.enabled && hasOceanCredentials(ocean.account, ocean.terminal, ocean.secure_code))
  const apple = method('ocean_applepay', applepay.enabled && hasOceanCredentials(ocean.account, applepay.terminal, applepay.secure_code))
  return {
    methods: {
      paypal_ppcp: method('paypal_ppcp', paypal.enabled && completePaypal(paypal)),
      ocean_card: card,
      ocean_applepay: apple,
      klarna: method('klarna', live),
      afterpay: method('afterpay', live),
    },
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
