// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'

export const CommsChannel = z.enum(['email', 'sms'])
export type CommsChannel = z.infer<typeof CommsChannel>
export const SmsProviderMode = z.enum(['disabled', 'dry_run', 'telnyx', 'crm_gateway', 'zernio'])
export type SmsProviderMode = z.infer<typeof SmsProviderMode>
export const CommsStatus = z.enum(['queued', 'sent', 'delivered', 'failed', 'dry_run', 'skipped', 'suppressed'])
export const CommsCategory = z.enum([
  'order_payment',
  'custom_fulfillment',
  'delivery',
  'auth_security',
  'internal_alert',
  'manual_support',
])
export const ComplianceScope = z.enum([
  'delivery_notification',
  'customer_care',
  'account_notification',
  'auth_otp',
  'internal',
])
export const CommsKey = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)
export const CommsVersion = z.strictObject({ version: z.int().nonnegative() })
const variable = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/)
const audit = { updated_by: z.string().nullable(), updated_at: z.iso.datetime().nullable() }
export const CommsTemplateWrite = CommsVersion.extend({
  enabled: z.boolean(),
  subject: z
    .string()
    .max(200)
    .regex(/^[^\r\n]*$/)
    .nullable(),
  body_html: z.string().max(100000).nullable(),
  body_text: z.string().max(20000).nullable(),
  use_brand_layout: z.boolean(),
})
export const CommsTemplate = CommsTemplateWrite.extend({
  template_key: CommsKey,
  channel: CommsChannel,
  name: z.string().min(1),
  category: CommsCategory,
  allowed_variables: z.array(variable),
  compliance_scope: ComplianceScope,
  is_customized: z.boolean(),
  ...audit,
}).refine(
  (t) =>
    t.channel === 'email'
      ? !!t.subject?.trim() && !!t.body_html?.trim()
      : !!t.body_text?.trim() && t.body_html === null && t.subject === null && !t.use_brand_layout,
  'Invalid channel content',
)
export type CommsTemplate = z.infer<typeof CommsTemplate>
export const CommsVariables = z.record(variable, z.string().max(4096))
export const CommsPreview = z.strictObject({
  draft: CommsTemplateWrite.partial().optional(),
  variables: CommsVariables.default({}),
})

export const E164 = z.string().regex(/^\+[1-9]\d{6,14}$/)
export function normalizeSmsNumber(raw: string) {
  const digits = raw.trim().replace(/[\s().-]/g, '')
  return /^\d{10}$/.test(digits) ? '+1' + digits : /^1\d{10}$/.test(digits) ? '+' + digits : digits
}
export const SmsPhone = z.string().max(40).transform(normalizeSmsNumber).pipe(E164)
export const RecipientScene = z.enum(['payment_internal', 'invoice_copy', 'payment_hold', 'klarna_alert'])
const emails = z
  .union([
    z
      .string()
      .max(6000)
      .transform((v) => (v.trim() ? v.split(',') : [])),
    z.array(z.string()),
  ])
  .pipe(z.array(z.string().trim().toLowerCase().pipe(z.email())).max(20))
  .transform((v) => [...new Set(v)])
  .default([])
const environment = z.strictObject({ production: emails, test: emails })
export const InternalRecipients = z.strictObject({
  payment_internal: environment,
  invoice_copy: environment,
  payment_hold: environment,
  klarna_alert: environment,
})
export type InternalRecipients = z.infer<typeof InternalRecipients>
export const InternalRecipientsWrite = CommsVersion.extend(InternalRecipients.shape)
export const InternalRecipientsRead = InternalRecipientsWrite.extend(audit)
export const DEFAULT_SMS_HOSTS = ['www.365d4u.com', '365d4u.com', 's.365d4u.com']
const host = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
const optionalId = z.string().trim().min(1).max(128).nullable().default(null)
export const SmsProvider = z.enum(['telnyx', 'zernio'])
export type SmsProvider = z.infer<typeof SmsProvider>
const routeOverride = z.strictObject({
  provider: SmsProvider,
  channel_account_id: optionalId.unwrap().optional(),
  fallback_provider: SmsProvider.nullish(),
  fallback_channel_account_id: optionalId.unwrap().optional(),
})
export const SmsRoutingPolicySchema = z.strictObject({
  default_provider: SmsProvider.default('telnyx'),
  default_channel_account_id: optionalId,
  fallback_provider: SmsProvider.nullable().default(null),
  fallback_channel_account_id: optionalId,
  template_overrides: z.record(z.string().min(1).max(128), routeOverride).default({}),
})
export type SmsRoutingPolicy = z.infer<typeof SmsRoutingPolicySchema>

const httpsUrl = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((value) => {
    if (!/^https:\/\//i.test(value) || !URL.canParse(value)) return false
    const url = new URL(value)
    return !url.username && !url.password && !url.hash && !url.search
  })
const optionalUrl = z
  .union([httpsUrl, z.literal('').transform(() => null)])
  .nullable()
  .default(null)
export const SmsChannelConfig = z.strictObject({
  provider_mode: SmsProviderMode.default('disabled'),
  from_number: E164.nullable().default(null),
  messaging_profile_id: optionalId,
  campaign_id: optionalId,
  us_ca_only: z.boolean().default(true),
  allowed_link_hosts: z.array(host).max(50).default(DEFAULT_SMS_HOSTS),
  webhook_enabled: z.boolean().default(false),
  crm_api_base_url: optionalUrl,
  crm_token_url: optionalUrl,
  crm_client_id: optionalId,
  zernio_api_base_url: httpsUrl.default('https://api.zernio.com'),
  zernio_account_id: optionalId,
  routing_policy: SmsRoutingPolicySchema.prefault({}),
})
export type SmsChannelConfig = z.infer<typeof SmsChannelConfig>
const secret = z
  .string()
  .trim()
  .max(4096)
  .refine((v) => !v || (v.length >= 8 && !v.startsWith('••••') && !/[\r\n]/.test(v)))
  .transform((v) => v || undefined)
  .nullish()
export const SmsChannelWrite = CommsVersion.extend({
  ...SmsChannelConfig.shape,
  api_key: secret,
  webhook_secret: secret,
  crm_client_secret: secret,
  crm_bearer_token: secret,
  crm_webhook_secret: secret,
  zernio_api_key: secret,
})
const masked = z
  .string()
  .regex(/^••••.{4}$/)
  .nullable()
  .default(null)
export const SmsChannelRead = CommsVersion.extend({
  ...SmsChannelConfig.shape,
  has_api_key: z.boolean(),
  api_key_masked: z
    .string()
    .regex(/^••••.{4}$/)
    .nullable(),
  has_webhook_secret: z.boolean(),
  has_crm_client_secret: z.boolean().default(false),
  crm_client_secret_masked: masked,
  has_crm_bearer_token: z.boolean().default(false),
  crm_bearer_token_masked: masked,
  has_crm_webhook_secret: z.boolean().default(false),
  crm_webhook_secret_masked: masked,
  has_zernio_api_key: z.boolean().default(false),
  zernio_api_key_masked: masked,
  ...audit,
})
const identifier = z.string().min(1).max(256)
const crmEvent = {
  eventId: identifier,
  occurredAt: z.iso.datetime({ offset: true }),
  provider: SmsProvider,
  channelAccountId: identifier.optional(),
}
const consentEvent = { ...crmEvent, phone: SmsPhone, keyword: z.string().trim().min(1).max(500) }
export const CrmSmsStatusWebhookSchema = z.discriminatedUnion('eventType', [
  z.strictObject({
    ...crmEvent,
    eventType: z.literal('sms.status'),
    idempotencyKey: z
      .string()
      .max(200)
      .regex(/^[A-Za-z0-9._:-]+$/),
    sendCommandId: identifier,
    messageId: identifier,
    toPhone: SmsPhone,
    status: z.enum(['sent', 'delivered', 'failed']),
    failureCode: identifier.nullish(),
    failureMessage: z.string().max(2048).nullish(),
    optedOut: z.boolean().optional(),
  }),
  z.strictObject({ ...consentEvent, eventType: z.literal('sms.opt_out') }),
  z.strictObject({ ...consentEvent, eventType: z.literal('sms.opt_in') }),
])
export type CrmSmsStatusWebhook = z.infer<typeof CrmSmsStatusWebhookSchema>

export const CommsChannels = z.strictObject({
  sms_channel: SmsChannelRead,
  internal_recipients: InternalRecipientsRead,
})
const page = {
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().nonnegative().default(0),
  q: z.string().trim().max(200).optional(),
}
export const CommsLogQuery = z.strictObject({
  ...page,
  channel: CommsChannel.optional(),
  template_key: CommsKey.optional(),
  status: CommsStatus.optional(),
  order_no: z.string().max(128).optional(),
  is_test: z.enum(['true', 'false']).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
})
// Public projection for CRM route badges. Never include arbitrary log metadata or error text.
export const CommsSmsLogRoute = z.strictObject({
  via: z.literal('crm_gateway'),
  provider: SmsProvider,
  primaryProvider: SmsProvider.optional(),
  fallbackReason: z.enum(['provider_unavailable', 'SEND_TARGET_AMBIGUOUS']).optional(),
})
export const CommsDeliveryLog = z.strictObject({
  id: z.uuid(),
  channel: CommsChannel,
  template_key: CommsKey,
  recipient_masked: z.string(),
  order_no: z.string().nullable(),
  provider: z.string(),
  provider_message_id: z.string().nullable(),
  meta_json: CommsSmsLogRoute.optional(),
  status: CommsStatus,
  error_code: z.string().nullable(),
  error_message: z.string().nullable(),
  segment_count: z.int().nullable(),
  is_test: z.boolean(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  can_retry: z.boolean(),
})
const pagination = { count: z.int(), limit: z.int(), offset: z.int() }
export const CommsLogs = z.strictObject({ logs: z.array(CommsDeliveryLog), ...pagination })
const send = { template_key: CommsKey, variables: CommsVariables.default({}), dry_run: z.boolean().default(true) }
export const CommsTestSend = z.discriminatedUnion('channel', [
  z.strictObject({ ...send, channel: z.literal('email'), recipient: z.email() }),
  z.strictObject({
    ...send,
    channel: z.literal('sms'),
    recipient: SmsPhone,
    provider_override: SmsProvider.optional(),
  }),
])
export const CommsOverview = CommsChannels.extend({
  smtp_configured: z.boolean(),
  stats_7d: z.array(z.strictObject({ channel: CommsChannel, status: CommsStatus, count: z.int().nonnegative() })),
  suppression_count: z.int().nonnegative(),
})
export const CommsTemplates = z.strictObject({ templates: z.array(CommsTemplate) })
export const SmsAnalysis = z.strictObject({
  encoding: z.enum(['GSM-7', 'UCS-2']),
  character_count: z.int().nonnegative(),
  units: z.int().nonnegative(),
  segment_count: z.int().nonnegative(),
  embedded_phone: z.boolean(),
  unapproved_hosts: z.array(z.string()),
  errors: z.array(z.enum(['embedded_phone_not_allowed', 'too_many_segments'])),
  warnings: z.array(z.literal('unapproved_link_host')),
})
export type SmsAnalysis = z.infer<typeof SmsAnalysis>
export const CommsPreviewResult = z.union([
  z.strictObject({ subject: z.string(), html: z.string(), text: z.string() }),
  z.strictObject({ text: z.string(), analysis: SmsAnalysis }),
])
export const CommsSendResult = z.strictObject({
  id: z.uuid(),
  status: CommsStatus,
  error_code: z.string().nullable(),
})
export const CommsRetry = z.strictObject({ id: z.uuid() })
export const SmsSuppressionQuery = z.strictObject(page)
export const SmsBlock = z.strictObject({
  phone_e164: SmsPhone,
  note: z.string().trim().max(500).nullable().optional(),
})
export const SmsUnblock = SmsBlock.pick({ phone_e164: true })
export const SmsSuppression = SmsBlock.extend({
  reason: z.enum(['stop', 'carrier_opt_out', 'admin_block']),
  source: z.string(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
})
export const SmsSuppressions = z.strictObject({ suppressions: z.array(SmsSuppression), ...pagination })

export type CommsStatus = z.infer<typeof CommsStatus>
export type CommsTemplateWrite = z.input<typeof CommsTemplateWrite>
export type CommsPreview = z.input<typeof CommsPreview>
export type CommsPreviewResult = z.infer<typeof CommsPreviewResult>
export type CommsOverview = z.infer<typeof CommsOverview>
export type CommsDeliveryLog = z.infer<typeof CommsDeliveryLog>
export type CommsLogs = z.infer<typeof CommsLogs>
export type CommsTestSend = z.input<typeof CommsTestSend>
export type CommsSendResult = z.infer<typeof CommsSendResult>
export type CommsRetry = z.infer<typeof CommsRetry>
export type CommsLogQuery = z.input<typeof CommsLogQuery>
export type SmsChannelRead = z.infer<typeof SmsChannelRead>
export type SmsChannelWrite = z.input<typeof SmsChannelWrite>
export type InternalRecipientsWrite = z.input<typeof InternalRecipientsWrite>
export type InternalRecipientsRead = z.infer<typeof InternalRecipientsRead>
export type CommsChannels = z.infer<typeof CommsChannels>
export type SmsSuppression = z.infer<typeof SmsSuppression>
export type SmsSuppressions = z.infer<typeof SmsSuppressions>
export type SmsBlock = z.infer<typeof SmsBlock>
export type SmsUnblock = z.infer<typeof SmsUnblock>

const gsm = new Set(
  Array.from(
    '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
  ),
)
const extension = new Set(Array.from('^{}\\[~]|€\f'))
export function analyzeSmsText(
  text: string,
  opts: { allowed_link_hosts?: readonly string[]; forbid_embedded_phone?: boolean } = {},
): SmsAnalysis {
  const chars = Array.from(text)
  const basic = chars.every((c) => gsm.has(c) || extension.has(c))
  const widths = chars.map((c) => (basic ? (extension.has(c) ? 2 : 1) : c.length))
  const units = widths.reduce((a, b) => a + b, 0)
  let segments = units ? 1 : 0
  if (units > (basic ? 160 : 70)) {
    let used = 0
    for (const n of widths) {
      // Don't split an extension escape or a surrogate pair across segments.
      if (used + n > (basic ? 153 : 67)) {
        segments++
        used = 0
      }
      used += n
    }
  }
  const normalized = text.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '')
  const embedded_phone = /\+?\d(?:[\s().\-–—]*\d){6,}/.test(normalized)
  const allowed = new Set((opts.allowed_link_hosts ?? DEFAULT_SMS_HOSTS).map((h) => h.toLowerCase()))
  const unapproved = new Set<string>()
  for (const match of normalized.matchAll(
    /(?:https?:\/\/|(?:[\p{L}\d-]{1,63}\.)+[\p{L}]{2,}|(?:\d{1,3}\.){3}\d{1,3})[^\s<>"',，。]*/giu,
  )) {
    const raw = match[0].replace(/[.,;!?)，。]+$/, '')
    try {
      const url = new URL(/^https?:/i.test(raw) ? raw : 'https://' + raw)
      if (!allowed.has(url.hostname) || url.username || url.password) unapproved.add(url.hostname)
    } catch {
      unapproved.add('invalid_host')
    }
  }
  const errors: SmsAnalysis['errors'] = [],
    warnings: SmsAnalysis['warnings'] = []
  if (embedded_phone && opts.forbid_embedded_phone !== false) errors.push('embedded_phone_not_allowed')
  if (segments > 10) errors.push('too_many_segments')
  if (unapproved.size) warnings.push('unapproved_link_host')
  return {
    encoding: basic ? ('GSM-7' as const) : ('UCS-2' as const),
    character_count: chars.length,
    units,
    segment_count: segments,
    embedded_phone,
    unapproved_hosts: [...unapproved],
    errors,
    warnings,
  }
}
export const orderProgressNoticeTemplate = 'order_progress_notice' as const
