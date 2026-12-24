import { customOrderMutation, endpoint, list } from '../../../lib/customization-http'
import { createCustomDraft } from '../../../workflows/customization/orders'

export const AUTHENTICATE = false

export const GET = endpoint('staff', list)
export const POST = customOrderMutation(createCustomDraft, 201)
