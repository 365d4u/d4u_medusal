import { mailEscape } from './email-management'
import { validInvoiceEmail } from './invoice-note'
import { orderPdf } from './order-pdf'

// WooCommerce's processing-order email excludes manual PayPal / Paypal Direct.
// The current PayPal gateway maps to ppcp-gateway and is eligible.
export const CUSTOMER_EMAIL_PROVIDERS = ['pp_paypal_paypal','pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment']
export function customerEmailCutoff(env:NodeJS.ProcessEnv=process.env) {
  const cutoff=Date.parse(env.CUSTOMER_PAID_EMAIL_START_AT||'')
  return Number.isFinite(cutoff)?cutoff:null
}
export function customerPaidRecipient(order:any) {
  const email=String(order.email||'').trim().toLowerCase()
  return validInvoiceEmail(email)?email:null
}
export function customerPaidEmailEligible(order:any,payment:any,env:NodeJS.ProcessEnv=process.env) {
  const cutoff=customerEmailCutoff(env)
  return cutoff!==null && Date.parse(payment.captured_at)>=cutoff && CUSTOMER_EMAIL_PROVIDERS.includes(payment.provider_id)
    && order.status!=='canceled' && Number(order.total)>0
    && (order.payment_collections||[]).reduce((sum:number,c:any)=>sum+Number(c.captured_amount||0),0)>=Number(order.total)
}
export function customerPaidEmail(order:any,method:string) {
  const esc=mailEscape,currency=String(order.currency_code).toUpperCase()
  const money=(value:any)=>`${Number(value||0).toFixed(2)} ${currency}`
  const products=(order.items||[]).map((item:any)=>({title:String(item.title||item.product_title||'Item'),quantity:Number(item.quantity),total:item.total??Number(item.unit_price)*Number(item.quantity)}))
  const address=(a:any)=>a?[`${a.first_name||''} ${a.last_name||''}`.trim(),a.company,a.address_1,a.address_2,[a.city,a.province,a.postal_code].filter(Boolean).join(', '),String(a.country_code||'').toUpperCase()].filter(Boolean).join('\n'):''
  const billing=address(order.billing_address),shipping=address(order.shipping_address)
  const payment=({ 'ppcp-gateway':'PayPal',oceancreditcardonepage:'Debit or Credit Card',oceanapplepay:'Apple Pay' } as any)[method]||method
  const greeting=order.billing_address?.first_name?`Hi ${order.billing_address.first_name},`:'Hi,'
  const subject='Your 365D4U order has been received!'
  const html=`<div style="background:#f7f7f7;padding:24px;font-family:Arial,sans-serif;color:#333"><div style="max-width:600px;margin:auto;background:white"><div style="padding:28px;background:#7f54b3;color:white"><h1 style="margin:0;font-size:26px">Thank you for your order</h1></div><div style="padding:28px"><p>${esc(greeting)}</p><p>Just to let you know — we've received your payment, and your order is now being processed.</p><h2>Order #${esc(order.display_id)}</h2><table style="border-collapse:collapse;width:100%" cellpadding="10" border="1"><thead><tr><th align="left">Product</th><th>Quantity</th><th>Total</th></tr></thead><tbody>${products.map(i=>`<tr><td>${esc(i.title)}</td><td>${esc(i.quantity)}</td><td>${esc(money(i.total))}</td></tr>`).join('')}</tbody><tfoot><tr><th colspan="2" align="left">Payment method</th><td>${esc(payment)}</td></tr><tr><th colspan="2" align="left">Total</th><td>${esc(money(order.total))}</td></tr></tfoot></table>${billing?`<h3>Billing address</h3><p>${esc(billing).replace(/\n/g,'<br>')}<br>${esc(order.email)}</p>`:''}${shipping?`<h3>Shipping address</h3><p>${esc(shipping).replace(/\n/g,'<br>')}</p>`:''}<p>Thanks for shopping with 365D4U!</p></div></div></div>`
  return {subject,html,text:`${greeting}\nThank you for your order. We've received your payment, and your order is now being processed.\nOrder #${order.display_id}\n${products.map(i=>`${i.title} × ${i.quantity}: ${money(i.total)}`).join('\n')}\nPayment method: ${payment}\nTotal: ${money(order.total)}\n${billing?'Billing address:\n'+billing+'\n':''}${shipping?'Shipping address:\n'+shipping+'\n':''}Thanks for shopping with 365D4U!`}
}
export async function customerPaidAttachment(order:any) {
  // Customer-facing snapshot only; never pass staff notes or internal metadata.
  const {display_id,created_at,email,currency_code,total,items,billing_address,shipping_address}=order
  const pdf=await orderPdf([{order:{display_id,created_at,email,currency_code,total,items,billing_address,shipping_address},invoice:{status:'paid'}}])
  return {filename:`invoice-${String(display_id).replace(/[^0-9]/g,'')}.pdf`,content:pdf.toString('base64'),encoding:'base64',contentType:'application/pdf'}
}
