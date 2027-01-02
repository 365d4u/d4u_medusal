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
import { d4uInvoiceReceiptPayment, isD4uInvoiceRecord, legacyDirectSettledReceiptPayment } from './invoice-pg'

// Both link formats authorize the invoice itself, independent of the payer's account.
export function storeInvoiceEndpoint(link: 'token' | 'number', action: 'view' | 'method' | 'payment' | 'complete') {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const key=link==='token' ? req.params.token : String(req.headers['x-invoice-key'] || '')
    const short=key.startsWith('irt_')
    const reply=(data:any)=>{
      if (short && data?.invoice) data.invoice.payment_path='/pay/'+key
      return res.json(data)
    }
    const wooAction = action === 'payment' || action === 'method' ? 'legacy-payment' : action
    const legacy = await resolveWooInvoice(req.scope, link === 'number' ? req.params.number : undefined,
      link === 'number' ? String(req.headers['x-invoice-key'] || '') : req.params.token, wooAction)
    if (legacy?.view) {
      reply({invoice:legacy.view})
      return
    }
    const record = legacy?.record ?? (link === 'token'
      ? await invoiceRecordByToken(req.params.token)
      : await invoiceRecord(req.params.number, String(req.headers['x-invoice-key'] || '')))
    if (record.created_by==='api:woo-bill' && process.env.WOO_INVOICE_LINKS_ENABLED!=='true' &&
        !short && action!=='complete') throw new MedusaError(MedusaError.Types.NOT_FOUND,'Invoice unavailable.')
    const { scope } = req
    if (action === 'view') {
      const order = await invoiceOrder(scope, record)
      const invoice = invoiceView(record, order)
      if (invoice.status === 'paid') {
        if (isD4uInvoiceRecord(record)) {
          invoice.receipt_payment = d4uInvoiceReceiptPayment(record)
        } else if (order.direct_settled_intent) {
          invoice.receipt_payment = legacyDirectSettledReceiptPayment(order.direct_settled_intent)
        } else {
          const collections = order.payment_collections ?? []
          const times = await oceanPaidTimes(database(process.env.DATABASE_URL!), capturedSessions(order))
          invoice.receipt_payment = invoiceReceiptPayment(collections, invoice.amount, times)
        }
        const purchases = capturedPurchases(order,'invoice')
        if (purchases.length) invoice.tracking_purchases = purchases
      }
      reply({ invoice })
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
        return beginInvoicePayment(scope, record, body, ip, trackingClient(req),key)
      }
      return completeInvoicePayment(scope, record, 'payment_return')
    })
    reply(result)
  }
}
