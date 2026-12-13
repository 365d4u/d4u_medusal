import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { trackInvoiceAction } from './invoice-activity'
import {
  beginInvoicePayment, changeInvoicePaymentMethod, completeInvoicePayment,
  invoiceOrder, invoiceRecord, invoiceRecordByToken, invoiceView,
} from './invoices'

// Both link formats authorize the invoice itself, independent of the payer's account.
export function storeInvoiceEndpoint(link: 'token' | 'number', action: 'view' | 'method' | 'payment' | 'complete') {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const record = link === 'token'
      ? await invoiceRecordByToken(req.params.token)
      : await invoiceRecord(req.params.number, String(req.headers['x-invoice-key'] || ''))
    const { scope } = req
    if (action === 'view') {
      res.json({ invoice: invoiceView(record, await invoiceOrder(scope, record)) })
      return
    }
    const body = (action === 'complete' ? {} : req.body ?? {}) as Record<string, unknown>
    const result = await trackInvoiceAction(scope, record, action, body, () => {
      if (action === 'method') return changeInvoicePaymentMethod(scope, record, body)
      if (action === 'payment') return beginInvoicePayment(scope, record, body, String(body.ip_address || ''))
      return completeInvoicePayment(scope, record)
    })
    res.json(result)
  }
}
