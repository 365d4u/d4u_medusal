import { endpoint } from '../../../../lib/customization-http'
import { listFinancialRecords } from '../../../../modules/customization/finance-queries'

export const GET = endpoint('staff', listFinancialRecords('payment_intents'))
