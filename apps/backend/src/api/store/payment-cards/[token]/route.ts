import { endpoint, cardDetail } from '../../../../lib/customization-http'
import { paymentCardPolicy } from '../../../../lib/custom-payment-policy'

export const AUTHENTICATE = false
export const GET = endpoint('card', async (rt, command) => ({
  ...await cardDetail(rt, command),
  payment_policy: await paymentCardPolicy(),
}))
