import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AdminApiError } from '../../src/lib/api-client.ts'
import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  formatPhase3Error,
  parseTrackingOverviewStrict,
} from '../../src/lib/phase3-api.ts'
import {
  DISPLAY_TRACKING_CHANNELS,
  buildChannelSavePayload,
  buildChannelSecretPayload,
  buildSiteVerificationsSavePayload,
  createChannelFormDraft,
  evaluateProductionGates,
  getChannelEditCapabilities,
  type AdminTrackingChannel,
} from '../../src/lib/tracking-channels.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(__dirname, '../../src')

function makeChannel(overrides: Partial<AdminTrackingChannel> = {}): AdminTrackingChannel {
  return {
    channel: 'meta',
    public_config: { enabled: false, pixel_id: null, advanced_matching_enabled: false },
    delivery_engine: 'direct',
    mode: 'disabled',
    test_event_code: null,
    version: 0,
    has_secret: false,
    secret_hint: null,
    stats_24h: { sent: 0, failed: 0, rate: null, p95_ms: null, last_error: null },
    production_gates: {
      node_env: false,
      business_environment: false,
      https_origin: true,
      allowed_host: false,
    },
    ...overrides,
  }
}

test('Admin BFF proxy guard allows all Wave 1A tracking channel routes & rejects invalid paths/methods', () => {
  const validCases: Array<[string[], string]> = [
    [['tracking', 'schema'], 'GET'],
    [['tracking', 'audit'], 'GET'],
    [['tracking', 'rules'], 'GET'],
    [['tracking', 'rules'], 'PUT'],
    [['tracking', 'rules', 'validate'], 'POST'],
    [['tracking', 'rules', 'preview'], 'POST'],
    [['tracking', 'rules', 'publish'], 'POST'],
    [['tracking', 'rules', 'rollback'], 'POST'],
    [['tracking', 'channels'], 'GET'],
    [['tracking', 'channels', 'meta'], 'PUT'],
    [['tracking', 'channels', 'pinterest'], 'PUT'],
    [['tracking', 'channels', 'site_verifications'], 'PUT'],
    [['tracking', 'channels', 'meta', 'secret'], 'PUT'],
    [['tracking', 'channels', 'pinterest', 'secret'], 'PUT'],
    [['tracking', 'channels', 'meta', 'test-event'], 'POST'],
    [['tracking', 'channels', 'pinterest', 'test-event'], 'POST'],
    [['tracking', 'channels', 'ga4', 'test-event'], 'POST'],
  ]

  for (const [segments, method] of validCases) {
    const segRes = validateAdminProxySegments(segments, method)
    assert.equal(segRes.ok, true, `Expected segment OK: ${segments.join('/')}`)
    if (segRes.ok) {
      const methodRes = validateAdminProxyMethod(segRes.prefix, segRes.adminPath, method)
      assert.equal(methodRes.ok, true, `Expected method OK: ${method} ${segRes.adminPath}`)
    }
  }

  for (const path of ['schema', 'audit', 'rules', 'rules/preview', 'rules/validate', 'rules/publish', 'rules/rollback']) {
    const wrong = path.includes('/') ? 'GET' : 'POST'
    assert.equal(validateAdminProxyMethod('tracking', '/admin/tracking/' + path, wrong).ok, false)
  }
  assert.equal(validateAdminProxySegments(['tracking', 'rules', 'unknown'], 'POST').ok, false)
  assert.equal(validateAdminProxySegments(['tracking', 'rules', 'publish', 'extra'], 'POST').ok, false)
  // Unsupported channel for test-event is blocked
  const badTestChannel = validateAdminProxySegments(['tracking', 'channels', 'tiktok', 'test-event'], 'POST')
  assert.equal(badTestChannel.ok, false)

  // Wrong HTTP method on channels/:channel is blocked with 405
  const seg = validateAdminProxySegments(['tracking', 'channels', 'meta'], 'DELETE')
  assert.equal(seg.ok, true)
  if (seg.ok) {
    const methodRes = validateAdminProxyMethod(seg.prefix, seg.adminPath, 'DELETE')
    assert.equal(methodRes.ok, false)
    if (!methodRes.ok) assert.equal(methodRes.status, 405)
  }
})

test('Channel form payload carries expected_version (0 for first save), clears test_event_code with null, and validates IDs', () => {
  const unconfiguredMeta = makeChannel({ channel: 'meta', version: 0 })
  const draft = createChannelFormDraft(unconfiguredMeta)
  assert.equal(draft.enabled, false)
  assert.equal(draft.publicId, '')

  // Enabling without an ID fails cleanly with bilingual messages
  const missingId = buildChannelSavePayload('meta', { ...draft, enabled: true }, 0)
  assert.equal(missingId.ok, false)
  if (!missingId.ok) {
    assert.ok(missingId.errorZh.length > 0)
    assert.ok(missingId.errorEn.length > 0)
  }

  // Valid first-time Meta config carries expected_version: 0 and explicit test_event_code: null when blank
  const validMeta = buildChannelSavePayload(
    'meta',
    {
      ...draft,
      enabled: true,
      publicId: '123456789012345',
      flagValue: true,
      mode: 'test',
      deliveryEngine: 'direct',
      testEventCode: '  ',
    },
    0
  )
  assert.equal(validMeta.ok, true)
  if (validMeta.ok) {
    assert.equal(validMeta.payload.expected_version, 0)
    assert.equal(validMeta.payload.test_event_code, null)
    assert.equal(validMeta.payload.mode, 'test')
    assert.equal(validMeta.payload.delivery_engine, 'direct')
    assert.deepEqual(validMeta.payload.public_config, {
      enabled: true,
      pixel_id: '123456789012345',
      advanced_matching_enabled: true,
    })
  }

  // Google Ads labels & existing version
  const gadsValid = buildChannelSavePayload(
    'google_ads',
    {
      enabled: true,
      publicId: 'AW-1234567890',
      flagValue: true,
      googleAdsLabels: { purchase: 'Pur_123', lead: 'Lead_456', add_to_cart: '' },
      mode: 'dry_run',
      deliveryEngine: 'zernio',
      testEventCode: '',
    },
    4
  )
  assert.equal(gadsValid.ok, true)
  if (gadsValid.ok) {
    assert.equal(gadsValid.payload.expected_version, 4)
    assert.deepEqual(gadsValid.payload.public_config, {
      enabled: true,
      conversion_id: 'AW-1234567890',
      enhanced_conversions_enabled: true,
      labels: { purchase: 'Pur_123', lead: 'Lead_456' },
    })
  }

  // Restricted GTM rejects invalid container ID
  const badGtm = buildChannelSavePayload(
    'gtm_restricted',
    {
      enabled: true,
      publicId: 'BAD-ID',
      flagValue: false,
      googleAdsLabels: {},
      mode: 'disabled',
      deliveryEngine: 'direct',
      testEventCode: '',
    },
    0
  )
  assert.equal(badGtm.ok, false)
})

test('Secret payload builder validates direct vs Zernio fields including numeric Pinterest ad_account_id', () => {
  // Pinterest direct requires both access_token and numeric ad_account_id
  const pinMissingAccount = buildChannelSecretPayload('pinterest', 'direct', {
    access_token: 'pina_secret_123',
    ad_account_id: 'not-numeric',
  })
  assert.equal(pinMissingAccount.ok, false)

  const pinOk = buildChannelSecretPayload('pinterest', 'direct', {
    access_token: 'pina_secret_123',
    ad_account_id: '549761234567',
  })
  assert.equal(pinOk.ok, true)
  if (pinOk.ok) {
    assert.deepEqual(pinOk.payload, {
      access_token: 'pina_secret_123',
      ad_account_id: '549761234567',
    })
  }

  // Relay mode requires zernio_api_key
  const relayOk = buildChannelSecretPayload('meta', 'zernio', {
    zernio_api_key: 'zk_live_abc123',
  })
  assert.equal(relayOk.ok, true)
  if (relayOk.ok) {
    assert.deepEqual(relayOk.payload, { zernio_api_key: 'zk_live_abc123' })
  }

  // Browser-only channels reject secret writes
  const claritySecret = buildChannelSecretPayload('clarity', 'direct', { access_token: 'x' })
  assert.equal(claritySecret.ok, false)
})

test('Site verifications builder validates allowlist, rejects HTML injection & duplicates, and preserves expected_version', () => {
  const ok = buildSiteVerificationsSavePayload(
    [
      { name: 'p:domain_verify', content: '9f8e7d6c5b4a' },
      { name: 'facebook-domain-verification', content: 'abcd1234efgh' },
    ],
    2
  )
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.payload.expected_version, 2)
    assert.equal(ok.payload.public_config.length, 2)
  }

  const xss = buildSiteVerificationsSavePayload(
    [{ name: 'google-site-verification', content: '"><script>alert(1)</script>' }],
    0
  )
  assert.equal(xss.ok, false)

  const dup = buildSiteVerificationsSavePayload(
    [
      { name: 'msvalidate.01', content: 'AAA111' },
      { name: 'msvalidate.01', content: 'BBB222' },
    ],
    0
  )
  assert.equal(dup.ok, false)
})

test('Read-only permission gating, production gates, error codes, and UI hygiene (zero backdrop-blur & zero internal tech jargon)', () => {
  const readonly = getChannelEditCapabilities(false)
  assert.equal(readonly.isReadOnly, true)
  assert.equal(readonly.canEditChannel, false)
  assert.equal(readonly.canWriteSecret, false)
  assert.equal(readonly.canClearSecret, false)
  assert.equal(readonly.canSendTestEvent, false)
  assert.equal(readonly.canEditSiteVerifications, false)

  const manager = getChannelEditCapabilities(true)
  assert.equal(manager.isReadOnly, false)
  assert.equal(manager.canEditChannel, true)
  assert.equal(manager.canWriteSecret, true)
  assert.equal(manager.canSendTestEvent, true)

  assert.equal(DISPLAY_TRACKING_CHANNELS.length, 7)

  const gates = evaluateProductionGates({
    node_env: true,
    business_environment: false,
    https_origin: true,
    allowed_host: false,
  })
  assert.equal(gates.allPassed, false)
  assert.equal(gates.failedGates.length, 2)

  // Bilingual 409 & 403 error messages
  const conflictZh = formatPhase3Error(new AdminApiError(409, 'Conflict', 'TRACKING_VERSION_CONFLICT'), 'zh-CN')
  const conflictEn = formatPhase3Error(new AdminApiError(409, 'Conflict', 'TRACKING_VERSION_CONFLICT'), 'en')
  assert.match(conflictZh, /更新/)
  assert.match(conflictEn, /Reload/i)

  const httpsEn = formatPhase3Error(new AdminApiError(403, 'HTTPS', 'HTTPS_REQUIRED'), 'en')
  assert.match(httpsEn, /HTTPS/)

  // Overview parser accepts direct meta_capi & pinterest_capi cards from Track A1
  const parsedOverview = parseTrackingOverviewStrict({
    mode: 'test',
    enabled_adapters: ['meta_capi', 'pinterest_capi'],
    counts: { pending: 0, sent: 1, partial_failed: 0, failed: 0, skipped_dry_run: 0 },
    test_code_configured: true,
    success_rate_24h: 1,
    warnings: [],
    adapter_cards: [
      {
        key: 'meta_capi',
        status: 'test',
        mode: 'test',
        enabled: true,
        implemented: true,
        note: 'Direct Meta CAPI',
      },
      {
        key: 'pinterest_capi',
        status: 'test',
        mode: 'test',
        enabled: true,
        implemented: true,
        note: 'Direct Pinterest CAPI',
      },
    ],
  })
  assert.equal(parsedOverview.adapter_cards?.length, 2)

  // UI hygiene: zero backdrop-blur and zero forbidden low-level tech jargon in new channel components
  for (const rel of [
    'components/tracking/tracking-channels-panel.tsx',
    'components/tracking/tracking-channel-sheet.tsx',
    'lib/tracking-channels.ts',
  ]) {
    const content = readFileSync(path.join(ADMIN_SRC, rel), 'utf8')
    assert.doesNotMatch(content, /backdrop-blur/, `${rel} must not contain backdrop-blur`)
    assert.doesNotMatch(content, /AES-256-GCM|\bBFF\b|\bR2\b/, `${rel} must not expose low-level jargon`)
  }
})
