import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { hasAnyUnfinishedD4uInvoice } from '../../../../lib/invoice-pg'
import { database } from '../../../../modules/payment-shared/security'
import { enabled } from '../../../../modules/unified-payment/types'

export async function GET(_req:MedusaStoreRequest,res:MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  let invoice = enabled('invoice')
  if (!invoice && process.env.DATABASE_URL) {
    try {
      invoice = await hasAnyUnfinishedD4uInvoice(database(process.env.DATABASE_URL))
    } catch {
      // Fall back to explicit flag if DB probe is unavailable in unit-test mocks.
    }
  }
  return res.json({version:1,invoice,card:enabled('payment_card'),cart:enabled('cart')})
}
