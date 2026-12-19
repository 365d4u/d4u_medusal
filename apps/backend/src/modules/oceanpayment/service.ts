import {assertMethodEnabled} from '../../lib/store-management'
import {assertCatalogSession} from '../../lib/catalog-checkout'
import { AbstractPaymentProvider, BigNumber, PaymentSessionStatus } from "@medusajs/framework/utils"
import type { InitiatePaymentInput, InitiatePaymentOutput, AuthorizePaymentInput, AuthorizePaymentOutput, CapturePaymentInput, CapturePaymentOutput, RefundPaymentInput, RefundPaymentOutput, RetrievePaymentInput, RetrievePaymentOutput, CancelPaymentInput, CancelPaymentOutput, DeletePaymentInput, DeletePaymentOutput, UpdatePaymentInput, UpdatePaymentOutput, GetPaymentStatusInput, GetPaymentStatusOutput, ProviderWebhookPayload, WebhookActionResult } from "@medusajs/framework/types"
import { XMLParser } from "fast-xml-parser"
import { isIP } from "node:net"
import { database, decimal, equal, seal, verifySession, paymentReturnUrl } from "../payment-shared/security"
import { signRequest, verifyNotification } from "./protocol"
import { assertOceanSessionAllowed } from "../../lib/payment-policy"
import { configuredPaymentOptions } from '../../lib/payment-connections'

export type OceanOptions = { account: string; terminal: string; secure_code: string; public_key?: string; applepay_terminal?: string; applepay_secure_code?: string; environment: "sandbox" | "production"; storefront_url: string; backend_url: string; database_url: string; session_secret: string; runtime_config?: boolean; config_revision?: string }
export default class OceanPaymentProvider extends AbstractPaymentProvider<OceanOptions> {
  static identifier = "oceanpayment"
  protected options: OceanOptions
  protected method = "Credit Card"
  constructor(container: Record<string, unknown>, options: OceanOptions) { super(container, options); this.options = options }
  static validateOptions(options: Record<string, unknown>) { for (const key of [...(options.runtime_config ? [] : ["account", "terminal", "secure_code"]), "database_url", "session_secret", "storefront_url", "backend_url"]) if (!options[key]) throw new Error(`Oceanpayment ${key} is required`) }
  protected credentials(options = this.options) { return this.method === "ApplePay" ? { account: options.account, terminal: options.applepay_terminal || options.terminal, code: options.applepay_secure_code || options.secure_code } : { account: options.account, terminal: options.terminal, code: options.secure_code } }
  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    await assertMethodEnabled(this.method==='ApplePay'?'pp_oceanpayment-applepay_oceanpayment':'pp_oceanpayment_oceanpayment',this.options.database_url)
    const options = await configuredPaymentOptions(this.method === 'ApplePay' ? 'applepay' : 'ocean', this.options, undefined, true)
    const id = String(input.data?.session_id || input.context?.idempotency_key || "")
    if (!id.startsWith("payses_")) throw new Error("A Medusa payment session is required")
    await assertCatalogSession(this.options.database_url,id)
    await assertOceanSessionAllowed(this.options.database_url, id, input.amount, input.currency_code)
    const customer = input.context?.customer, address: any = input.data?.billing_address || customer?.billing_address || {}
    const clean = (value: unknown) => String(value || "").replace(/["'<>]/g, "").trim()
    const email = clean(input.data?.email || customer?.email)
    const ip = String(input.data?.ip_address || "").replace(/^::ffff:/, "")
    if (!isIP(ip)) throw new Error("A valid billing IP address is required")
    if (!email || !address.first_name || !address.last_name || !address.address_1 || !address.phone) throw new Error("Complete billing address, email and phone are required")
    const credentials = this.credentials(options)
    const fields: Record<string, string> = {
      account: credentials.account, terminal: credentials.terminal, methods: this.method,
      order_number: id, order_currency: input.currency_code.toUpperCase(), order_amount: decimal(input.amount), order_notes: "",
      billing_firstName: clean(address.first_name), billing_lastName: clean(address.last_name), billing_email: email, billing_ip: ip,
      billing_phone: String(address.phone), billing_country: String(address.country_code).toUpperCase(), billing_state: String(address.province || ""), billing_city: String(address.city || ""), billing_address: `${address.address_1} ${address.address_2 || ""}`.trim(), billing_zip: String(address.postal_code || ""),
      backUrl: paymentReturnUrl(this.options.storefront_url,input.data?.back_path,"/checkout/"), noticeUrl: this.options.backend_url + "/webhooks/oceanpayment",
      pay_website: new URL(this.options.storefront_url).hostname, productName: "365D4U Jewelry", productNum: "1", productSku: id, productPrice: decimal(input.amount), cart_info: "Medusa|365D4U", cart_api: "V1.0",
    }
    if(this.method==="Credit Card"&&options.public_key)fields.key=options.public_key
    fields.signValue = signRequest(fields, credentials.code)
    const binding = { session_id: id, amount: fields.order_amount, currency: fields.order_currency, method: this.method, ...(options.config_revision !== undefined ? { config_revision: options.config_revision } : {}) }
    return { id, status: PaymentSessionStatus.PENDING, data: { fields, binding, seal: seal(binding, this.options.session_secret), sandbox: options.environment !== "production", method: this.method } }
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
    verifyNotification(receipt, credentials.account, credentials.terminal, credentials.code)
    if (decimal(receipt.order_amount) !== binding.amount || receipt.order_currency !== binding.currency || receipt.order_number !== binding.session_id) throw new Error("Receipt does not match the signed session")
    return receipt
  }
  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const receipt = await this.receipt(input.data)
    return { status: !receipt ? PaymentSessionStatus.PENDING : String(receipt.payment_status) === "1" ? PaymentSessionStatus.CAPTURED : String(receipt.payment_status) === "0" ? PaymentSessionStatus.ERROR : PaymentSessionStatus.PENDING }
  }
  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> { const result = await this.getPaymentStatus(input); const receipt=result.status===PaymentSessionStatus.CAPTURED?await this.receipt(input.data):null;return { ...result, data: {...input.data,...(receipt?{ocean_payment_id:receipt.payment_id}:{})} } }
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    if ((await this.getPaymentStatus(input)).status !== PaymentSessionStatus.CAPTURED) throw new Error("Oceanpayment has not confirmed capture")
    const receipt=await this.receipt(input.data)
    return { data: {...input.data,ocean_payment_id:receipt.payment_id} }
  }
  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> { return { data: { ...input.data, status: (await this.getPaymentStatus(input)).status } } }
  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> { const binding = this.binding(input.data); if (decimal(input.amount) !== binding.amount || input.currency_code.toUpperCase() !== binding.currency) throw new Error("Cart changed. Create a new payment session before paying."); return { data: input.data } }
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> { if ((await this.getPaymentStatus(input)).status === PaymentSessionStatus.CAPTURED) throw new Error("Captured payment requires a refund"); return { data: input.data } }
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> { return this.cancelPayment(input) }
  async refundPayment(_input: RefundPaymentInput): Promise<RefundPaymentOutput> { throw new Error("Oceanpayment refund API is not enabled. Refund in the merchant portal and reconcile before marking the refund complete.") }
  async getWebhookActionAndData(payload: ProviderWebhookPayload["payload"]): Promise<WebhookActionResult> {
    let fields: any = payload.data
    if (typeof fields === "string" || Buffer.isBuffer(payload.rawData) && String(payload.rawData).trim().startsWith("<")) {
      const xml = typeof fields === "string" ? fields : String(payload.rawData)
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("XML entities are not accepted")
      fields = new XMLParser({ parseTagValue: false, trimValues: false }).parse(xml).response
    }
    const session = await verifySession(this.options.database_url, fields.order_number, this.method === "ApplePay" ? "pp_oceanpayment-applepay_" : "pp_oceanpayment_", fields.order_amount, fields.order_currency)
    const credentials = this.credentials(await configuredPaymentOptions(this.method === 'ApplePay' ? 'applepay' : 'ocean', this.options, session.data))
    verifyNotification(fields, credentials.account, credentials.terminal, credentials.code)
    if (fields.notice_type && fields.notice_type !== "transaction") return { action: "not_supported" }
    const binding = this.binding(session.data)
    if (binding.session_id !== fields.order_number) throw new Error("Session mismatch")
    // A captured receipt wins over later pending/failed deliveries. Each session has one durable receipt.
    const db = database(this.options.database_url), key = "ocean-receipt:" + fields.order_number
    await db.query(`INSERT INTO d4u_content_record (id,key,payload,created_at,updated_at) VALUES ($1,$2,$3,NOW(),NOW())
      ON CONFLICT (key) WHERE deleted_at IS NULL DO UPDATE SET payload=EXCLUDED.payload,updated_at=NOW()
      WHERE d4u_content_record.payload->>'payment_status'<>'1'
        AND (d4u_content_record.payload->>'payment_status'<>'0' OR EXCLUDED.payload->>'payment_status'<>'-1')`,
    ["ocean_" + fields.order_number, key, JSON.stringify(fields)])
    const saved = await this.receipt(session.data)
    if (String(saved.payment_status) !== "1") return { action: "not_supported" }
    return { action: "captured", data: { session_id: fields.order_number, amount: new BigNumber(fields.order_amount) } }
  }
}

export class OceanApplePayProvider extends OceanPaymentProvider {
  static identifier = "oceanpayment-applepay"
  protected method = "ApplePay"
}
