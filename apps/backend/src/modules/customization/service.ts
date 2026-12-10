import { MedusaService } from '@medusajs/framework/utils'
import D4uCustomThresholdPolicy from './models/threshold-policy'
import D4uCustomOrder from './models/order'
import D4uCustomPaymentCard from './models/payment-card'
import D4uCustomPaymentTranche from './models/payment-tranche'
import D4uCustomArtifact from './models/artifact'
import D4uCustomQuoteRevision from './models/quote-revision'
import D4uCustomStageOverride from './models/stage-override'

import D4uCustomPaymentIntent from './models/payment-intent'
import D4uCustomRefund from './models/refund'
import D4uCustomOutboxEvent from './models/outbox-event'

import D4uCrmContactLink from './models/crm-contact-link'

export default class CustomizationService extends MedusaService({
  D4uCrmContactLink,
  D4uCustomPaymentIntent,
  D4uCustomRefund,
  D4uCustomOutboxEvent,
  D4uCustomThresholdPolicy,
  D4uCustomOrder,
  D4uCustomPaymentCard,
  D4uCustomPaymentTranche,
  D4uCustomArtifact,
  D4uCustomQuoteRevision,
  D4uCustomStageOverride,
}) {}
