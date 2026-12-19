import { endpoint, issueCard } from '../../../lib/customization-http'
import { listPaymentCards } from '../../../modules/customization/workbench-queries'

export const AUTHENTICATE = false
export const GET = endpoint('staff', listPaymentCards)
export const POST = endpoint('staff', issueCard, 201)
