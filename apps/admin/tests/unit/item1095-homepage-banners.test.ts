import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { AdminApiError } from '../../src/lib/api-client'
import {
  BANNER_SEARCH_MIN_COUNT,
  bannerPreviewSrc,
  buildHomeBannersSavePayload,
  createEmptyBannerDraft,
  extractHomepageBannersFromValue,
  filterHomeBanners,
  formatBeijingTimeFromUtcIso,
  formatCompactBannerAction,
  formatCompactBannerSchedule,
  formatNewYorkTimeFromBeijingInput,
  formatNewYorkTimeFromUtcIso,
  getBannerDisplayTitle,
  getBannerScheduleRangeError,
  getBannerTabCounts,
  moveBannerInVisibleList,
  parseBeijingInputToUtcIso,
  reactivateArchivedBannerDraft,
  reorderHomeBanners,
  resolveBannerDraftStatus,
  translateBannerStatus,
  utcIsoToBeijingInput,
  validateAndSerializeHomeBanners,
  type HomeBannerDraft,
} from '../../src/lib/homepage-banners'
import {
  formatPhase3Error,
  isWebsiteVersionConflictError,
  validateWebsiteRecord,
} from '../../src/lib/phase3-api'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(__dirname, '../../src')

test('Banner preview resolves legacy artwork against the storefront and preserves saved paths', t => {
  const old = process.env.NEXT_PUBLIC_STOREFRONT_URL
  t.after(() => {
    if (old === undefined) delete process.env.NEXT_PUBLIC_STOREFRONT_URL
    else process.env.NEXT_PUBLIC_STOREFRONT_URL = old
  })
  delete process.env.NEXT_PUBLIC_STOREFRONT_URL
  const legacy = '/images/hero.webp?v=2'
  const cdn = 'https://img.3654u.top/c365/medusa/banner-mobile.webp'
  const drafts = extractHomepageBannersFromValue({ slides: [
    { id: 'hero', pc_image_url: legacy, mobile_image_url: cdn },
  ] })
  assert.equal(bannerPreviewSrc(drafts[0].pcImageUrl), 'https://www.365d4u.com' + legacy)
  process.env.NEXT_PUBLIC_STOREFRONT_URL = 'https://store.example///'
  assert.equal(bannerPreviewSrc(drafts[0].pcImageUrl), 'https://store.example' + legacy)
  assert.equal(bannerPreviewSrc(drafts[0].mobileImageUrl), cdn)
  assert.equal(bannerPreviewSrc('//example.org/images/hero.jpg'), '//example.org/images/hero.jpg')
  const saved = validateAndSerializeHomeBanners(drafts, 'zh-CN')
  assert.ok(saved.ok)
  assert.equal(saved.slides[0].pc_image_url, legacy)
  assert.equal(saved.slides[0].mobile_image_url, cdn)
})

test('Item 1095 Admin: Beijing (UTC+8) <-> UTC ISO Z <-> America/New_York (EST/EDT) timezone conversions', () => {
  // Winter (EST = UTC-5, 13h behind Beijing): 2027-01-01 09:30 Beijing = 2027-01-01T01:30:00.000Z = 2026-12-31 20:30 EST
  const winterUtc = parseBeijingInputToUtcIso('2027-01-01T09:30')
  assert.equal(winterUtc.ok, true)
  if (winterUtc.ok) {
    assert.equal(winterUtc.iso, '2027-01-01T01:30:00.000Z')
    assert.equal(utcIsoToBeijingInput(winterUtc.iso), '2027-01-01T09:30')
    assert.equal(formatBeijingTimeFromUtcIso(winterUtc.iso), '2027-01-01 09:30')
    assert.equal(formatNewYorkTimeFromUtcIso(winterUtc.iso), '2026-12-31 20:30 EST')
  }
  assert.equal(formatNewYorkTimeFromBeijingInput('2027-01-01T09:30'), '2026-12-31 20:30 EST')

  // Summer Daylight Saving Time (EDT = UTC-4, 12h behind Beijing): 2026-07-01 20:00 Beijing = 2026-07-01T12:00:00.000Z = 2026-07-01 08:00 EDT
  const summerUtc = parseBeijingInputToUtcIso('2026-07-01T20:00')
  assert.equal(summerUtc.ok, true)
  if (summerUtc.ok) {
    assert.equal(summerUtc.iso, '2026-07-01T12:00:00.000Z')
    assert.equal(formatNewYorkTimeFromUtcIso(summerUtc.iso), '2026-07-01 08:00 EDT')
  }
  assert.equal(formatNewYorkTimeFromBeijingInput('2026-07-01T20:00'), '2026-07-01 08:00 EDT')

  // Midnight boundary in America/New_York renders 00:00 (not 24:00)
  // 2026-07-02 12:00 Beijing = 2026-07-02T04:00:00.000Z = 2026-07-02 00:00 EDT
  assert.equal(formatNewYorkTimeFromBeijingInput('2026-07-02T12:00'), '2026-07-02 00:00 EDT')

  // DST transition day (US spring forward on 2026-03-08 02:00 EST -> 03:00 EDT)
  // 2026-03-08 14:30 Beijing = 06:30Z = 01:30 EST; 2026-03-08 15:30 Beijing = 07:30Z = 03:30 EDT
  assert.equal(formatNewYorkTimeFromBeijingInput('2026-03-08T14:30'), '2026-03-08 01:30 EST')
  assert.equal(formatNewYorkTimeFromBeijingInput('2026-03-08T15:30'), '2026-03-08 03:30 EDT')

  // Blank input -> null (immediate / indefinite)
  assert.deepEqual(parseBeijingInputToUtcIso(''), { ok: true, iso: null })
  assert.equal(formatNewYorkTimeFromBeijingInput(''), null)

  // Invalid calendar dates fail cleanly
  const badLeap = parseBeijingInputToUtcIso('2026-02-30T10:00')
  assert.equal(badLeap.ok, false)
  const badFmt = parseBeijingInputToUtcIso('not-a-date')
  assert.equal(badFmt.ok, false)
})

test('Item 1095 Admin: 4-state banner badges via shared resolveHomepageHeroSlideStatus', () => {
  const nowMs = Date.parse('2026-12-31T02:00:00.000Z') // 2026-12-31 10:00 Beijing

  // 1. Live (start inclusive, end exclusive)
  const liveDraft: HomeBannerDraft = {
    ...createEmptyBannerDraft('live-1'),
    enabled: true,
    startsAtBeijing: '2026-12-31T10:00',
    endsAtBeijing: '2027-01-02T10:00',
  }
  assert.equal(resolveBannerDraftStatus(liveDraft, nowMs), 'live')
  assert.equal(translateBannerStatus('live', 'zh-CN'), '展示中')

  // 2. Scheduled (starts strictly in the future)
  const scheduledDraft: HomeBannerDraft = {
    ...createEmptyBannerDraft('sched-1'),
    enabled: true,
    startsAtBeijing: '2027-01-01T00:00',
    endsAtBeijing: '',
  }
  assert.equal(resolveBannerDraftStatus(scheduledDraft, nowMs), 'scheduled')
  assert.equal(translateBannerStatus('scheduled', 'zh-CN'), '待上线')

  // 3. Ended (nowMs >= ends_at is exclusive)
  const endedDraft: HomeBannerDraft = {
    ...createEmptyBannerDraft('ended-1'),
    enabled: true,
    startsAtBeijing: '2026-12-20T00:00',
    endsAtBeijing: '2026-12-31T10:00',
  }
  assert.equal(resolveBannerDraftStatus(endedDraft, nowMs), 'ended')
  assert.equal(translateBannerStatus('ended', 'zh-CN'), '已结束')

  // 4. Disabled overrides schedule completely
  const disabledDraft: HomeBannerDraft = {
    ...liveDraft,
    id: 'disabled-1',
    enabled: false,
  }
  assert.equal(resolveBannerDraftStatus(disabledDraft, nowMs), 'disabled')
  assert.equal(translateBannerStatus('disabled', 'zh-CN'), '已下架')
})

test('Item 1095 Admin: extraction, validation, pure-image/click_action serialization & slides-only payload', () => {
  const extracted = extractHomepageBannersFromValue({
    data: {
      top_ads: [{ text: 'Sibling announcement', link_url: '/shop' }],
      slides: [
        {
          id: 'hero-ny',
          enabled: true,
          pc_image_url: 'https://img.3654u.top/c365/ny-pc.webp',
          mobile_image_url: 'https://img.3654u.top/c365/ny-mb.webp',
          click_action: 'contact_menu',
          starts_at: '2027-01-01T01:30:00.000Z',
          ends_at: null,
          pc_video_url: 'https://img.3654u.top/c365/ny.mp4',
          custom_tag: 'preserved',
        },
        {
          id: 'hero-pure',
          enabled: true,
          pc_image_url: 'https://img.3654u.top/c365/pure.webp',
          click_action: 'none',
          show_during_live_sale: true,
        },
      ],
    },
  })

  assert.equal(extracted.length, 2)
  assert.equal(extracted[0]?.id, 'hero-ny')
  assert.equal(extracted[0]?.startsAtBeijing, '2027-01-01T09:30')
  assert.equal(extracted[0]?.endsAtBeijing, '')
  assert.equal(extracted[0]?.clickAction, 'contact_menu')
  assert.equal(extracted[0]?.extraFields?.pc_video_url, 'https://img.3654u.top/c365/ny.mp4')
  assert.equal(extracted[0]?.extraFields?.custom_tag, 'preserved')
  assert.equal(extracted[1]?.clickAction, 'none')
  assert.equal(extracted[1]?.showDuringLiveSale, true)

  // Reorder preserves IDs and extraFields
  const reordered = reorderHomeBanners(extracted, 0, 1)
  assert.deepEqual(
    reordered.map(b => b.id),
    ['hero-pure', 'hero-ny']
  )

  // Validation & serialization builds slides-only payload (no sibling keys)
  const validated = validateAndSerializeHomeBanners(reordered, 'zh-CN')
  assert.equal(validated.ok, true)
  if (validated.ok) {
    assert.equal(validated.slides[0]?.id, 'hero-pure')
    assert.equal(validated.slides[0]?.click_action, 'none')
    assert.equal(validated.slides[0]?.link_url, null)
    assert.equal(validated.slides[0]?.title, null)
    assert.equal(validated.slides[1]?.id, 'hero-ny')
    assert.equal(validated.slides[1]?.starts_at, '2027-01-01T01:30:00.000Z')
    assert.equal(validated.slides[1]?.ends_at, null)
    assert.equal(validated.slides[1]?.click_action, 'contact_menu')
    assert.equal(
      (validated.slides[1] as Record<string, unknown>).pc_video_url,
      'https://img.3654u.top/c365/ny.mp4'
    )

    const payload = buildHomeBannersSavePayload(validated.slides, 'rev_abc123')
    assert.deepEqual(Object.keys(payload).sort(), ['key', 'revision', 'value'])
    assert.equal(payload.key, 'homepage_settings')
    assert.equal(payload.revision, 'rev_abc123')
    assert.deepEqual(Object.keys(payload.value), ['slides'])
  }

  // End <= Start must fail validation
  const badRange: HomeBannerDraft = {
    ...createEmptyBannerDraft('bad-range'),
    pcImageUrl: 'https://img.3654u.top/c365/a.webp',
    clickAction: 'none',
    startsAtBeijing: '2027-01-02T10:00',
    endsAtBeijing: '2027-01-02T10:00',
  }
  assert.ok(getBannerScheduleRangeError(badRange, 'zh-CN'))
  const rangeRes = validateAndSerializeHomeBanners([badRange], 'zh-CN')
  assert.equal(rangeRes.ok, false)

  // click_action === 'link' requires link_url
  const missingLink: HomeBannerDraft = {
    ...createEmptyBannerDraft('missing-link'),
    pcImageUrl: 'https://img.3654u.top/c365/a.webp',
    clickAction: 'link',
    linkUrl: '',
  }
  const linkRes = validateAndSerializeHomeBanners([missingLink], 'zh-CN')
  assert.equal(linkRes.ok, false)

  // New banner uses crypto.randomUUID()-style unique IDs
  const a = createEmptyBannerDraft()
  const b = createEmptyBannerDraft()
  assert.notEqual(a.id, b.id)
  assert.ok(a.id.length >= 16)
})

test('Item 1095 Admin: 409 CONFIG_CHANGED optimistic lock handling & validateWebsiteRecord metadata', () => {
  const checked = validateWebsiteRecord({
    key: 'homepage_settings',
    value: { data: { slides: [] } },
    version: 'hash_v1',
    revision: 'hash_v1',
    server_now: '2026-12-31T02:00:00.000Z',
  })
  assert.equal(checked.valid, true)
  assert.equal(checked.record?.revision, 'hash_v1')
  assert.equal(checked.record?.version, 'hash_v1')
  assert.equal(checked.record?.server_now, '2026-12-31T02:00:00.000Z')

  const conflictErr = new AdminApiError(409, 'Config changed', 'CONFIG_CHANGED')
  assert.equal(isWebsiteVersionConflictError(conflictErr), true)
  assert.match(formatPhase3Error(conflictErr, 'zh-CN'), /配置已被他人更新，请先刷新最新数据/)
  assert.match(formatPhase3Error(conflictErr, 'en'), /refresh/i)
})

test('Item 1095 Admin UI guards: zero backdrop-blur, zero technical jargon, and clean slides-only save', () => {
  const sectionSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/settings/HomeBannersSection.tsx'),
    'utf8'
  )
  const editorSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/settings/HomeBannerRowEditor.tsx'),
    'utf8'
  )

  for (const [name, src] of [
    ['HomeBannersSection.tsx', sectionSrc],
    ['HomeBannerRowEditor.tsx', editorSrc],
  ] as const) {
    // Zero backdrop-blur / backdrop-filter
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(src),
      false,
      `${name} must not use backdrop-blur or backdrop-filter`
    )

    // Must NOT expose forbidden technical terms
    for (const forbidden of [
      'JSON',
      'Schema',
      'R2',
      'Cron',
      'extraFields',
      '预签名',
      'JSONB',
      'presigned',
    ]) {
      assert.equal(
        src.includes(forbidden),
        false,
        `${name} must not mention technical term "${forbidden}"`
      )
    }
  }

  // Must reuse uploadAdminImageDirect, slides-only payload builder, conflict refresh guard,
  // segmented tabs, sticky unsaved bar, and 2-step delete confirmation dialog
  assert.ok(sectionSrc.includes('uploadAdminImageDirect'))
  assert.ok(sectionSrc.includes('buildHomeBannersSavePayload'))
  assert.ok(sectionSrc.includes('isWebsiteVersionConflictError'))
  assert.ok(sectionSrc.includes('配置已被他人更新，请先刷新最新数据'))
  assert.ok(sectionSrc.includes('home-banners-tab-'))
  assert.ok(sectionSrc.includes('home-banners-unsaved-bar'))
  assert.ok(sectionSrc.includes('home-banner-delete-dialog'))
  assert.ok(sectionSrc.includes('BANNER_SEARCH_MIN_COUNT'))
})

test('Banner List UX: tab counts, active priority numbering, search filtering & pinned editing', () => {
  const nowMs = Date.parse('2027-01-01T02:00:00.000Z') // 2027-01-01 10:00 Beijing

  const drafts: HomeBannerDraft[] = [
    {
      ...createEmptyBannerDraft('ended-1'),
      enabled: true,
      title: 'Black Friday Archive',
      startsAtBeijing: '2026-11-20T00:00',
      endsAtBeijing: '2026-11-30T23:59',
      linkUrl: '/shop?tag=bf',
    },
    {
      ...createEmptyBannerDraft('live-1'),
      enabled: true,
      title: 'New Year Custom Grillz',
      startsAtBeijing: '2027-01-01T09:30',
      endsAtBeijing: '2027-01-01T12:30',
      clickAction: 'contact_menu',
    },
    {
      ...createEmptyBannerDraft('disabled-1'),
      enabled: false,
      title: 'Draft Summer Promo',
      linkUrl: '/shop/summer',
    },
    {
      ...createEmptyBannerDraft('sched-1'),
      enabled: true,
      title: 'Spring Drop Preview',
      startsAtBeijing: '2027-01-05T09:00',
      endsAtBeijing: '',
      linkUrl: '/shop/spring',
    },
    {
      ...createEmptyBannerDraft('ended-2'),
      enabled: true,
      title: 'Christmas Limited',
      startsAtBeijing: '2026-12-20T00:00',
      endsAtBeijing: '2026-12-26T00:00',
      clickAction: 'none',
    },
    {
      ...createEmptyBannerDraft('disabled-2'),
      enabled: false,
      alt: 'Hidden VIP Banner',
      linkUrl: '/vip',
    },
  ]

  assert.equal(BANNER_SEARCH_MIN_COUNT, 6)

  const counts = getBannerTabCounts(drafts, nowMs)
  assert.equal(counts.active, 2)
  assert.equal(counts.archived, 4)
  assert.equal(counts.all, 6)
  assert.deepEqual(counts.byStatus, { live: 1, scheduled: 1, ended: 2, disabled: 2 })

  // Default active tab: only live & scheduled, priority #1 & #2 with preserved realIndex
  const activeItems = filterHomeBanners(drafts, { tab: 'active', serverNowMs: nowMs })
  assert.deepEqual(
    activeItems.map(i => ({ id: i.draft.id, realIndex: i.realIndex, order: i.displayOrder })),
    [
      { id: 'live-1', realIndex: 1, order: 1 },
      { id: 'sched-1', realIndex: 3, order: 2 },
    ]
  )

  // Archived tab: only ended & disabled, no priority badge
  const archivedItems = filterHomeBanners(drafts, { tab: 'archived', serverNowMs: nowMs })
  assert.deepEqual(
    archivedItems.map(i => ({ id: i.draft.id, status: i.status, order: i.displayOrder })),
    [
      { id: 'ended-1', status: 'ended', order: null },
      { id: 'disabled-1', status: 'disabled', order: null },
      { id: 'ended-2', status: 'ended', order: null },
      { id: 'disabled-2', status: 'disabled', order: null },
    ]
  )

  // All tab: complete array with 1..6 real numbering
  const allItems = filterHomeBanners(drafts, { tab: 'all', serverNowMs: nowMs })
  assert.deepEqual(
    allItems.map(i => i.displayOrder),
    [1, 2, 3, 4, 5, 6]
  )

  // Search matches title, alt, and linkUrl case-insensitively
  const searchByLink = filterHomeBanners(drafts, {
    tab: 'archived',
    query: '/VIP',
    serverNowMs: nowMs,
  })
  assert.deepEqual(
    searchByLink.map(i => i.draft.id),
    ['disabled-2']
  )

  // Pinned draft stays visible while editing even if its date temporarily transitions to ended
  const pinnedInActive = filterHomeBanners(drafts, {
    tab: 'active',
    serverNowMs: nowMs,
    pinnedDraftId: 'ended-1',
  })
  assert.deepEqual(
    pinnedInActive.map(i => ({ id: i.draft.id, order: i.displayOrder })),
    [
      { id: 'ended-1', order: null },
      { id: 'live-1', order: 1 },
      { id: 'sched-1', order: 2 },
    ]
  )
})

test('Banner List UX: cross-array reordering inside filtered active tab preserves surrounding order', () => {
  const drafts: HomeBannerDraft[] = [
    createEmptyBannerDraft('ended-0'),
    createEmptyBannerDraft('live-1'),
    createEmptyBannerDraft('disabled-2'),
    createEmptyBannerDraft('sched-3'),
    createEmptyBannerDraft('ended-4'),
  ]
  const activeRealIndices = [1, 3]

  // Move second active item ('sched-3') UP -> moves right before 'live-1'
  const movedUp = moveBannerInVisibleList(drafts, activeRealIndices, 1, -1)
  assert.deepEqual(
    movedUp.map(d => d.id),
    ['ended-0', 'sched-3', 'live-1', 'disabled-2', 'ended-4']
  )

  // Move first active item ('live-1') DOWN -> moves right after 'sched-3'
  const movedDown = moveBannerInVisibleList(drafts, activeRealIndices, 0, 1)
  assert.deepEqual(
    movedDown.map(d => d.id),
    ['ended-0', 'disabled-2', 'sched-3', 'live-1', 'ended-4']
  )

  // Out-of-bounds move is a safe no-op
  const noop = moveBannerInVisibleList(drafts, activeRealIndices, 0, -1)
  assert.deepEqual(
    noop.map(d => d.id),
    drafts.map(d => d.id)
  )
})

test('Banner List UX: reactivating disabled vs ended banners and compact row summaries', () => {
  const nowMs = Date.parse('2027-01-01T02:00:00.000Z') // 2027-01-01 10:00 Beijing

  // 1. Disabled banner with future end time keeps its schedule when reactivated
  const disabledFuture: HomeBannerDraft = {
    ...createEmptyBannerDraft('d-future'),
    enabled: false,
    startsAtBeijing: '2027-01-01T09:30',
    endsAtBeijing: '2027-01-02T12:30',
  }
  const resFuture = reactivateArchivedBannerDraft(disabledFuture, nowMs)
  assert.equal(resFuture.clearedExpiredEnd, false)
  assert.equal(resFuture.next.enabled, true)
  assert.equal(resFuture.next.endsAtBeijing, '2027-01-02T12:30')
  assert.equal(resolveBannerDraftStatus(resFuture.next, nowMs), 'live')

  // 2. Ended banner clears expired endsAtBeijing so it becomes live immediately
  const endedPast: HomeBannerDraft = {
    ...createEmptyBannerDraft('ended-past'),
    enabled: true,
    startsAtBeijing: '2026-12-20T00:00',
    endsAtBeijing: '2026-12-31T23:59',
  }
  const resEnded = reactivateArchivedBannerDraft(endedPast, nowMs)
  assert.equal(resEnded.clearedExpiredEnd, true)
  assert.equal(resEnded.next.enabled, true)
  assert.equal(resEnded.next.endsAtBeijing, '')
  assert.equal(resolveBannerDraftStatus(resEnded.next, nowMs), 'live')

  // 3. Compact schedule & click action summaries
  assert.equal(
    formatCompactBannerSchedule({ startsAtBeijing: '', endsAtBeijing: '' }, 'zh-CN'),
    '长期生效'
  )
  assert.equal(
    formatCompactBannerSchedule(
      { startsAtBeijing: '2027-01-01T09:30', endsAtBeijing: '2027-01-01T12:30' },
      'zh-CN'
    ),
    '1/1 09:30 – 1/1 12:30 BJT'
  )
  assert.equal(
    formatCompactBannerSchedule(
      { startsAtBeijing: '2026-12-31T20:00', endsAtBeijing: '2027-01-02T10:00' },
      'zh-CN'
    ),
    '2026/12/31 20:00 – 2027/1/2 10:00 BJT'
  )
  assert.equal(
    formatCompactBannerAction({ clickAction: 'contact_menu', linkUrl: '' }, 'zh-CN'),
    '呼出联系菜单'
  )
  assert.equal(
    formatCompactBannerAction({ clickAction: 'link', linkUrl: '/shop' }, 'zh-CN'),
    '跳转 /shop'
  )
  assert.equal(
    formatCompactBannerAction({ clickAction: 'none', linkUrl: '' }, 'zh-CN'),
    '纯展示'
  )
  assert.equal(
    getBannerDisplayTitle({ title: '', alt: 'Alt Label', eyebrow: 'Eyebrow' }, 'zh-CN'),
    'Alt Label'
  )
  assert.equal(
    getBannerDisplayTitle({ title: '', alt: '', eyebrow: '' }, 'zh-CN'),
    '纯图活动 Banner'
  )
})
