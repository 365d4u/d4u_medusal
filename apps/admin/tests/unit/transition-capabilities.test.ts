import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  areTransitionCapabilitiesEqual,
  DEFAULT_TRANSITION_CAPABILITIES,
  getTransitionDeniedMessage,
  isTransitionDeniedErrorCode,
  normalizeTransitionCapabilities,
} from '../../src/lib/transition-capabilities.ts'
import {
  adminApi,
  AdminApiError,
  registerTransitionDeniedHandler,
  registerUnauthorizedHandler,
} from '../../src/lib/api-client.ts'
import { formatUnifiedOrderError } from '../../src/lib/unified-orders-api.ts'
import { formatCustomerProfileError } from '../../src/lib/customer-profiles-api.ts'
import { formatPaymentBillsError } from '../../src/lib/payment-bills-helpers.ts'
import {
  buildProgressLinkCreatePayload,
  computeQuickProgressPresetFromOrder,
  createDraftFromQueueItem,
  createInitialOrderDraft,
  isOrderCollectionLocked,
  summarizeProgressDraft,
} from '../../src/lib/progress-links-helpers.ts'
import { validateManualInvoiceDraft } from '../../src/lib/shipping-bills-helpers.ts'
import { GET as getSessionRoute } from '../../src/app/api/auth/session/route.ts'
import { POST as postLoginRoute } from '../../src/app/api/auth/login/route.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')

test('normalizeTransitionCapabilities fails closed for missing or non-boolean values and supports all 4 switch combinations', () => {
  assert.deepEqual(DEFAULT_TRANSITION_CAPABILITIES, {
    order_progress_payment_enabled: false,
    custom_order_admin_mutations_enabled: false,
  })

  for (const invalid of [
    undefined,
    null,
    false,
    true,
    'true',
    123,
    [],
    {},
    { order_progress_payment_enabled: 'true', custom_order_admin_mutations_enabled: 1 },
    { order_progress_payment_enabled: null, custom_order_admin_mutations_enabled: undefined },
  ]) {
    assert.deepEqual(normalizeTransitionCapabilities(invalid), {
      order_progress_payment_enabled: false,
      custom_order_admin_mutations_enabled: false,
    })
  }

  // All 4 valid combinations (both off, payment only, mutations only, both on)
  assert.deepEqual(
    normalizeTransitionCapabilities({
      order_progress_payment_enabled: false,
      custom_order_admin_mutations_enabled: false,
    }),
    { order_progress_payment_enabled: false, custom_order_admin_mutations_enabled: false }
  )
  assert.deepEqual(
    normalizeTransitionCapabilities({
      order_progress_payment_enabled: true,
      custom_order_admin_mutations_enabled: false,
    }),
    { order_progress_payment_enabled: true, custom_order_admin_mutations_enabled: false }
  )
  assert.deepEqual(
    normalizeTransitionCapabilities({
      order_progress_payment_enabled: false,
      custom_order_admin_mutations_enabled: true,
    }),
    { order_progress_payment_enabled: false, custom_order_admin_mutations_enabled: true }
  )
  assert.deepEqual(
    normalizeTransitionCapabilities({
      order_progress_payment_enabled: true,
      custom_order_admin_mutations_enabled: true,
    }),
    { order_progress_payment_enabled: true, custom_order_admin_mutations_enabled: true }
  )

  assert.equal(
    areTransitionCapabilitiesEqual(
      { order_progress_payment_enabled: true, custom_order_admin_mutations_enabled: false },
      { order_progress_payment_enabled: true, custom_order_admin_mutations_enabled: false }
    ),
    true
  )
  assert.equal(
    areTransitionCapabilitiesEqual(
      { order_progress_payment_enabled: true, custom_order_admin_mutations_enabled: false },
      { order_progress_payment_enabled: false, custom_order_admin_mutations_enabled: false }
    ),
    false
  )
})

test('session and login BFF routes pass through top-level transition_capabilities and fail closed when omitted', async () => {
  const originalFetch = globalThis.fetch
  const originalBackend = process.env.MEDUSA_BACKEND_URL
  process.env.MEDUSA_BACKEND_URL = 'http://backend.local'

  try {
    // 1. session route with single-enabled capability (payment=true, mutations=false)
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/admin/staff-access/me')) {
        return new Response(
          JSON.stringify({
            grant: {
              enabled: true,
              super_admin: false,
              pages: ['orders', 'custom-orders'],
              create_invoices: true,
              manage_payment_limit: false,
              custom_order_role: 'staff',
            },
            auth_provider: 'emailpass',
            iam_profile: null,
            pages: [],
            transition_capabilities: {
              order_progress_payment_enabled: true,
              custom_order_admin_mutations_enabled: false,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.endsWith('/admin/users/me')) {
        return new Response(
          JSON.stringify({ user: { id: 'usr_1', email: 'staff@365d4u.com' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 404 })
    }) as typeof fetch

    const sessionReq = new Request('http://localhost:3002/api/auth/session', {
      headers: { cookie: 'd4u_admin_token=tok_valid_123' },
    })
    const sessionRes = await getSessionRoute(sessionReq)
    assert.equal(sessionRes.status, 200)
    const sessionJson = (await sessionRes.json()) as Record<string, unknown>
    assert.deepEqual(sessionJson.transition_capabilities, {
      order_progress_payment_enabled: true,
      custom_order_admin_mutations_enabled: false,
    })

    // 2. login route when backend omits transition_capabilities -> fail closed to false/false
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/auth/user/emailpass')) {
        return new Response(JSON.stringify({ token: 'tok_login_456' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/admin/staff-access/me')) {
        return new Response(
          JSON.stringify({
            grant: {
              enabled: true,
              super_admin: true,
              pages: [],
              create_invoices: true,
              manage_payment_limit: true,
              custom_order_role: 'admin',
            },
            auth_provider: 'emailpass',
            iam_profile: null,
            pages: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.endsWith('/admin/users/me')) {
        return new Response(
          JSON.stringify({ user: { id: 'usr_2', email: 'admin@365d4u.com' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 404 })
    }) as typeof fetch

    const loginReq = new Request('http://localhost:3002/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        origin: 'http://localhost:3002',
        host: 'localhost:3002',
      },
      body: JSON.stringify({ email: 'admin@365d4u.com', password: 'secret' }),
    })
    const loginRes = await postLoginRoute(loginReq)
    assert.equal(loginRes.status, 200)
    const loginJson = (await loginRes.json()) as Record<string, unknown>
    assert.deepEqual(loginJson.transition_capabilities, {
      order_progress_payment_enabled: false,
      custom_order_admin_mutations_enabled: false,
    })
  } finally {
    globalThis.fetch = originalFetch
    if (originalBackend === undefined) delete process.env.MEDUSA_BACKEND_URL
    else process.env.MEDUSA_BACKEND_URL = originalBackend
  }
})

test('403 PROGRESS_PAYMENT_DISABLED and TRANSITION_MANAGED_BY_FLOW show friendly business messages and preserve staff session', async () => {
  assert.equal(isTransitionDeniedErrorCode('PROGRESS_PAYMENT_DISABLED'), true)
  assert.equal(isTransitionDeniedErrorCode('TRANSITION_MANAGED_BY_FLOW'), true)
  assert.equal(isTransitionDeniedErrorCode('FORBIDDEN'), false)

  const zhPayMsg = getTransitionDeniedMessage('PROGRESS_PAYMENT_DISABLED', 'zh-CN')
  const zhMutMsg = getTransitionDeniedMessage('TRANSITION_MANAGED_BY_FLOW', 'zh-CN')
  assert.ok(zhPayMsg.includes('纯进度确认通知'))
  assert.ok(zhMutMsg.includes('素材管理'))
  assert.doesNotMatch(zhPayMsg, /\b(?:Flow|BFF|R2)\b/i)
  assert.doesNotMatch(zhMutMsg, /\b(?:Flow|BFF|R2)\b/i)

  const errPay = new AdminApiError(403, 'raw', 'PROGRESS_PAYMENT_DISABLED')
  const errMut = new AdminApiError(403, 'raw', 'TRANSITION_MANAGED_BY_FLOW')
  assert.ok(formatUnifiedOrderError(errPay, 'zh-CN').includes('纯进度确认通知'))
  assert.ok(formatUnifiedOrderError(errMut, 'zh-CN').includes('素材管理'))
  assert.ok(formatPaymentBillsError(errPay, 'zh-CN').includes('纯进度确认通知'))
  assert.ok(formatPaymentBillsError(errMut, 'zh-CN').includes('常规无目标账单'))
  assert.ok(formatCustomerProfileError(errMut, 'zh-CN').includes('手工合并客户'))
  assert.doesNotMatch(formatCustomerProfileError(errMut, 'zh-CN'), /\b(?:Flow|BFF|R2)\b/i)

  // Verify requestJson invokes transitionDeniedHandler without invoking unauthorizedHandler
  const originalFetch = globalThis.fetch
  let unauthorizedCount = 0
  const deniedCodes: string[] = []
  registerUnauthorizedHandler(() => {
    unauthorizedCount += 1
  })
  registerTransitionDeniedHandler((code) => {
    deniedCodes.push(code)
  })
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          code: 'PROGRESS_PAYMENT_DISABLED',
          message: '当前过渡期已关闭推进卡收款，仅支持纯进度通知。',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch

    await assert.rejects(
      () =>
        adminApi.createOrderProgressLink({
          items: [{ order_id: 'ORD_1', amount_cents: 30000 }],
          ttl_days: 90,
          currency_code: 'usd',
          create_short_link: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof AdminApiError)
        assert.equal(err.status, 403)
        assert.equal(err.code, 'PROGRESS_PAYMENT_DISABLED')
        assert.ok(err.message.includes('纯进度确认通知'))
        return true
      }
    )
    assert.equal(unauthorizedCount, 0, '403 transition denial must never trigger logout/401 handler')
    assert.deepEqual(deniedCodes, ['PROGRESS_PAYMENT_DISABLED'])
  } finally {
    globalThis.fetch = originalFetch
    registerUnauthorizedHandler(null)
    registerTransitionDeniedHandler(null)
  }
})

test('progress-links helpers force pure $0 notice across all 4 order types when order_progress_payment_enabled=false', () => {
  // 4 matrix cases required by Stage 1 handoff:
  // 1. no email & unpriced
  // 2. no email & priced
  // 3. can_collect & unpriced
  // 4. can_collect & priced with balance
  const cases = [
    { name: 'no-email-unpriced', canCollect: false, grand: null, remaining: null, suggested: '0' },
    { name: 'no-email-priced', canCollect: false, grand: '100000', remaining: '70000', suggested: '30000' },
    { name: 'email-unpriced', canCollect: true, grand: null, remaining: null, suggested: '0' },
    { name: 'email-priced-balance', canCollect: true, grand: '100000', remaining: '70000', suggested: '30000' },
  ] as const

  for (const tc of cases) {
    assert.equal(isOrderCollectionLocked(tc.canCollect, tc.grand, false), true, tc.name)

    const queueDraft = createDraftFromQueueItem(
      {
        order_id: `ORD_${tc.name}`,
        order_no: 'CD26DEC0101',
        notify_bucket: 'cad',
        grand_total_cents: tc.grand,
        remaining_cents: tc.remaining,
        suggested_amount_cents: tc.suggested,
      },
      tc.canCollect,
      false
    )
    assert.equal(queueDraft.amount_input, '0', tc.name)
    assert.equal(queueDraft.suggested_amount_input, '0', tc.name)

    const manualDraft = createInitialOrderDraft(
      {
        order_id: `ORD_${tc.name}`,
        order_no: 'CD26DEC0101',
        media_counts: { sketch: 1, cad: 2, wax: 0, casting: 0, finished: 0 },
        grand_total_cents: tc.grand,
        remaining_cents: tc.remaining,
        suggested_payment_cents: tc.suggested,
      },
      tc.canCollect,
      false
    )
    assert.equal(manualDraft.amount_input, '0', tc.name)

    const quickPreset = computeQuickProgressPresetFromOrder(
      {
        id: `ORD_${tc.name}`,
        order_no: 'CD26DEC0101',
        currency_code: 'usd',
        minor_digits: 2,
        product_total_cents: tc.grand,
        shipping_fee_cents: '0',
        adjustment_cents: '0',
        grand_total_cents: tc.grand,
        total_paid_cents: tc.grand ? '30000' : '0',
        current_stage: 'cad',
        stage_media: [{ gallery_kind: 'cad', is_visible: true }],
      },
      tc.canCollect,
      false
    )
    assert.equal(quickPreset.suggestedAmountCents, '0', tc.name)
    assert.equal(quickPreset.draft.amount_input, '0', tc.name)

    // Even if a stale draft cached a positive, invalid, or over-remaining amount_input,
    // summarizeProgressDraft and buildProgressLinkCreatePayload must force 0 when paymentEnabled=false
    const staleDraft = {
      ...queueDraft,
      amount_input: '999999.99',
    }
    const summary = summarizeProgressDraft([staleDraft], tc.canCollect, false)
    assert.equal(summary.totalAmountCents, 0, tc.name)
    assert.equal(summary.zeroItemsCount, 1, tc.name)
    assert.equal(summary.paidItemsCount, 0, tc.name)
    assert.equal(summary.hasInvalidAmount, false, tc.name)
    assert.equal(summary.overRemainingCount, 0, tc.name)

    const built = buildProgressLinkCreatePayload({
      drafts: [staleDraft],
      canCollect: tc.canCollect,
      paymentEnabled: false,
      ttlDays: 60,
      createShortLink: true,
    })
    assert.equal(built.ok, true, tc.name)
    if (built.ok) {
      assert.equal(built.totalAmountCents, 0)
      assert.deepEqual(built.payload, {
        items: [{ order_id: `ORD_${tc.name}`, amount_cents: 0 }],
        ttl_days: 60,
        currency_code: 'usd',
        create_short_link: true,
      })
    }
  }

  // When paymentEnabled=true (e.g. payment open, custom mutations closed), priced collectable order retains suggested amount
  const enabledPreset = computeQuickProgressPresetFromOrder(
    {
      id: 'ORD_ENABLED',
      order_no: 'CD26DEC0202',
      currency_code: 'usd',
      minor_digits: 2,
      product_total_cents: '100000',
      shipping_fee_cents: '0',
      adjustment_cents: '0',
      grand_total_cents: '100000',
      total_paid_cents: '10000',
      current_stage: 'cad',
      stage_media: [{ gallery_kind: 'cad', is_visible: true }],
    },
    true,
    true
  )
  assert.notEqual(enabledPreset.suggestedAmountCents, '0')
  assert.notEqual(enabledPreset.draft.amount_input, '0')
})

test('validateManualInvoiceDraft rejects target_order_id when allowTargetOrder=false and preserves standalone bills', () => {
  const baseItems = [{ title: 'Custom Piece', unit_price: '250.00', quantity: '1', thumbnail: '' }]

  const standaloneDisabled = validateManualInvoiceDraft(
    { items: baseItems, email: 'buyer@example.com', note: 'Deposit', target_order_id: null },
    'zh-CN',
    { allowTargetOrder: false }
  )
  assert.equal(standaloneDisabled.ok, true)
  if (standaloneDisabled.ok) {
    assert.equal('target_order_id' in standaloneDisabled.payload, false)
    assert.equal(standaloneDisabled.totalCents, 25000)
  }

  const linkedDisabled = validateManualInvoiceDraft(
    { items: baseItems, email: 'buyer@example.com', note: 'Deposit', target_order_id: 'ORD_123' },
    'zh-CN',
    { allowTargetOrder: false }
  )
  assert.equal(linkedDisabled.ok, false)
  if (!linkedDisabled.ok) {
    assert.ok(linkedDisabled.error.includes('常规账单'))
  }

  const linkedEnabled = validateManualInvoiceDraft(
    { items: baseItems, email: 'buyer@example.com', note: 'Deposit', target_order_id: 'ORD_123' },
    'zh-CN',
    { allowTargetOrder: true }
  )
  assert.equal(linkedEnabled.ok, true)
  if (linkedEnabled.ok) {
    assert.equal(linkedEnabled.payload.target_order_id, 'ORD_123')
  }
})

test('transition gating preserves all underlying components dynamically with zero forbidden CSS or jargon', () => {
  const checkedFiles = [
    'app/(console)/order-progress/page.tsx',
    'app/(console)/unified-orders/page.tsx',
    'components/orders/unified-order-create-dialog.tsx',
    'components/orders/unified-order-detail-sheet.tsx',
    'components/orders/manual-refund-dialog.tsx',
    'components/payment-bills/create-payment-bill-sheet.tsx',
    'components/payment-bills/payment-bill-detail-sheet.tsx',
    'components/payment-bills/payment-bill-claim-panel.tsx',
    'app/(console)/orders/payment-cards/page.tsx',
    'components/orders/custom-fulfillment-sheet.tsx',
    'app/(console)/finance/reconciliation/page.tsx',
    'components/customers/customer-profile-detail-sheet.tsx',
    'components/customers/customer-profile-merge-dialog.tsx',
  ]

  const forbiddenBlur = new RegExp('backdrop' + '-(blur|filter)', 'i')
  const forbiddenFixedBottom = /\bfixed\s+bottom-0\b/

  for (const rel of checkedFiles) {
    const src = readFileSync(path.join(ADMIN_SRC_DIR, rel), 'utf8')
    assert.doesNotMatch(src, forbiddenBlur, `${rel} must not use backdrop-blur/backdrop-filter`)
    assert.doesNotMatch(src, forbiddenFixedBottom, `${rel} must not use fixed bottom-0`)
    assert.ok(
      src.includes('transitionCapabilities'),
      `${rel} must read transitionCapabilities dynamically from session context`
    )
  }

  // Ensure StageMediaManager is NOT hidden by custom_order_admin_mutations_enabled
  const detailSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'components/orders/unified-order-detail-sheet.tsx'),
    'utf8'
  )
  assert.ok(detailSrc.includes('<StageMediaManager'))
  assert.ok(detailSrc.includes('canMutateThisOrder = isStandard || customOrderMutationsEnabled'))
  assert.ok(detailSrc.includes('markAsShipped: false'))
})
