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

export async function paymentCardPolicy(): Promise<PaymentCardPolicy> {
  // checkoutPaymentSettings already gates plans on live mode, flags and their
  // own credentials. Environment defaults for the other methods can be partial.
  const [settings, { paypal, ocean, applepay }] = await Promise.all([checkoutPaymentSettings(), paymentConnections()])
  const method = (channel: PaymentCardChannel, ready: boolean) => ({
    enabled: ready && settings.methods.some(m => m.id === checkoutProviderId(channel) && m.enabled === true),
  })
  const live = ocean.enabled && ocean.environment === 'production'
  return {
    methods: {
      paypal_ppcp: method('paypal_ppcp', paypal.enabled && completePaypal(paypal)),
      ocean_card: method('ocean_card', ocean.enabled && hasOceanCredentials(ocean.account, ocean.terminal, ocean.secure_code)),
      ocean_applepay: method('ocean_applepay', applepay.enabled && hasOceanCredentials(ocean.account, applepay.terminal, applepay.secure_code)),
      klarna: method('klarna', live),
      afterpay: method('afterpay', live),
    },
    applepay_hosted: settings.applepay_hosted,
    ocean_sandbox: settings.ocean_sandbox,
    ocean: { enabled: settings.ocean.enabled, threshold: settings.ocean.threshold, currency: settings.ocean.currency },
    installment_currencies: ['USD'], installment_countries: ['US'],
  }
}
