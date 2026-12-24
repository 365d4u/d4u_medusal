import { customOrderMutation } from '../../../../lib/customization-http'
import { createCustomDraft } from '../../../../workflows/customization/orders'

export const AUTHENTICATE = false
export const POST = customOrderMutation(createCustomDraft, 201)
