import {
  SITE_VERIFICATION_NAMES,
  TRACKING_CHANNELS,
  TRACKING_DELIVERY_MODES,
  TRACKING_ENGINES,
  TrackingInputError,
  parseTrackingPublicConfig,
  type AdminTrackingChannel,
  type AdminTrackingChannelsResponse,
  type StoreTrackingPublicConfig,
  type TrackingChannelKey,
  type TrackingDeliveryEngine,
  type TrackingDeliveryMode,
  type TrackingPublicChannels,
} from '../../../../packages/contracts/src/tracking.ts'
import type { AdminLocale } from './i18n'

export {
  SITE_VERIFICATION_NAMES,
  TRACKING_CHANNELS,
  TRACKING_DELIVERY_MODES,
  TRACKING_ENGINES,
  parseTrackingPublicConfig,
  type AdminTrackingChannel,
  type AdminTrackingChannelsResponse,
  type StoreTrackingPublicConfig,
  type TrackingChannelKey,
  type TrackingDeliveryEngine,
  type TrackingDeliveryMode,
  type TrackingPublicChannels,
}

export const DISPLAY_TRACKING_CHANNELS = [
  'ga4',
  'meta',
  'pinterest',
  'google_ads',
  'tiktok',
  'clarity',
  'gtm_restricted',
] as const

export type DisplayTrackingChannelKey = (typeof DISPLAY_TRACKING_CHANNELS)[number]

export type TestEventChannelKey = 'meta' | 'pinterest' | 'ga4'

export const TEST_EVENT_CHANNELS: readonly TestEventChannelKey[] = ['meta', 'pinterest', 'ga4']

export const GOOGLE_ADS_LABEL_KEYS = [
  'purchase',
  'lead',
  'begin_checkout',
  'add_to_cart',
  'sign_up',
] as const

export type GoogleAdsLabelKey = (typeof GOOGLE_ADS_LABEL_KEYS)[number]

export interface TrackingTestEventResponse {
  status: string
  http_status: number | null
  duration_ms: number
  summary: Record<string, unknown>
  error: string | null
}

export interface TrackingChannelSecretStatus {
  has_secret: boolean
  secret_hint: string | null
}

export interface SecretFieldSpec {
  key: string
  labelZh: string
  labelEn: string
  placeholderZh: string
  placeholderEn: string
  isNumeric?: boolean
}

export interface ChannelMeta {
  key: DisplayTrackingChannelKey
  nameZh: string
  nameEn: string
  subtitleZh: string
  subtitleEn: string
  idField: string
  idLabelZh: string
  idLabelEn: string
  idPlaceholder: string
  idHintZh: string
  idHintEn: string
  supportsServerDelivery: boolean
  supportsZernioRelay: boolean
  supportsDirectServer: boolean
  supportsTestCode: boolean
  supportsTestEvent: boolean
  flagField?: 'advanced_matching_enabled' | 'enhanced_match_enabled' | 'enhanced_conversions_enabled'
  flagLabelZh?: string
  flagLabelEn?: string
  directSecretFields: readonly SecretFieldSpec[]
}

export const TRACKING_CHANNEL_META: Record<DisplayTrackingChannelKey, ChannelMeta> = {
  ga4: {
    key: 'ga4',
    nameZh: 'Google Analytics 4 (GA4)',
    nameEn: 'Google Analytics 4 (GA4)',
    subtitleZh: '站内流量分析与权威订单转化统计',
    subtitleEn: 'Storefront traffic analytics and authoritative order conversions',
    idField: 'measurement_id',
    idLabelZh: '衡量 ID (Measurement ID)',
    idLabelEn: 'Measurement ID',
    idPlaceholder: 'G-XXXXXXXXXX',
    idHintZh: '格式为 G- 开头加 4–20 位字母或数字',
    idHintEn: 'Format: G- followed by 4–20 letters or digits',
    supportsServerDelivery: true,
    supportsZernioRelay: true,
    supportsDirectServer: true,
    supportsTestCode: false,
    supportsTestEvent: true,
    directSecretFields: [
      {
        key: 'api_secret',
        labelZh: '服务端 API 密钥 (API Secret)',
        labelEn: 'Measurement Protocol API Secret',
        placeholderZh: '输入 GA4 数据流 API 密钥',
        placeholderEn: 'Enter GA4 data stream API secret',
      },
    ],
  },
  meta: {
    key: 'meta',
    nameZh: 'Meta (Pixel & 转化 API)',
    nameEn: 'Meta (Pixel & Conversions API)',
    subtitleZh: 'Facebook / Instagram 广告像素与服务端转化回传',
    subtitleEn: 'Facebook & Instagram Pixel with server-side conversion delivery',
    idField: 'pixel_id',
    idLabelZh: 'Meta 像素 ID (Pixel ID)',
    idLabelEn: 'Meta Pixel ID',
    idPlaceholder: '123456789012345',
    idHintZh: '4–24 位纯数字像素编号',
    idHintEn: '4–24 digit numeric Pixel ID',
    supportsServerDelivery: true,
    supportsZernioRelay: true,
    supportsDirectServer: true,
    supportsTestCode: true,
    supportsTestEvent: true,
    flagField: 'advanced_matching_enabled',
    flagLabelZh: '启用高级匹配（Advanced Matching）',
    flagLabelEn: 'Enable Advanced Matching',
    directSecretFields: [
      {
        key: 'access_token',
        labelZh: '系统访问令牌 (Access Token)',
        labelEn: 'System User Access Token',
        placeholderZh: '输入 Meta 转化 API 访问令牌',
        placeholderEn: 'Enter Meta Conversions API access token',
      },
    ],
  },
  pinterest: {
    key: 'pinterest',
    nameZh: 'Pinterest (Tag & 转化 API)',
    nameEn: 'Pinterest (Tag & Conversions API)',
    subtitleZh: 'Pinterest 站内标签与服务端转化去重回传',
    subtitleEn: 'Pinterest browser tag with deduplicated server conversion delivery',
    idField: 'tag_id',
    idLabelZh: 'Pinterest 标签 ID (Tag ID)',
    idLabelEn: 'Pinterest Tag ID',
    idPlaceholder: '2612345678901',
    idHintZh: '4–24 位纯数字标签编号',
    idHintEn: '4–24 digit numeric Tag ID',
    supportsServerDelivery: true,
    supportsZernioRelay: true,
    supportsDirectServer: true,
    supportsTestCode: false,
    supportsTestEvent: true,
    flagField: 'enhanced_match_enabled',
    flagLabelZh: '启用增强匹配（Enhanced Match）',
    flagLabelEn: 'Enable Enhanced Match',
    directSecretFields: [
      {
        key: 'access_token',
        labelZh: 'Pinterest 访问令牌 (Access Token)',
        labelEn: 'Pinterest Access Token',
        placeholderZh: '输入 Pinterest 转化 API 令牌',
        placeholderEn: 'Enter Pinterest Conversions API token',
      },
      {
        key: 'ad_account_id',
        labelZh: '广告账户 ID (Ad Account ID)',
        labelEn: 'Ad Account ID',
        placeholderZh: '纯数字广告账户 ID（如 549761234567）',
        placeholderEn: 'Numeric Ad Account ID (e.g. 549761234567)',
        isNumeric: true,
      },
    ],
  },
  google_ads: {
    key: 'google_ads',
    nameZh: 'Google Ads',
    nameEn: 'Google Ads',
    subtitleZh: 'Google 广告转化标签与增强型转化配置',
    subtitleEn: 'Google Ads conversion tags and Enhanced Conversions',
    idField: 'conversion_id',
    idLabelZh: '转化 ID (Conversion ID)',
    idLabelEn: 'Conversion ID',
    idPlaceholder: 'AW-1234567890',
    idHintZh: '格式为 AW- 开头加 4–20 位数字',
    idHintEn: 'Format: AW- followed by 4–20 digits',
    supportsServerDelivery: true,
    supportsZernioRelay: true,
    supportsDirectServer: false,
    supportsTestCode: false,
    supportsTestEvent: false,
    flagField: 'enhanced_conversions_enabled',
    flagLabelZh: '启用增强型转化（Enhanced Conversions）',
    flagLabelEn: 'Enable Enhanced Conversions',
    directSecretFields: [
      {
        key: 'developer_token',
        labelZh: '开发者令牌 (Developer Token)',
        labelEn: 'Developer Token',
        placeholderZh: '输入 Google Ads 开发者令牌',
        placeholderEn: 'Enter Google Ads developer token',
      },
      {
        key: 'refresh_token',
        labelZh: '刷新令牌 (Refresh Token)',
        labelEn: 'OAuth Refresh Token',
        placeholderZh: '输入 OAuth 刷新令牌',
        placeholderEn: 'Enter OAuth refresh token',
      },
      {
        key: 'client_id',
        labelZh: '客户端 ID (Client ID)',
        labelEn: 'OAuth Client ID',
        placeholderZh: '输入 OAuth 客户端 ID',
        placeholderEn: 'Enter OAuth client ID',
      },
      {
        key: 'client_secret',
        labelZh: '客户端密钥 (Client Secret)',
        labelEn: 'OAuth Client Secret',
        placeholderZh: '输入 OAuth 客户端密钥',
        placeholderEn: 'Enter OAuth client secret',
      },
    ],
  },
  tiktok: {
    key: 'tiktok',
    nameZh: 'TikTok Pixel',
    nameEn: 'TikTok Pixel',
    subtitleZh: 'TikTok 广告像素与核心转化追踪',
    subtitleEn: 'TikTok browser pixel and core conversion tracking',
    idField: 'pixel_id',
    idLabelZh: 'TikTok 像素 ID (Pixel ID)',
    idLabelEn: 'TikTok Pixel ID',
    idPlaceholder: 'C1234567890ABCDEF',
    idHintZh: '8–32 位字母或数字像素编号',
    idHintEn: '8–32 alphanumeric characters',
    supportsServerDelivery: true,
    supportsZernioRelay: true,
    supportsDirectServer: false,
    supportsTestCode: false,
    supportsTestEvent: false,
    directSecretFields: [
      {
        key: 'access_token',
        labelZh: 'TikTok 访问令牌 (Access Token)',
        labelEn: 'TikTok Access Token',
        placeholderZh: '输入 TikTok 事件 API 令牌',
        placeholderEn: 'Enter TikTok Events API access token',
      },
    ],
  },
  clarity: {
    key: 'clarity',
    nameZh: 'Microsoft Clarity',
    nameEn: 'Microsoft Clarity',
    subtitleZh: '公开页面热力图与会话回放（支付与账号页永久禁录）',
    subtitleEn: 'Public storefront heatmaps & session replay (blocked on payment/account pages)',
    idField: 'project_id',
    idLabelZh: 'Clarity 项目 ID (Project ID)',
    idLabelEn: 'Clarity Project ID',
    idPlaceholder: 'zxe8g3qxm1',
    idHintZh: '6–20 位字母或数字项目编号',
    idHintEn: '6–20 alphanumeric characters',
    supportsServerDelivery: false,
    supportsZernioRelay: false,
    supportsDirectServer: false,
    supportsTestCode: false,
    supportsTestEvent: false,
    directSecretFields: [],
  },
  gtm_restricted: {
    key: 'gtm_restricted',
    nameZh: '受控 GTM（非支付页）',
    nameEn: 'Restricted GTM (Non-Payment)',
    subtitleZh: '仅在公开营销页面加载，结账、支付与账号路由永久屏蔽',
    subtitleEn: 'Loads on public marketing pages only; permanently blocked on checkout, payment & account pages',
    idField: 'container_id',
    idLabelZh: 'GTM 容器 ID (Container ID)',
    idLabelEn: 'GTM Container ID',
    idPlaceholder: 'GTM-XXXXXXX',
    idHintZh: '格式为 GTM- 开头加 4–20 位大写字母或数字',
    idHintEn: 'Format: GTM- followed by 4–20 uppercase letters or digits',
    supportsServerDelivery: false,
    supportsZernioRelay: false,
    supportsDirectServer: false,
    supportsTestCode: false,
    supportsTestEvent: false,
    directSecretFields: [],
  },
}

export const ZERNIO_SECRET_FIELD: SecretFieldSpec = {
  key: 'zernio_api_key',
  labelZh: 'Zernio API 密钥',
  labelEn: 'Zernio API Key',
  placeholderZh: '输入 Zernio 转发服务 API 密钥',
  placeholderEn: 'Enter Zernio relay API key',
}

export interface SiteVerificationMeta {
  name: (typeof SITE_VERIFICATION_NAMES)[number]
  platformZh: string
  platformEn: string
  placeholder: string
}

export const SITE_VERIFICATION_META: readonly SiteVerificationMeta[] = [
  {
    name: 'p:domain_verify',
    platformZh: 'Pinterest 域名验证',
    platformEn: 'Pinterest Domain Verification',
    placeholder: 'e.g. 9f8e7d6c5b4a3210...',
  },
  {
    name: 'facebook-domain-verification',
    platformZh: 'Meta / Facebook 域名验证',
    platformEn: 'Meta / Facebook Domain Verification',
    placeholder: 'e.g. abcd1234efgh5678...',
  },
  {
    name: 'google-site-verification',
    platformZh: 'Google Search Console 验证',
    platformEn: 'Google Site Verification',
    placeholder: 'e.g. google-verification-token',
  },
  {
    name: 'msvalidate.01',
    platformZh: 'Bing / Microsoft 验证',
    platformEn: 'Bing / Microsoft Verification',
    placeholder: 'e.g. 1234567890ABCDEF...',
  },
  {
    name: 'tiktok-developers-site-verification',
    platformZh: 'TikTok 开发者域名验证',
    platformEn: 'TikTok Developer Site Verification',
    placeholder: 'e.g. tiktok-verification-code',
  },
]

export const GOOGLE_ADS_LABEL_META: Record<GoogleAdsLabelKey, { zh: string; en: string }> = {
  purchase: { zh: '支付成功 (Purchase)', en: 'Purchase' },
  lead: { zh: '咨询 / 线索 (Lead)', en: 'Lead' },
  begin_checkout: { zh: '发起结账 (Begin Checkout)', en: 'Begin Checkout' },
  add_to_cart: { zh: '加入购物车 (Add to Cart)', en: 'Add to Cart' },
  sign_up: { zh: '完成注册 (Sign Up)', en: 'Sign Up' },
}

export function getChannelPublicId(channel: AdminTrackingChannel): string | null {
  if (channel.channel === 'site_verifications') return null
  const meta = TRACKING_CHANNEL_META[channel.channel]
  const cfg = channel.public_config as Record<string, unknown>
  const val = cfg?.[meta.idField]
  return typeof val === 'string' && val.trim() ? val.trim() : null
}

export function getChannelBrowserEnabled(channel: AdminTrackingChannel): boolean {
  if (channel.channel === 'site_verifications') return false
  const cfg = channel.public_config as Record<string, unknown>
  return cfg?.enabled === true
}

export function translateChannelDeliveryMode(
  mode: TrackingDeliveryMode | string,
  locale: AdminLocale
): string {
  const isEn = locale === 'en'
  switch (mode) {
    case 'disabled':
      return isEn ? 'Disabled' : '未启用'
    case 'dry_run':
      return isEn ? 'Dry Run' : '演练'
    case 'test':
      return isEn ? 'Test' : '测试'
    case 'production':
      return isEn ? 'Production' : '正式'
    default:
      return mode
  }
}

export function translateChannelDeliveryEngine(
  engine: TrackingDeliveryEngine | string,
  locale: AdminLocale
): string {
  const isEn = locale === 'en'
  switch (engine) {
    case 'direct':
      return isEn ? 'Direct' : '直连'
    case 'zernio':
      return isEn ? 'Zernio Relay' : 'Zernio 转发'
    default:
      return engine
  }
}

export interface ProductionGateSummary {
  allPassed: boolean
  failedGates: Array<{
    key: keyof AdminTrackingChannel['production_gates']
    labelZh: string
    labelEn: string
  }>
}

export function evaluateProductionGates(
  gates: AdminTrackingChannel['production_gates'] | undefined
): ProductionGateSummary {
  if (!gates) {
    return { allPassed: false, failedGates: [] }
  }
  const defs: Array<{
    key: keyof AdminTrackingChannel['production_gates']
    labelZh: string
    labelEn: string
  }> = [
    { key: 'node_env', labelZh: '生产运行环境', labelEn: 'Production runtime' },
    { key: 'business_environment', labelZh: '正式业务环境', labelEn: 'Production business environment' },
    { key: 'https_origin', labelZh: 'HTTPS 官网域名', labelEn: 'HTTPS storefront origin' },
    { key: 'allowed_host', labelZh: '受信任正式域名', labelEn: 'Allowed production domain' },
  ]
  const failedGates = defs.filter(d => !gates[d.key])
  return {
    allPassed: failedGates.length === 0,
    failedGates,
  }
}

export interface ChannelFormDraft {
  enabled: boolean
  publicId: string
  flagValue: boolean
  googleAdsLabels: Partial<Record<GoogleAdsLabelKey, string>>
  mode: TrackingDeliveryMode
  deliveryEngine: TrackingDeliveryEngine
  testEventCode: string
}

export function createChannelFormDraft(channel: AdminTrackingChannel): ChannelFormDraft {
  if (channel.channel === 'site_verifications') {
    return {
      enabled: false,
      publicId: '',
      flagValue: false,
      googleAdsLabels: {},
      mode: 'disabled',
      deliveryEngine: 'direct',
      testEventCode: '',
    }
  }
  const meta = TRACKING_CHANNEL_META[channel.channel]
  const cfg = channel.public_config as Record<string, unknown>
  const labelsRaw =
    channel.channel === 'google_ads' && cfg.labels && typeof cfg.labels === 'object'
      ? (cfg.labels as Partial<Record<GoogleAdsLabelKey, string>>)
      : {}
  return {
    enabled: cfg.enabled === true,
    publicId: typeof cfg[meta.idField] === 'string' ? (cfg[meta.idField] as string) : '',
    flagValue: meta.flagField ? cfg[meta.flagField] === true : false,
    googleAdsLabels: { ...labelsRaw },
    mode: channel.mode,
    deliveryEngine: channel.delivery_engine,
    testEventCode: channel.test_event_code ?? '',
  }
}

export function buildChannelSavePayload(
  channelKey: DisplayTrackingChannelKey,
  draft: ChannelFormDraft,
  expectedVersion: number
):
  | {
      ok: true
      payload: {
        public_config: TrackingPublicChannels[DisplayTrackingChannelKey]
        mode?: TrackingDeliveryMode
        delivery_engine?: TrackingDeliveryEngine
        test_event_code?: string | null
        expected_version: number
      }
    }
  | { ok: false; errorZh: string; errorEn: string } {
  const meta = TRACKING_CHANNEL_META[channelKey]
  const trimmedId = draft.publicId.trim()
  const rawPublic: Record<string, unknown> = {
    enabled: draft.enabled,
    [meta.idField]: trimmedId ? trimmedId : null,
  }
  if (meta.flagField) {
    rawPublic[meta.flagField] = draft.flagValue
  }
  if (channelKey === 'google_ads') {
    const cleanLabels: Partial<Record<GoogleAdsLabelKey, string>> = {}
    for (const key of GOOGLE_ADS_LABEL_KEYS) {
      const val = draft.googleAdsLabels[key]?.trim()
      if (val) cleanLabels[key] = val
    }
    rawPublic.labels = cleanLabels
  }

  let validatedPublic: TrackingPublicChannels[DisplayTrackingChannelKey]
  try {
    validatedPublic = parseTrackingPublicConfig(channelKey, rawPublic) as TrackingPublicChannels[DisplayTrackingChannelKey]
  } catch (err) {
    if (draft.enabled && !trimmedId) {
      return {
        ok: false,
        errorZh: `启用前请先填写${meta.idLabelZh}`,
        errorEn: `Please enter a valid ${meta.idLabelEn} before enabling.`,
      }
    }
    const detail = err instanceof TrackingInputError ? err.message : ''
    if (detail.includes('label')) {
      return {
        ok: false,
        errorZh: '转化标签格式无效，仅支持字母、数字、下划线和连字符（最多 128 位）',
        errorEn: 'Invalid conversion label format. Use letters, digits, underscores, or hyphens (max 128 chars).',
      }
    }
    return {
      ok: false,
      errorZh: `${meta.idLabelZh}格式无效（${meta.idHintZh}）`,
      errorEn: `Invalid ${meta.idLabelEn} (${meta.idHintEn}).`,
    }
  }

  const trimmedTestCode = draft.testEventCode.trim()
  if (meta.supportsTestCode && trimmedTestCode && !/^[\w.-]{1,128}$/.test(trimmedTestCode)) {
    return {
      ok: false,
      errorZh: '测试事件码格式无效（仅支持字母、数字、点、下划线和连字符）',
      errorEn: 'Invalid test event code format (letters, digits, dots, underscores, or hyphens only).',
    }
  }

  const payload: {
    public_config: TrackingPublicChannels[DisplayTrackingChannelKey]
    mode?: TrackingDeliveryMode
    delivery_engine?: TrackingDeliveryEngine
    test_event_code?: string | null
    expected_version: number
  } = {
    public_config: validatedPublic,
    expected_version: Number.isSafeInteger(expectedVersion) && expectedVersion >= 0 ? expectedVersion : 0,
  }

  if (meta.supportsServerDelivery) {
    payload.mode = draft.mode
    payload.delivery_engine = draft.deliveryEngine
  }
  if (meta.supportsTestCode) {
    payload.test_event_code = trimmedTestCode ? trimmedTestCode : null
  }

  return { ok: true, payload }
}

export function getRequiredSecretFields(
  channelKey: DisplayTrackingChannelKey,
  deliveryEngine: TrackingDeliveryEngine
): readonly SecretFieldSpec[] {
  const meta = TRACKING_CHANNEL_META[channelKey]
  if (!meta.supportsServerDelivery) return []
  if (deliveryEngine === 'zernio') {
    return [ZERNIO_SECRET_FIELD]
  }
  return meta.directSecretFields
}

export function buildChannelSecretPayload(
  channelKey: DisplayTrackingChannelKey,
  deliveryEngine: TrackingDeliveryEngine,
  values: Record<string, string>
):
  | { ok: true; payload: Record<string, string> }
  | { ok: false; errorZh: string; errorEn: string } {
  const fields = getRequiredSecretFields(channelKey, deliveryEngine)
  if (fields.length === 0) {
    return {
      ok: false,
      errorZh: '当前渠道不需要配置服务端密钥',
      errorEn: 'This channel does not require server credentials.',
    }
  }
  const payload: Record<string, string> = {}
  for (const field of fields) {
    const trimmed = (values[field.key] ?? '').trim()
    if (!trimmed) {
      return {
        ok: false,
        errorZh: `请填写${field.labelZh}`,
        errorEn: `Please enter ${field.labelEn}.`,
      }
    }
    if (!/^[!-~]{1,4096}$/.test(trimmed)) {
      return {
        ok: false,
        errorZh: `${field.labelZh}包含无效空格或控制字符`,
        errorEn: `${field.labelEn} contains invalid whitespace or control characters.`,
      }
    }
    if (field.isNumeric && !/^\d{1,32}$/.test(trimmed)) {
      return {
        ok: false,
        errorZh: `${field.labelZh}必须为纯数字`,
        errorEn: `${field.labelEn} must be digits only.`,
      }
    }
    payload[field.key] = trimmed
  }
  return { ok: true, payload }
}

export interface SiteVerificationEntry {
  name: string
  content: string
}

export function buildSiteVerificationsSavePayload(
  entries: readonly SiteVerificationEntry[],
  expectedVersion: number
):
  | {
      ok: true
      payload: {
        public_config: Array<{ name: string; content: string }>
        expected_version: number
      }
    }
  | { ok: false; errorZh: string; errorEn: string } {
  const normalized = entries.map(e => ({
    name: e.name.trim(),
    content: e.content.trim(),
  }))
  try {
    const validated = parseTrackingPublicConfig('site_verifications', normalized)
    return {
      ok: true,
      payload: {
        public_config: validated,
        expected_version: Number.isSafeInteger(expectedVersion) && expectedVersion >= 0 ? expectedVersion : 0,
      },
    }
  } catch {
    return {
      ok: false,
      errorZh: '域名验证标签无效：请确保平台不重复，且验证码仅含字母、数字及 + _ . / = - 字符',
      errorEn: 'Invalid verification tags: ensure platforms are unique and codes contain only letters, digits, or + _ . / = -.',
    }
  }
}

export function getChannelEditCapabilities(canManageTracking: boolean) {
  return {
    canEditChannel: canManageTracking,
    canWriteSecret: canManageTracking,
    canClearSecret: canManageTracking,
    canSendTestEvent: canManageTracking,
    canEditSiteVerifications: canManageTracking,
    isReadOnly: !canManageTracking,
  }
}
