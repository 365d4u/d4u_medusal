import {
  DEFAULT_SMS_HOSTS,
  analyzeSmsText,
  normalizeSmsNumber,
  type CommsChannel,
  type CommsChannels,
  type CommsDeliveryLog,
  type CommsLogs,
  type CommsOverview,
  type CommsPreview,
  type CommsPreviewResult,
  type CommsSendResult,
  type CommsStatus,
  type CommsTemplate,
  type CommsTemplateWrite,
  type CommsTestSend,
  type InternalRecipients,
  type InternalRecipientsRead,
  type InternalRecipientsWrite,
  type SmsAnalysis,
  type SmsBlock,
  type SmsChannelRead,
  type SmsChannelWrite,
  type SmsProvider,
  type SmsProviderMode,
  type SmsRoutingPolicy,
  type SmsSuppression,
  type SmsSuppressions,
} from '@d4u/contracts'
import { AdminApiError } from './api-client'
import { stripBasePath, withBasePath } from './base-path'
import type { AdminLocale } from './i18n'

export type CommsCategory = CommsTemplate['category']
export type RecipientScene = keyof InternalRecipients

export interface CommsLogListParams {
  channel?: CommsChannel
  status?: CommsStatus
  template_key?: string
  order_no?: string
  is_test?: 'true' | 'false'
  q?: string
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export {
  DEFAULT_SMS_HOSTS,
  analyzeSmsText,
  normalizeSmsNumber,
  type CommsChannel,
  type CommsChannels,
  type CommsDeliveryLog,
  type CommsLogs,
  type CommsOverview,
  type CommsPreview,
  type CommsPreviewResult,
  type CommsSendResult,
  type CommsStatus,
  type CommsTemplate,
  type CommsTemplateWrite,
  type CommsTestSend,
  type InternalRecipients,
  type InternalRecipientsRead,
  type InternalRecipientsWrite,
  type SmsAnalysis,
  type SmsBlock,
  type SmsChannelRead,
  type SmsChannelWrite,
  type SmsProvider,
  type SmsProviderMode,
  type SmsRoutingPolicy,
  type SmsSuppression,
  type SmsSuppressions,
}

export const SMS_PROVIDERS: readonly SmsProvider[] = ['telnyx', 'zernio']
export const DEFAULT_ZERNIO_API_BASE_URL = 'https://api.zernio.com'
export const DEFAULT_SMS_TEMPLATE_KEYS = [
  'sms_order_shipped',
  'sms_order_delivered',
  'sms_customer_support_reply',
  'sms_custom_update',
] as const

export type CommsDeliveryLogEntry = CommsDeliveryLog

export const COMMS_STATUS_OPTIONS: readonly CommsStatus[] = [
  'queued',
  'sent',
  'delivered',
  'failed',
  'dry_run',
  'skipped',
  'suppressed',
]

export const COMMS_CATEGORY_ORDER: readonly CommsCategory[] = [
  'order_payment',
  'custom_fulfillment',
  'delivery',
  'manual_support',
  'auth_security',
  'internal_alert',
]

export const SMS_PROVIDER_MODES: readonly SmsProviderMode[] = [
  'disabled',
  'dry_run',
  'telnyx',
  'crm_gateway',
  'zernio',
]

export const RECIPIENT_SCENE_LIST: readonly RecipientScene[] = [
  'payment_internal',
  'invoice_copy',
  'payment_hold',
  'klarna_alert',
]

export const SAMPLE_TEMPLATE_VARIABLES: Record<string, string> = {
  ORDER_ID: '200001',
  EMAIL: 'customer@example.test',
  PRICE: '$100.00',
  AMOUNT: 'USD 100.00',
  PRODUCT: 'Custom Ring',
  NOTE: 'Example invoice note',
  PAY_URL: 'https://www.365d4u.com/pay/example',
  SITE_URL: 'https://www.365d4u.com',
  CODE: '000000',
  PURPOSE: 'login',
  TRACKING_URL: 'https://www.365d4u.com/track',
  MESSAGE: 'We have received your request.',
}

export class CommsApiError extends AdminApiError {
  readonly fields: string[]

  constructor(
    status: number,
    message: string,
    options: { code?: string; fields?: string[] } = {}
  ) {
    super(status, message, options.code)
    this.name = 'CommsApiError'
    this.fields = options.fields ?? []
  }
}

export function isCommsVersionConflict(err: unknown): err is CommsApiError {
  return (
    err instanceof CommsApiError &&
    (err.status === 409 && err.code === 'version_conflict')
  )
}

export function isCommsForbiddenError(err: unknown): err is CommsApiError {
  return err instanceof CommsApiError && (err.status === 403 || err.code === 'forbidden')
}

export function isCommsProtectedError(err: unknown): err is CommsApiError {
  return (
    err instanceof CommsApiError &&
    err.status === 409 &&
    (err.code === 'unsafe_retry' ||
      err.code === 'carrier_opt_out_protected' ||
      err.code === 'admin_block_required')
  )
}

type UnauthorizedHandler = () => void
let commsUnauthorizedHandler: UnauthorizedHandler | null = null

export function registerCommsUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  commsUnauthorizedHandler = handler
}

function buildQuery(
  params: Record<string, string | number | boolean | undefined | null>
): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

async function commsRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
    body?: unknown
    signal?: AbortSignal
  } = {}
): Promise<T> {
  const { method = 'GET', body, signal } = options
  const url = withBasePath(`/api/admin/comms${path}`)
  const hasBody = body !== undefined

  let res: Response
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
      body: hasBody ? JSON.stringify(body) : undefined,
    })
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new CommsApiError(0, 'ABORTED', { code: 'aborted' })
    }
    throw new CommsApiError(0, 'NETWORK_ERROR', { code: 'network_error' })
  }

  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      const raw = JSON.parse(text)
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>
      }
    } catch {
      parsed = {}
    }
  }

  if (!res.ok) {
    const code = typeof parsed.code === 'string' ? parsed.code : undefined
    const fields = Array.isArray(parsed.fields)
      ? parsed.fields.filter((f): f is string => typeof f === 'string')
      : []

    if (res.status === 401 && stripBasePath(url).startsWith('/api/admin/')) {
      commsUnauthorizedHandler?.()
    }

    throw new CommsApiError(res.status, `HTTP ${res.status}`, { code, fields })
  }

  return parsed as T
}

export const commsApi = {
  getOverview(signal?: AbortSignal): Promise<CommsOverview> {
    return commsRequest<CommsOverview>('/overview', { signal })
  },
  getChannels(signal?: AbortSignal): Promise<CommsChannels> {
    return commsRequest<CommsChannels>('/channels', { signal })
  },
  updateSmsChannel(body: SmsChannelWrite): Promise<SmsChannelRead> {
    return commsRequest<SmsChannelRead>('/channels/sms_channel', {
      method: 'PUT',
      body,
    })
  },
  updateInternalRecipients(body: InternalRecipientsWrite): Promise<InternalRecipientsRead> {
    return commsRequest<InternalRecipientsRead>('/channels/internal_recipients', {
      method: 'PUT',
      body,
    })
  },
  listTemplates(signal?: AbortSignal): Promise<{ templates: CommsTemplate[] }> {
    return commsRequest<{ templates: CommsTemplate[] }>('/templates', { signal })
  },
  getTemplate(channel: CommsChannel, key: string, signal?: AbortSignal): Promise<CommsTemplate> {
    return commsRequest<CommsTemplate>(
      `/templates/${encodeURIComponent(channel)}/${encodeURIComponent(key)}`,
      { signal }
    )
  },
  updateTemplate(
    channel: CommsChannel,
    key: string,
    body: CommsTemplateWrite
  ): Promise<CommsTemplate> {
    return commsRequest<CommsTemplate>(
      `/templates/${encodeURIComponent(channel)}/${encodeURIComponent(key)}`,
      { method: 'PUT', body }
    )
  },
  resetTemplate(channel: CommsChannel, key: string, version: number): Promise<CommsTemplate> {
    return commsRequest<CommsTemplate>(
      `/templates/${encodeURIComponent(channel)}/${encodeURIComponent(key)}/reset`,
      { method: 'POST', body: { version } }
    )
  },
  previewTemplate(
    channel: CommsChannel,
    key: string,
    body: CommsPreview,
    signal?: AbortSignal
  ): Promise<CommsPreviewResult> {
    return commsRequest<CommsPreviewResult>(
      `/templates/${encodeURIComponent(channel)}/${encodeURIComponent(key)}/preview`,
      { method: 'POST', body, signal }
    )
  },
  testSend(body: CommsTestSend): Promise<CommsSendResult> {
    return commsRequest<CommsSendResult>('/test-send', {
      method: 'POST',
      body,
    })
  },
  listLogs(query: CommsLogListParams = {}, signal?: AbortSignal): Promise<CommsLogs> {
    return commsRequest<CommsLogs>(
      `/logs${buildQuery({
        channel: query.channel,
        status: query.status,
        template_key: query.template_key,
        order_no: query.order_no,
        is_test: query.is_test,
        q: query.q,
        from: query.from,
        to: query.to,
        limit: query.limit ?? 25,
        offset: query.offset ?? 0,
      })}`,
      { signal }
    )
  },
  retryLog(id: string): Promise<CommsSendResult> {
    return commsRequest<CommsSendResult>(`/logs/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
    })
  },
  listSuppressions(
    query: { q?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<SmsSuppressions> {
    return commsRequest<SmsSuppressions>(
      `/sms-suppressions${buildQuery({
        q: query.q,
        limit: query.limit ?? 25,
        offset: query.offset ?? 0,
      })}`,
      { signal }
    )
  },
  addSuppression(body: SmsBlock): Promise<SmsSuppression> {
    return commsRequest<SmsSuppression>('/sms-suppressions', {
      method: 'POST',
      body,
    })
  },
  deleteSuppression(phoneE164: string): Promise<{ phone_e164: string }> {
    return commsRequest<{ phone_e164: string }>(
      `/sms-suppressions/${encodeURIComponent(phoneE164)}`,
      { method: 'DELETE' }
    )
  },
}

// ============================================================================
// Operational Copy & Bilingual Translators (Zero Engineering Jargon)
// ============================================================================

export function formatCommsError(err: unknown, locale: AdminLocale): string {
  const isEn = locale === 'en'
  if (err instanceof CommsApiError) {
    switch (err.code) {
      case 'version_conflict':
        return isEn
          ? 'This setting was updated by another team member. Refresh to load the latest version before saving.'
          : '该配置已被其他同事更新，请先刷新获取最新版本后再保存。'
      case 'invalid_input':
        return isEn
          ? 'Some fields have invalid format. Please check your input and try again.'
          : '部分填写内容格式有误，请检查邮箱、手机号、域名或必填项后重试。'
      case 'unknown_variable':
        return isEn
          ? 'This template contains an unsupported variable tag. Use only the allowed tags listed below.'
          : '模板包含不支持的变量标签，请仅使用下方列出的可用变量。'
      case 'invalid_variable':
        return isEn
          ? 'A variable tag is malformed. Wrap variable names in double braces, such as {{ORDER_ID}}.'
          : '变量标签格式不完整，请使用双大括号包裹变量名，例如 {{ORDER_ID}}。'
      case 'unsafe_html':
        return isEn
          ? 'Email content includes unsupported layout tags or scripts. Remove them and try again.'
          : '邮件正文包含不支持的排版标签或脚本，请清理后再试。'
      case 'notice_content_required':
        return isEn
          ? 'Order progress notice email must keep {{CONTENT}} once in HTML body and {{TEXT}} once in plain-text fallback.'
          : '订单阶段进度通知邮件的正文必须保留一次 {{CONTENT}}，纯文本备用版本必须保留一次 {{TEXT}}。'
      case 'tracking_url_required':
        return isEn
          ? 'Order shipped SMS must keep the {{TRACKING_URL}} variable and cannot include other external links.'
          : '发货通知短信必须保留 {{TRACKING_URL}} 物流链接变量，且不可额外夹带其他外链。'
      case 'missing_variable':
        return isEn
          ? 'A required SMS variable is empty. Please fill in sample text and try again.'
          : '短信所需变量内容为空，请补全后再试。'
      case 'invalid_url':
        return isEn
          ? 'Links must start with https:// and use a valid web address.'
          : '链接必须以 https:// 开头且格式有效。'
      case 'unsafe_retry':
        return isEn
          ? 'This delivery record is protected or has already been resent and cannot be resent from logs.'
          : '该记录属于受保护类型或已重发，无法从发送记录直接重发。'
      case 'carrier_opt_out_protected':
        return isEn
          ? 'This number opted out via STOP or carrier protection and cannot be overwritten by a manual block.'
          : '该号码为客户主动回复 STOP 退订或运营商退订，受合规保护，不可被人工拦截覆盖。'
      case 'admin_block_required':
        return isEn
          ? 'STOP and carrier opt-outs are protected. The customer must reply START to opt back in.'
          : '客户回复 STOP 退订或运营商退订号码受合规保护，需客户本人回复 START 解除，不可后台强行恢复。'
      case 'encryption_key_unavailable':
        return isEn
          ? 'Credential protection service is temporarily unavailable. Please contact a system administrator.'
          : '密钥保护服务暂未就绪，请联系系统管理员处理。'
      case 'template_disabled':
        return isEn
          ? 'This template is currently turned off, so no message was sent.'
          : '该模板当前已停用，系统已跳过发送。'
      case 'embedded_phone_not_allowed':
        return isEn
          ? 'Phone numbers are not allowed inside SMS body text. Remove the phone number and try again.'
          : '短信正文不允许包含电话号码，请移除后再试。'
      case 'too_many_segments':
        return isEn
          ? 'SMS text exceeds the 10-segment maximum length. Shorten the message and try again.'
          : '短信内容过长，已超过单次最多 10 条分段上限，请精简后再试。'
      case 'unapproved_link_host':
        return isEn
          ? 'SMS contains a link outside the approved website domain list.'
          : '短信包含未在官网白名单内的链接域名，请核对链接或更新白名单。'
      case 'rate_limited':
        return isEn
          ? 'Messages to the same number are limited to once per minute. Please try again shortly.'
          : '同一号码发送过于频繁（每分钟限发 1 次），请稍后再试。'
      case 'suppressed':
      case 'sms_suppressed':
      case 'carrier_opt_out':
      case 'OUTBOUND_RECIPIENT_OPTED_OUT':
        return isEn
          ? 'This number is on the opt-out or block list, so delivery was blocked.'
          : '该号码在退订或拦截名单中，系统已自动拦截发送。'
      case 'SMS_EMBEDDED_PHONE_DISALLOWED':
        return isEn
          ? 'Phone numbers are not allowed inside SMS body text. Remove the phone number and try again.'
          : '短信正文不允许包含电话号码，请移除后再试。'
      case 'SEND_TARGET_AMBIGUOUS':
        return isEn
          ? 'Multiple sender accounts matched. Specify a Channel Account ID in routing settings.'
          : '目标通道存在多个可用发信号段，请在发送策略中指定号段账号编号。'
      case 'channel_disabled':
        return isEn
          ? 'SMS channel is currently disabled, so delivery was skipped.'
          : '短信通道当前处于停用状态，系统已跳过发送。'
      case 'non_us_ca_number':
        return isEn
          ? 'Recipient is outside the US/Canada (+1) restriction.'
          : '接收号码不在美国与加拿大（+1）范围内，已按规则跳过。'
      case 'delivery_failed':
        return isEn
          ? 'Carrier reported delivery failure.'
          : '运营商回执显示短信送达失败。'
      case 'provider_not_configured':
        return isEn
          ? 'SMS channel is not configured for live sending yet.'
          : '短信通道尚未完成实发配置。'
      case 'provider_unavailable':
        return isEn
          ? 'SMS carrier gateway is temporarily unavailable. Please try again shortly.'
          : '短信服务通道暂时不可用，请稍后重试。'
      case 'smtp_connect_jitter':
        return isEn ? 'Network connection interrupted. Check later delivery records.' : '网络连接中断，请留意后续发送记录。'
      case 'smtp_connect_timeout':
        return isEn ? 'Mail service timed out. Check later delivery records.' : '邮件服务响应超时，请留意后续发送记录。'
      case 'smtp_temp_rejected':
        return isEn ? 'Mail service temporarily busy. Check later delivery records.' : '邮件服务商暂时繁忙，请留意后续发送记录。'
      case 'smtp_rejected_550':
        return isEn ? 'Mail refused or sending limit reached.' : '邮件服务商拒收或已达到发信限额。'
      case 'smtp_auth_failed':
        return isEn ? 'Sender verification failed. Contact technical support.' : '发信邮箱认证异常，请联系技术人员排查。'
      case 'smtp_not_configured':
        return isEn ? 'Mail service is not set up yet.' : '发信通道尚未配置。'
      case 'smtp_failed':
      case 'DELIVERY_FAILED':
        return isEn ? 'Email not sent. Check later delivery records for retries.' : '发信未完成，请稍后查看重试结果。'
      case 'smtp_rejected':
        return isEn
          ? 'The mail server rejected this delivery. Check the recipient address and mail settings.'
          : '发信服务器拒收了该邮件，请检查收件邮箱或发信配置。'
      case 'SMTP_UNCONFIRMED':
      case 'LEASE_EXPIRED':
      case 'smtp_unconfirmed':
        return isEn
          ? 'Mail delivery status could not be confirmed. Check mail server logs before resending.'
          : '邮件投递状态暂未确认，请先核对发信记录后再决定是否补发。'
      case 'unknown_template':
        return isEn ? 'Template not found.' : '未找到对应的消息模板。'
      case 'forbidden':
      case 'FORBIDDEN':
        return isEn
          ? 'Your account has read-only access and cannot modify settings or send messages.'
          : '当前账号仅有查看权限，无法保存配置或执行发送操作。'
      case 'auth_required':
      case 'UNAUTHORIZED':
        return isEn
          ? 'Your session has expired. Please sign in again.'
          : '登录会话已过期，请重新登录。'
      case 'network_error':
        return isEn
          ? 'Network connection failed. Please check your connection and try again.'
          : '网络连接异常，请稍后重试。'
      case 'aborted':
        return isEn ? 'Request canceled.' : '请求已取消。'
      default:
        break
    }
    if (err.status === 401) {
      return isEn
        ? 'Your session has expired. Please sign in again.'
        : '登录会话已过期，请重新登录。'
    }
    if (err.status === 403) {
      return isEn
        ? 'Your account has read-only access and cannot perform this action.'
        : '当前账号无权执行该操作。'
    }
    if (err.status === 409) {
      return isEn
        ? 'The record changed or is protected. Refresh and try again.'
        : '记录状态已变更或受合规保护，请刷新后重试。'
    }
    if (err.status >= 500) {
      return isEn
        ? 'Messaging service is temporarily unavailable. Please try again shortly.'
        : '消息服务暂时不可用，请稍后重试。'
    }
  }
  return isEn
    ? 'Operation could not be completed. Please try again.'
    : '操作未能完成，请稍后重试。'
}

export function translateCommsChannel(channel: CommsChannel, locale: AdminLocale): string {
  if (channel === 'email') return locale === 'en' ? 'Email' : '邮件'
  return locale === 'en' ? 'SMS' : '短信'
}

export function translateCommsCategory(category: CommsCategory, locale: AdminLocale): string {
  const map: Record<CommsCategory, [string, string]> = {
    order_payment: ['订单与收款', 'Orders & Payments'],
    custom_fulfillment: ['定制履约', 'Custom Fulfillment'],
    delivery: ['物流配送', 'Delivery'],
    manual_support: ['人工客服', 'Customer Support'],
    auth_security: ['账号安全', 'Account Security'],
    internal_alert: ['内部提醒', 'Internal Alerts'],
  }
  const pair = map[category]
  return pair ? (locale === 'en' ? pair[1] : pair[0]) : category
}

export function translateCommsStatus(status: CommsStatus, locale: AdminLocale): string {
  const map: Record<CommsStatus, [string, string]> = {
    queued: ['排队中', 'Queued'],
    sent: ['已发送', 'Sent'],
    delivered: ['已送达', 'Delivered'],
    failed: ['发送失败', 'Failed'],
    dry_run: ['模拟测试', 'Simulated'],
    skipped: ['已跳过', 'Skipped'],
    suppressed: ['已退订拦截', 'Opt-Out Blocked'],
  }
  const pair = map[status]
  return pair ? (locale === 'en' ? pair[1] : pair[0]) : status
}

export function translateTemplateName(
  templateKey: string,
  fallbackName: string,
  locale: AdminLocale
): string {
  const map: Record<string, [string, string]> = {
    invoice: ['账单与付款链接', 'Invoice / Payment Link'],
    invoice_copy: ['账单发信内部副本', 'Invoice Sent – Internal Copy'],
    paid_notification: ['收款成功内部通知', 'Payment Received – Internal'],
    customer_processing_order: ['订单收款回执', 'Order Payment Receipt'],
    account_auth_code: ['账号安全验证码', 'Account Verification Code'],
    order_progress_notice: ['订单阶段进度通知', 'Order Progress Notice'],
    custom_order_milestone: ['定制订单收款回执', 'Custom Order Receipt'],
    installment_payment_failed: ['分期付款重试提醒', 'Installment Payment Retry'],
    klarna_internal_alert: ['分期支付异常内部提醒', 'Installment Failure – Internal'],
    invoice_hold_internal: ['账单挂起内部提醒', 'Invoice On Hold – Internal'],
    sms_order_shipped: ['订单发货通知短信', 'Order Shipped SMS'],
    sms_order_delivered: ['包裹签收通知短信', 'Order Delivered SMS'],
    sms_customer_support_reply: ['人工客服回复短信', 'Customer Support Reply SMS'],
    sms_custom_update: ['定制进度更新短信', 'Custom Order Update SMS'],
  }
  const pair = map[templateKey]
  if (!pair) return fallbackName
  return locale === 'en' ? pair[1] : pair[0]
}

export function translateSmsProviderMode(mode: SmsProviderMode, locale: AdminLocale): {
  label: string
  description: string
} {
  const map: Record<SmsProviderMode, { zh: [string, string]; en: [string, string] }> = {
    disabled: {
      zh: ['暂未启用', '暂停所有短信发送，仅保留模板编辑与历史记录查询。'],
      en: ['Disabled', 'Pause all SMS delivery while keeping template editing and logs available.'],
    },
    dry_run: {
      zh: ['模拟测试模式', '不真正发往运营商，也不产生短信费用，所有测试均记录在发送日志中。'],
      en: ['Simulation Mode', 'Logs simulated deliveries without sending to carriers or incurring cost.'],
    },
    telnyx: {
      zh: ['直连 Telnyx', '通过 Telnyx 通道直发正式短信，支持送达回执与退订同步。'],
      en: ['Direct Telnyx', 'Send live SMS directly through Telnyx with delivery and opt-out sync.'],
    },
    crm_gateway: {
      zh: ['经 CRM Outbox 统一发送', '由 CRM 统一出口代发，网站自主控制 Telnyx 与 Zernio 通道分配及故障回退。'],
      en: ['Via CRM Outbox', 'Route SMS through the unified CRM outbox with website-controlled Telnyx/Zernio routing and failover.'],
    },
    zernio: {
      zh: ['Zernio 独立号', '通过 Zernio 独立业务号码直发正式短信，不经 CRM 路由转发。'],
      en: ['Zernio Dedicated Number', 'Send live SMS directly via a Zernio dedicated business number without CRM routing.'],
    },
  }
  const entry = map[mode]
  const pair = locale === 'en' ? entry.en : entry.zh
  return { label: pair[0], description: pair[1] }
}

export function translateSmsProvider(provider: SmsProvider, locale: AdminLocale): string {
  if (provider === 'telnyx') return locale === 'en' ? 'Telnyx SMS' : 'Telnyx 短信'
  return locale === 'en' ? 'Zernio SMS' : 'Zernio 短信'
}

export function translateSmsProviderShort(provider: SmsProvider): string {
  return provider === 'telnyx' ? 'Telnyx' : 'Zernio'
}

export function getAlternateSmsProvider(provider: SmsProvider): SmsProvider {
  return provider === 'telnyx' ? 'zernio' : 'telnyx'
}

export interface LogRouteBadgeInfo {
  providerKey: string
  label: string
  isFallback: boolean
  fallbackLabel: string | null
  tooltip: string | null
}

function normalizeRouteProvider(raw: unknown): SmsProvider | null {
  return raw === 'telnyx' || raw === 'zernio' ? raw : null
}

export function resolveLogRouteBadge(
  entry: CommsDeliveryLogEntry,
  locale: AdminLocale
): LogRouteBadgeInfo | null {
  if (entry.channel !== 'sms') return null

  const meta = entry.meta_json
  const metaProvider = normalizeRouteProvider(meta?.provider)
  const primaryProvider = normalizeRouteProvider(meta?.primaryProvider)
  const viaCrm = meta?.via === 'crm_gateway' || entry.provider === 'crm_gateway'
  const isFallback = Boolean(
    meta?.fallbackReason || (primaryProvider && metaProvider && primaryProvider !== metaProvider)
  )
  const fallbackLabel = isFallback ? (locale === 'en' ? 'Fallback' : '已回退') : null

  if (metaProvider) {
    const shortName = translateSmsProviderShort(metaProvider)
    const label = viaCrm ? `CRM · ${shortName}` : shortName
    const tooltip = isFallback
      ? primaryProvider && primaryProvider !== metaProvider
        ? locale === 'en'
          ? `Switched from ${translateSmsProviderShort(primaryProvider)} to ${shortName}`
          : `由 ${translateSmsProviderShort(primaryProvider)} 故障回退至 ${shortName}`
        : locale === 'en'
          ? `Delivered via backup channel ${shortName}`
          : `经备用通道 ${shortName} 回退发送`
      : null
    return {
      providerKey: metaProvider,
      label,
      isFallback,
      fallbackLabel,
      tooltip,
    }
  }

  if (entry.provider === 'telnyx' || entry.provider === 'zernio') {
    return {
      providerKey: entry.provider,
      label: translateSmsProviderShort(entry.provider),
      isFallback: false,
      fallbackLabel: null,
      tooltip: null,
    }
  }

  if (entry.provider === 'crm_gateway') {
    return {
      providerKey: 'crm_gateway',
      label: locale === 'en' ? 'CRM Outbox' : 'CRM 通道',
      isFallback: false,
      fallbackLabel: null,
      tooltip: null,
    }
  }

  return null
}

export interface SmsTestRoutePreview {
  primaryProvider: SmsProvider | null
  primaryAccountId: string | null
  fallbackProvider: SmsProvider | null
  fallbackAccountId: string | null
  source: 'override' | 'template_override' | 'global_policy' | 'direct' | 'dry_run' | 'disabled'
}

export function resolveSmsTestRoutePreview(
  mode: SmsProviderMode,
  policy: SmsRoutingPolicy | null | undefined,
  templateKey: string,
  providerOverride?: SmsProvider
): SmsTestRoutePreview {
  if (mode === 'disabled') {
    return {
      primaryProvider: null,
      primaryAccountId: null,
      fallbackProvider: null,
      fallbackAccountId: null,
      source: 'disabled',
    }
  }
  if (mode === 'dry_run') {
    return {
      primaryProvider: null,
      primaryAccountId: null,
      fallbackProvider: null,
      fallbackAccountId: null,
      source: 'dry_run',
    }
  }
  if (mode === 'telnyx' || mode === 'zernio') {
    return {
      primaryProvider: mode,
      primaryAccountId: null,
      fallbackProvider: null,
      fallbackAccountId: null,
      source: 'direct',
    }
  }

  const effectivePolicy: SmsRoutingPolicy = policy ?? {
    default_provider: 'telnyx',
    default_channel_account_id: null,
    fallback_provider: null,
    fallback_channel_account_id: null,
    template_overrides: {},
  }

  const override = Object.prototype.hasOwnProperty.call(
    effectivePolicy.template_overrides,
    templateKey
  )
    ? effectivePolicy.template_overrides[templateKey]
    : undefined

  const primary = override?.provider ?? effectivePolicy.default_provider
  const primaryAccount =
    (override ? override.channel_account_id : effectivePolicy.default_channel_account_id) ?? null
  const fallback =
    override?.fallback_provider === undefined
      ? effectivePolicy.fallback_provider
      : override.fallback_provider
  const fallbackAccount =
    (override?.fallback_channel_account_id === undefined &&
    fallback === effectivePolicy.fallback_provider
      ? effectivePolicy.fallback_channel_account_id
      : override?.fallback_channel_account_id) ?? null

  if (providerOverride) {
    let account: string | null = null
    if (providerOverride === primary) account = primaryAccount
    else if (providerOverride === fallback) account = fallbackAccount
    else if (providerOverride === effectivePolicy.default_provider) {
      account = effectivePolicy.default_channel_account_id ?? null
    } else if (providerOverride === effectivePolicy.fallback_provider) {
      account = effectivePolicy.fallback_channel_account_id ?? null
    }
    return {
      primaryProvider: providerOverride,
      primaryAccountId: account,
      fallbackProvider: null,
      fallbackAccountId: null,
      source: 'override',
    }
  }

  const effectiveFallback = fallback && fallback !== primary ? fallback : null
  return {
    primaryProvider: primary,
    primaryAccountId: primaryAccount,
    fallbackProvider: effectiveFallback,
    fallbackAccountId: effectiveFallback ? fallbackAccount : null,
    source: override ? 'template_override' : 'global_policy',
  }
}

export function translateSuppressionReason(
  reason: SmsSuppression['reason'],
  locale: AdminLocale
): string {
  if (reason === 'stop') {
    return locale === 'en' ? 'Customer Replied STOP' : '客户回复 STOP 退订'
  }
  if (reason === 'carrier_opt_out') {
    return locale === 'en' ? 'Carrier Opt-Out' : '运营商退订'
  }
  return locale === 'en' ? 'Manual Block' : '运营人工拦截'
}

export function isCarrierProtectedSuppression(reason: SmsSuppression['reason']): boolean {
  return reason === 'stop' || reason === 'carrier_opt_out'
}

export function getRecipientSceneMeta(
  scene: RecipientScene,
  locale: AdminLocale
): {
  title: string
  description: string
  defaultProduction: string
  defaultTest: string
} {
  const map: Record<
    RecipientScene,
    { zh: [string, string]; en: [string, string]; prod: string; test: string }
  > = {
    payment_internal: {
      zh: ['收款成功内部通知', '订单或账单收款到账后通知内部运营与财务同事。'],
      en: ['Payment Received Alert', 'Notifies internal team when an order or bill is paid.'],
      prod: 'salted_fish@qq.com',
      test: 'zsc@365d4u.top',
    },
    invoice_copy: {
      zh: ['账单发信内部副本', '向客户发出收款账单邮件时自动抄送内部留档邮箱。'],
      en: ['Invoice Internal Copy', 'Receives an internal archive copy whenever an invoice is emailed.'],
      prod: 'salted_fish@foxmail.com',
      test: 'zsc@365d4u.top',
    },
    payment_hold: {
      zh: ['账单挂起提醒', '收款进入人工复核或风控挂起状态时发送内部提醒。'],
      en: ['Invoice On Hold Alert', 'Notifies the team when a payment is placed on hold for review.'],
      prod: 'salted_fish@qq.com',
      test: 'zsc@365d4u.top',
    },
    klarna_alert: {
      zh: ['分期支付异常提醒', '分期付款失败或需要跟进时发送内部提醒。'],
      en: ['Installment Failure Alert', 'Notifies the team when an installment payment fails.'],
      prod: 'salted_fish@qq.com',
      test: 'zsc@365d4u.top',
    },
  }
  const item = map[scene]
  const pair = locale === 'en' ? item.en : item.zh
  return {
    title: pair[0],
    description: pair[1],
    defaultProduction: item.prod,
    defaultTest: item.test,
  }
}

export function translateDeliveryErrorCode(
  code: string | null | undefined,
  locale: AdminLocale
): string | null {
  if (!code) return null
  return formatCommsError(new CommsApiError(400, code, { code }), locale)
}

// ============================================================================
// Form Payload Builders & Local Preview Helpers
// ============================================================================

export type TemplateOverrideMode = 'default' | SmsProvider
export type TemplateFallbackMode = 'inherit' | 'none' | SmsProvider

export interface TemplateRouteOverrideDraft {
  mode: TemplateOverrideMode
  channel_account_id: string
  fallback_mode: TemplateFallbackMode
  fallback_channel_account_id: string
}

export interface SmsChannelDraft {
  provider_mode: SmsProviderMode
  from_number: string
  messaging_profile_id: string
  campaign_id: string
  us_ca_only: boolean
  allowed_link_hosts_text: string
  webhook_enabled: boolean
  api_key_input: string
  clear_api_key: boolean
  webhook_secret_input: string
  clear_webhook_secret: boolean
  crm_api_base_url: string
  crm_token_url: string
  crm_client_id: string
  crm_client_secret_input: string
  clear_crm_client_secret: boolean
  crm_bearer_token_input: string
  clear_crm_bearer_token: boolean
  crm_webhook_secret_input: string
  clear_crm_webhook_secret: boolean
  zernio_api_base_url: string
  zernio_account_id: string
  zernio_api_key_input: string
  clear_zernio_api_key: boolean
  routing_default_provider: SmsProvider
  routing_default_channel_account_id: string
  routing_fallback_enabled: boolean
  routing_fallback_provider: SmsProvider
  routing_fallback_channel_account_id: string
  routing_template_overrides: Record<string, TemplateRouteOverrideDraft>
}

export function createSmsChannelDraft(config: SmsChannelRead): SmsChannelDraft {
  const policy = config.routing_policy ?? {
    default_provider: 'telnyx' as const,
    default_channel_account_id: null,
    fallback_provider: null,
    fallback_channel_account_id: null,
    template_overrides: {},
  }
  const defaultProvider: SmsProvider = policy.default_provider ?? 'telnyx'
  const fallbackEnabled = Boolean(
    policy.fallback_provider && policy.fallback_provider !== defaultProvider
  )
  const fallbackProvider: SmsProvider =
    fallbackEnabled && policy.fallback_provider
      ? policy.fallback_provider
      : getAlternateSmsProvider(defaultProvider)

  const templateOverrides: Record<string, TemplateRouteOverrideDraft> = {}
  for (const [key, item] of Object.entries(policy.template_overrides ?? {})) {
    templateOverrides[key] = {
      mode: item.provider,
      channel_account_id: item.channel_account_id ?? '',
      fallback_mode:
        item.fallback_provider === undefined
          ? 'inherit'
          : item.fallback_provider === null
            ? 'none'
            : item.fallback_provider,
      fallback_channel_account_id: item.fallback_channel_account_id ?? '',
    }
  }

  return {
    provider_mode: config.provider_mode,
    from_number: config.from_number ?? '',
    messaging_profile_id: config.messaging_profile_id ?? '',
    campaign_id: config.campaign_id ?? '',
    us_ca_only: config.us_ca_only,
    allowed_link_hosts_text: (config.allowed_link_hosts.length
      ? config.allowed_link_hosts
      : DEFAULT_SMS_HOSTS
    ).join('\n'),
    webhook_enabled: config.webhook_enabled,
    api_key_input: '',
    clear_api_key: false,
    webhook_secret_input: '',
    clear_webhook_secret: false,
    crm_api_base_url: config.crm_api_base_url ?? '',
    crm_token_url: config.crm_token_url ?? '',
    crm_client_id: config.crm_client_id ?? '',
    crm_client_secret_input: '',
    clear_crm_client_secret: false,
    crm_bearer_token_input: '',
    clear_crm_bearer_token: false,
    crm_webhook_secret_input: '',
    clear_crm_webhook_secret: false,
    zernio_api_base_url: config.zernio_api_base_url || DEFAULT_ZERNIO_API_BASE_URL,
    zernio_account_id: config.zernio_account_id ?? '',
    zernio_api_key_input: '',
    clear_zernio_api_key: false,
    routing_default_provider: defaultProvider,
    routing_default_channel_account_id: policy.default_channel_account_id ?? '',
    routing_fallback_enabled: fallbackEnabled,
    routing_fallback_provider: fallbackProvider,
    routing_fallback_channel_account_id: policy.fallback_channel_account_id ?? '',
    routing_template_overrides: templateOverrides,
  }
}

export function parseAllowedLinkHosts(raw: string): string[] {
  const items = raw
    .split(/[\n,]+/)
    .map(s => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean)
  return [...new Set(items)]
}

function applyOptionalSecretField<
  K extends
    | 'api_key'
    | 'webhook_secret'
    | 'crm_client_secret'
    | 'crm_bearer_token'
    | 'crm_webhook_secret'
    | 'zernio_api_key',
>(payload: SmsChannelWrite, key: K, rawInput: string, clear: boolean) {
  const trimmed = rawInput.trim()
  if (clear) {
    payload[key] = null
  } else if (trimmed && !trimmed.startsWith('••••')) {
    payload[key] = trimmed
  }
}

/**
 * Builds the PUT payload for `/admin/comms/channels/sms_channel`.
 * Crucial invariant: omitted secret fields preserve existing stored secrets;
 * explicit `null` clears them; masked strings (`••••XXXX`) are never sent back.
 */
export function buildSmsChannelWritePayload(
  draft: SmsChannelDraft,
  version: number
): SmsChannelWrite {
  const fromTrimmed = draft.from_number.trim()
  const fromNormalized = fromTrimmed ? normalizeSmsNumber(fromTrimmed) : null
  const hosts = parseAllowedLinkHosts(draft.allowed_link_hosts_text)

  const defaultProvider = draft.routing_default_provider
  const fallbackProvider: SmsProvider | null = draft.routing_fallback_enabled
    ? draft.routing_fallback_provider !== defaultProvider
      ? draft.routing_fallback_provider
      : getAlternateSmsProvider(defaultProvider)
    : null

  const templateOverrides: NonNullable<SmsChannelWrite['routing_policy']>['template_overrides'] = {}
  for (const [key, item] of Object.entries(draft.routing_template_overrides)) {
    if (item.mode === 'default') continue
    const override: {
      provider: SmsProvider
      channel_account_id?: string | null
      fallback_provider?: SmsProvider | null
      fallback_channel_account_id?: string | null
    } = { provider: item.mode }

    const accountId = item.channel_account_id.trim()
    if (accountId) override.channel_account_id = accountId

    if (item.fallback_mode === 'none') {
      override.fallback_provider = null
    } else if (item.fallback_mode === 'telnyx' || item.fallback_mode === 'zernio') {
      if (item.fallback_mode !== item.mode) {
        override.fallback_provider = item.fallback_mode
        const fbAccountId = item.fallback_channel_account_id.trim()
        if (fbAccountId) override.fallback_channel_account_id = fbAccountId
      }
    }

    templateOverrides[key] = override
  }

  const payload: SmsChannelWrite = {
    version,
    provider_mode: draft.provider_mode,
    from_number: fromNormalized,
    messaging_profile_id: draft.messaging_profile_id.trim() || null,
    campaign_id: draft.campaign_id.trim() || null,
    us_ca_only: draft.us_ca_only,
    allowed_link_hosts: hosts.length > 0 ? hosts : [...DEFAULT_SMS_HOSTS],
    webhook_enabled: draft.provider_mode === 'telnyx' ? draft.webhook_enabled : false,
    crm_api_base_url: draft.crm_api_base_url.trim() || null,
    crm_token_url: draft.crm_token_url.trim() || null,
    crm_client_id: draft.crm_client_id.trim() || null,
    zernio_api_base_url: draft.zernio_api_base_url.trim() || DEFAULT_ZERNIO_API_BASE_URL,
    zernio_account_id: draft.zernio_account_id.trim() || null,
    routing_policy: {
      default_provider: defaultProvider,
      default_channel_account_id: draft.routing_default_channel_account_id.trim() || null,
      fallback_provider: fallbackProvider,
      fallback_channel_account_id: fallbackProvider
        ? draft.routing_fallback_channel_account_id.trim() || null
        : null,
      template_overrides: templateOverrides,
    },
  }

  applyOptionalSecretField(payload, 'api_key', draft.api_key_input, draft.clear_api_key)
  applyOptionalSecretField(
    payload,
    'webhook_secret',
    draft.webhook_secret_input,
    draft.clear_webhook_secret
  )
  applyOptionalSecretField(
    payload,
    'crm_client_secret',
    draft.crm_client_secret_input,
    draft.clear_crm_client_secret
  )
  applyOptionalSecretField(
    payload,
    'crm_bearer_token',
    draft.crm_bearer_token_input,
    draft.clear_crm_bearer_token
  )
  applyOptionalSecretField(
    payload,
    'crm_webhook_secret',
    draft.crm_webhook_secret_input,
    draft.clear_crm_webhook_secret
  )
  applyOptionalSecretField(
    payload,
    'zernio_api_key',
    draft.zernio_api_key_input,
    draft.clear_zernio_api_key
  )

  return payload
}

export interface InternalRecipientsDraft {
  payment_internal: { production: string; test: string }
  invoice_copy: { production: string; test: string }
  payment_hold: { production: string; test: string }
  klarna_alert: { production: string; test: string }
}

export function createInternalRecipientsDraft(
  data: InternalRecipientsRead
): InternalRecipientsDraft {
  return {
    payment_internal: {
      production: data.payment_internal.production.join(', '),
      test: data.payment_internal.test.join(', '),
    },
    invoice_copy: {
      production: data.invoice_copy.production.join(', '),
      test: data.invoice_copy.test.join(', '),
    },
    payment_hold: {
      production: data.payment_hold.production.join(', '),
      test: data.payment_hold.test.join(', '),
    },
    klarna_alert: {
      production: data.klarna_alert.production.join(', '),
      test: data.klarna_alert.test.join(', '),
    },
  }
}

export function parseEmailListInput(raw: string): string[] {
  const parts = raw
    .split(/[\n,;]+/)
    .map(v => v.trim().toLowerCase())
    .filter(Boolean)
  return [...new Set(parts)]
}

export function buildInternalRecipientsWritePayload(
  draft: InternalRecipientsDraft,
  version: number
): InternalRecipientsWrite {
  return {
    version,
    payment_internal: {
      production: parseEmailListInput(draft.payment_internal.production),
      test: parseEmailListInput(draft.payment_internal.test),
    },
    invoice_copy: {
      production: parseEmailListInput(draft.invoice_copy.production),
      test: parseEmailListInput(draft.invoice_copy.test),
    },
    payment_hold: {
      production: parseEmailListInput(draft.payment_hold.production),
      test: parseEmailListInput(draft.payment_hold.test),
    },
    klarna_alert: {
      production: parseEmailListInput(draft.klarna_alert.production),
      test: parseEmailListInput(draft.klarna_alert.test),
    },
  }
}

export interface LocalSmsPreviewResult {
  renderedText: string
  analysis: SmsAnalysis
  missingTrackingUrl: boolean
  hasDisallowedHostInShipped: boolean
}

export function buildLocalSmsPreview(
  bodyText: string,
  allowedHosts: readonly string[],
  templateKey?: string
): LocalSmsPreviewResult {
  const effectiveHosts =
    templateKey === 'sms_order_shipped'
      ? allowedHosts.filter(h => DEFAULT_SMS_HOSTS.includes(h.toLowerCase()))
      : [...allowedHosts]

  const renderedText = bodyText.replace(/\{\{([A-Z][A-Z0-9_]*)\}\}/g, (full, key: string) => {
    return SAMPLE_TEMPLATE_VARIABLES[key] ?? full
  })

  const analysis = analyzeSmsText(renderedText, {
    allowed_link_hosts: effectiveHosts.length > 0 ? effectiveHosts : DEFAULT_SMS_HOSTS,
  })

  const missingTrackingUrl =
    templateKey === 'sms_order_shipped' && !bodyText.includes('{{TRACKING_URL}}')
  const hasDisallowedHostInShipped =
    templateKey === 'sms_order_shipped' &&
    analyzeSmsText(bodyText, { allowed_link_hosts: [] }).unapproved_hosts.length > 0

  return {
    renderedText,
    analysis,
    missingTrackingUrl,
    hasDisallowedHostInShipped,
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Local sandboxed preview for read-only (`email-log`) users who cannot call
 * POST `/admin/comms/templates/email/:key/preview` (which requires `email-manage`).
 */
export function buildLocalEmailReadOnlyPreview(
  template: Pick<CommsTemplate, 'template_key' | 'name' | 'subject' | 'body_html' | 'use_brand_layout'>,
  locale: AdminLocale
): { subject: string; html: string } {
  const replaceVars = (input: string, isHtml: boolean) =>
    input.replace(/\{\{([A-Z][A-Z0-9_]*)\}\}/g, (full, key: string) => {
      if (key === 'SUBJECT') {
        return translateTemplateName(template.template_key, template.name, locale)
      }
      if (key === 'CONTENT') {
        if (template.template_key === 'order_progress_notice') {
          return isHtml
            ? `<div style="color:#18181B;font-size:13px;line-height:20px;">
                <h3 style="margin:0 0 6px;font-size:15px;font-weight:600;color:#0B0B0B;">#200001 · Sketch V2</h3>
                <p style="margin:0 0 12px;color:#404040;">Your order is ready for review.</p>
                <hr style="border:none;border-top:1px solid #ECE9E2;margin:12px 0;">
                <h3 style="margin:0 0 6px;font-size:15px;font-weight:600;color:#0B0B0B;">#200002 · Finished V1</h3>
                <p style="margin:0 0 16px;color:#404040;">Your order is ready for review.</p>
                <p style="margin:0;"><a style="display:inline-block;background:#111111;color:#FFFFFF;padding:12px 22px;text-decoration:none;border-radius:6px;font-weight:600;" href="https://www.365d4u.com">Open Live Chat</a></p>
              </div>`
            : '#200001 · Sketch V2\nYour order is ready for review.'
        }
        return isHtml
          ? `<div style="padding:16px;border:1px solid #ECE9E2;border-radius:10px;background:#FAF9F6;color:#404040;font-size:13px;line-height:20px;">
              <strong style="display:block;color:#0B0B0B;margin-bottom:6px;">${escapeHtml(
                locale === 'en' ? 'System Business Content' : '系统业务正文内容'
              )}</strong>
              ${escapeHtml(
                locale === 'en'
                  ? 'Order #200001 · Custom Ring · USD 100.00 (automatically populated from live order data when sent).'
                  : '订单 #200001 · Custom Ring · USD 100.00（发送时由系统按真实订单数据自动填充）。'
              )}
            </div>`
          : 'Order #200001 · Custom Ring · USD 100.00'
      }
      const sample = SAMPLE_TEMPLATE_VARIABLES[key]
      if (!sample) return full
      return isHtml ? escapeHtml(sample) : sample
    })

  const subject = replaceVars(template.subject ?? '', false)
  const rawBody = replaceVars(template.body_html ?? '', true)

  if (/^\s*<!doctype html/i.test(rawBody)) {
    return { subject, html: rawBody }
  }

  if (!template.use_brand_layout) {
    return {
      subject,
      html: `<!doctype html><html><body style="margin:0;padding:24px;background:#FFFFFF;color:#0B0B0B;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.6;">${rawBody}</body></html>`,
    }
  }

  return {
    subject,
    html: `<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body class="mail-bg" style="margin:0;padding:24px 12px;background:#F7F6F3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
  <div class="mail-card" style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #ECE9E2;border-radius:14px;overflow:hidden;">
    <div class="mail-header" style="background:#0B0B0D;padding:20px 22px;display:flex;align-items:center;justify-content:space-between;">
      <span style="color:#FFFFFF;font-size:15px;font-weight:700;letter-spacing:0.08em;">365D4U</span>
      <span style="border:1px solid #27272A;border-radius:999px;padding:3px 9px;font-size:10px;font-weight:700;letter-spacing:0.14em;color:#A1A1AA;">PRIVATE CLIENT</span>
    </div>
    <div style="padding:22px;color:#18181B;font-size:14px;line-height:1.65;">
      <h2 class="mail-white" style="margin:0 0 14px;font-size:18px;font-weight:600;color:#0B0B0B;">${escapeHtml(subject)}</h2>
      ${rawBody}
      <div class="mail-footer mail-copy" style="margin-top:20px;padding-top:14px;border-top:1px solid #ECE9E2;font-size:11px;color:#737373;">
        365D4U | Custom365D · support@365d4u.com
      </div>
    </div>
  </div>
</body>
</html>`,
  }
}

export function buildSandboxedEmailSrcDoc(
  html: string,
  appearance: 'light' | 'dark' = 'light'
): string {
  const csp =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src https: data:;">'
  const darkOverride =
    appearance === 'dark'
      ? `<style>
          html, body, .mail-bg { background-color: #121214 !important; color: #F4F4F5 !important; }
          .mail-card, .otp-card { background-color: #1B1B1E !important; border-color: #2E2E33 !important; color: #F4F4F5 !important; }
          .mail-footer, .mail-detail { border-color: #2E2E33 !important; }
          .mail-white { color: #FFFFFF !important; }
          .mail-copy { color: #B4B4BC !important; }
          .mail-note { background-color: #242428 !important; border-left-color: #E4E4E7 !important; }
          .mail-button { background-color: #FFFFFF !important; color: #0B0B0D !important; }
        </style>`
      : ''
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>${csp}${darkOverride}`)
  }
  return `<!doctype html><html><head>${csp}${darkOverride}</head><body>${html}</body></html>`
}
