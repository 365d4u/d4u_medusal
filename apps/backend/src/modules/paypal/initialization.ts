import { AsyncLocalStorage } from 'node:async_hooks'

// Medusa may wrap an exception during workflow compensation. Keep only
// request-local diagnostics, never attach them to session data or public views.
export class CheckoutInitialization {
  constructor(readonly ref: string) {}
  stage: 'workflow' | 'bind' | 'catalog' | 'payload' | 'oauth' | 'prepare_order' | 'create_order' | 'approval_url' | 'save_action' = 'workflow'
  session?: string
  repeated = false
  status?: number
  paypalName?: string
  issue?: string
  field?: string
  debugId?: string
  message?: string
  private rejected = false

  unissuedSession?: string
  private firstError?: unknown

  providerFailed(error: unknown) {
    this.firstError ??= error
    if (!this.repeated && (this.rejected || ['bind','catalog','payload','oauth','prepare_order'].includes(this.stage))) this.unissuedSession=this.session
  }

  // Only the individual Orders create call with this session's request ID
  // can prove a validation rejection. Never forward arbitrary provider text.
  recordError(body: any) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return
    if (['INVALID_REQUEST','UNPROCESSABLE_ENTITY','AUTHENTICATION_FAILURE','NOT_AUTHORIZED',
      'INTERNAL_SERVER_ERROR','RATE_LIMIT_REACHED'].includes(body.name)) this.paypalName=body.name
    if (typeof body.debug_id==='string' && /^[a-f0-9]{12,32}$/i.test(body.debug_id) && /[a-f]/i.test(body.debug_id))
      this.debugId=body.debug_id
    if (['Request is not well-formed, syntactically incorrect, or violates schema.',
      'The requested action could not be performed, semantically incorrect, or failed business validation.',
      'An internal server error occurred.'].includes(body.message)) this.message=body.message
    const details=body.details
    if (!Array.isArray(details) || !details.length) return
    const invalidFields=['INVALID_PARAMETER_SYNTAX','INVALID_PARAMETER_VALUE','INVALID_STRING_LENGTH',
      'MISSING_REQUIRED_PARAMETER','INVALID_COUNTRY_CODE','INVALID_CURRENCY_CODE','INVALID_POSTAL_CODE',
      'SHIPPING_ADDRESS_INVALID','INVALID_ADDRESS','DECIMAL_PRECISION','AMOUNT_MISMATCH','CURRENCY_NOT_SUPPORTED']
    const field=details[0]?.field
    const fields=['custom_id','amount/value','amount/currency_code','shipping/name/full_name',
      'shipping/address/address_line_1','shipping/address/address_line_2','shipping/address/admin_area_1',
      'shipping/address/admin_area_2','shipping/address/postal_code','shipping/address/country_code']
    if (fields.some(key=>field==='/purchase_units/0/'+key) ||
        ['return_url','cancel_url','shipping_preference'].some(key=>field==='/payment_source/paypal/experience_context/'+key))
      this.field=field
    const issue=details[0]?.issue
    if (invalidFields.includes(issue) || ['DUPLICATE_REQUEST_ID','DUPLICATE_INVOICE_ID','PERMISSION_DENIED',
      'PAYEE_ACCOUNT_RESTRICTED','PAYEE_NOT_ENABLED_FOR_CARD_PROCESSING','PAYER_CANNOT_PAY'].includes(issue)) this.issue=issue
    this.rejected=this.stage==='create_order' && ((this.status===400 && this.paypalName==='INVALID_REQUEST') ||
      (this.status===422 && this.paypalName==='UNPROCESSABLE_ENTITY')) &&
      Object.keys(body).every(key=>['name','message','details','debug_id','links'].includes(key)) &&
      (!('links' in body) || (Array.isArray(body.links) && body.links.every(link=>link?.rel==='information_link'))) &&
      details.every(detail=>invalidFields.includes(detail?.issue))
  }

  log(provider: string, error: unknown) {
    const original=this.firstError ?? error
    const err=original instanceof Error ? original : undefined
    const name=err && ['Error','TypeError','SyntaxError','TimeoutError','AbortError','MedusaError',
      'PayPalAuthenticationError','PayPalRequestError','Quarantine','DatabaseError'].includes(err.constructor?.name)
      ? err.constructor?.name : 'UnknownError'
    const message=err && ['Invalid PayPal approval URL','Invalid storefront session','Invalid checkout return',
      'Invalid payment amount','Invalid payment currency','Invalid storefront profile','Storefront session no longer active',
      'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT','AMBIGUOUS_CART','SESSION_CONTACT_CONFLICT',
      'The offer or product price has changed. Please refresh your shopping bag before payment.',
      'The requested quantity exceeds the remaining special offer. Please update your shopping bag.'].includes(err.message)
      ? err.message : undefined
    const code=(err as {code?:unknown})?.code
    console.error(JSON.stringify({event:'storefront_checkout_initialization_failed',provider_id:provider,attempt_ref:this.ref,
      stage:this.stage,http_status:this.status ?? null,error_name:name,paypal_name:this.paypalName ?? null,
      issue:this.issue ?? null,field:this.field,debug_id:this.debugId ?? null,message:this.message ?? message ?? 'Payment session initialization failed',
      error_code:typeof code==='string' && ['ETIMEDOUT','ECONNRESET','ENOTFOUND','ERR_INVALID_URL','23505','23503',
        '42P01','42703','22P02','55P03','57014','40P01'].includes(code) ? code : undefined}))
  }
}

export const checkoutInitialization=new AsyncLocalStorage<CheckoutInitialization>()
