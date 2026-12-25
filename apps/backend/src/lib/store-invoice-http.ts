import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { MedusaError } from '@medusajs/framework/utils'
import { paymentIp } from './client-ip'
import { trackingClient } from './tracking/client'
import { trackInvoiceAction } from './invoice-activity'
import { capturedPurchases } from './tracking/native'
import { invoiceReceiptPayment } from './invoice-receipt'
import { oceanPaidTimes } from '../modules/payment-shared/ocean-payment-time'
import { capturedSessions } from '../modules/payment-shared/payment-contact'
import { database } from '../modules/payment-shared/security'
import { resolveWooInvoice } from './woo-invoice-links'
import {
  beginInvoicePayment, changeInvoicePaymentMethod, completeInvoicePayment,
  invoiceOrder, invoiceRecord, invoiceRecordByToken, invoiceView,
} from './invoices'

// Both link formats authorize the invoice itself, independent of the payer's account.
export function storeInvoiceEndpoint(link: 'token' | 'number', action: 'view' | 'method' | 'payment' | 'complete') {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const legacy = await resolveWooInvoice(req.scope, link === 'number' ? req.params.number : undefined,
      link === 'number' ? String(req.headers['x-invoice-key'] || '') : req.params.token, action)
    if (legacy?.view) {
      res.json({invoice:legacy.view})
      return
    }
    const record = legacy?.record ?? (link === 'token'
      ? await invoiceRecordByToken(req.params.token)
      : await invoiceRecord(req.params.number, String(req.headers['x-invoice-key'] || '')))
    const { scope } = req
    if (action === 'view') {
      const order = await invoiceOrder(scope, record)
      const invoice = invoiceView(record, order)
      if (invoice.status === 'paid') {
        const collections = order.payment_collections ?? []
        const times = await oceanPaidTimes(database(process.env.DATABASE_URL!), capturedSessions(order))
        invoice.receipt_payment = invoiceReceiptPayment(collections, invoice.amount, times)
        const purchases = capturedPurchases(order,'invoice')
        if (purchases.length) invoice.tracking_purchases = purchases
      }
      res.json({ invoice })
      return
    }
    const body = (action === 'complete' ? {} : req.body ?? {}) as Record<string, unknown>
    const result = await trackInvoiceAction(scope, record, action, body, () => {
      if (action === 'method') return changeInvoicePaymentMethod(scope, record, body)
      if (action === 'payment') {
        // The legacy number-based storefront predates the explicit consent field.
        if (link === 'token' && body.terms_accepted !== true)
          throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Please accept the terms before paying.')
        const ip = String(body.provider_id).startsWith('pp_oceanpayment') ? paymentIp(req) : ''
        return beginInvoicePayment(scope, record, body, ip, trackingClient(req))
      }
      return completeInvoicePayment(scope, record, 'payment_return')
    })
    res.json(result)
  }
}
