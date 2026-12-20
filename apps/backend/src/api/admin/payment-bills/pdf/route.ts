import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { SELF_SERVE_PDF_ERROR, type PaymentBillsPdfRequest } from '../../../../shared/contracts'
import { orderPdf } from '../../../../lib/order-pdf'
import { billAccess, billRefs, selectedBills } from '../../../../lib/payment-bills-query'
import { billItem, billSnapshot } from '../../../../lib/payment-bills-view'

export async function POST(req: AuthenticatedMedusaRequest<PaymentBillsPdfRequest>, res: MedusaResponse) {
  const access = await billAccess(req)
  const refs = billRefs(req.body?.items,access)
  if (refs.some(item=>item.source==='self_serve_deposit'))
    return res.status(400).json({code:SELF_SERVE_PDF_ERROR,message:'高定自助定金暂不提供发票 PDF，请在账单详情查看收款记录。'})
  const rows = await selectedBills(access,refs)
  const pdf = await orderPdf(rows.map(row=>{
    const bill = billItem(row,access.grant)
    const snapshot = billSnapshot(row)
    return {
      order:{
        display_id:bill.display_number,currency_code:bill.currency_code,status:bill.payment_status,
        created_at:bill.created_at,email:bill.recipient_email,total:bill.gross_cents/100,
        billing_address:snapshot.billing_address,shipping_address:snapshot.shipping_address,
        items:snapshot.items.map(i=>({
          title:i.title,quantity:i.quantity,
          unit_price:i.unit_price_cents===null ? null : i.unit_price_cents/100,
          total:i.total_cents===null ? null : i.total_cents/100,
        })),
      },
      note:snapshot.note,refunded_amount:bill.refunded_cents/100,
      bill_payment:{gateway:bill.gateway,transaction_id:bill.transaction_id,paid_at:bill.paid_at,
        paypal_order_id:bill.paypal_order_id,recipient:bill.recipient_email,payer:bill.payer_email},
    }
  }))
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('Content-Type','application/pdf')
  res.setHeader('Content-Disposition','attachment; filename="365d4u-payment-bills.pdf"')
  res.send(pdf)
}
