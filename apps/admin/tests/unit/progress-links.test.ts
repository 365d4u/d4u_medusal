import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  buildEnglishSmsTemplate,
  buildProgressLinkCreatePayload,
  inferDefaultFocusStage,
  isSafePreviewThumbnailUrl,
  MILESTONE_LABEL_OPTIONS,
  parseProgressAmountCents,
  PROGRESS_LINK_MAX_ITEMS,
  resolvePreferredShareUrl,
  summarizeProgressDraft,
  translateProgressItemStatus,
  translateProgressLinkStatus,
  type ProgressLinkOrderDraft,
} from '../../src/lib/progress-links-helpers.ts'
import { resolveNavPermissions } from '../../src/lib/permissions.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')

test('BFF proxy guard allowlists order-progress-links routes and rejects traversal or invalid sub-paths', () => {
  const listOrCreate = validateAdminProxySegments(['order-progress-links'])
  assert.equal(listOrCreate.ok, true)
  if (listOrCreate.ok) {
    assert.equal(listOrCreate.prefix, 'order-progress-links')
    assert.equal(listOrCreate.adminPath, '/admin/order-progress-links')
  }

  const search = validateAdminProxySegments(['order-progress-links', 'customers', 'search'])
  assert.equal(search.ok, true)
  if (search.ok) {
    assert.equal(search.adminPath, '/admin/order-progress-links/customers/search')
  }

  const revoke = validateAdminProxySegments([
    'order-progress-links',
    'OPL_11112222333344445555666677778888',
    'revoke',
  ])
  assert.equal(revoke.ok, true)
  if (revoke.ok) {
    assert.equal(
      revoke.adminPath,
      '/admin/order-progress-links/OPL_11112222333344445555666677778888/revoke'
    )
  }

  for (const blocked of [
    ['order-progress-links', 'unknown'],
    ['order-progress-links', 'customers', 'export'],
    ['order-progress-links', 'OPL_123', 'delete'],
    ['order-progress-links', '..', 'users'],
    ['order-progress-links', 'OPL_123', 'revoke', 'extra'],
  ]) {
    const res = validateAdminProxySegments(blocked)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(blocked)} to be rejected`)
  }
})

test('custom-orders IAM permission gates progress-links access', () => {
  const withCustomOrders = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['custom-orders'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
  })
  assert.equal(withCustomOrders.canAccessCustomOrders, true)

  const withoutCustomOrders = resolveNavPermissions({
    enabled: true,
    super_admin: false,
    pages: ['products'],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
  })
  assert.equal(withoutCustomOrders.canAccessCustomOrders, false)
})

test('progress-links helpers validate drafts, enforce can_collect, and build payload cleanly', () => {
  assert.equal(
    inferDefaultFocusStage({ sketch: 2, cad: 3, wax: 0, casting: 0 }),
    'cad'
  )
  assert.equal(
    inferDefaultFocusStage({ sketch: 0, cad: 0, wax: 0, casting: 0 }),
    null
  )

  assert.equal(parseProgressAmountCents(''), 0)
  assert.equal(parseProgressAmountCents('0'), 0)
  assert.equal(parseProgressAmountCents('300'), 30000)
  assert.equal(parseProgressAmountCents('1,250.50'), 125050)
  assert.equal(parseProgressAmountCents('-10'), null)
  assert.equal(parseProgressAmountCents('abc'), null)

  const drafts: ProgressLinkOrderDraft[] = [
    {
      staging_id: 'FS_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      order_no: 'CD001',
      focus_stage: 'sketch',
      milestone_label: null,
      amount_input: '0',
    },
    {
      staging_id: 'FS_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      order_no: 'CD002',
      focus_stage: 'cad',
      milestone_label: '3D Design Fee',
      amount_input: '300.00',
    },
  ]

  const summary = summarizeProgressDraft(drafts, true)
  assert.deepEqual(summary, {
    selectedCount: 2,
    paidItemsCount: 1,
    zeroItemsCount: 1,
    totalAmountCents: 30000,
    hasInvalidAmount: false,
  })

  const built = buildProgressLinkCreatePayload({
    drafts,
    ttlDaysInput: '90',
    canCollect: true,
  })
  assert.equal(built.ok, true)
  if (built.ok) {
    assert.equal(built.totalAmountCents, 30000)
    assert.deepEqual(built.payload, {
      items: [
        {
          staging_id: 'FS_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          focus_stage: 'sketch',
          milestone_label: null,
          next_amount_cents: 0,
        },
        {
          staging_id: 'FS_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
          focus_stage: 'cad',
          milestone_label: '3D Design Fee',
          next_amount_cents: 30000,
        },
      ],
      ttl_days: 90,
      currency_code: 'usd',
    })
  }

  // When can_collect is false, amounts are locked to $0
  const noCollectSummary = summarizeProgressDraft(drafts, false)
  assert.equal(noCollectSummary.totalAmountCents, 0)
  const noCollectBuilt = buildProgressLinkCreatePayload({
    drafts,
    ttlDaysInput: '30',
    canCollect: false,
  })
  assert.equal(noCollectBuilt.ok, true)
  if (noCollectBuilt.ok) {
    assert.equal(noCollectBuilt.totalAmountCents, 0)
    assert.equal(
      noCollectBuilt.payload.items.every((item) => item.next_amount_cents === 0),
      true
    )
  }

  // Rejects > 20 items and invalid TTL
  const tooMany = Array.from({ length: PROGRESS_LINK_MAX_ITEMS + 1 }, (_, i) => ({
    staging_id: `FS_${String(i).padStart(32, '0')}`,
    order_no: `CD${i}`,
    focus_stage: null,
    milestone_label: null,
    amount_input: '0',
  }))
  assert.equal(
    buildProgressLinkCreatePayload({ drafts: tooMany, ttlDaysInput: '90', canCollect: true }).ok,
    false
  )
  assert.equal(
    buildProgressLinkCreatePayload({ drafts, ttlDaysInput: '400', canCollect: true }).ok,
    false
  )
})

test('SMS template, share URL preference, status badges, and safe thumbnail checks', () => {
  assert.equal(
    resolvePreferredShareUrl({
      short_url: 'https://s.365d4u.com/p/Ab12Cd34',
      track_url: 'https://www.365d4u.com/track/pt_xxx',
    }),
    'https://s.365d4u.com/p/Ab12Cd34'
  )
  assert.equal(
    resolvePreferredShareUrl({
      track_url: 'https://www.365d4u.com/track/pt_xxx',
    }),
    'https://www.365d4u.com/track/pt_xxx'
  )

  const smsPaidMulti = buildEnglishSmsTemplate({
    url: 'https://s.365d4u.com/p/Ab12Cd34',
    itemCount: 2,
    totalAmountCents: 60000,
    orderNumbers: ['CD002', 'CD003'],
  })
  assert.ok(smsPaidMulti.includes('365D4U'))
  assert.ok(smsPaidMulti.includes('CD002, CD003'))
  assert.ok(smsPaidMulti.includes('$600.00'))
  assert.ok(smsPaidMulti.includes('https://s.365d4u.com/p/Ab12Cd34'))

  const smsZeroSingle = buildEnglishSmsTemplate({
    url: 'https://s.365d4u.com/p/Ab12Cd34',
    itemCount: 1,
    totalAmountCents: 0,
    orderNumbers: ['CD001'],
  })
  assert.ok(smsZeroSingle.includes('Order CD001'))
  assert.ok(smsZeroSingle.includes('confirm your design'))
  assert.equal(smsZeroSingle.includes('$0'), false)

  assert.equal(MILESTONE_LABEL_OPTIONS.length, 12)
  assert.equal(translateProgressLinkStatus('active').en, 'Active')
  assert.equal(translateProgressLinkStatus('revoked').en, 'Revoked')
  assert.equal(translateProgressItemStatus('confirmed_unpaid').zh, '已确认待付')
  assert.equal(translateProgressItemStatus('paid').zh, '已付款')

  assert.equal(
    isSafePreviewThumbnailUrl('https://img.3654u.top/track/ring.jpg'),
    'https://img.3654u.top/track/ring.jpg'
  )
  assert.equal(isSafePreviewThumbnailUrl('https://evil.example/a.jpg'), null)
  assert.equal(isSafePreviewThumbnailUrl('https://img.3654u.top/a%40b.jpg'), null)
})

test('progress-links UI and helper sources contain zero backdrop-blur or backdrop-filter', () => {
  const files = [
    'app/(console)/progress-links/page.tsx',
    'lib/progress-links-helpers.ts',
  ]
  const forbidden = new RegExp('backdrop' + '-(blur|filter)', 'i')
  for (const rel of files) {
    const src = readFileSync(path.join(ADMIN_SRC_DIR, rel), 'utf8')
    assert.doesNotMatch(src, forbidden, `${rel} must not use backdrop-blur/backdrop-filter`)
  }
})
