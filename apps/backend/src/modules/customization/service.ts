import { MedusaService } from '@medusajs/framework/utils'
import D4uCustomThresholdPolicy from './models/threshold-policy'
import D4uCustomOrder from './models/order'
import D4uCustomPaymentCard from './models/payment-card'
import D4uCustomPaymentTranche from './models/payment-tranche'
import D4uCustomArtifact from './models/artifact'
import D4uCustomQuoteRevision from './models/quote-revision'
import D4uCustomStageOverride from './models/stage-override'

export default class CustomizationService extends MedusaService({
  D4uCustomThresholdPolicy,
  D4uCustomOrder,
  D4uCustomPaymentCard,
  D4uCustomPaymentTranche,
  D4uCustomArtifact,
  D4uCustomQuoteRevision,
  D4uCustomStageOverride,
}) {}
