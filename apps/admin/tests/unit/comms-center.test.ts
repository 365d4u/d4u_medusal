import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CommsTestSend, SmsChannelWrite } from '@d4u/contracts'
import type { StaffGrant, StaffSession } from '../../src/lib/admin-types.ts'
import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  canManageComms,
  canReadComms,
  getVisibleNavSections,
  resolveNavPermissions,
} from '../../src/lib/permissions.ts'
import {
  CommsApiError,
  DEFAULT_SMS_HOSTS,
  DEFAULT_ZERNIO_API_BASE_URL,
  buildInternalRecipientsWritePayload,
  buildLocalEmailReadOnlyPreview,
  buildLocalSmsPreview,
  buildSandboxedEmailSrcDoc,
  buildSmsChannelWritePayload,
  createInternalRecipientsDraft,
  createSmsChannelDraft,
  formatCommsError,
  isCarrierProtectedSuppression,
  isCommsVersionConflict,
  parseAllowedLinkHosts,
  resolveLogRouteBadge,
  resolveSmsTestRoutePreview,
  translateDeliveryErrorCode,
  translateTemplateName,
  type CommsDeliveryLogEntry,
  type InternalRecipientsRead,
  type SmsChannelRead,
} from '../../src/lib/comms-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')

function makeGrant(overrides: Partial<StaffGrant> = {}): StaffGrant {
  return {
    enabled: true,
    super_admin: false,
    pages: [],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
    ...overrides,
  }
}

function makeSession(grant: StaffGrant | null): StaffSession {
  return {
    authenticated: true,
    pending_access: false,
    grant,
    auth_provider: 'staff_iam',
    iam_profile: null,
    pages: [],
  }
}

test('BFF proxy guard strictly allowlists all 14 /admin/comms/* endpoints and blocks invalid paths/methods', () => {
  const allowedCases: Array<{ segments: string[]; method: string; expectedPath: string }> = [
    { segments: ['comms', 'overview'], method: 'GET', expectedPath: '/admin/comms/overview' },
    { segments: ['comms', 'channels'], method: 'GET', expectedPath: '/admin/comms/channels' },
    {
      segments: ['comms', 'channels', 'sms_channel'],
      method: 'PUT',
      expectedPath: '/admin/comms/channels/sms_channel',
    },
    {
      segments: ['comms', 'channels', 'internal_recipients'],
      method: 'PUT',
      expectedPath: '/admin/comms/channels/internal_recipients',
    },
    { segments: ['comms', 'templates'], method: 'GET', expectedPath: '/admin/comms/templates' },
    {
      segments: ['comms', 'templates', 'email', 'invoice'],
      method: 'GET',
      expectedPath: '/admin/comms/templates/email/invoice',
    },
    {
      segments: ['comms', 'templates', 'sms', 'sms_order_shipped'],
      method: 'PUT',
      expectedPath: '/admin/comms/templates/sms/sms_order_shipped',
    },
    {
      segments: ['comms', 'templates', 'email', 'invoice', 'reset'],
      method: 'POST',
      expectedPath: '/admin/comms/templates/email/invoice/reset',
    },
    {
      segments: ['comms', 'templates', 'email', 'invoice', 'preview'],
      method: 'POST',
      expectedPath: '/admin/comms/templates/email/invoice/preview',
    },
    { segments: ['comms', 'test-send'], method: 'POST', expectedPath: '/admin/comms/test-send' },
    { segments: ['comms', 'logs'], method: 'GET', expectedPath: '/admin/comms/logs' },
    {
      segments: ['comms', 'logs', '11111111-2222-3333-4444-555555555555', 'retry'],
      method: 'POST',
      expectedPath: '/admin/comms/logs/11111111-2222-3333-4444-555555555555/retry',
    },
    {
      segments: ['comms', 'sms-suppressions'],
      method: 'GET',
      expectedPath: '/admin/comms/sms-suppressions',
    },
    {
      segments: ['comms', 'sms-suppressions'],
      method: 'POST',
      expectedPath: '/admin/comms/sms-suppressions',
    },
    {
      segments: ['comms', 'sms-suppressions', '+14155550199'],
      method: 'DELETE',
      expectedPath: '/admin/comms/sms-suppressions/%2B14155550199',
    },
  ]

  for (const c of allowedCases) {
    const segRes = validateAdminProxySegments(c.segments, c.method)
    assert.equal(segRes.ok, true, `Expected segments ${c.segments.join('/')} to pass`)
    if (segRes.ok) {
      assert.equal(segRes.adminPath, c.expectedPath)
      const methodRes = validateAdminProxyMethod(segRes.prefix, segRes.adminPath, c.method)
      assert.equal(methodRes.ok, true, `Expected ${c.method} ${segRes.adminPath} to pass`)
    }
  }

  // Rejected paths
  const blockedSegments: string[][] = [
    ['comms'],
    ['comms', 'channels', 'smtp_secret'],
    ['comms', 'templates', 'whatsapp', 'invoice'],
    ['comms', 'templates', 'email', 'INVALID-KEY'],
    ['comms', 'logs', 'not-a-uuid', 'retry'],
    ['comms', 'sms-suppressions', '4155550199'],
    ['comms', 'sms-suppressions', '+14155550199', 'extra'],
    ['comms', 'unknown'],
  ]
  for (const segs of blockedSegments) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, false, `Expected ${segs.join('/')} to be blocked`)
  }

  // Rejected methods
  const blockedMethods: Array<{ segments: string[]; method: string }> = [
    { segments: ['comms', 'overview'], method: 'POST' },
    { segments: ['comms', 'channels', 'sms_channel'], method: 'POST' },
    { segments: ['comms', 'templates', 'email', 'invoice'], method: 'DELETE' },
    { segments: ['comms', 'templates', 'email', 'invoice', 'preview'], method: 'GET' },
    { segments: ['comms', 'test-send'], method: 'GET' },
    { segments: ['comms', 'sms-suppressions', '+14155550199'], method: 'POST' },
  ]
  for (const c of blockedMethods) {
    const segRes = validateAdminProxySegments(c.segments, c.method)
    assert.equal(segRes.ok, true)
    if (segRes.ok) {
      const mRes = validateAdminProxyMethod(segRes.prefix, segRes.adminPath, c.method)
      assert.equal(mRes.ok, false, `Expected ${c.method} ${segRes.adminPath} to be 405`)
      if (!mRes.ok) assert.equal(mRes.status, 405)
    }
  }
})

test('Comms RBAC reuses email-log (read-only) and email-manage (read/write) without adding new permission codes', () => {
  const superAdmin = makeGrant({ super_admin: true })
  const emailManager = makeGrant({ pages: ['email-manage'] })
  const emailLogOnly = makeGrant({ pages: ['email-log'] })
  const storeSettingsOnly = makeGrant({ pages: ['store-settings', 'store-settings-edit'] })
  const financeOnly = makeGrant({ custom_order_role: 'finance', pages: ['orders'] })
  const disabledGrant = makeGrant({ enabled: false, pages: ['email-manage', 'email-log'] })

  assert.equal(canReadComms(superAdmin), true)
  assert.equal(canManageComms(superAdmin), true)

  assert.equal(canReadComms(emailManager), true)
  assert.equal(canManageComms(emailManager), true)
  assert.equal(resolveNavPermissions(emailManager).canAccessComms, true)
  assert.equal(resolveNavPermissions(emailManager).canManageEmail, true)

  // email-log only: can read, CANNOT manage
  assert.equal(canReadComms(emailLogOnly), true)
  assert.equal(canReadComms(makeSession(emailLogOnly)), true)
  assert.equal(canManageComms(emailLogOnly), false)
  assert.equal(canManageComms(makeSession(emailLogOnly)), false)
  assert.equal(resolveNavPermissions(emailLogOnly).canAccessComms, true)
  assert.equal(resolveNavPermissions(emailLogOnly).canManageEmail, false)
  assert.ok(getVisibleNavSections(emailLogOnly).includes('settings'))

  // Store settings / finance / disabled cannot access Comms Center
  assert.equal(canReadComms(storeSettingsOnly), false)
  assert.equal(canManageComms(storeSettingsOnly), false)
  assert.equal(canReadComms(financeOnly), false)
  assert.equal(canReadComms(disabledGrant), false)
  assert.equal(canManageComms(disabledGrant), false)
})

test('SMS channel payload builder preserves secrets when blank, blocks masked echoes, and clears only on explicit clear', () => {
  const existing: SmsChannelRead = {
    version: 3,
    provider_mode: 'telnyx',
    from_number: '+18005550100',
    messaging_profile_id: 'prof_123',
    campaign_id: 'camp_456',
    us_ca_only: true,
    allowed_link_hosts: ['www.365d4u.com', 's.365d4u.com'],
    webhook_enabled: true,
    crm_api_base_url: 'https://crm.365d4u.com',
    crm_token_url: 'https://crm.365d4u.com/auth/token',
    crm_client_id: 'client_web',
    zernio_api_base_url: DEFAULT_ZERNIO_API_BASE_URL,
    zernio_account_id: 'acc_zernio_1',
    routing_policy: {
      default_provider: 'telnyx',
      default_channel_account_id: 'acc_tel_default',
      fallback_provider: 'zernio',
      fallback_channel_account_id: 'acc_zer_fb',
      template_overrides: {
        sms_order_shipped: {
          provider: 'zernio',
          channel_account_id: 'acc_zer_ship',
          fallback_provider: null,
        },
      },
    },
    has_api_key: true,
    api_key_masked: '••••9a2f',
    has_webhook_secret: true,
    has_crm_client_secret: true,
    crm_client_secret_masked: '••••cs01',
    has_crm_bearer_token: true,
    crm_bearer_token_masked: '••••bt02',
    has_crm_webhook_secret: true,
    crm_webhook_secret_masked: '••••wh03',
    has_zernio_api_key: true,
    zernio_api_key_masked: '••••zk04',
    updated_at: '2026-12-28T00:00:00.000Z',
    updated_by: 'usr_1',
  }

  // Blank secret inputs -> ALL 6 secrets OMITTED so existing secrets are preserved
  const draftKeep = createSmsChannelDraft(existing)
  const payloadKeep = buildSmsChannelWritePayload(draftKeep, existing.version)
  for (const key of [
    'api_key',
    'webhook_secret',
    'crm_client_secret',
    'crm_bearer_token',
    'crm_webhook_secret',
    'zernio_api_key',
  ]) {
    assert.equal(key in payloadKeep, false, `Expected ${key} to be omitted when blank`)
  }
  assert.equal(payloadKeep.version, 3)
  assert.equal(payloadKeep.webhook_enabled, true)
  const parsedKeep = SmsChannelWrite.parse(payloadKeep)
  assert.equal(parsedKeep.routing_policy.default_provider, 'telnyx')
  assert.equal(parsedKeep.routing_policy.fallback_provider, 'zernio')
  assert.equal(
    parsedKeep.routing_policy.template_overrides.sms_order_shipped?.fallback_provider,
    null
  )

  // Masked value typed/pasted -> ignored (never echoed back as raw secret)
  const draftMasked = {
    ...draftKeep,
    api_key_input: '••••9a2f',
    webhook_secret_input: '••••abcd',
    crm_client_secret_input: '••••cs01',
    crm_bearer_token_input: '••••bt02',
    crm_webhook_secret_input: '••••wh03',
    zernio_api_key_input: '••••zk04',
  }
  const payloadMasked = buildSmsChannelWritePayload(draftMasked, 3)
  for (const key of [
    'api_key',
    'webhook_secret',
    'crm_client_secret',
    'crm_bearer_token',
    'crm_webhook_secret',
    'zernio_api_key',
  ]) {
    assert.equal(key in payloadMasked, false, `Expected masked ${key} not to be echoed`)
  }

  // Explicit clear -> sends null for all selected secrets
  const draftClear = {
    ...draftKeep,
    clear_api_key: true,
    clear_webhook_secret: true,
    clear_crm_client_secret: true,
    clear_crm_bearer_token: true,
    clear_crm_webhook_secret: true,
    clear_zernio_api_key: true,
  }
  const payloadClear = buildSmsChannelWritePayload(draftClear, 3)
  assert.equal(payloadClear.api_key, null)
  assert.equal(payloadClear.webhook_secret, null)
  assert.equal(payloadClear.crm_client_secret, null)
  assert.equal(payloadClear.crm_bearer_token, null)
  assert.equal(payloadClear.crm_webhook_secret, null)
  assert.equal(payloadClear.zernio_api_key, null)
  assert.doesNotThrow(() => SmsChannelWrite.parse(payloadClear))

  // CRM Outbox mode with routing policy + per-template inherit/none/explicit fallback + Zernio default URL
  const draftCrm = {
    ...draftKeep,
    provider_mode: 'crm_gateway' as const,
    crm_api_base_url: 'https://crm.365d4u.com',
    crm_token_url: '',
    crm_bearer_token_input: 'crm_bearer_token_9999',
    zernio_api_base_url: '',
    routing_default_provider: 'zernio' as const,
    routing_default_channel_account_id: 'acc_zer_main',
    routing_fallback_enabled: true,
    routing_fallback_provider: 'telnyx' as const,
    routing_fallback_channel_account_id: 'acc_tel_backup',
    routing_template_overrides: {
      sms_order_shipped: {
        mode: 'telnyx' as const,
        channel_account_id: 'acc_tel_ship',
        fallback_mode: 'none' as const,
        fallback_channel_account_id: '',
      },
      sms_order_delivered: {
        mode: 'zernio' as const,
        channel_account_id: '',
        fallback_mode: 'inherit' as const,
        fallback_channel_account_id: '',
      },
      sms_customer_support_reply: {
        mode: 'telnyx' as const,
        channel_account_id: 'acc_tel_cs',
        fallback_mode: 'zernio' as const,
        fallback_channel_account_id: 'acc_zer_cs_fb',
      },
      sms_custom_update: {
        mode: 'default' as const,
        channel_account_id: 'ignored_when_default',
        fallback_mode: 'inherit' as const,
        fallback_channel_account_id: '',
      },
    },
  }
  const payloadCrm = buildSmsChannelWritePayload(draftCrm, 4)
  const parsedCrm = SmsChannelWrite.parse(payloadCrm)
  assert.equal(parsedCrm.provider_mode, 'crm_gateway')
  assert.equal(parsedCrm.crm_token_url, null)
  assert.equal(parsedCrm.crm_bearer_token, 'crm_bearer_token_9999')
  assert.equal(parsedCrm.zernio_api_base_url, DEFAULT_ZERNIO_API_BASE_URL)
  assert.equal(parsedCrm.webhook_enabled, false)
  assert.deepEqual(parsedCrm.routing_policy, {
    default_provider: 'zernio',
    default_channel_account_id: 'acc_zer_main',
    fallback_provider: 'telnyx',
    fallback_channel_account_id: 'acc_tel_backup',
    template_overrides: {
      sms_order_shipped: {
        provider: 'telnyx',
        channel_account_id: 'acc_tel_ship',
        fallback_provider: null,
      },
      sms_order_delivered: {
        provider: 'zernio',
      },
      sms_customer_support_reply: {
        provider: 'telnyx',
        channel_account_id: 'acc_tel_cs',
        fallback_provider: 'zernio',
        fallback_channel_account_id: 'acc_zer_cs_fb',
      },
    },
  })

  // Explicit replacement + mode switch away from telnyx disables webhook_enabled
  const draftReplace = {
    ...draftKeep,
    provider_mode: 'dry_run' as const,
    api_key_input: 'KEY019999_new_secret',
    allowed_link_hosts_text: 'https://www.365d4u.com/path\nS.365D4U.COM',
  }
  const payloadReplace = buildSmsChannelWritePayload(draftReplace, 4)
  assert.equal(payloadReplace.api_key, 'KEY019999_new_secret')
  assert.equal(payloadReplace.webhook_enabled, false)
  assert.deepEqual(payloadReplace.allowed_link_hosts, ['www.365d4u.com', 's.365d4u.com'])
  assert.deepEqual(parseAllowedLinkHosts('www.365d4u.com, 365d4u.com\nwww.365d4u.com'), [
    'www.365d4u.com',
    '365d4u.com',
  ])
})

test('SMS test route preview and Tab 3 delivery log route badges align with Stage 1 routing & meta_json', () => {
  const policy = {
    default_provider: 'telnyx' as const,
    default_channel_account_id: 'acc_tel_main',
    fallback_provider: 'zernio' as const,
    fallback_channel_account_id: 'acc_zer_fb',
    template_overrides: {
      sms_order_shipped: {
        provider: 'zernio' as const,
        channel_account_id: 'acc_zer_ship',
        fallback_provider: null,
      },
    },
  }

  // Global policy route
  assert.deepEqual(resolveSmsTestRoutePreview('crm_gateway', policy, 'sms_custom_update'), {
    primaryProvider: 'telnyx',
    primaryAccountId: 'acc_tel_main',
    fallbackProvider: 'zernio',
    fallbackAccountId: 'acc_zer_fb',
    source: 'global_policy',
  })

  // Template override disables fallback
  assert.deepEqual(resolveSmsTestRoutePreview('crm_gateway', policy, 'sms_order_shipped'), {
    primaryProvider: 'zernio',
    primaryAccountId: 'acc_zer_ship',
    fallbackProvider: null,
    fallbackAccountId: null,
    source: 'template_override',
  })

  // Explicit single-provider override probes only that provider with no fallback
  assert.deepEqual(
    resolveSmsTestRoutePreview('crm_gateway', policy, 'sms_order_shipped', 'telnyx'),
    {
      primaryProvider: 'telnyx',
      primaryAccountId: 'acc_tel_main',
      fallbackProvider: null,
      fallbackAccountId: null,
      source: 'override',
    }
  )

  // Contract validates SMS test send with provider_override
  assert.equal(
    CommsTestSend.parse({
      channel: 'sms',
      template_key: 'sms_order_shipped',
      recipient: '+14155550199',
      dry_run: true,
      provider_override: 'zernio',
    }).channel,
    'sms'
  )

  // Tab 3 log badges: CRM + failover meta_json, CRM primary meta_json, direct Zernio, email
  const baseLog: CommsDeliveryLogEntry = {
    id: '11111111-1111-4111-8111-111111111111',
    channel: 'sms',
    template_key: 'sms_order_shipped',
    recipient_masked: '+1***0199',
    order_no: '200101',
    provider: 'crm_gateway',
    provider_message_id: 'msg_1',
    status: 'delivered',
    error_code: null,
    error_message: null,
    segment_count: 1,
    is_test: false,
    created_at: '2026-12-28T05:00:00.000Z',
    updated_at: '2026-12-28T05:00:00.000Z',
    can_retry: false,
  }

  const fbBadge = resolveLogRouteBadge(
    {
      ...baseLog,
      meta_json: {
        via: 'crm_gateway',
        provider: 'zernio',
        primaryProvider: 'telnyx',
        fallbackReason: 'provider_unavailable',
      },
    },
    'zh-CN'
  )
  assert.equal(fbBadge?.label, 'CRM · Zernio')
  assert.equal(fbBadge?.isFallback, true)
  assert.equal(fbBadge?.fallbackLabel, '已回退')

  const primaryBadge = resolveLogRouteBadge(
    {
      ...baseLog,
      meta_json: { via: 'crm_gateway', provider: 'telnyx', primaryProvider: 'telnyx' },
    },
    'en'
  )
  assert.equal(primaryBadge?.label, 'CRM · Telnyx')
  assert.equal(primaryBadge?.isFallback, false)

  const directZernioBadge = resolveLogRouteBadge({ ...baseLog, provider: 'zernio' }, 'zh-CN')
  assert.equal(directZernioBadge?.label, 'Zernio')
  assert.equal(directZernioBadge?.isFallback, false)

  assert.equal(
    resolveLogRouteBadge({ ...baseLog, channel: 'email', provider: 'smtp' }, 'zh-CN'),
    null
  )
})

test('Internal recipients payload builder normalizes comma/newline email lists and preserves blank defaults', () => {
  const existing: InternalRecipientsRead = {
    version: 2,
    payment_internal: { production: ['ops@365d4u.com'], test: [] },
    invoice_copy: { production: [], test: ['qa@365d4u.com'] },
    payment_hold: { production: [], test: [] },
    klarna_alert: { production: [], test: [] },
    updated_at: null,
    updated_by: null,
  }
  const draft = createInternalRecipientsDraft(existing)
  draft.payment_internal.production = 'OPS@365D4U.COM, finance@365d4u.com; ops@365d4u.com'
  draft.invoice_copy.test = ''
  const payload = buildInternalRecipientsWritePayload(draft, 2)
  assert.equal(payload.version, 2)
  assert.deepEqual(payload.payment_internal.production, ['ops@365d4u.com', 'finance@365d4u.com'])
  assert.deepEqual(payload.invoice_copy.test, [])
})

test('SMS local preview & compliance detects GSM-7 vs UCS-2 segments, embedded phones (red), and unapproved hosts (yellow)', () => {
  // Clean GSM-7 1 segment
  const clean = buildLocalSmsPreview(
    '365D4U: Your order has shipped. Track it here: {{TRACKING_URL}} Reply STOP to opt out.',
    DEFAULT_SMS_HOSTS,
    'sms_order_shipped'
  )
  assert.equal(clean.analysis.encoding, 'GSM-7')
  assert.equal(clean.analysis.segment_count, 1)
  assert.equal(clean.analysis.embedded_phone, false)
  assert.deepEqual(clean.analysis.errors, [])
  assert.deepEqual(clean.analysis.warnings, [])
  assert.equal(clean.missingTrackingUrl, false)

  // Chinese / emoji triggers UCS-2 70/67 billing
  const chinese = buildLocalSmsPreview(
    '365D4U 客服通知：您的定制订单已有最新进展，请前往官网查看详情，如有需要请直接回复此短信。回复 STOP 退订。更多定制工艺细节已同步至您的个人账户页面中。',
    DEFAULT_SMS_HOSTS,
    'sms_custom_update'
  )
  assert.equal(chinese.analysis.encoding, 'UCS-2')
  assert.ok(chinese.analysis.segment_count >= 2)

  // Embedded phone -> RED error
  const withPhone = buildLocalSmsPreview(
    '365D4U: Please call 415-555-0199 for order support. Reply STOP to opt out.',
    DEFAULT_SMS_HOSTS,
    'sms_custom_update'
  )
  assert.equal(withPhone.analysis.embedded_phone, true)
  assert.ok(withPhone.analysis.errors.includes('embedded_phone_not_allowed'))

  // Unapproved external host -> YELLOW warning
  const withBadHost = buildLocalSmsPreview(
    '365D4U: View details at https://untrusted-shortener.example/abc Reply STOP to opt out.',
    DEFAULT_SMS_HOSTS,
    'sms_custom_update'
  )
  assert.ok(withBadHost.analysis.warnings.includes('unapproved_link_host'))
  assert.deepEqual(withBadHost.analysis.unapproved_hosts, ['untrusted-shortener.example'])

  // Shipped SMS missing {{TRACKING_URL}}
  const missingTrack = buildLocalSmsPreview(
    '365D4U: Your order has shipped. Reply STOP to opt out.',
    DEFAULT_SMS_HOSTS,
    'sms_order_shipped'
  )
  assert.equal(missingTrack.missingTrackingUrl, true)
})

test('Email delivery reasons use business language for current and historical codes', () => {
  for (const [code, reason] of Object.entries({
    smtp_connect_jitter: '网络连接中断',
    smtp_connect_timeout: '邮件服务响应超时',
    smtp_temp_rejected: '邮件服务商暂时繁忙',
    smtp_rejected_550: '拒收或已达到发信限额',
    smtp_auth_failed: '发信邮箱认证异常',
    smtp_not_configured: '发信通道尚未配置',
    smtp_failed: '发信未完成',
    DELIVERY_FAILED: '发信未完成',
    smtp_unconfirmed: '请先核对发信记录',
  })) {
    const zh = translateDeliveryErrorCode(code, 'zh-CN')!
    assert.ok(zh.includes(reason), zh)
    assert.doesNotMatch(zh, /[A-Za-z_]|将自动重试/)
    assert.doesNotMatch(translateDeliveryErrorCode(code, 'en')!, /smtp_|DELIVERY_FAILED/)
  }
  assert.equal(translateDeliveryErrorCode(null, 'zh-CN'), null)
  assert.doesNotMatch(translateDeliveryErrorCode('ESOCKET private@example.test', 'zh-CN')!, /ESOCKET|private/)
})

test('Read-only local email preview & error formatting work cleanly in ZH and EN', () => {
  const localPreview = buildLocalEmailReadOnlyPreview(
    {
      template_key: 'invoice',
      name: 'Invoice / payment link',
      subject: 'Invoice #{{ORDER_ID}}',
      body_html: '<p>Amount {{PRICE}}</p>',
      use_brand_layout: true,
    },
    'zh-CN'
  )
  assert.equal(localPreview.subject, 'Invoice #200001')
  assert.match(localPreview.html, /365D4U/)
  assert.match(localPreview.html, /\$100\.00/)

  const srcDoc = buildSandboxedEmailSrcDoc(localPreview.html, 'dark')
  assert.match(srcDoc, /Content-Security-Policy/)
  assert.match(srcDoc, /#121214/)

  const conflictErr = new CommsApiError(409, 'HTTP 409', { code: 'version_conflict' })
  assert.equal(isCommsVersionConflict(conflictErr), true)
  assert.match(formatCommsError(conflictErr, 'zh-CN'), /刷新/)
  assert.match(formatCommsError(conflictErr, 'en'), /Refresh/)

  assert.equal(isCarrierProtectedSuppression('stop'), true)
  assert.equal(isCarrierProtectedSuppression('carrier_opt_out'), true)
  assert.equal(isCarrierProtectedSuppression('admin_block'), false)
  assert.match(
    formatCommsError(new CommsApiError(409, 'HTTP 409', { code: 'admin_block_required' }), 'zh-CN'),
    /START/
  )
})

test('Static UI guardrails: Comms Center files contain zero backdrop-blur and zero forbidden engineering jargon', () => {
  const files = [
    'app/(console)/settings/comms/page.tsx',
    'app/(console)/settings/store/page.tsx',
    'components/settings/comms/comms-center-workbench.tsx',
    'components/settings/comms/comms-templates-tab.tsx',
    'components/settings/comms/comms-channels-tab.tsx',
    'components/settings/comms/comms-logs-tab.tsx',
    'components/settings/comms/comms-test-send-dialog.tsx',
  ]

  const forbiddenJargon =
    /\b(?:JSONB|AES-256|Graphile|BFF|R2|Webhook Secret|Ed25519|OAuth2|HMAC|client_credentials)\b/i

  for (const rel of files) {
    const full = path.join(ADMIN_SRC_DIR, rel)
    const src = readFileSync(full, 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(src),
      false,
      `${rel} must not use backdrop-blur or backdrop-filter`
    )
    assert.equal(
      forbiddenJargon.test(src),
      false,
      `${rel} must not expose forbidden engineering jargon`
    )
  }

  // Verify /settings/store no longer duplicates Email Templates / Email Log tab and redirects legacy bookmarks
  const storePageSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'app/(console)/settings/store/page.tsx'),
    'utf8'
  )
  assert.equal(/EmailTemplatesPanel|EmailLogPanel|store-tab-email/.test(storePageSrc), false)
  assert.match(storePageSrc, /\/settings\/comms/)
})

test('Comms Center supports order_progress_notice template translation, error copy, and read-only preview', () => {
  assert.equal(
    translateTemplateName('order_progress_notice', 'Order progress notice', 'zh-CN'),
    '订单阶段进度通知'
  )
  assert.equal(
    translateTemplateName('order_progress_notice', 'Order progress notice', 'en'),
    'Order Progress Notice'
  )

  const errZh = formatCommsError(
    new CommsApiError(400, 'HTTP 400', { code: 'notice_content_required' }),
    'zh-CN'
  )
  assert.match(errZh, /\{\{CONTENT\}\}/)
  assert.match(errZh, /\{\{TEXT\}\}/)

  const preview = buildLocalEmailReadOnlyPreview(
    {
      template_key: 'order_progress_notice',
      name: 'Order progress notice',
      subject: '{{SUBJECT}}',
      body_html: '{{CONTENT}}',
      use_brand_layout: true,
    },
    'zh-CN'
  )
  assert.equal(preview.subject, '订单阶段进度通知')
  assert.match(preview.html, /#200001/)
  assert.match(preview.html, /Open Live Chat/)

  const templatesTabSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'components/settings/comms/comms-templates-tab.tsx'),
    'utf8'
  )
  assert.equal(templatesTabSrc.includes('comms-order-progress-notice-hint'), true)
})
