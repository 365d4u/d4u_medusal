import { endpoint } from '../../../../../../../lib/customization-http'
import { dispatchWallet } from '../../../../../../../workflows/customization/intents'

export const AUTHENTICATE = false
export const POST = endpoint('card', dispatchWallet, 200, new Set(['return_ref']))
