import { endpoint } from '../../../../lib/customization-http'
import { SELF_SERVE_DEPOSIT_FIELDS } from '../../../../shared/contracts'
import { startSelfServeDeposit } from '../../../../workflows/customization/self-serve-deposit'

export const AUTHENTICATE = false
export const POST = endpoint('customer', startSelfServeDeposit, 201, new Set(SELF_SERVE_DEPOSIT_FIELDS))
