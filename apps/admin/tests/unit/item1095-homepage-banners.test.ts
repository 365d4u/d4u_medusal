import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { AdminApiError } from '../../src/lib/api-client'
import {
  bannerPreviewSrc,
  buildHomeBannersSavePayload,
  createEmptyBannerDraft,
  extractHomepageBannersFromValue,
  formatBeijingTimeFromUtcIso,
  formatNewYorkTimeFromBeijingInput,
  formatNewYorkTimeFromUtcIso,
  getBannerScheduleRangeError,
  parseBeijingInputToUtcIso,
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

  // Zero backdrop-blur / backdrop-filter
  assert.equal(/backdrop-blur|backdrop-filter/i.test(sectionSrc), false)

  // Must NOT expose forbidden technical terms in UI copy
  for (const forbidden of ['R2', '预签名', 'JSONB', 'presigned']) {
    assert.equal(
      sectionSrc.includes(forbidden),
      false,
      `HomeBannersSection.tsx must not mention technical term "${forbidden}"`
    )
  }

  // Must reuse uploadAdminImageDirect, slides-only payload builder, and conflict refresh guard
  assert.ok(sectionSrc.includes('uploadAdminImageDirect'))
  assert.ok(sectionSrc.includes('buildHomeBannersSavePayload'))
  assert.ok(sectionSrc.includes('isWebsiteVersionConflictError'))
  assert.ok(sectionSrc.includes('配置已被他人更新，请先刷新最新数据'))
})
