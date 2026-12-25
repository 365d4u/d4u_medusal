// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { isUnifiedInvoiceToken } from './invoice-token'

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
    existing_card_token:card.optional(),deposit_ref:z.string().regex(/^[\w-]{32,100}$/)}),
])
export type UnifiedTargetLocator = z.infer<typeof unifiedTargetLocatorSchema>
const address = z.strictObject({
  first_name:z.string().trim().min(1).max(50),last_name:z.string().trim().min(1).max(50),
  address_1:z.string().trim().min(1).max(500),address_2:z.string().max(250).optional(),
  city:z.string().trim().min(1).max(500),province:z.string().max(100).optional(),
  postal_code:z.string().max(50).optional(),country_code:z.string().regex(/^[a-z]{2}$/i).toLowerCase(),
  phone:z.string().trim().min(1).max(50),
})
export const unifiedContactSchema = z.strictObject({
  email:z.string().trim().email().max(254).toLowerCase(),shipping_address:address,billing_address:address.optional(),
})
const platform = z.enum(['web','ios','android'])
export const unifiedResolveSchema = z.strictObject({
  version:z.literal(1),target:unifiedTargetLocatorSchema,contact:unifiedContactSchema.optional(),
  market:z.strictObject({shipping_country:address.shape.country_code,billing_country:address.shape.country_code}).optional(),
})
export const unifiedCreateSchema = unifiedResolveSchema.omit({market:true}).extend({
  channel:unifiedPaymentChannelSchema,platform:platform.default('web'),cancel_path:paymentCancelPathSchema.optional(),
  amount_cents:paymentCentsSchema,currency_code:paymentCurrencySchema,target_revision:z.string().regex(/^[a-f0-9]{64}$/),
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
  capability_token:z.string().regex(/^upc_[\w-]{43}$/).optional(),return_token:unifiedConfirmSchema.shape.return_token.optional(),
  receipt:z.strictObject({order_id:z.string().optional(),display_ref:z.string(),paid_at:z.string().datetime()}).nullable(),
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
export const unifiedResolveResponseSchema = z.strictObject({
  version:z.literal(1),target_type:unifiedTargetTypeSchema,target_revision:z.string(),display_ref:z.string(),
  amount_cents:paymentCentsSchema,currency_code:paymentCurrencySchema,channels:z.array(unifiedPaymentChannelSchema),
  current:unifiedPaymentIntentResponseSchema.nullable(),invoice:unifiedInvoiceSummarySchema.optional(),
})
export type UnifiedResolveResponse = z.infer<typeof unifiedResolveResponseSchema>
