import { localPosting, localRetirement } from '../unified-payment/posting'
import { postingEvidence } from '../storefront-checkout/posting'
import { isOceanAdjustment, recordExternalNotice } from '../payment-shared/external-notices'
import { denyAutomaticRefund } from '../payment-shared/refund-guard'
import { recordNativeCapture, recordOceanNotice } from '../payment-shared/native-receipts'
import { managedInvoice, oceanInvoiceReference, oceanSessionId } from '../payment-shared/invoice-reference'
import { oceanFinality } from '../payment-shared/ocean-finality'
import {assertMethodEnabled} from '../../lib/store-management'
import {assertCatalogSession} from '../../lib/catalog-checkout'
import { AbstractPaymentProvider, BigNumber, PaymentSessionStatus } from "@medusajs/framework/utils"
import type { InitiatePaymentInput, InitiatePaymentOutput, AuthorizePaymentInput, AuthorizePaymentOutput, CapturePaymentInput, CapturePaymentOutput, RefundPaymentInput, RefundPaymentOutput, RetrievePaymentInput, RetrievePaymentOutput, CancelPaymentInput, CancelPaymentOutput, DeletePaymentInput, DeletePaymentOutput, UpdatePaymentInput, UpdatePaymentOutput, GetPaymentStatusInput, GetPaymentStatusOutput, ProviderWebhookPayload, WebhookActionResult } from "@medusajs/framework/types"
import { oceanHostedSessionFields, oceanSessionFields } from './session'
import { database, decimal, equal, seal, verifySession, paymentReturnUrl, bindStorefrontProfile, saveStorefrontAction } from "../payment-shared/security"
import { verifyOceanQuery } from './order-api'
import { oceanXml, verifyNotification, verifyStoredNotification, verifyNotificationSignature } from "./protocol"
import { configuredPaymentOptions } from '../../lib/payment-connections'
import { installmentRequest, planCredentials, plans, sendTrade, verifyPlanIdentity } from './installments'

export type OceanOptions = { account: string; terminal: string; secure_code: string; public_key?: string; applepay_terminal?: string; applepay_secure_code?: string; environment: "sandbox" | "production"; storefront_url: string; backend_url: string; database_url: string; session_secret: string; runtime_config?: boolean; config_revision?: string }
export default class OceanPaymentProvider extends AbstractPaymentProvider<OceanOptions> {
  static identifier = "oceanpayment"
  protected options: OceanOptions
  protected method = "Credit Card"
  constructor(container: Record<string, unknown>, options: OceanOptions) { super(container, options); this.options = options }
  static validateOptions(options: Record<string, unknown>) { for (const key of [...(options.runtime_config ? [] : ["account", "terminal", "secure_code"]), "database_url", "session_secret", "storefront_url", "backend_url"]) if (!options[key]) throw new Error(`Oceanpayment ${key} is required`) }
  protected get plan() { return plans.find(p=>p.method===this.method) }
  protected get providerId() {
    return this.plan?.id ?? (this.method==='ApplePay'?'pp_oceanpayment-applepay_oceanpayment':'pp_oceanpayment_oceanpayment')
  }
  protected credentials(options = this.options) {
    if (this.plan) return planCredentials(this.plan, process.env, options.environment)
    return this.method === "ApplePay" ? { account: options.account, terminal: options.applepay_terminal || options.terminal, code: options.applepay_secure_code || options.secure_code } : { account: options.account, terminal: options.terminal, code: options.secure_code }
  }
  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    if (input.data?.unified_posting) return localPosting(input.data,this.providerId,'init',input.amount,input.currency_code)
    if (input.data?.posting) {
      const data=await postingEvidence(this.options.database_url,this.options.session_secret,this.providerId,input.data,input.amount,input.currency_code)
      return {id:String(data.session_id),status:PaymentSessionStatus.PENDING,data}
    }
    await assertMethodEnabled(this.providerId,this.options.database_url)
    const options = await configuredPaymentOptions(this.method === 'ApplePay' ? 'applepay' : 'ocean', this.options, undefined, true)
    const id = String(input.data?.session_id || input.context?.idempotency_key || "")
    if (!id.startsWith("payses_")) throw new Error("A Medusa payment session is required")
    const profile = await bindStorefrontProfile(this.options.database_url,this.options.session_secret,id,input.data)
    await assertCatalogSession(this.options.database_url,id,!!profile,true)
    const invoice = profile ? null : await managedInvoice(this.options.database_url,id,this.providerId,input.data)
    if (this.plan && !profile && !invoice) throw new Error('Managed invoice required')
    const orderNumber = invoice ? await oceanInvoiceReference(this.options.database_url,invoice,id) : id
    const reference = {order_number:orderNumber}
    const customer = input.context?.customer, address: any = input.data?.billing_address || customer?.billing_address || {}
    if (this.plan) {
      const credentials = this.credentials(options)
      const fields = installmentRequest(credentials, { id:orderNumber,address,method:this.method,amount:decimal(input.amount),
        currency_code:input.currency_code,email:input.data?.email || customer?.email,ip:input.data?.ip_address,
        storefront:this.options.storefront_url,backUrl:profile?.success ?? paymentReturnUrl(this.options.storefront_url,input.data?.back_path,'/checkout/'),
        noticeUrl:this.options.backend_url+'/webhooks/oceanpayment' },this.plan.method,
        input.data?.shipping_address as Record<string,string>,input.data?.installment_items as any)
      const {paymentId,approval_url} = await sendTrade(fields,credentials.code,fetch,options.environment)
      const binding = {session_id:id,...reference,...(profile && {attempt_ref:profile.ref}),amount:fields.order_amount,
        ...(options.environment==='sandbox' && {environment:'sandbox'}),
        currency:fields.order_currency,method:this.plan.method,trade_id:paymentId,config_revision:options.config_revision}
      const action = {kind:'ocean_redirect' as const,method:this.plan.method,sandbox:options.environment==='sandbox',approval_url}
      if (profile) await saveStorefrontAction(this.options.database_url,this.options.session_secret,profile.ref,id,action,binding)
      return {id,status:PaymentSessionStatus.PENDING,data:{...action,mode:'installment',binding,seal:seal(binding,this.options.session_secret)}}
    }
    // The WooCommerce Ocean Apple Pay terminal uses the hosted protocol, which signs backUrl.
    const hosted = this.method === 'ApplePay' && process.env.OCEAN_APPLEPAY_MODE === 'hosted'
    const buildFields = hosted ? oceanHostedSessionFields : oceanSessionFields
    const fields = buildFields(this.credentials(options), { id: orderNumber, address, method: this.method, amount: decimal(input.amount),
      currency_code: input.currency_code, email: input.data?.email || customer?.email, ip: input.data?.ip_address,
      storefront: this.options.storefront_url, backUrl: profile?.success ?? paymentReturnUrl(this.options.storefront_url,input.data?.back_path,"/checkout/"),
      shipping:input.data?.shipping_address as Record<string,unknown>,items:input.data?.installment_items as any,
      noticeUrl: this.options.backend_url + "/webhooks/oceanpayment", publicKey: options.public_key })
    const binding = { session_id: id, ...reference, ...(profile && {attempt_ref:profile.ref}), amount: fields.order_amount, currency: fields.order_currency, method: this.method, ...(options.config_revision !== undefined ? { config_revision: options.config_revision } : {}) }
    if (profile) await saveStorefrontAction(this.options.database_url,this.options.session_secret,profile.ref,id,{
      kind:hosted ? 'ocean_hosted' : 'ocean_embedded',method:this.method === 'ApplePay' ? 'ApplePay' : 'Credit Card',sandbox:options.environment !== 'production',fields,
    },binding)
    // The encrypted action above is the only copy of the signed form needed for checkout.
    const sessionFields = profile ? Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'backUrl')) : fields
    return { id, status: PaymentSessionStatus.PENDING, data: { fields:sessionFields, binding, seal: seal(binding, this.options.session_secret), sandbox: options.environment !== "production", method: this.method, ...(hosted && { mode: 'hosted' }) } }
  }
  protected binding(data: Record<string, unknown> = {}) {
    const binding = data.binding as Record<string, string>
    if (!binding || !equal(String(data.seal || ""), seal(binding, this.options.session_secret))) throw new Error("Invalid payment session binding")
    return binding
  }
  protected async receipt(data?: Record<string, unknown>) {
    const binding = this.binding(data), credentials = this.credentials(await configuredPaymentOptions(this.method === 'ApplePay' ? 'applepay' : 'ocean', this.options, data))
    const { rows } = await database(this.options.database_url).query("SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL", ["ocean-receipt:" + binding.session_id])
    if (!rows[0]) return null
    const receipt = rows[0].payload
    if (receipt.query_evidence) {
      const row=receipt.query_evidence
      verifyOceanQuery(row,credentials)
      if (oceanFinality('query',row)!=='captured' || row.payment_id!==receipt.payment_id ||
          row.order_number!==receipt.order_number || row.order_currency!==receipt.order_currency ||
          decimal(row.order_amount)!==binding.amount || receipt.payment_status!=='1' || receipt.payment_authType!=='0')
        throw new Error('Oceanpayment query mismatch')
    } else if (receipt.query_closed===true && receipt.payment_status==='0') {
      return {receipt,binding,state:'declined' as const}
    } else verifyStoredNotification(receipt, credentials.account, credentials.terminal, credentials.code)
    verifyPlanIdentity(this.method,binding,receipt)
    if (decimal(receipt.order_amount) !== binding.amount || receipt.order_currency !== binding.currency || receipt.order_number !== (binding.order_number || binding.ocean_order_number || binding.session_id)) throw new Error("Receipt does not match the signed session")
    return {receipt,binding,state:oceanFinality('notification',receipt,binding)}
  }
  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    if (input.data?.unified_posting) return localPosting(input.data,this.providerId,'authorize')
    if (input.data?.posting) {
      await postingEvidence(this.options.database_url,this.options.session_secret,this.providerId,input.data)
      return {status:PaymentSessionStatus.CAPTURED}
    }
    const state = (await this.receipt(input.data))?.state
    return { status: state==='captured' ? PaymentSessionStatus.CAPTURED :
      state==='declined' ? PaymentSessionStatus.ERROR : PaymentSessionStatus.PENDING }
  }
  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    if (input.data?.unified_posting) return localPosting(input.data,this.providerId,'authorize')
    if (input.data?.posting) return {status:PaymentSessionStatus.CAPTURED,
      data:await postingEvidence(this.options.database_url,this.options.session_secret,this.providerId,input.data)}
    const verified = await this.receipt(input.data)
    if (verified?.state!=='captured') return {
      status:verified?.state==='declined'?PaymentSessionStatus.ERROR:PaymentSessionStatus.PENDING, data:input.data,
    }
    // A signed receipt created before the ledger migration must pass the
    // same allocation check as today's notifications.
    const {receipt,binding} = verified
    if (!await recordNativeCapture(this.options.database_url,binding,'ocean',receipt.payment_id))
      throw new Error('Captured payment requires reconciliation')
    return {status:PaymentSessionStatus.CAPTURED,data:{...input.data,ocean_payment_id:receipt.payment_id}}
  }
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    if (input.data?.unified_posting) return localPosting(input.data,this.providerId,'capture')
    const result = await this.authorizePayment(input)
    if (result.status!==PaymentSessionStatus.CAPTURED) throw new Error('Oceanpayment has not confirmed capture')
    return {data:result.data}
  }
  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> { return { data: { ...input.data, status: (await this.getPaymentStatus(input)).status } } }
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> { const binding = this.binding(input.data); if (decimal(input.amount) !== binding.amount || input.currency_code.toUpperCase() !== binding.currency) throw new Error("Cart changed. Create a new payment session before paying."); return { data: input.data } }
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    if (input.data?.unified_posting) throw new Error('Captured posting cannot be cancelled')
    if ((await this.getPaymentStatus(input)).status === PaymentSessionStatus.CAPTURED) throw new Error("Captured payment requires a refund"); return { data: input.data } }
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    if (localRetirement(this.providerId,input.data)) return {data:input.data}
    return this.cancelPayment(input)
  }
  // Includes Medusa complete-cart compensation after a captured payment.
  async refundPayment(_input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    denyAutomaticRefund()
  }
  async getWebhookActionAndData(payload: ProviderWebhookPayload["payload"]): Promise<WebhookActionResult> {
    let fields: any = payload.data
    if (typeof fields === "string" || Buffer.isBuffer(payload.rawData) && String(payload.rawData).trim().startsWith("<")) {
      const xml = typeof fields === "string" ? fields : String(payload.rawData)
      fields = oceanXml(xml)
    }
    if (!fields || typeof fields!=='object' || Array.isArray(fields) || 'query_evidence' in fields || 'query_closed' in fields ||
        Object.values(fields).some(value=>!['string','number'].includes(typeof value))) throw new Error('Invalid Oceanpayment field')
    const nonSale = fields.notice_type && fields.notice_type!=='transaction'
    const sessionId = await oceanSessionId(this.options.database_url,fields.order_number).catch(error=>{
      if (nonSale && error instanceof Error && ['Invalid merchant order number','Unknown merchant order number'].includes(error.message)) return
      throw error
    })
    // Non-sale messages can omit the original amount or refer to a gateway-only order.
    // Verify them with pinned credentials where possible, without treating them as sales.
    if (!sessionId || (nonSale && (!isOceanAdjustment(fields) || !fields.order_amount || !fields.order_currency))) {
      const saved=sessionId && (await database(this.options.database_url).query(
        `SELECT data FROM payment_session WHERE id=$1 UNION ALL SELECT gateway_binding AS data
          FROM d4u_storefront_checkout_attempt WHERE payment_session_id=$1 AND deleted_at IS NULL LIMIT 1`,[sessionId])).rows[0]
      const original=this.credentials(await configuredPaymentOptions(this.method==='ApplePay'?'applepay':'ocean',this.options,saved?.data))
      verifyNotificationSignature(fields,original.account,original.terminal,original.code)
      return {action:'not_supported'}
    }
    if (typeof fields.order_currency!=='string') throw new Error('Invalid Oceanpayment field')
    const session = await verifySession(this.options.database_url, sessionId, this.providerId, fields.order_amount, fields.order_currency)
    const credentials = this.credentials(await configuredPaymentOptions(this.method === 'ApplePay' ? 'applepay' : 'ocean', this.options, session.data))
    const verify = nonSale ? verifyNotificationSignature : verifyNotification
    verify(fields, credentials.account, credentials.terminal, credentials.code)
    const binding = this.binding(session.data)
    if (binding.session_id !== sessionId || (binding.order_number || binding.ocean_order_number || binding.session_id) !== fields.order_number) throw new Error("Session mismatch")
    if (decimal(fields.order_amount)!==binding.amount || fields.order_currency!==binding.currency)
      throw new Error('Receipt does not match the signed session')
    if (nonSale) {
      await recordExternalNotice(database(this.options.database_url),'ocean',fields)
      return {action:'not_supported'}
    }
    verifyPlanIdentity(this.method,binding,fields)
    if (!await recordOceanNotice(this.options.database_url,binding,fields,credentials.code)) return {action:'not_supported'}
    return { action: "captured", data: { session_id: sessionId, amount: new BigNumber(fields.order_amount) } }
  }
}

export class OceanApplePayProvider extends OceanPaymentProvider {
  static identifier = "oceanpayment-applepay"
  protected method = "ApplePay"
}

export class OceanKlarnaProvider extends OceanPaymentProvider {
  static identifier = 'oceanpayment-klarna'
  protected method = 'Klarna'
}

export class OceanAfterpayProvider extends OceanPaymentProvider {
  static identifier = 'oceanpayment-afterpay'
  protected method = 'Afterpay'
}
