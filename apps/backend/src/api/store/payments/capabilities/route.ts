import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { hasD4uInvoiceByDisplayId } from '../../../../lib/invoice-pg'
import { database } from '../../../../modules/payment-shared/security'
import { enabled } from '../../../../modules/unified-payment/types'

export function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'private, no-store')
  const rawNumber = typeof req?.query?.number === 'string' ? req.query.number.trim() : ''
  if (!/^[1-9]\d{0,17}$/.test(rawNumber) || !process.env.DATABASE_URL) {
    return res.json({ version: 1, invoice: enabled('invoice'), card: enabled('payment_card'), cart: enabled('cart') })
  }
  return hasD4uInvoiceByDisplayId(database(process.env.DATABASE_URL), rawNumber)
    .catch(() => false)
    .then((forceInvoice) => res.json({
      version: 1,
      invoice: forceInvoice ? true : enabled('invoice'),
      ...(forceInvoice ? { force_invoice: true } : {}),
      card: enabled('payment_card'),
      cart: enabled('cart'),
    }))
}
