import { endpoint } from '../../../../../../../lib/customization-http'
import { checkCardIntent } from '../../../../../../../workflows/customization/intents'

export const AUTHENTICATE = false
export const POST = endpoint('card', checkCardIntent, 200, new Set(['cancelled','sdk_event','elapsed_ms']))
