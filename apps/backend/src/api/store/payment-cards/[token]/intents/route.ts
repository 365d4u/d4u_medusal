import { endpoint, cardSessionFields } from '../../../../../lib/customization-http'
import { createPaymentIntent } from '../../../../../workflows/customization/intents'

export const AUTHENTICATE = false
// The existing /payment-intents client reads "session". The short route names
// embedded sessions explicitly without duplicating signed billing details.
export const POST = endpoint('card', async (rt, command) => {
  const intent = await createPaymentIntent(rt, command)
  if (intent.session?.mode !== 'embedded') return intent
  const { session, ...view } = intent
  return { ...view, ocean_session: session }
}, 201, cardSessionFields)
