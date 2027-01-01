// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { orderProgressFocusStages, progressMilestoneLabels } from './studio-order'
import { isUnifiedInvoiceToken } from './invoice-token'
import { validatePaymentAddress, validatePaymentEmail } from './card-payment-contact'

export const unifiedPaymentChannelSchema = z.enum(['paypal','ocean_card','applepay_hosted','klarna','afterpay'])
export const unifiedTargetTypeSchema = z.enum(['cart','payment_card','custom_order','invoice'])
export const unifiedIntentStatusSchema = z.enum(['created','awaiting_customer','capturing','awaiting_clearing',
  'captured_pending_fulfillment','settled','failed','cancelled','expired','manual_review_required'])
export type UnifiedPaymentChannel = z.infer<typeof unifiedPaymentChannelSchema>
export type UnifiedTargetType = z.infer<typeof unifiedTargetTypeSchema>
export type UnifiedIntentStatus = z.infer<typeof unifiedIntentStatusSchema>

export const paymentCentsSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
export const paymentCurrencySchema = z.string().trim().regex(/^[a-z]{3}$/i).toLowerCase()
export const paymentCancelPathSchema = z.string().max(1024).refine(value => {
  if (!/^\/(?!\/)/.test(value) || /[\\\s\x00-\x1f\x7f]|%(?:25|2f|5c|[01][\da-f]|7f)/i.test(value)) return false
  try {
    decodeURIComponent(value)
    const url = new URL(value,'https://store.invalid')
    return url.origin==='https://store.invalid' && !url.pathname.startsWith('//')
  } catch { return false }
})
const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/)
const card = z.string().regex(/^[\w-]{43}$/)
const token = z.string().refine(isUnifiedInvoiceToken)
const key = z.string().regex(/^(?:wc_order_(?:[A-Za-z0-9]{12,13}|[0-9a-f]{32})|mo_[a-z0-9]{7}|[0-9a-f]{64})$/)
export const unifiedTargetLocatorSchema = z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('invoice'),token}),
  z.strictObject({kind:z.literal('legacy_invoice'),number:z.string().regex(/^[1-9]\d{0,14}$/),key:z.union([key,token])}),
  z.strictObject({kind:z.literal('cart'),cart_id:id}),
  z.strictObject({kind:z.literal('payment_card'),token:card,selected_order_ids:z.array(id).min(1).max(100).optional()}),
  z.strictObject({kind:z.literal('custom_order'),custom_order_id:id,amount_cents:paymentCentsSchema.optional()}),
  z.strictObject({kind:z.literal('self_serve_deposit'),handle:z.string().min(1).max(255),
    brief:z.strictObject({
      metal_preference:z.string().max(100).optional(),size_note:z.string().max(100).optional(),
      preferred_contact:z.string().max(160).optional(),notes:z.string().max(1000).optional(),
    }).optional(),existing_card_token:card.optional(),deposit_ref:z.string().regex(/^[\w-]{32,100}$/)}),
])
export type UnifiedTargetLocator = z.infer<typeof unifiedTargetLocatorSchema>
const countryCode = z.string().trim().regex(/^[a-z]{2}$/i).toLowerCase()
const address = z.strictObject({
  first_name:z.string().max(1000),last_name:z.string().max(1000),
  company:z.string().max(200).optional(),
  address_1:z.string().max(1000),address_2:z.string().max(1000).optional(),
  city:z.string().max(1000),province:z.string().max(1000).optional(),
  postal_code:z.string().max(1000).optional(),country_code:countryCode,
  phone:z.string().max(1000),
}).superRefine((val, ctx) => {
  const errs = validatePaymentAddress(val, { postalRequiredMode: 'us_ca' })
  for (const [key, message] of Object.entries(errs)) {
    if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message })
  }
}).transform(({company:_company, first_name, last_name, address_1, address_2, city, province, postal_code, country_code, phone})=>({
  first_name: first_name.trim(),
  last_name: last_name.trim(),
  address_1: address_1.trim(),
  ...(address_2 !== undefined ? { address_2: address_2.trim() } : {}),
  city: city.trim(),
  ...(province !== undefined ? { province: province.trim() } : {}),
  ...(postal_code !== undefined ? { postal_code: postal_code.trim() } : {}),
  country_code,
  phone: phone.trim(),
}))
export const unifiedContactSchema = z.strictObject({
  email:z.string().superRefine((val, ctx) => {
    const err = validatePaymentEmail(val)
    if (err) ctx.addIssue({ code: z.ZodIssueCode.custom, message: err })
  }).transform(val => val.trim().toLowerCase()),
  shipping_address:address,billing_address:address.optional(),
})
const platform = z.enum(['web','ios','android'])
export const unifiedResolveSchema = z.strictObject({
  version:z.literal(1),target:unifiedTargetLocatorSchema,contact:unifiedContactSchema.optional(),
  market:z.strictObject({shipping_country:countryCode,billing_country:countryCode}).optional(),
})
export const unifiedCreateSchema = unifiedResolveSchema.omit({market:true}).extend({
  channel:unifiedPaymentChannelSchema,platform:platform.default('web'),cancel_path:paymentCancelPathSchema.optional(),
  amount_cents:paymentCentsSchema,currency_code:paymentCurrencySchema,target_revision:z.string().regex(/^[a-f0-9]{64}$/),
  order_notification_consent:z.boolean().optional(),
})
export const unifiedConfirmSchema = z.strictObject({
  version:z.literal(1),return_token:z.string().regex(/^urt_[\w-]{43}$/),provider_order_id:id.optional(),
  intent_id:z.string().regex(/^upi_[\w-]{1,150}$/).optional(),
  cancelled:z.boolean().optional(),platform:platform.default('web'),
})
export type UnifiedResolve = z.infer<typeof unifiedResolveSchema>
export type UnifiedCreate = z.infer<typeof unifiedCreateSchema>
export type UnifiedConfirm = z.infer<typeof unifiedConfirmSchema>
const https = z.string().url().refine(value=>/^https:\/\//i.test(value))
const fields = z.record(z.string(),z.string())
export const unifiedPaymentNextActionSchema = z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('none')}),
  z.strictObject({type:z.literal('redirect_url'),url:https,provider_order_id:id}),
  z.strictObject({type:z.literal('ocean_embedded'),environment:z.enum(['sandbox','live']),fields}),
  z.strictObject({type:z.literal('ocean_hosted_post'),url:https,fields}),
])
export type UnifiedPaymentNextAction = z.infer<typeof unifiedPaymentNextActionSchema>
export const unifiedPaymentIntentResponseSchema = z.strictObject({
  version:z.literal(1),ref:z.string().regex(/^upi_[\w-]+$/),status:unifiedIntentStatusSchema,
  channel:unifiedPaymentChannelSchema,target_type:unifiedTargetTypeSchema,
  amount_cents:paymentCentsSchema,currency_code:paymentCurrencySchema,safe_to_retry:z.boolean(),
  expires_at:z.string().datetime(),clearing_kind:z.enum(['ocean_80000','paypal_pending']).nullable(),
  next_action:unifiedPaymentNextActionSchema,platform,cancel_path:paymentCancelPathSchema.optional(),
  deposit_card_token:card.optional(),capability_token:z.string().regex(/^upc_[\w-]{43}$/).optional(),return_token:unifiedConfirmSchema.shape.return_token.optional(),
  receipt:z.strictObject({order_id:z.string().optional(),display_ref:z.string(),paid_at:z.string().datetime(),
    cart_hash:z.string().regex(/^[a-f0-9]{64}$/).optional(),
    tracking_purchases:z.array(z.strictObject({event_id:z.string(),currency:z.string(),value_cents:z.number().int(),
      content_ids:z.array(z.string()),captured_at:z.string().optional()})).optional()}).nullable(),
  error:z.strictObject({code:z.string()}).nullable(),
  verification:z.enum(['unpaid','unknown','declined','approved','adjustment','pending','captured']).optional(),
})
export type UnifiedPaymentIntentResponse = z.infer<typeof unifiedPaymentIntentResponseSchema>
// Only expose payer-facing fields. Medusa address IDs, metadata and internal notes
// must never be serialized into a public payment response.
const invoiceAddress = z.object({
  first_name:z.string().nullish(), last_name:z.string().nullish(), company:z.string().nullish(),
  address_1:z.string().nullish(), address_2:z.string().nullish(), city:z.string().nullish(),
  province:z.string().nullish(), postal_code:z.string().nullish(), country_code:z.string().nullish(),
  phone:z.string().nullish(),
})
export const unifiedInvoiceSummarySchema = z.object({
  id:z.string(), created_at:z.string(), email:z.string(), customer_note:z.string().optional(),
  status:z.enum(['unpaid','failed','on_hold','approved','paid','refunded','canceled']),
  shipping_address:invoiceAddress.nullish(), billing_address:invoiceAddress.nullish(),
  items:z.array(z.object({title:z.string(),quantity:z.number(),unit_price:z.number(),thumbnail:z.string().nullish()})),
  payment_path:z.string().refine(path=>path.startsWith('/pay/inv_') && isUnifiedInvoiceToken(path.slice(5))).optional(),
  ocean_sandbox:z.boolean(),
  receipt_payment:z.object({paid_at:z.string(),provider_id:z.string(),time_basis:z.literal('receipt_received_at').optional(),
    held_at:z.string().optional()}).nullish(),
  tracking_purchases:z.array(z.object({event_id:z.string(),currency:z.string(),value_cents:paymentCentsSchema,
    content_ids:z.array(z.string()),captured_at:z.string().optional()})).optional(),
})
export type UnifiedInvoiceSummary = z.infer<typeof unifiedInvoiceSummarySchema>
// Allowlist checkout snapshots independently of the staff and allocation DTOs.
const cardStatus=z.enum(['open','processing','paid','expired','cancelled'])
const itemFields={
  label:z.string(),amount_cents:paymentCentsSchema,suggested_amount_cents:paymentCentsSchema,
  allow_amount_edit:z.literal(false),allow_customer_deselect:z.boolean(),
}
const shippingFields={
  item_type:z.literal('shipping_fee_bill'),shipping_fee_bill_id:id,bill_no:z.string(),
  source_order_type:z.enum(['custom_order','legacy_order','native_order']),source_order_id:z.string().nullable(),
  source_order_no:z.string(),original_shipping_method:z.string().nullable(),requested_shipping_method:z.string(),
}
const milestoneFields={
  item_type:z.literal('flow_order_milestone'),progress_link_item_id:id,order_id:id,order_no:z.string(),
  focus_stage:z.enum(orderProgressFocusStages).nullable(),milestone_label:z.enum(progressMilestoneLabels).nullable(),
}
const receiptFields={order_no:z.string(),title:z.string(),amount_cents:paymentCentsSchema}
export const unifiedCardSummarySchema=z.object({
  card_no:z.string(),status:cardStatus,effective_status:cardStatus,masked_customer_email:z.string().optional(),
  currency_code:paymentCurrencySchema,total_amount_cents:paymentCentsSchema,suggested_total_cents:paymentCentsSchema,
  expires_at:z.string().datetime().nullable(),ocean_over_limit:z.literal(false),ocean_exempt:z.boolean(),
  ocean_sandbox:z.boolean(),unissued:z.boolean().optional(),
  items:z.array(z.union([
    z.object({...itemFields,item_type:z.literal('custom_order').optional(),custom_order_id:id,custom_order_no:z.string(),
      item_kind:z.enum(['new_draft_deposit','active_order_installment','active_order_balance']),
      target_type:z.enum(['custom_order','custom_draft']),thumbnail:z.string().optional()}),
    z.object({...itemFields,...shippingFields,item_kind:z.literal('shipping_fee_bill'),target_type:z.literal('shipping_fee_bill')}),
    z.object({...itemFields,...milestoneFields,item_kind:z.literal('flow_order_milestone'),kind:z.literal('flow_order_milestone'),
      target_type:z.literal('flow_order_milestone'),thumbnail_url:z.string().nullable(),allow_customer_deselect:z.literal(false)}),
  ])).min(1),
  receipt:z.object({
    amount_cents:paymentCentsSchema,currency_code:paymentCurrencySchema,payment_method:z.string(),
    masked_customer_email:z.string(),paid_at:z.string().datetime(),is_self_serve_deposit:z.boolean().optional(),
    tracking_purchases:unifiedInvoiceSummarySchema.shape.tracking_purchases,
    items:z.array(z.union([z.object({...receiptFields,item_type:z.literal('custom_order').optional()}),
      z.object({...receiptFields,...shippingFields}),z.object({...receiptFields,...milestoneFields})])),
  }).nullish(),
})
export type UnifiedCardSummary=z.infer<typeof unifiedCardSummarySchema>
export const unifiedChannelLabelsSchema = z.strictObject({
  paypal: z.string().min(1).max(80).optional(),
  ocean_card: z.string().min(1).max(80).optional(),
  applepay_hosted: z.string().min(1).max(80).optional(),
  klarna: z.string().min(1).max(80).optional(),
  afterpay: z.string().min(1).max(80).optional(),
})
export type UnifiedChannelLabels = z.infer<typeof unifiedChannelLabelsSchema>
export const unifiedResolveResponseSchema = z.strictObject({
  version:z.literal(1),target_type:unifiedTargetTypeSchema,target_revision:z.string(),display_ref:z.string(),
  amount_cents:paymentCentsSchema,currency_code:paymentCurrencySchema,channels:z.array(unifiedPaymentChannelSchema),
  channel_labels:unifiedChannelLabelsSchema.optional(),
  current:unifiedPaymentIntentResponseSchema.nullable(),card:unifiedCardSummarySchema.optional(),invoice:unifiedInvoiceSummarySchema.optional(),
})
export type UnifiedResolveResponse = z.infer<typeof unifiedResolveResponseSchema>
