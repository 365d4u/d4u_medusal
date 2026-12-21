import {randomUUID} from 'node:crypto'
import {database} from '../modules/payment-shared/security'

// This records server actions, never raw requests, SDK payloads or payment tokens.
import { plans } from '../modules/oceanpayment/installments'
const methods=['pp_paypal_paypal','pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment',...plans.map(p=>p.id)]
const explanations:Record<string,string>={
 payment:'Payment submission received',method:'Payment method change requested',complete:'Payment confirmation requested'
}
const knownReasons=new Set([
 'This invoice has already been paid.','This invoice is canceled.',
 'This invoice has been refunded.','Payment is awaiting confirmation. Please do not pay again.',
 'This invoice was changed. Please contact the sender for an updated payment link.',
 'The payment method changed in another page. Refresh this page before paying.',
 'The payment method changed in another page. Refresh this page before switching.',
 'Please complete your name, street, city, country and phone.',
 'Please complete the state or province and postal code.','Please accept the terms before paying.',
 'Address fields must be 200 characters or fewer.','Select a valid country.','Enter a valid email address.',
 'Choose PayPal, credit card or Apple Pay.','Apple Pay is not enabled on this store.',
 'Credit card and Apple Pay are unavailable for this order. Please use PayPal.',
 'A payment is already open for this invoice. Continue using the same payment method to avoid paying twice.',
 'A payment is already open. Refresh this page to continue with its saved billing details.',
 'Payment has not been confirmed. Please complete payment or try again shortly.'
])
export function invoiceActivityFields(record:any,input:any){
 return {order_id:record.order_id,amount:record.amount,currency_code:record.currency_code,
  ...(methods.includes(input?.provider_id)?{provider_id:input.provider_id}:{}),
  ...(Number.isSafeInteger(input?.payment_version)?{payment_version:input.payment_version}:{})}
}
export async function trackInvoiceAction(scope:any,record:any,action:'payment'|'method'|'complete',input:any,run:()=>Promise<any>){
 const requestId=randomUUID(),fields=invoiceActivityFields(record,input)
 const log=async(operation:string,details:any)=>{
  try{await database(process.env.DATABASE_URL!).query(`INSERT INTO d4u_invoice_audit(invoice_number,source,operation,actor,after_value) VALUES($1,'invoice_activity',$2,'payment_link',$3)`,[String(record.display_id),operation,JSON.stringify({...fields,request_id:requestId,action,...details})])}
  catch{scope.resolve('logger').error('Invoice activity could not be saved; request '+requestId)}
 }
 await log('REQUESTED',{result:explanations[action]})
 try{
  const result=await run()
  await log('SUCCEEDED',{result:action==='payment'?'Payment session ready (not a confirmation of charge)':action==='method'?'Payment method selection saved':'Payment confirmation checked',
   ...(result.session?{payment_session_id:result.session.id,provider_id:result.session.provider_id}:{}),
   ...(result.invoice?{status:result.invoice.status,payment_provider:result.invoice.payment_choice?.provider_id,payment_version:result.invoice.payment_choice?.version}:{})})
  return result
 }catch(error:any){
  // Provider exception text may contain credentials or raw gateway responses.
  const code=String(error.type||error.code||'PAYMENT_REQUEST_ERROR')
  await log('FAILED',{error_code:/^[a-zA-Z_][a-zA-Z0-9_]{0,49}$/.test(code)?code:'PAYMENT_REQUEST_ERROR',
   error_reason:knownReasons.has(error.message)?error.message:'The payment service did not complete the request; check the saved gateway response.',
   result:'Request did not complete. This does not prove that the bank declined or canceled a charge.'})
  throw error
 }
}
