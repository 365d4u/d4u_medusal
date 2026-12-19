import { endpoint } from '../../../../../../lib/customization-http'
import { retryOutboxEvent } from '../../../../../../modules/customization/outbox'

export const AUTHENTICATE = false

export const POST = endpoint('staff', retryOutboxEvent)
