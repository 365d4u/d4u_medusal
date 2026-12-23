import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import nextConfig from '../next.config.ts'
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from '../src/lib/bff-auth.ts'
import {
  buildCategoryIndex,
  canonicalizeLegacyCustomSlug,
  isLegacyRedirectedCategoryHandle,
  isTrustedOfficialDiscussionAuthor,
  projectCanonicalProductDetail,
  resolveCategoryRoute,
  resolveLegacyCategoryShortcut,
} from '../src/lib/catalog-api.ts'
import {
  LEGACY_CUSTOM_CATEGORY_PATH_MAP,
  isLegacyRetiredCategoryHandle,
} from '../src/lib/custom-taxonomy-map.ts'
import { toSafeInternalHref } from '../src/lib/media-url.ts'
import {
  CANONICAL_CUSTOM_NAV_CATEGORIES,
  DEFAULT_NAV_MENU,
  projectNavCategoryTree,
  sanitizeNavMenuItems,
} from '../src/lib/storefront-api.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

const MOCK_JEWELRY_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800"><rect width="800" height="800" fill="#18181b"/><circle cx="400" cy="400" r="210" fill="#e5e2dc" stroke="#ffffff" stroke-width="10"/></svg>'

const TINY_MP4_PLACEHOLDER = Buffer.from(
  '00000018667479706d703432000000006d70343269736f6d',
  'hex'
)

const REAL_MOCKUP_IMAGES = {
  main: 'https://img.3654u.top/c365/2025/12/CD25OCT1060%E5%9B%BE%E7%89%87.jpg',
  prev: 'https://img.3654u.top/c365/2025/10/CD24SEP107%E5%9B%BE%E7%89%87.png',
  next: 'https://img.3654u.top/c365/2025/11/PD-C0345-14MM%E5%9B%BE%E7%89%87-1.jpg',
  extra1: 'https://img.3654u.top/c365/2025/11/extra-angle-1.jpg',
  extra2: 'https://img.3654u.top/c365/2025/11/extra-angle-2.jpg',
  extra3: 'https://img.3654u.top/c365/2025/11/extra-angle-3.jpg',
  video: 'https://img.3654u.top/c365/2025/12/jigg-showcase.mp4',
  videoPoster: 'https://img.3654u.top/c365/2025/12/video-only-poster.jpg',
  ring: 'https://img.3654u.top/c365/2025/11/single-custom-ring.jpg',
  chain: 'https://img.3654u.top/c365/2025/11/rts-cuban-chain.jpg',
}

interface BoxLike {
  x: number
  y: number
  width: number
  height: number
}

function boxesIntersect(a: BoxLike, b: BoxLike): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  )
}

/**
 * Full canonical category fixture matching the live Medusa custom taxonomy tree
 * (including all 41 legacy mapping targets + `name-pendants` + active `others-pendant`).
 */
function buildFullAuthoritativeMockCategories() {
  const rows: Array<{
    id: string
    name: string
    handle: string
    parent_category_id: string | null
    rank: number
  }> = [
    { id: 'cat_hc', name: 'Custom', handle: 'high-custom', parent_category_id: null, rank: 0 },
    { id: 'cat_pen', name: 'Pendant', handle: 'pendant', parent_category_id: 'cat_hc', rank: 1 },
    { id: 'cat_chn', name: 'Chain', handle: 'chain', parent_category_id: 'cat_hc', rank: 2 },
    { id: 'cat_rng', name: 'Ring', handle: 'ring', parent_category_id: 'cat_hc', rank: 3 },
    { id: 'cat_brc', name: 'Bracelet', handle: 'bracelet', parent_category_id: 'cat_hc', rank: 4 },
    { id: 'cat_ear', name: 'Earrings', handle: 'earrings', parent_category_id: 'cat_hc', rank: 5 },
    { id: 'cat_grz', name: 'Grillz', handle: 'grillz', parent_category_id: 'cat_hc', rank: 6 },
    { id: 'cat_wtc', name: 'Watch', handle: 'watch', parent_category_id: 'cat_hc', rank: 7 },
    { id: 'cat_gls', name: 'Glasses', handle: 'glasses', parent_category_id: 'cat_hc', rank: 8 },
    { id: 'cat_grp', name: 'Group Product', handle: 'group-product', parent_category_id: 'cat_hc', rank: 9 },
    // Pendant children (including active `others-pendant` and `name-pendants`)
    { id: 'cat_pen_circle', name: 'Circle', handle: 'circle', parent_category_id: 'cat_pen', rank: 10 },
    { id: 'cat_pen_dogtag', name: 'Dogtag', handle: 'dogtag', parent_category_id: 'cat_pen', rank: 11 },
    { id: 'cat_pen_logo', name: 'Logo', handle: 'logo', parent_category_id: 'cat_pen', rank: 12 },
    { id: 'cat_pen_ml', name: 'Multiple Letters', handle: 'multiple-letters', parent_category_id: 'cat_pen', rank: 13 },
    { id: 'cat_pen_np', name: 'Name Pendants', handle: 'name-pendants', parent_category_id: 'cat_pen', rank: 14 },
    { id: 'cat_pen_op', name: 'Others', handle: 'others-pendant', parent_category_id: 'cat_pen', rank: 15 },
    { id: 'cat_pen_photo', name: 'Photo', handle: 'photo', parent_category_id: 'cat_pen', rank: 16 },
    { id: 'cat_pen_sl', name: 'Single Letters', handle: 'single-letters', parent_category_id: 'cat_pen', rank: 17 },
    { id: 'cat_pen_vert', name: 'Vertical', handle: 'vertical', parent_category_id: 'cat_pen', rank: 18 },
    // Bracelet children
    { id: 'cat_brc_bangle', name: 'Bangle', handle: 'bangle', parent_category_id: 'cat_brc', rank: 20 },
    { id: 'cat_brc_cuban', name: 'Cuban Bracelet', handle: 'cuban-bracelet', parent_category_id: 'cat_brc', rank: 21 },
    { id: 'cat_brc_dragon', name: 'Dragon Scale Bracelet', handle: 'dragon-scale-bracelet', parent_category_id: 'cat_brc', rank: 22 },
    { id: 'cat_brc_inf', name: 'Infinity Bracelet', handle: 'infinity-bracelet', parent_category_id: 'cat_brc', rank: 23 },
    { id: 'cat_brc_let', name: 'Letters', handle: 'letters', parent_category_id: 'cat_brc', rank: 24 },
    { id: 'cat_brc_oth', name: 'Others Bracelet', handle: 'others-bracelet', parent_category_id: 'cat_brc', rank: 25 },
    { id: 'cat_brc_rope', name: 'Rope Bracelet', handle: 'rope-bracelet', parent_category_id: 'cat_brc', rank: 26 },
    { id: 'cat_brc_ten', name: 'Tennis Bracelet', handle: 'tennis-bracelet', parent_category_id: 'cat_brc', rank: 27 },
    // Chain children
    { id: 'cat_chn_bead', name: 'Bead', handle: 'bead', parent_category_id: 'cat_chn', rank: 30 },
    { id: 'cat_chn_box', name: 'Box', handle: 'box', parent_category_id: 'cat_chn', rank: 31 },
    { id: 'cat_chn_cuban', name: 'Cuban', handle: 'cuban', parent_category_id: 'cat_chn', rank: 32 },
    { id: 'cat_chn_dragon', name: 'Dragon Scale', handle: 'dragon-scale', parent_category_id: 'cat_chn', rank: 33 },
    { id: 'cat_chn_inf', name: 'Infinity', handle: 'infinity', parent_category_id: 'cat_chn', rank: 34 },
    { id: 'cat_chn_oth', name: 'Others', handle: 'others', parent_category_id: 'cat_chn', rank: 35 },
    { id: 'cat_chn_rope', name: 'Rope', handle: 'rope', parent_category_id: 'cat_chn', rank: 36 },
    { id: 'cat_chn_ten', name: 'Tennis', handle: 'tennis', parent_category_id: 'cat_chn', rank: 37 },
    // Ring children
    { id: 'cat_rng_band', name: 'Band', handle: 'band', parent_category_id: 'cat_rng', rank: 40 },
    { id: 'cat_rng_bp', name: 'Big Pointer Ring', handle: 'big-pointer-ring', parent_category_id: 'cat_rng', rank: 41 },
    { id: 'cat_rng_champ', name: 'Champion', handle: 'champion', parent_category_id: 'cat_rng', rank: 42 },
    { id: 'cat_rng_cock', name: 'Cocktail', handle: 'cocktail', parent_category_id: 'cat_rng', rank: 43 },
    { id: 'cat_rng_let', name: 'Letters Ring', handle: 'letters-ring', parent_category_id: 'cat_rng', rank: 44 },
    { id: 'cat_rng_oth', name: 'Others Ring', handle: 'others-ring', parent_category_id: 'cat_rng', rank: 45 },
    // Ready To Ship
    { id: 'cat_rts', name: 'Ready To Ship', handle: 'ready-to-ship', parent_category_id: null, rank: 50 },
    { id: 'cat_rts_ch', name: 'Chains', handle: 'chains-rts', parent_category_id: 'cat_rts', rank: 51 },
  ]
  return rows
}

function buildNineLevelNestedReplyTree(rootId: string) {
  let current: Record<string, unknown> = {
    id: `${rootId}_lvl9`,
    product_id: 'prod_overflow_custom',
    parent_id: `${rootId}_lvl8`,
    reviewer_name: 'DeepCollectorLevelNineWithoutSpaces1234567890',
    content:
      'Level9UnbrokenToken_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    review_date: '2026-03-10 00:15:00',
    media: [],
    children: [],
  }
  for (let lvl = 8; lvl >= 1; lvl -= 1) {
    current = {
      id: `${rootId}_lvl${lvl}`,
      product_id: 'prod_overflow_custom',
      parent_id: lvl === 1 ? rootId : `${rootId}_lvl${lvl - 1}`,
      reviewer_name: `ThreadUserLevel${lvl}`,
      content: `Reply depth ${lvl}: checking narrow mobile wrapping with unbroken token ${'X'.repeat(80)}`,
      review_date: '2026-03-10 00:15:00',
      media: [],
      children: [current],
    }
  }
  return [current]
}

describe('Item 258 Unit: 41-Entry Taxonomy Alignment, Nav Sanitization, Trusted Official Flag & Video Poster', () => {
  it('P1-1: aligns 100% with all 41 authoritative legacy-to-canonical mappings and keeps others-pendant active', async () => {
    const entries = Object.entries(LEGACY_CUSTOM_CATEGORY_PATH_MAP)
    assert.equal(entries.length, 41, 'Expected strictly 41 authoritative legacy category mappings')

    // Active canonical `others-pendant` must NEVER be classified as retired
    assert.equal(isLegacyRetiredCategoryHandle('others-pendant'), false)
    assert.equal(isLegacyRedirectedCategoryHandle('others-pendant'), false)
    assert.equal(canonicalizeLegacyCustomSlug('others-pendant'), 'others-pendant')
    // Retired `others-pendant-personalized` maps to `high-custom/pendant/others-pendant`
    assert.equal(isLegacyRetiredCategoryHandle('others-pendant-personalized'), true)
    assert.deepEqual(LEGACY_CUSTOM_CATEGORY_PATH_MAP['others-pendant-personalized'], [
      'high-custom',
      'pendant',
      'others-pendant',
    ])

    const fullIndex = buildCategoryIndex(buildFullAuthoritativeMockCategories(), [])

    // Active canonical `high-custom/pendant/others-pendant` resolves as HTTP 200 match
    const activeOthers = resolveCategoryRoute(
      ['high-custom', 'pendant', 'others-pendant'],
      fullIndex
    )
    assert.equal(activeOthers.kind, 'match')
    if (activeOthers.kind === 'match') {
      assert.equal(activeOthers.node.href, '/product-category/high-custom/pendant/others-pendant')
    }

    // Flat `/product-category/others-pendant` redirects to active nested canonical URL
    assert.deepEqual(resolveCategoryRoute(['others-pendant'], fullIndex), {
      kind: 'redirect',
      destination: '/product-category/high-custom/pendant/others-pendant',
    })

    // Verify EVERY SINGLE ONE of the 41 legacy handles resolves in 1 hop to its exact canonical URL
    for (const [legacyHandle, expectedSegs] of entries) {
      const expectedHref = `/product-category/${expectedSegs.join('/')}`
      assert.equal(isLegacyRetiredCategoryHandle(legacyHandle), true)
      assert.deepEqual(
        resolveCategoryRoute([legacyHandle], fullIndex),
        { kind: 'redirect', destination: expectedHref },
        `41-map mismatch for /product-category/${legacyHandle}`
      )
      assert.equal(
        resolveLegacyCategoryShortcut('semi-custom', { type: legacyHandle }, fullIndex),
        expectedHref,
        `41-map shortcut mismatch for /semi-custom?type=${legacyHandle}`
      )
      assert.equal(
        toSafeInternalHref(`/product-category/${legacyHandle}`),
        expectedHref,
        `41-map toSafeInternalHref mismatch for /product-category/${legacyHandle}`
      )
    }

    // Unknown `*-personalized` falls back to `/product-category/high-custom` (never 404 path)
    assert.deepEqual(resolveCategoryRoute(['unknown-personalized'], fullIndex), {
      kind: 'redirect',
      destination: '/product-category/high-custom',
    })
    assert.equal(
      toSafeInternalHref('/product-category/unknown-personalized'),
      '/product-category/high-custom'
    )
    // Dynamic live-index child `name-pendants-personalized` resolves in 1 hop
    assert.deepEqual(resolveCategoryRoute(['name-pendants-personalized'], fullIndex), {
      kind: 'redirect',
      destination: '/product-category/high-custom/pendant/name-pendants',
    })

    // Verify next.config.ts keeps only exact verified static redirects (no broad 404 regexes)
    const redirects = (await nextConfig.redirects?.()) as
      | Array<{ source: string; destination: string; permanent?: boolean }>
      | undefined
    assert.ok(Array.isArray(redirects))
    for (const source of [
      '/product-category/semi-custom',
      '/product-category/fullsemi',
    ]) {
      const rule:
        | { source: string; destination: string; permanent?: boolean }
        | undefined = redirects.find((r) => r.source === source)
      assert.ok(rule, `Missing next.config.ts redirect for ${source}`)
      assert.equal(rule.permanent, true)
    }
    assert.equal(
      redirects.some((r) => r.source.includes('others-pendant') || r.source.includes('-personalized')),
      false,
      'next.config.ts must not contain broad regex redirects that cause 404s or hijack others-pendant'
    )
  })

  it('P2-1 & P2-2: sanitizes dirty nav trees (strict 3-item order + Ready To Ship children) and query-based internal hrefs', () => {
    assert.deepEqual(
      DEFAULT_NAV_MENU.map((m) => m.name),
      ['Custom', 'Ready To Ship', 'Woman']
    )
    assert.equal(CANONICAL_CUSTOM_NAV_CATEGORIES.length, 8)

    // Dirty tree with reversed order, Signature Designs, fullsemi, personalized grandchildren, and dirty Ready To Ship children
    const projected = projectNavCategoryTree([
      {
        name: 'Ready To Ship',
        slug: 'ready-to-ship',
        children: [
          { name: 'Chains', slug: 'chains-rts', children: [] },
          { name: 'Signature Designs', slug: 'sig-dirty', children: [] },
          { name: 'Ring Personalized', slug: 'ring-personalized', children: [] },
          { name: 'Full&Semi', slug: 'fullsemi', children: [] },
        ],
      },
      {
        name: 'Signature Designs',
        slug: 'semi-custom',
        children: [
          { name: 'Logo Pendant Personalized', slug: 'logo-pendant-personalized', children: [] },
          { name: 'Unknown Personalized', slug: 'unknown-personalized', children: [] },
        ],
      },
      {
        name: 'Full&Semi Rings',
        slug: 'fullsemi',
        children: [{ name: 'Big Pointer', slug: 'big-pointer' }],
      },
      {
        name: 'Custom',
        slug: 'high-custom',
        children: [
          {
            name: 'Pendant',
            slug: 'pendant',
            children: [
              { name: 'Others', slug: 'others-pendant' },
              { name: 'Signature Designs Leak', slug: 'sig-leak' },
            ],
          },
        ],
      },
    ])

    assert.deepEqual(
      projected.map((m) => m.name),
      ['Custom', 'Ready To Ship', 'Woman']
    )
    assert.deepEqual(
      projected[0].children.map((c) => c.slug),
      ['pendant', 'chain', 'ring', 'bracelet', 'earrings', 'grillz', 'watch', 'glasses']
    )
    // Pendant preserves active `others-pendant` and mapped `logo`, drops Signature Designs leak
    const pendantChildren = projected[0].children.find((c) => c.slug === 'pendant')?.children ?? []
    assert.ok(pendantChildren.some((gc) => gc.slug === 'others-pendant'))
    assert.ok(pendantChildren.some((gc) => gc.slug === 'logo'))
    assert.equal(
      pendantChildren.some((gc) => /signature/i.test(gc.name)),
      false
    )
    // Ready To Ship only keeps clean `chains-rts`
    assert.deepEqual(
      projected[1].children.map((c) => c.slug),
      ['chains-rts']
    )

    // Out-of-order + dirty props passed directly into sanitizeNavMenuItems
    const sanitized = sanitizeNavMenuItems([
      { key: 'woman', name: 'Woman', href: '/shop?tag=woman', hideShopAll: true, children: [] },
      {
        key: 'ready-to-ship',
        name: 'Ready To Ship',
        href: '/ready-to-ship',
        children: [
          { name: 'Signature Designs', slug: 'semi-custom', href: '/semi-custom', children: [] },
          { name: 'Cuban Chains', slug: 'cuban-rts', href: '/ready-to-ship?type=cuban-rts', children: [] },
        ],
      },
      { key: 'fullsemi', name: 'Full&Semi', href: '/product-category/fullsemi', children: [] },
      {
        key: 'full-custom',
        name: 'Custom',
        href: '/full-custom',
        children: [
          { name: 'Signature Designs', slug: 'semi-custom', href: '/semi-custom', children: [] },
        ],
      },
    ])
    assert.deepEqual(
      sanitized.map((m) => m.name),
      ['Custom', 'Ready To Ship', 'Woman']
    )
    assert.deepEqual(
      sanitized[1].children.map((c) => c.slug),
      ['cuban-rts']
    )
    assert.equal(sanitized[0].children.length, 8)

    // Query param & category filter canonicalization in toSafeInternalHref (P2-1 & P2-2)
    assert.equal(
      toSafeInternalHref('/semi-custom?type=pendant-personalized&subtype=name-pendants&utm_campaign=alpha'),
      '/product-category/high-custom/pendant/name-pendants?utm_campaign=alpha'
    )
    assert.equal(
      toSafeInternalHref('/semi-custom?type=pendant-personalized&subtype=name-pendants-personalized&utm_source=local&tag=abc'),
      '/product-category/high-custom/pendant/name-pendants?utm_source=local&tag=abc'
    )
    assert.equal(
      toSafeInternalHref('/semi-custom?type=others-pendant'),
      '/product-category/high-custom/pendant/others-pendant'
    )
    assert.equal(
      toSafeInternalHref('/product-category/semi-custom/others-pendant'),
      '/product-category/high-custom/pendant/others-pendant'
    )
    assert.equal(
      toSafeInternalHref('/product-category/name-pendants-personalized'),
      '/product-category/high-custom/pendant/name-pendants'
    )
    assert.equal(
      toSafeInternalHref('/product-category/semi-custom/pendant-personalized/name-pendants'),
      '/product-category/high-custom/pendant/name-pendants'
    )
    assert.equal(
      toSafeInternalHref('/semi-custom?subtype=ring-personalized&utm_source=local'),
      '/product-category/high-custom/ring?utm_source=local'
    )
    assert.equal(
      toSafeInternalHref('/semi-custom?type=&tag=abc'),
      '/product-category/high-custom?tag=abc'
    )
    assert.equal(
      toSafeInternalHref('/list?category=semi-custom&utm_source=local&tag=abc'),
      '/shop?category=high-custom&utm_source=local&tag=abc'
    )
    assert.equal(toSafeInternalHref('/list?category=semi-custom'), '/shop?category=high-custom')
    assert.equal(toSafeInternalHref('/shop?category=fullsemi&sort=newest'), '/shop?category=ring&sort=newest')
    assert.equal(
      toSafeInternalHref('/shop?category=pendant-personalized'),
      '/shop?category=pendant'
    )
    // P2-2: Multi-value dirty category query params and /ready-to-ship?type=fullsemi
    assert.equal(
      toSafeInternalHref('/shop?category=pendant&category=fullsemi'),
      '/shop?category=pendant'
    )
    assert.equal(
      toSafeInternalHref('/shop?category=pendant&category=ring-personalized'),
      '/shop?category=pendant'
    )
    assert.equal(
      toSafeInternalHref('/ready-to-ship?type=fullsemi'),
      '/ready-to-ship'
    )
    assert.equal(
      toSafeInternalHref('/ready-to-ship?type=fullsemi&utm_source=local'),
      '/ready-to-ship?utm_source=local'
    )
    assert.equal(
      toSafeInternalHref('/ready-to-ship?type=chains-rts'),
      '/ready-to-ship?type=chains-rts'
    )
  })

  it('P1-3 & P2-7: enforces trusted-only official concierge flag and preserves valid video poster_url without polluting image count', () => {
    // Customer names with fuzzy keywords MUST NEVER be marked official
    assert.equal(
      isTrustedOfficialDiscussionAuthor({
        id: 'uuid-9991',
        reviewerName: 'Studio Atelier',
      }),
      false
    )
    assert.equal(
      isTrustedOfficialDiscussionAuthor({
        id: 'uuid-9992',
        reviewerName: '365D4U',
      }),
      false
    )
    assert.equal(
      isTrustedOfficialDiscussionAuthor({
        id: 'wp-comment-500',
        reviewerName: 'Studio Atelier',
      }),
      false
    )
    // Trusted conditions ONLY
    assert.equal(
      isTrustedOfficialDiscussionAuthor({
        id: 'uuid-9993',
        reviewerName: 'Any Display Name',
        isOfficial: true,
      }),
      true
    )
    assert.equal(
      isTrustedOfficialDiscussionAuthor({
        id: 'uuid-9994',
        reviewerName: 'Bench Specialist',
        authorRole: 'official',
      }),
      true
    )
    assert.equal(
      isTrustedOfficialDiscussionAuthor({
        id: 'wp-comment-501',
        reviewerName: 'Customer Service',
      }),
      true
    )
    assert.equal(
      isTrustedOfficialDiscussionAuthor({
        id: 'wp-comment-502',
        reviewerName: '365D4U',
      }),
      true
    )

    // Video-only product preserves safe CDN poster_url without creating an extra image slide
    const videoOnly = projectCanonicalProductDetail(
      {
        id: 'prod_vid_only',
        handle: 'video-only-piece',
        title: 'Video Only Pendant',
        sales_channel_id: 'sc_default',
        region_id: 'reg_usd',
        currency_code: 'usd',
        from_price: null,
        requires_quote: true,
        custom_pricing: {
          pricing_mode: 'custom_quote',
          currency_code: 'USD',
          deposit_cents: 5000,
          estimated_total_min_cents: null,
          estimated_total_max_cents: null,
          estimated_price_note: null,
          self_serve_deposit_enabled: false,
        },
        media: [
          {
            id: 'v1',
            type: 'video',
            url: REAL_MOCKUP_IMAGES.video,
            poster_url: REAL_MOCKUP_IMAGES.videoPoster,
          },
        ],
        variants: [],
      },
      { id: 'reg_usd', currency_code: 'usd' }
    )
    assert.ok(videoOnly)
    assert.equal(videoOnly.media.length, 1)
    assert.equal(videoOnly.media[0].type, 'video')
    assert.equal(videoOnly.media[0].posterUrl, REAL_MOCKUP_IMAGES.videoPoster)

    // Untrusted non-CDN poster_url is rejected
    const untrustedPoster = projectCanonicalProductDetail(
      {
        id: 'prod_vid_bad_poster',
        handle: 'video-bad-poster',
        title: 'Video Bad Poster',
        sales_channel_id: 'sc_default',
        region_id: 'reg_usd',
        currency_code: 'usd',
        from_price: null,
        requires_quote: true,
        media: [
          {
            id: 'v1',
            type: 'video',
            url: REAL_MOCKUP_IMAGES.video,
            poster_url: 'https://evil.example.com/poster.jpg',
          },
        ],
        variants: [],
      },
      { id: 'reg_usd', currency_code: 'usd' }
    )
    assert.ok(untrustedPoster)
    assert.equal(untrustedPoster.media.length, 1)
    assert.equal(untrustedPoster.media[0].posterUrl, null)
  })

  it('guarantees zero backdrop-blur and zero Bespoke hero badges in C1+C3 custom PDP components', () => {
    const detailSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/CustomProductDetailClient.tsx'),
      'utf8'
    )
    const communitySrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/pdp/CustomProductCommunityClient.tsx'),
      'utf8'
    )
    const footerSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/SiteFooter.tsx'),
      'utf8'
    )
    for (const [name, src] of [
      ['CustomProductDetailClient.tsx', detailSrc],
      ['CustomProductCommunityClient.tsx', communitySrc],
    ]) {
      assert.equal(/backdrop-blur|backdrop-filter/i.test(src), false, `${name} must not use backdrop-blur`)
    }
    assert.equal(detailSrc.includes('Bespoke · Made to Order'), false)
    assert.equal(footerSrc.includes('Signature Designs'), false)
  })
})

describe('Item 258 Chromium E2E: Full Round 2 Remediation Matrix (6 P1 + 11 P2)', () => {
  let upstream: Server | undefined
  let nextProc: ChildProcess | undefined
  let workspace: string | undefined
  let browser: Browser | undefined
  let origin = ''

  let wishlistSaved = false
  let wishlistCount = 87
  let sessionDelayMs = 0

  const MOCK_CATEGORIES = buildFullAuthoritativeMockCategories()

  const PRODUCTS_BY_HANDLE: Record<string, Record<string, unknown>> = {
    'jigg-custom-brush-name-pendant': {
      id: 'prod_jigg_custom',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'jigg-custom-brush-name-pendant',
      title: 'JIGG Custom Brush Name Pendant Emerald Iced',
      subtitle:
        'Built with a top-trending brush font, flowing yet bold — fully hand-set with VVS stones and emerald-tone brilliance engineered to pop on camera and in real life.',
      description:
        '<p>Built with a top-trending brush font, flowing yet bold — fully hand-set with VVS stones and emerald-tone brilliance engineered to pop on camera and in real life.</p>',
      specifications:
        '<table><tr><th>Stone Grade</th><td>D-Color VVS Moissanite (Passes Diamond Tester)</td></tr><tr><th>Lead Time</th><td>2–3 Weeks from 3D CAD Approval</td></tr></table>',
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote',
        currency_code: 'USD',
        deposit_cents: 10000,
        estimated_total_min_cents: null,
        estimated_total_max_cents: null,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      },
      currency_code: 'usd',
      from_price: null,
      favorites_count: 87,
      is_ready_to_ship: false,
      media: [
        { id: 'm1', type: 'image', url: REAL_MOCKUP_IMAGES.main, alt: 'JIGG Custom Brush Name Pendant front view' },
        { id: 'm2', type: 'image', url: REAL_MOCKUP_IMAGES.next, alt: 'JIGG Custom Brush Name Pendant link detail' },
        { id: 'm3', type: 'image', url: REAL_MOCKUP_IMAGES.prev, alt: 'JIGG Custom Brush Name Pendant studio angle' },
        {
          id: 'm4',
          type: 'video',
          url: REAL_MOCKUP_IMAGES.video,
          poster_url: REAL_MOCKUP_IMAGES.main,
          alt: 'JIGG Custom Brush Name Pendant video',
        },
      ],
      options: [],
      categories: [
        { id: 'cat_hc', handle: 'high-custom', name: 'Custom' },
        { id: 'cat_pen', handle: 'pendant', name: 'Pendant' },
      ],
      tags: [{ id: 'tag_bs', value: 'Best Seller' }],
      variants: [],
    },
    'high-value-note-custom-pendant': {
      id: 'prod_high_value_note',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'high-value-note-custom-pendant',
      title: 'Bespoke Diamond Crest',
      subtitle: 'Hand-set custom pendant.',
      description:
        '<p>Hand-set custom pendant engineered with solid 18K gold backing, laser-carved gallery vents, and hand-matched D-color VVS stones. Every detail is previewed via 2D sketch and 3D CAD renders before casting begins. Production takes 14-21 days worldwide.</p>',
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote',
        currency_code: 'USD',
        deposit_cents: 10000,
        estimated_total_min_cents: 88888888,
        estimated_total_max_cents: 99999999,
        estimated_price_note:
          'Custom quote range reflects 14K/18K solid gold weight, diamond carat tier, multi-layer bail engineering, and bespoke enamel inlay options requested during your private atelier consultation with our bench team in Los Angeles.',
        self_serve_deposit_enabled: false,
      },
      currency_code: 'usd',
      from_price: null,
      favorites_count: 85,
      is_ready_to_ship: false,
      media: [
        { id: 'hv1', type: 'image', url: REAL_MOCKUP_IMAGES.main, alt: 'View 1' },
        { id: 'hv2', type: 'image', url: REAL_MOCKUP_IMAGES.next, alt: 'View 2' },
        { id: 'hv3', type: 'image', url: REAL_MOCKUP_IMAGES.prev, alt: 'View 3' },
        { id: 'hv4', type: 'image', url: REAL_MOCKUP_IMAGES.extra1, alt: 'View 4' },
        { id: 'hv5', type: 'image', url: REAL_MOCKUP_IMAGES.extra2, alt: 'View 5' },
        { id: 'hv6', type: 'image', url: REAL_MOCKUP_IMAGES.extra3, alt: 'View 6' },
        {
          id: 'hv7',
          type: 'video',
          url: REAL_MOCKUP_IMAGES.video,
          poster_url: REAL_MOCKUP_IMAGES.main,
          alt: 'Showcase video',
        },
      ],
      options: [],
      categories: [
        { id: 'cat_hc', handle: 'high-custom', name: 'Custom' },
        { id: 'cat_pen', handle: 'pendant', name: 'Pendant' },
      ],
      // Intentionally negative-wording non-exact tag despite favorites_count: 85 (P2-10 strict whitelist test)
      tags: [{ id: 'tag_neg', value: 'Not a Best Seller' }],
      variants: [],
    },
    'overflow-stress-custom-pendant': {
      id: 'prod_overflow_custom',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'overflow-stress-custom-pendant',
      title:
        'UltraLongUnbrokenCustomJewelryCommissionIdentifierWithoutAnySpacesAtAll_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
      subtitle:
        'UnbrokenSubtitle_1234567890123456789012345678901234567890123456789012345678901234567890',
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote',
        currency_code: 'USD',
        deposit_cents: 5000,
        estimated_total_min_cents: 25000,
        estimated_total_max_cents: 35000,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      },
      currency_code: 'usd',
      from_price: null,
      favorites_count: 14,
      is_ready_to_ship: false,
      media: [
        { id: 'ov1', type: 'image', url: REAL_MOCKUP_IMAGES.ring, alt: 'Stress test view' },
      ],
      options: [],
      categories: [
        { id: 'cat_hc', handle: 'high-custom', name: 'Custom' },
        { id: 'cat_rng', handle: 'ring', name: 'Ring' },
      ],
      tags: [],
      variants: [],
    },
    'video-only-custom-pendant': {
      id: 'prod_video_only',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'video-only-custom-pendant',
      title: 'Video Only Custom Medallion',
      subtitle: 'Single-video showcase piece with dedicated CDN poster.',
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote',
        currency_code: 'USD',
        deposit_cents: 5000,
        estimated_total_min_cents: null,
        estimated_total_max_cents: null,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      },
      currency_code: 'usd',
      from_price: null,
      favorites_count: 5,
      is_ready_to_ship: false,
      media: [
        {
          id: 'vo1',
          type: 'video',
          url: REAL_MOCKUP_IMAGES.video,
          poster_url: REAL_MOCKUP_IMAGES.videoPoster,
          alt: 'Video only medallion',
        },
      ],
      options: [],
      categories: [
        { id: 'cat_hc', handle: 'high-custom', name: 'Custom' },
        { id: 'cat_pen', handle: 'pendant', name: 'Pendant' },
      ],
      tags: [],
      variants: [],
    },
    'single-photo-custom-ring': {
      id: 'prod_single_ring',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'single-photo-custom-ring',
      title: 'One-of-One Custom Championship Ring',
      subtitle: 'Sculpted solid gold championship ring crafted strictly to order.',
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote',
        currency_code: 'USD',
        deposit_cents: 5000,
        estimated_total_min_cents: 65000,
        estimated_total_max_cents: 65000,
        estimated_price_note: null,
        self_serve_deposit_enabled: false,
      },
      currency_code: 'usd',
      from_price: null,
      favorites_count: 0,
      is_ready_to_ship: false,
      media: [
        { id: 's1', type: 'image', url: REAL_MOCKUP_IMAGES.ring, alt: 'Custom ring solo view' },
      ],
      options: [],
      categories: [
        { id: 'cat_hc', handle: 'high-custom', name: 'Custom' },
        { id: 'cat_rng', handle: 'ring', name: 'Ring' },
      ],
      tags: [],
      variants: [],
    },
    'ready-to-ship-cuban-chain': {
      id: 'prod_rts_cuban',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'ready-to-ship-cuban-chain',
      title: '12mm Iced Cuban Link Chain',
      subtitle: 'In-stock VVS moissanite Cuban link chain ready for express dispatch.',
      requires_quote: false,
      currency_code: 'usd',
      from_price: '290.00',
      favorites_count: 42,
      is_ready_to_ship: true,
      media: [
        { id: 'c1', type: 'image', url: REAL_MOCKUP_IMAGES.chain, alt: 'Cuban chain' },
      ],
      options: [
        { id: 'opt_color', title: 'Color', values: ['White Gold', 'Yellow Gold'] },
        { id: 'opt_len', title: 'Length', values: ['18 inch', '20 inch'] },
      ],
      categories: [
        { id: 'cat_rts', handle: 'ready-to-ship', name: 'Ready To Ship' },
      ],
      tags: [],
      variants: [
        {
          id: 'var_rts_1',
          title: 'White Gold / 18 inch',
          sku: 'CUB-12-WG-18',
          price: '290.00',
          compare_at_price: '390.00',
          in_stock: true,
          options: [
            { option_id: 'opt_color', value: 'White Gold' },
            { option_id: 'opt_len', value: '18 inch' },
          ],
        },
        {
          id: 'var_rts_2',
          title: 'Yellow Gold / 20 inch',
          sku: 'CUB-12-YG-20',
          price: '320.00',
          compare_at_price: null,
          in_stock: true,
          options: [
            { option_id: 'opt_color', value: 'Yellow Gold' },
            { option_id: 'opt_len', value: '20 inch' },
          ],
        },
      ],
    },
  }

  function buildDiscussionPayload(productIdsRaw: string) {
    if (productIdsRaw.includes('prod_overflow_custom')) {
      return {
        total: 10,
        current_page: 1,
        max_pages: 1,
        reviews: [
          {
            id: 'qa_overflow_root',
            product_id: 'prod_overflow_custom',
            parent_id: null,
            reviewer_name: 'OverflowCustomerTester',
            content:
              'Unbroken130CharComment_' + 'Z'.repeat(125),
            review_date: '2026-03-10 00:15:00',
            media: [],
            children: buildNineLevelNestedReplyTree('qa_overflow_root'),
          },
        ],
      }
    }

    return {
      total: 36,
      current_page: 1,
      max_pages: 4,
      reviews: [
        {
          id: 'qa_1',
          product_id: 'prod_jigg_custom',
          parent_id: null,
          reviewer_name: 'dontak95',
          content:
            'White — would go crazy in full white gold with iced brush lettering.',
          review_date: '2026-03-10 00:15:00',
          media: [],
          children: [
            {
              id: 'qa_1_official',
              product_id: 'prod_jigg_custom',
              parent_id: 'qa_1',
              reviewer_name: 'Bench Lead',
              author_role: 'official',
              content:
                "Color noted. Full white gold pops cleanly under light — let us know your letters and size and we'll quote you right away.",
              review_date: '2026-03-10 01:20:00',
              media: [],
              children: [],
            },
            {
              id: 'qa_1_studio_customer',
              product_id: 'prod_jigg_custom',
              parent_id: 'qa_1',
              reviewer_name: 'Studio Atelier',
              content: 'Agreed, white gold with emerald borders looks super sharp!',
              review_date: '2026-03-10 02:00:00',
              media: [],
              children: [],
            },
            {
              id: 'wp-comment-77',
              product_id: 'prod_jigg_custom',
              parent_id: 'qa_1',
              reviewer_name: 'Customer Service',
              content: 'Historical official archive reply from WooCommerce.',
              review_date: '2026-03-10 03:00:00',
              media: [],
              children: [],
            },
            {
              id: 'wp-comment-88',
              product_id: 'prod_jigg_custom',
              parent_id: 'qa_1',
              reviewer_name: 'VIP Shopper',
              content: 'Historical customer reply from WooCommerce.',
              review_date: '2026-03-10 04:00:00',
              media: [],
              children: [],
            },
          ],
        },
      ],
    }
  }

  before(async () => {
    upstream = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')

      if (url.pathname === '/store/catalog/context') {
        res.end(
          JSON.stringify({
            region: {
              id: 'reg_usd',
              name: 'United States',
              currency_code: 'usd',
              countries: [{ iso_2: 'us', display_name: 'United States' }],
            },
            sales_channel_ids: ['sc_default'],
            default_sales_channel_id: 'sc_default',
          })
        )
        return
      }

      if (url.pathname === '/store/product-categories') {
        const offset = Number(url.searchParams.get('offset') ?? '0')
        const limit = Number(url.searchParams.get('limit') ?? '100')
        const slice = MOCK_CATEGORIES.slice(offset, offset + limit)
        res.end(
          JSON.stringify({
            count: MOCK_CATEGORIES.length,
            product_categories: slice,
          })
        )
        return
      }

      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'category_tree_all') {
          res.end(
            JSON.stringify([
              {
                slug: 'high-custom',
                name: 'Custom',
                url: '/full-custom',
                children: [
                  {
                    name: 'Pendant',
                    slug: 'pendant',
                    children: [
                      { name: 'Name Pendants', slug: 'name-pendants' },
                      { name: 'Others', slug: 'others-pendant' },
                    ],
                  },
                  { name: 'Chain', slug: 'chain', children: [] },
                  { name: 'Ring', slug: 'ring', children: [] },
                  { name: 'Bracelet', slug: 'bracelet', children: [] },
                  { name: 'Earrings', slug: 'earrings', children: [] },
                  { name: 'Grillz', slug: 'grillz', children: [] },
                  { name: 'Watch', slug: 'watch', children: [] },
                  { name: 'Glasses', slug: 'glasses', children: [] },
                ],
              },
              {
                slug: 'semi-custom',
                name: 'Signature Designs',
                url: '/semi-custom',
                children: [{ name: 'Pendant Personalized', slug: 'pendant-personalized', children: [] }],
              },
              {
                slug: 'ready-to-ship',
                name: 'Ready To Ship',
                url: '/ready-to-ship',
                children: [
                  { name: 'Chains', slug: 'chains-rts', children: [] },
                  { name: 'Signature Designs Dirty', slug: 'semi-custom', children: [] },
                ],
              },
            ])
          )
          return
        }
        if (action === 'homepage_settings' || action === 'top_ads') {
          res.end(
            JSON.stringify({
              data: {
                top_ads: [
                  {
                    text: 'New pieces from $2xx all pass diamond test',
                    link_url: '/semi-custom/',
                  },
                ],
                slides: [],
                categories: [],
                videos: [],
              },
            })
          )
          return
        }
        if (action === 'global_policies') {
          res.end(
            JSON.stringify({
              process_custom: '<p>2D Sketch to 3D CAD to Hand-Set Casting and Insured Delivery.</p>',
              shipping: '<p>Free insured US delivery and $300+ international express.</p>',
              refund_returns: '<p>1.5-year free craftsmanship warranty included.</p>',
              faqs: [],
            })
          )
          return
        }
        if (action === 'product_reviews') {
          res.end(
            JSON.stringify(
              buildDiscussionPayload(
                url.searchParams.get('product_id') ??
                  url.searchParams.get('product_ids') ??
                  ''
              )
            )
          )
          return
        }
        if (action === 'reviews') {
          res.end(
            JSON.stringify({
              total: 128,
              current_page: 1,
              max_pages: 4,
              reviews: [
                {
                  id: 'rev_1',
                  reviewer_name: 'Marcus K.',
                  rating: 5,
                  title: 'Insane shine on my custom brush pendant',
                  content:
                    '3D CAD came back in 2 days and the final VVS setting passed the diamond tester right out of the box.',
                  review_date: '2026-03-10 00:15:00',
                  media: [
                    {
                      type: 'image',
                      url: REAL_MOCKUP_IMAGES.main,
                      preview_url: REAL_MOCKUP_IMAGES.main,
                    },
                  ],
                  helpful_count: 9,
                },
              ],
            })
          )
          return
        }
        res.end(JSON.stringify({ data: {} }))
        return
      }

      if (url.pathname.startsWith('/store/catalog/products/')) {
        const handle = decodeURIComponent(url.pathname.slice('/store/catalog/products/'.length))
        if (handle === 'legacy-ring-alias') {
          res.end(JSON.stringify({ redirect_to: '/product/jigg-custom-brush-name-pendant' }))
          return
        }
        const found = PRODUCTS_BY_HANDLE[handle]
        if (!found) {
          res.statusCode = 404
          res.end(JSON.stringify({ message: 'Not found' }))
          return
        }
        const product =
          handle === 'jigg-custom-brush-name-pendant'
            ? { ...found, favorites_count: wishlistCount }
            : found
        res.end(
          JSON.stringify({
            region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
            product,
          })
        )
        return
      }

      if (url.pathname === '/store/catalog/products') {
        res.end(
          JSON.stringify({
            count: 2,
            products: [
              PRODUCTS_BY_HANDLE['jigg-custom-brush-name-pendant'],
              PRODUCTS_BY_HANDLE['ready-to-ship-cuban-chain'],
            ],
          })
        )
        return
      }

      if (url.pathname === '/store/catalog/facets') {
        res.end(JSON.stringify({ tags: [], collections: [] }))
        return
      }

      if (url.pathname === '/store/reviews') {
        const type = url.searchParams.get('type')
        if (type === 'product_comment') {
          res.end(
            JSON.stringify(
              buildDiscussionPayload(
                url.searchParams.get('product_id') ??
                  url.searchParams.get('product_ids') ??
                  ''
              )
            )
          )
          return
        }
        res.end(
          JSON.stringify({
            total: 128,
            current_page: 1,
            max_pages: 4,
            reviews: [
              {
                id: 'rev_1',
                reviewer_name: 'Marcus K.',
                rating: 5,
                title: 'Insane shine on my custom brush pendant',
                content:
                  '3D CAD came back in 2 days and the final VVS setting passed the diamond tester right out of the box.',
                review_date: '2026-03-10 00:15:00',
                media: [
                  {
                    type: 'image',
                    url: REAL_MOCKUP_IMAGES.main,
                    preview_url: REAL_MOCKUP_IMAGES.main,
                  },
                ],
                helpful_count: 9,
              },
            ],
          })
        )
        return
      }

      if (url.pathname === '/store/account/profile' && req.method === 'GET') {
        const sendProfile = () => {
          const auth = req.headers.authorization ?? ''
          if (auth === 'Bearer at_item258_valid') {
            res.end(
              JSON.stringify({
                id: 'cust_item258',
                email: 'collector@example.com',
                first_name: 'Jordan',
                last_name: 'Reed',
                phone: null,
                email_verified: true,
                has_password: true,
                linked_providers: ['emailpass'],
                active_session_count: 1,
              })
            )
            return
          }
          res.statusCode = 401
          res.end(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Unauthorized' }))
        }
        if (sessionDelayMs > 0) {
          setTimeout(sendProfile, sessionDelayMs)
        } else {
          sendProfile()
        }
        return
      }

      if (url.pathname === '/store/customers/me/wishlist' && req.method === 'POST') {
        const auth = req.headers.authorization ?? ''
        if (auth !== 'Bearer at_item258_valid') {
          res.statusCode = 401
          res.end(JSON.stringify({ message: 'Unauthorized' }))
          return
        }
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
            action?: string
            product_id?: string
          }
          if (body.product_id === 'prod_high_value_note') {
            res.end(
              JSON.stringify({
                saved: body.action !== 'remove',
                favorites_count: body.action !== 'remove' ? 86 : 85,
                ids: body.action !== 'remove' ? ['prod_high_value_note'] : [],
              })
            )
            return
          }
          if (body.action === 'remove') {
            wishlistSaved = false
            wishlistCount = Math.max(0, wishlistCount - 1)
          } else {
            wishlistSaved = true
            wishlistCount += 1
          }
          res.end(
            JSON.stringify({
              saved: wishlistSaved,
              favorites_count: wishlistCount,
              ids: wishlistSaved ? ['prod_jigg_custom'] : [],
            })
          )
        })
        return
      }

      if (url.pathname === '/store/tracking/events' && req.method === 'POST') {
        res.statusCode = 202
        res.end(JSON.stringify({ event_id: 'mock_evt', queued: false }))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ message: 'Not found' }))
    })

    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', resolve))
    const upstreamPort = (upstream.address() as AddressInfo).port
    const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      MEDUSA_BACKEND_URL: upstreamOrigin,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamOrigin,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item258',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item258',
      STOREFRONT_COOKIE_SECRET: 'item258_test_secret_at_least_32_characters_long',
      ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
    }
    delete env.APP_ORIGIN
    delete env.NEXT_PUBLIC_SITE_URL

    const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM258_USE_BUILD !== '1') {
      workspace = await mkdtemp(path.join(WEB_ROOT, '.item258-'))
      cwd = path.join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(
        path.resolve(WEB_ROOT, '../../packages'),
        path.join(workspace, 'packages'),
        'dir'
      )
      for (const file of [
        'src',
        'public',
        'package.json',
        'next.config.ts',
        'postcss.config.mjs',
        'tsconfig.json',
      ]) {
        await cp(path.join(WEB_ROOT, file), path.join(cwd, file), { recursive: true })
      }
      await promisify(execFile)(process.execPath, [cli, 'build'], { cwd, env })
    }

    const server = spawn(process.execPath, [cli, 'start', '-H', '127.0.0.1', '-p', '0'], {
      cwd,
      env,
    })
    nextProc = server
    origin = await new Promise<string>((resolve, reject) => {
      let output = ''
      const timeout = setTimeout(() => reject(new Error(output)), 25000)
      server.once('exit', () => {
        clearTimeout(timeout)
        reject(new Error(output))
      })
      server.once('error', reject)
      server.stderr.on('data', (chunk) => {
        output += chunk
      })
      server.stdout.on('data', (chunk) => {
        output += chunk
        const local = output.match(/http:\/\/127\.0\.0\.1:\d+/)
        if (local && output.includes('Ready in')) {
          clearTimeout(timeout)
          resolve(local[0])
        }
      })
    })

    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (nextProc && nextProc.exitCode === null) {
      nextProc.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 3000)
        nextProc!.once('exit', () => {
          clearTimeout(t)
          resolve()
        })
      })
    }
    if (upstream) {
      await new Promise<void>((resolve) => upstream!.close(() => resolve()))
    }
    if (workspace) {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  async function openContextPage(
    viewport: { width: number; height: number },
    options: {
      isMobile?: boolean
      deviceScaleFactor?: number
      liveCdn?: boolean
      javaScriptEnabled?: boolean
      timezoneId?: string
    } = {}
  ): Promise<{ page: Page; consoleErrors: string[]; pageErrors: string[] }> {
    const context = await browser!.newContext({
      baseURL: origin,
      viewport,
      isMobile: options.isMobile ?? false,
      hasTouch: options.isMobile ?? false,
      deviceScaleFactor: options.deviceScaleFactor ?? 1,
      javaScriptEnabled: options.javaScriptEnabled ?? true,
      timezoneId: options.timezoneId,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => pageErrors.push(err.message))
    if (!options.liveCdn) {
      await page.route('**/*', (route) => {
        const url = route.request().url()
        if (url.startsWith(origin)) {
          void route.continue()
          return
        }
        if (url.endsWith('.mp4')) {
          void route.fulfill({
            status: 200,
            contentType: 'video/mp4',
            body: TINY_MP4_PLACEHOLDER,
          })
          return
        }
        if (url.includes('img.3654u.top') || url.includes('img.365d4u.com')) {
          void route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: MOCK_JEWELRY_SVG,
          })
          return
        }
        void route.abort()
      })
    }
    return { page, consoleErrors, pageErrors }
  }

  async function assertZeroOverflowAndNoBlur(page: Page, label: string) {
    const metrics = await page.evaluate(() => {
      const overflow =
        document.documentElement.scrollWidth - document.documentElement.clientWidth
      let blurCount = 0
      for (const el of document.querySelectorAll('*')) {
        const st = getComputedStyle(el)
        if (
          (st.backdropFilter && st.backdropFilter !== 'none') ||
          ((st as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter &&
            (st as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter !== 'none')
        ) {
          blurCount += 1
        }
      }
      return { overflow, blurCount }
    })
    assert.ok(
      metrics.overflow <= 0,
      `${label}: horizontal overflow ${metrics.overflow}px`
    )
    assert.equal(metrics.blurCount, 0, `${label}: expected zero backdrop-blur`)
  }

  it('preserves campaign IDs on legacy shortcuts and pre-stream alias redirects', async () => {
    const campaign = new URLSearchParams({
      utm_source: 'ig', utm_medium: 'social', utm_content: 'abc', utm_term: 'jewelry', utm_id: 'id',
      utm_campaign: 'A&B', ad_id: 'a', adset_id: 'b', campaign_id: 'c',
      fbclid: 'IwY2xjawAbCdEf123-_XYZ' + 'x'.repeat(380), gclid: 'g'.repeat(300), gbraid: 'gb', wbraid: 'wb', ttclid: 'tt',
    })
    for (const path of ['/ready-to-ship', '/list', '/brand/demo', '/product-tag/ring', '/product/legacy-ring-alias']) {
      const response = await fetch(origin + path + '?' + campaign + '&token=private', { redirect: 'manual' })
      assert.equal(response.status, 308, path)
      const location = new URL(response.headers.get('location')!, origin)
      for (const [key, value] of campaign) assert.equal(location.searchParams.get(key), value, path + ' ' + key)
      assert.equal(location.searchParams.has('token'), false)
    }
  })

  it('P1-1 + P1-2 + P2-1: verifies 32-row live HTTP single-hop 308 matrix (trailing slashes, 41-map, multi-level, query preservation, open-redirect guard, active others-pendant 200)', async () => {
    // 1. Active canonical `high-custom/pendant/others-pendant` must return HTTP 200 directly
    const activeOthersRes = await fetch(
      `${origin}/product-category/high-custom/pendant/others-pendant`,
      { redirect: 'manual' }
    )
    assert.equal(
      activeOthersRes.status,
      200,
      'Active canonical /product-category/high-custom/pendant/others-pendant must return 200'
    )

    // 2. Normal non-legacy routes & canonical full category paths retain exact original trailing-slash 308 behavior
    for (const [slashSource, expectedClean] of [
      ['/shop/', '/shop'],
      ['/product-category/high-custom/', '/product-category/high-custom'],
      ['/product-category/high-custom/ring/', '/product-category/high-custom/ring'],
      ['/product-category/high-custom/pendant/logo/', '/product-category/high-custom/pendant/logo'],
      ['/product-category/high-custom/pendant/others-pendant/', '/product-category/high-custom/pendant/others-pendant'],
      ['/product-category/ready-to-ship/', '/product-category/ready-to-ship'],
    ]) {
      const res = await fetch(`${origin}${slashSource}`, { redirect: 'manual' })
      assert.equal(res.status, 308, `Expected trailing-slash 308 for ${slashSource}`)
      const loc = res.headers.get('location') ?? ''
      const normalized = loc.startsWith('http')
        ? new URL(loc).pathname + new URL(loc).search
        : loc
      assert.equal(normalized, expectedClean)
      const destRes = await fetch(`${origin}${normalized}`, { redirect: 'manual' })
      assert.equal(destRes.status, 200, `Expected 200 for ${normalized}`)
    }

    // 3. Comprehensive single-hop 308 -> 200 legacy & alias redirect matrix (P1-2a, P1-2b, P2-1)
    const cases: Array<[string, string]> = [
      ['/semi-custom', '/product-category/high-custom'],
      ['/semi-custom/', '/product-category/high-custom'],
      ['/semi-custom?utm_source=local&tag=abc', '/product-category/high-custom?utm_source=local&tag=abc'],
      ['/semi-custom/?utm_source=local&tag=abc', '/product-category/high-custom?utm_source=local&tag=abc'],
      ['/semi-custom?type=', '/product-category/high-custom'],
      ['/semi-custom/?type=&utm_source=test', '/product-category/high-custom?utm_source=test'],
      ['/semi-custom?type=pendant-personalized', '/product-category/high-custom/pendant'],
      ['/semi-custom/?type=pendant-personalized', '/product-category/high-custom/pendant'],
      ['/semi-custom?type=ring-personalized&utm_source=local&tag=abc', '/product-category/high-custom/ring?utm_source=local&tag=abc'],
      ['/semi-custom/?type=ring-personalized&utm_source=local&tag=abc', '/product-category/high-custom/ring?utm_source=local&tag=abc'],
      // P2-1 multi-value query param preservation across static and dynamic redirects
      ['/product-category/semi-custom?tag=abc&tag=xyz&utm_source=local', '/product-category/high-custom?tag=abc&tag=xyz&utm_source=local'],
      ['/product-category/pendant-personalized?tag=abc&tag=xyz&utm_source=local', '/product-category/high-custom/pendant?tag=abc&tag=xyz&utm_source=local'],
      ['/product-category/pendant-personalized/?tag=abc&tag=xyz&utm_source=local', '/product-category/high-custom/pendant?tag=abc&tag=xyz&utm_source=local'],
      ['/semi-custom?type=ring-personalized&tag=abc&tag=xyz&utm_source=local', '/product-category/high-custom/ring?tag=abc&tag=xyz&utm_source=local'],
      ['/semi-custom/?type=ring-personalized&tag=abc&tag=xyz&utm_source=local', '/product-category/high-custom/ring?tag=abc&tag=xyz&utm_source=local'],
      ['/semi-custom?type=pendant-personalized&subtype=name-pendants&utm_campaign=alpha', '/product-category/high-custom/pendant/name-pendants?utm_campaign=alpha'],
      ['/semi-custom?subtype=ring-personalized', '/product-category/high-custom/ring'],
      ['/semi-custom?type=&type=chain-personalized', '/product-category/high-custom/chain'],
      ['/semi-custom?type=//evil.com', '/product-category/high-custom'],
      ['/product-category/semi-custom', '/product-category/high-custom'],
      ['/product-category/semi-custom/', '/product-category/high-custom'],
      ['/product-category/fullsemi', '/product-category/high-custom/ring'],
      ['/product-category/fullsemi/', '/product-category/high-custom/ring'],
      // P1-2a: Non-canonical flat & missing-parent trailing-slash aliases MUST take a single 308 hop
      ['/product-category/high-custom/fullsemi/', '/product-category/high-custom/ring'],
      ['/product-category/high-custom/others-pendant/', '/product-category/high-custom/pendant/others-pendant'],
      ['/product-category/ring/', '/product-category/high-custom/ring'],
      ['/product-category/logo/', '/product-category/high-custom/pendant/logo'],
      ['/product-category/name-pendants/', '/product-category/high-custom/pendant/name-pendants'],
      ['/product-category/high-custom/logo/', '/product-category/high-custom/pendant/logo'],
      ['/product-category/high-custom/others/', '/product-category/high-custom/chain/others'],
      ['/product-category/high-custom/name-pendants/', '/product-category/high-custom/pendant/name-pendants'],
      ['/product-category/big-pointer-ring/', '/product-category/high-custom/ring/big-pointer-ring'],
      // P1-2b: Mixed legacy parent paths MUST preserve valid active leaves (with & without trailing slash)
      ['/product-category/semi-custom/pendant-personalized/name-pendants', '/product-category/high-custom/pendant/name-pendants'],
      ['/product-category/semi-custom/pendant-personalized/name-pendants/', '/product-category/high-custom/pendant/name-pendants'],
      ['/product-category/semi-custom/pendant-personalized/name-pendants-personalized', '/product-category/high-custom/pendant/name-pendants'],
      ['/product-category/semi-custom/pendant-personalized/name-pendants-personalized/', '/product-category/high-custom/pendant/name-pendants'],
      ['/product-category/semi-custom/pendant-personalized/others-pendant', '/product-category/high-custom/pendant/others-pendant'],
      ['/product-category/semi-custom/pendant-personalized/others-pendant/', '/product-category/high-custom/pendant/others-pendant'],
      ['/product-category/fullsemi/big-pointer-ring', '/product-category/high-custom/ring/big-pointer-ring'],
      ['/product-category/fullsemi/big-pointer-ring/', '/product-category/high-custom/ring/big-pointer-ring'],
      ['/product-category/pendant-personalized', '/product-category/high-custom/pendant'],
      ['/product-category/pendant-personalized/', '/product-category/high-custom/pendant'],
      ['/product-category/semi-custom/pendant-personalized/', '/product-category/high-custom/pendant'],
      ['/product-category/chain-personalized?utm_medium=social', '/product-category/high-custom/chain?utm_medium=social'],
      ['/product-category/logo-pendant-personalized', '/product-category/high-custom/pendant/logo'],
      ['/product-category/high-custom/pendant/logo-pendant-personalized', '/product-category/high-custom/pendant/logo'],
      ['/product-category/high-custom/pendant/logo-pendant-personalized/', '/product-category/high-custom/pendant/logo'],
      ['/product-category/others-pendant-personalized', '/product-category/high-custom/pendant/others-pendant'],
      ['/product-category/others-pendant-personalized/', '/product-category/high-custom/pendant/others-pendant'],
      ['/product-category/others-pendant', '/product-category/high-custom/pendant/others-pendant'],
      ['/product-category/others-pendant/', '/product-category/high-custom/pendant/others-pendant'],
      ['/product-category/big-pointer', '/product-category/high-custom/ring/big-pointer-ring'],
      ['/product-category/big-pointer/', '/product-category/high-custom/ring/big-pointer-ring'],
      ['/product-category/name-pendants-personalized', '/product-category/high-custom/pendant/name-pendants'],
      ['/product-category/unknown-personalized', '/product-category/high-custom'],
      ['/product-category/unknown-personalized/', '/product-category/high-custom'],
    ]

    for (const [source, expectedDest] of cases) {
      const res = await fetch(`${origin}${source}`, { redirect: 'manual' })
      assert.equal(res.status, 308, `Expected HTTP 308 for ${source}, got ${res.status}`)
      const location = res.headers.get('location') ?? ''
      assert.ok(location, `Missing Location header for ${source}`)
      assert.equal(location.startsWith('//'), false, `Protocol-relative open redirect for ${source}: ${location}`)
      const resolvedUrl = new URL(location, origin)
      assert.equal(resolvedUrl.origin, origin, `Cross-origin Location for ${source}: ${location}`)
      const normalizedLoc = resolvedUrl.pathname + resolvedUrl.search
      assert.equal(
        normalizedLoc,
        expectedDest,
        `Expected ${source} -> ${expectedDest}, got ${normalizedLoc}`
      )

      // Independent second GET must return HTTP 200 directly (single-hop guarantee, zero 308 chains, zero 404)
      const destRes = await fetch(`${origin}${normalizedLoc}`, { redirect: 'manual' })
      assert.equal(
        destRes.status,
        200,
        `Expected single-hop destination ${normalizedLoc} (from ${source}) to return 200, got ${destRes.status}`
      )
    }
  })

  it('renders unified 3-item header navigation without Signature Designs (desktop + mobile) and routes standard PDP cleanly without regression', async () => {
    const { page, consoleErrors, pageErrors } = await openContextPage({
      width: 1440,
      height: 900,
    })
    try {
      await page.goto('/product/ready-to-ship-cuban-chain', { waitUntil: 'networkidle' })

      const primaryLabels = await page
        .locator('header nav[aria-label="Primary"] > ul > li > a')
        .allTextContents()
      assert.deepEqual(
        primaryLabels.map((s) => s.trim()),
        ['Custom', 'Ready To Ship', 'Woman']
      )
      assert.equal(
        ((await page.locator('header').textContent()) ?? '').includes('Signature Designs'),
        false
      )
      assert.equal(
        ((await page.locator('footer').textContent()) ?? '').includes('Signature Designs'),
        false
      )

      await page.locator('header nav[aria-label="Primary"] a', { hasText: 'Custom' }).hover()
      const megaMenu = page.getByTestId('desktop-mega-menu')
      await megaMenu.waitFor({ state: 'visible' })
      const megaText = (await megaMenu.textContent()) ?? ''
      assert.ok(megaText.includes('Shop All Custom'))
      for (const cat of ['Pendant', 'Chain', 'Ring', 'Bracelet', 'Earrings', 'Grillz', 'Watch', 'Glasses']) {
        assert.ok(megaText.includes(cat), `Expected Custom dropdown to include ${cat}`)
      }
      await page.keyboard.press('Escape')

      // Dual-track invariant: Standard Ready-to-Ship PDP stays on existing ProductDetailClient
      assert.equal(await page.locator('[data-custom-pdp-hybrid="true"]').count(), 0)
      assert.equal(await page.locator('nav[aria-label="Breadcrumb"]').count(), 0)
      assert.equal((await page.getByTestId('pdp-price').textContent())?.trim(), '$290.00')
      assert.equal(await page.getByTestId('pdp-add-to-bag').count(), 1)

      const stdJsonLd = JSON.parse(
        (await page.locator('script[type="application/ld+json"]').first().textContent()) ?? '{}'
      ) as Record<string, unknown>
      assert.equal(stdJsonLd['@type'], 'ProductGroup')
      assert.ok(Array.isArray(stdJsonLd.hasVariant))
      assert.deepEqual(stdJsonLd.hasVariant.map(v => v.offers.price), ['290.00', '320.00'])

      const breadcrumbJsonLd = JSON.parse(
        (await page.locator('script[type="application/ld+json"]').nth(1).textContent()) ?? '{}'
      ) as Record<string, unknown>
      assert.equal(breadcrumbJsonLd['@type'], 'BreadcrumbList')
      assert.ok(Array.isArray(breadcrumbJsonLd.itemListElement))

      await assertZeroOverflowAndNoBlur(page, 'desktop standard PDP')
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
    } finally {
      await page.context().close()
    }
  })

  it('P1-3 + P2-4 + P2-5 + P2-6 + P2-11: verifies trusted concierge badges, gallery/tablist ARIA & Esc focus return, tab-switch auth cancellation, UTC timezone hydration, and 45ms double-tap guard', async () => {
    const { page, consoleErrors, pageErrors } = await openContextPage(
      { width: 1440, height: 900 },
      { timezoneId: 'America/Los_Angeles' }
    )
    try {
      await page.goto('/product/jigg-custom-brush-name-pendant', {
        waitUntil: 'networkidle',
      })

      assert.equal(await page.locator('[data-custom-pdp-hybrid="true"]').count(), 1)

      // P2-6: Cross-timezone UTC consistency (America/Los_Angeles vs UTC midnight `2026-03-10 00:15:00`)
      const commentsText = (await page.locator('[data-custom-pdp-panel="comments"]').textContent()) ?? ''
      assert.ok(commentsText.includes('Mar 10, 2026'), `Expected UTC date Mar 10, 2026, got: ${commentsText}`)
      assert.deepEqual(consoleErrors, [], 'Expected zero hydration console errors across America/Los_Angeles timezone')

      // P1-3: Customer `"Studio Atelier"` & legacy `"VIP Shopper"` stay customers; trusted official & legacy `Customer Service` get `365D4U Concierge`
      const replyNodes = await page.locator('[data-pdp-qa-item="answer"]').evaluateAll((els) =>
        els.map((el) => ({
          official: el.getAttribute('data-pdp-qa-official'),
          hasOfficialAvatar: Boolean(el.querySelector('[data-pdp-qa-official-avatar="true"]')),
          hasCustomerAvatar: Boolean(el.querySelector('[data-pdp-qa-customer-avatar="true"]')),
          text: el.textContent ?? '',
        }))
      )
      assert.equal(replyNodes.length, 4)
      const officialNode = replyNodes.find((n) => n.text.includes('Color noted'))
      const studioCustomerNode = replyNodes.find((n) => n.text.includes('emerald borders'))
      const wpOfficialNode = replyNodes.find((n) => n.text.includes('Historical official archive'))
      const wpCustomerNode = replyNodes.find((n) => n.text.includes('Historical customer reply'))
      assert.ok(officialNode && studioCustomerNode && wpOfficialNode && wpCustomerNode)
      assert.equal(officialNode.official, 'true')
      assert.equal(officialNode.hasOfficialAvatar, true)
      assert.ok(officialNode.text.includes('365D4U Concierge'))
      assert.equal(wpOfficialNode.official, 'true')
      assert.equal(wpOfficialNode.hasOfficialAvatar, true)
      assert.ok(wpOfficialNode.text.includes('365D4U Concierge'))
      assert.equal(studioCustomerNode.official, 'false')
      assert.equal(studioCustomerNode.hasCustomerAvatar, true)
      assert.ok(studioCustomerNode.text.includes('Studio Atelier'))
      assert.equal(studioCustomerNode.text.includes('365D4U Concierge'), false)
      assert.equal(wpCustomerNode.official, 'false')
      assert.equal(wpCustomerNode.hasCustomerAvatar, true)
      assert.ok(wpCustomerNode.text.includes('VIP Shopper'))
      assert.equal(wpCustomerNode.text.includes('365D4U Concierge'), false)

      // P2-4: ARIA tablist contains strictly 4 tabs (Leave a Comment is outside tablist), roving tabIndex + arrows don't hijack gallery
      const tablistAudit = await page.evaluate(() => {
        const tablist = document.querySelector('[role="tablist"]')
        if (!tablist) return null
        const directButtons = Array.from(tablist.querySelectorAll('button'))
        const leaveBtn = document.querySelector('[data-custom-pdp-pill="leave-comment"]')
        return {
          tabCount: directButtons.length,
          allHaveRoleTab: directButtons.every((b) => b.getAttribute('role') === 'tab'),
          leaveOutsideTablist: Boolean(leaveBtn && !tablist.contains(leaveBtn)),
          tabIndexes: directButtons.map((b) => b.tabIndex),
        }
      })
      assert.deepEqual(tablistAudit, {
        tabCount: 4,
        allHaveRoleTab: true,
        leaveOutsideTablist: true,
        tabIndexes: [0, -1, -1, -1],
      })

      const commentsTab = page.locator('[data-custom-pdp-pill="comments"]')
      await commentsTab.focus()
      await page.keyboard.press('ArrowRight')
      assert.equal(
        await page.locator('[data-custom-pdp-pill="how-to-start"]').getAttribute('aria-selected'),
        'true'
      )
      // Theater must NOT advance when pressing ArrowRight inside community tablist!
      assert.equal(
        (await page.getByTestId('custom-pdp-theater-counter').textContent())?.trim(),
        '1 / 4'
      )
      await page.keyboard.press('End')
      assert.equal(
        await page.locator('[data-custom-pdp-pill="reviews"]').getAttribute('aria-selected'),
        'true'
      )
      await page.keyboard.press('Home')
      assert.equal(
        await page.locator('[data-custom-pdp-pill="comments"]').getAttribute('aria-selected'),
        'true'
      )

      // Scoped gallery keyboard navigation works when theater has focus
      const theater = page.getByTestId('custom-pdp-theater')
      await theater.focus()
      await page.keyboard.press('ArrowRight')
      assert.equal(
        (await page.getByTestId('custom-pdp-theater-counter').textContent())?.trim(),
        '2 / 4'
      )
      await page.keyboard.press('ArrowLeft')
      assert.equal(
        (await page.getByTestId('custom-pdp-theater-counter').textContent())?.trim(),
        '1 / 4'
      )

      // P2-11: Rapid 45ms double-click on primary Get Price keeps menu open and avoids re-firing lead
      const conversions: {event_name:string;metadata:Record<string,string>}[] = []
      const onTrackReq = (req: import('playwright').Request) => {
        if (req.method() === 'POST' && req.url().includes('/tracking')) {
          const post = req.postData() ?? ''
          const parsed = JSON.parse(post || '{}')
          if (['lead', 'contact'].includes(parsed.event_name)) conversions.push(parsed)
        }
      }
      page.on('request', onTrackReq)
      const getPriceBtn = page.getByTestId('pdp-custom-quote-cta')
      const gpBox = await getPriceBtn.boundingBox()
      assert.ok(gpBox)
      await page.mouse.click(gpBox.x + gpBox.width / 2, gpBox.y + gpBox.height / 2)
      await page.waitForTimeout(45)
      await page.mouse.click(gpBox.x + gpBox.width / 2, gpBox.y + gpBox.height / 2)
      await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
      await page.waitForTimeout(400)
      assert.equal(
        await page.getByTestId('pdp-custom-quote-panel').isVisible(),
        true,
        '45ms rapid double-click on primary Get Price must keep menu open'
      )
      assert.equal(
        await getPriceBtn.getAttribute('aria-expanded'),
        'true',
        'aria-expanded must remain true after 45ms double-click'
      )
      assert.equal(conversions.length, 0, 'opening a quote menu is not a conversion')
      // After 350ms guard expires, clicking trigger closes menu cleanly
      await page.mouse.click(gpBox.x + gpBox.width / 2, gpBox.y + gpBox.height / 2)
      await page.waitForFunction(
        () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
      )

      // P2-11: Rapid 45ms double-click on sticky bar Get Price also keeps menu open
      await page.evaluate(() => {
        const footer = document.querySelector('footer')
        if (footer) {
          const spacer = document.createElement('div')
          spacer.style.height = '1200px'
          footer.parentElement?.insertBefore(spacer, footer)
        }
        window.scrollTo(0, 900)
        window.dispatchEvent(new Event('scroll'))
      })
      const stickyBar = page.locator('[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]')
      await stickyBar.waitFor({ state: 'visible' })
      await page.waitForTimeout(350)
      const stickyCta = stickyBar.locator('[data-pdp-sticky-cta="true"]')
      const scBox = await stickyCta.boundingBox()
      assert.ok(scBox)
      await page.mouse.click(scBox.x + scBox.width / 2, scBox.y + scBox.height / 2)
      await page.waitForTimeout(45)
      await page.mouse.click(scBox.x + scBox.width / 2, scBox.y + scBox.height / 2)
      await page.getByTestId('pdp-sticky-quote-panel').waitFor({ state: 'visible' })
      await page.waitForTimeout(400)
      assert.equal(
        await page.getByTestId('pdp-sticky-quote-panel').isVisible(),
        true,
        '45ms rapid double-click on sticky Get Price must keep menu open'
      )
      assert.equal(conversions.length, 0)
      const whatsapp = page.getByTestId('pdp-sticky-quote-channel-whatsapp')
      await whatsapp.evaluate(anchor => anchor.addEventListener('click', e => e.preventDefault(), { once: true }))
      const sent = page.waitForRequest(req => req.url().includes('/api/tracking/events') &&
        req.method() === 'POST' && req.postDataJSON().event_name === 'contact')
      await whatsapp.click()
      await sent
      assert.equal(conversions.length, 1)
      assert.deepEqual(conversions[0].metadata, {
        channel: 'whatsapp', placement: 'pdp_custom_sticky', product_id: 'prod_jigg_custom',
        page_type: 'pdp_custom', product_handle: 'jigg-custom-brush-name-pendant',
      })
      page.off('request', onTrackReq)
      await page.keyboard.press('Escape')
      await page.evaluate(() => window.scrollTo(0, 0))

      // P2-5: Switching community tab immediately cancels in-flight auth probe (no stale modal or login redirect)
      let releaseDelayedSession!: () => void
      const delayedSessionStarted = new Promise<void>((resolveStarted) => {
        void page.route('**/account/api/auth/session', async (route) => {
          resolveStarted()
          await new Promise<void>((resolveRelease) => {
            releaseDelayedSession = resolveRelease
          })
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ authenticated: false, customer: null }),
          })
        })
      })
      try {
        await page.locator('[data-custom-pdp-pill="leave-comment"]').click()
        await delayedSessionStarted
        await page.locator('[data-custom-pdp-pill="faq"]').click()
        releaseDelayedSession()
        await page.waitForTimeout(300)
        assert.equal(
          await page.locator('[data-custom-pdp-pill="faq"]').getAttribute('aria-selected'),
          'true',
          'Tab switch must stay on FAQ'
        )
        assert.equal(
          new URL(page.url()).pathname,
          '/product/jigg-custom-brush-name-pendant',
          'Cancelled auth probe must not redirect to /account/login'
        )
        assert.equal(await page.locator('[role="dialog"]').count(), 0)
      } finally {
        await page.unroute('**/account/api/auth/session')
      }

      // P2-4: Login auto-reopen for ?open=question, ?open=reply&replyTo=qa_1, ?open=review -> Esc returns focus (never BODY)
      await page.context().addCookies([
        { name: ACCESS_COOKIE_NAME, value: 'at_item258_valid', url: origin, httpOnly: true },
        { name: REFRESH_COOKIE_NAME, value: 'rt_item258_valid', url: origin, httpOnly: true },
      ])
      for (const returnUrl of [
        '/product/jigg-custom-brush-name-pendant?open=question',
        '/product/jigg-custom-brush-name-pendant?open=reply&replyTo=qa_1',
        '/product/jigg-custom-brush-name-pendant?open=review',
      ]) {
        await page.goto(returnUrl, { waitUntil: 'networkidle' })
        await page.locator('[role="dialog"]').first().waitFor({ state: 'visible' })
        await page.keyboard.press('Escape')
        await page.waitForFunction(
          () =>
            document.querySelector('[role="dialog"]') === null &&
            document.activeElement !== null &&
            document.activeElement.tagName !== 'BODY'
        )
        const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? 'NONE')
        assert.notEqual(
          activeTag,
          'BODY',
          `Esc after auto-opening ${returnUrl} must restore focus to a real control, not BODY`
        )
      }

      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
    } finally {
      await page.context().close()
    }
  })

  it('P1-4 + P1-6 + P2-8 + P2-9 + P2-10: verifies mobile S2 non-overlap & real wishlist click, 360px sticky price non-truncation, 7-slide theater zero overlap, short-subtitle single-paragraph Read more, and explicit-tag Best Seller', async () => {
    // 1. Desktop check for P2-9 (short subtitle + single-paragraph long desc Read more) & P2-10 (favorites_count=85 without tag => NO Best Seller)
    const desktop = await openContextPage({ width: 1440, height: 900 })
    try {
      await desktop.page.goto('/product/high-value-note-custom-pendant', {
        waitUntil: 'networkidle',
      })
      assert.equal(
        await desktop.page.getByTestId('custom-pdp-bestseller-badge').count(),
        0,
        'P2-10: favorites_count >= 50 without best-seller tag must NOT render Best Seller badge'
      )
      const readMoreBtn = desktop.page.getByTestId('custom-pdp-description-toggle')
      await readMoreBtn.waitFor({ state: 'visible' })
      await readMoreBtn.click()
      const expandedText =
        (await desktop.page.getByTestId('custom-pdp-description-expanded').textContent()) ?? ''
      assert.ok(
        expandedText.includes('Production takes 14-21 days worldwide'),
        'P2-9: Read more must reveal full single-paragraph description ending with turnaround copy'
      )
      assert.deepEqual(desktop.pageErrors, [])
      assert.deepEqual(desktop.consoleErrors, [])
    } finally {
      await desktop.page.context().close()
    }

    // 2. Mobile 360x800 & 390x844 checks for P1-4, P1-6, P2-8
    for (const vp of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
    ]) {
      for (const handle of [
        'jigg-custom-brush-name-pendant',
        'high-value-note-custom-pendant',
      ]) {
        const { page, consoleErrors, pageErrors } = await openContextPage(vp, {
          isMobile: true,
        })
        try {
          await page.context().addCookies([
            { name: ACCESS_COOKIE_NAME, value: 'at_item258_valid', url: origin, httpOnly: true },
            { name: REFRESH_COOKIE_NAME, value: 'rt_item258_valid', url: origin, httpOnly: true },
          ])
          await page.goto(`/product/${handle}`, { waitUntil: 'networkidle' })
          await page.waitForTimeout(200)
          await assertZeroOverflowAndNoBlur(page, `mobile ${vp.width}x${vp.height} ${handle}`)

          // P2-8: At 360px with 7 slides (6 images + video), theater counter pill and Watch Video must NOT intersect
          if (handle === 'high-value-note-custom-pendant') {
            const controlsBox = await page.getByTestId('custom-pdp-theater-controls').boundingBox()
            const videoChipBox = await page.getByTestId('custom-pdp-watch-video').boundingBox()
            assert.ok(controlsBox && videoChipBox)
            assert.equal(
              boxesIntersect(controlsBox, videoChipBox),
              false,
              `P2-8: ${vp.width}x${vp.height} theater controls ${JSON.stringify(controlsBox)} overlapped Watch Video ${JSON.stringify(videoChipBox)}`
            )
          }

          // P1-4 + New Observation P2: On initial scrollY=0 viewport, neither wishlist button NOR 240-char estimate note text is obstructed by S2
          if (handle === 'high-value-note-custom-pendant') {
            const noteMetrics = await page.evaluate(() => {
              const note = document.querySelector<HTMLElement>('[data-testid="pdp-custom-price-note"]')
              const parent = note?.parentElement
              if (!note || !parent) return null
              const nr = note.getBoundingClientRect()
              const pr = parent.getBoundingClientRect()
              const s2 = document.querySelector<HTMLElement>('[data-testid="floating-contact-trigger"]')
              // Sample 9 grid points across the note box to ensure S2 never intercepts any character
              let blockedByS2 = false
              for (const fx of [0.15, 0.5, 0.85]) {
                for (const fy of [0.2, 0.5, 0.85]) {
                  const hit = document.elementFromPoint(nr.left + nr.width * fx, nr.top + nr.height * fy)
                  if (hit && s2 && s2.contains(hit)) blockedByS2 = true
                }
              }
              return {
                noteWidth: nr.width,
                parentWidth: pr.width,
                blockedByS2,
              }
            })
            assert.ok(noteMetrics)
            assert.ok(
              noteMetrics.noteWidth <= noteMetrics.parentWidth + 1,
              `Estimate note width (${noteMetrics.noteWidth}) must not exceed parent column width (${noteMetrics.parentWidth})`
            )
            assert.equal(
              noteMetrics.blockedByS2,
              false,
              `New P2: S2 must never obscure 240-char estimate note text at ${vp.width}x${vp.height}`
            )
          }

          // P1-4: S2 must NOT intersect primary CTA / wishlist button, elementFromPoint hits real wishlist button, real click syncs ±1
          const wishBtn = page.getByTestId('pdp-wishlist-button')
          await wishBtn.scrollIntoViewIfNeeded()
          await page.waitForTimeout(150)

          const s2Widget = page.getByTestId('floating-contact-widget')
          const s2Trigger = page.getByTestId('floating-contact-trigger')
          const s2HiddenForZone =
            (await s2Widget.getAttribute('data-pdp-mobile-avoidance')) === 'hidden'
          const wishBox = await wishBtn.boundingBox()
          const s2Box = await s2Trigger.boundingBox()
          assert.ok(wishBox, 'Expected visible wishlist button')
          if (!s2HiddenForZone && s2Box && s2Box.width > 0 && s2Box.height > 0) {
            assert.equal(
              boxesIntersect(wishBox, s2Box),
              false,
              `P1-4: ${vp.width}x${vp.height} ${handle} S2 ${JSON.stringify(s2Box)} overlapped wishlist ${JSON.stringify(wishBox)}`
            )
          }

          const hitMatchesWish = await page.evaluate(() => {
            const btn = document.querySelector('[data-testid="pdp-wishlist-button"]')
            if (!btn) return false
            const r = btn.getBoundingClientRect()
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
            return Boolean(hit && btn.contains(hit))
          })
          assert.equal(
            hitMatchesWish,
            true,
            `P1-4: elementFromPoint at wishlist center must hit real wishlist button on ${vp.width}x${vp.height} ${handle}`
          )

          const beforeCount = Number(
            (await page.getByTestId('pdp-favorites-count').textContent())?.trim() ?? '0'
          )
          await wishBtn.click()
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="pdp-wishlist-button"]')
                ?.getAttribute('data-saved') === 'true'
          )
          const afterSaveCount = Number(
            (await page.getByTestId('pdp-favorites-count').textContent())?.trim() ?? '0'
          )
          assert.equal(afterSaveCount, beforeCount + 1)
          // Toggle back to keep mock state clean
          await wishBtn.click()
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="pdp-wishlist-button"]')
                ?.getAttribute('data-saved') === 'false'
          )

          // Scroll past primary CTA -> sticky bar appears, S2 reappears above sticky bar with zero overlap
          await page.evaluate(() => {
            const footer = document.querySelector('footer')
            if (footer) {
              const spacer = document.createElement('div')
              spacer.style.height = '1400px'
              footer.parentElement?.insertBefore(spacer, footer)
            }
            window.scrollTo(0, 960)
            window.dispatchEvent(new Event('scroll'))
          })
          const stickyBar = page.locator(
            '[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]'
          )
          await stickyBar.waitFor({ state: 'visible' })
          await page.waitForTimeout(350)

          // P1-6: At 360px on max-contract estimate `$888,888.88 – $999,999.99`, zero truncation!
          if (handle === 'high-value-note-custom-pendant' && vp.width === 360) {
            const stickyPriceMetrics = await page.evaluate(() => {
              const el = document.querySelector<HTMLElement>(
                '[data-pdp-sticky-price-mobile="true"]'
              )
              if (!el) return null
              return {
                text: el.textContent ?? '',
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
                textOverflow: getComputedStyle(el).textOverflow,
              }
            })
            assert.ok(stickyPriceMetrics)
            assert.ok(stickyPriceMetrics.text.includes('$888,888.88'))
            assert.ok(stickyPriceMetrics.text.includes('$999,999.99'))
            assert.ok(
              stickyPriceMetrics.scrollWidth <= stickyPriceMetrics.clientWidth + 1,
              `P1-6: sticky price truncated (${stickyPriceMetrics.scrollWidth} > ${stickyPriceMetrics.clientWidth})`
            )
            assert.notEqual(stickyPriceMetrics.textOverflow, 'ellipsis')
          }

          const stickyBox = await stickyBar.boundingBox()
          const s2AfterScrollBox = await s2Trigger.boundingBox()
          assert.ok(stickyBox && s2AfterScrollBox, 'S2 must be visible cleanly above sticky bar after scrolling past CTA')
          assert.equal(boxesIntersect(stickyBox, s2AfterScrollBox), false)
          assert.ok(
            s2AfterScrollBox.y + s2AfterScrollBox.height <= stickyBox.y + 1,
            `S2 bottom (${s2AfterScrollBox.y + s2AfterScrollBox.height}) must clear sticky bar top (${stickyBox.y})`
          )

          assert.deepEqual(pageErrors, [])
          assert.deepEqual(consoleErrors, [])
        } finally {
          await page.context().close()
        }
      }
    }

    // 3. P2-4 Narrow-screen horizontal scroll-into-view on 360x800 & 390x844 (End -> Reviews + ?open=question Esc -> Leave a Comment)
    for (const vp of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
    ]) {
      const { page, consoleErrors, pageErrors } = await openContextPage(vp, {
        isMobile: true,
      })
      try {
        await page.context().addCookies([
          { name: ACCESS_COOKIE_NAME, value: 'at_item258_valid', url: origin, httpOnly: true },
          { name: REFRESH_COOKIE_NAME, value: 'rt_item258_valid', url: origin, httpOnly: true },
        ])
        await page.goto('/product/jigg-custom-brush-name-pendant', {
          waitUntil: 'networkidle',
        })
        const commentsTab = page.locator('[data-custom-pdp-pill="comments"]')
        await commentsTab.scrollIntoViewIfNeeded()
        await commentsTab.focus()
        await page.keyboard.press('End')
        await page.waitForTimeout(80)

        const reviewsFocusAudit = await page.evaluate(() => {
          const bar = document.querySelector<HTMLElement>('[data-testid="custom-pdp-pill-bar"]')
          const target = document.querySelector<HTMLElement>('[data-custom-pdp-pill="reviews"]')
          if (!bar || !target) return null
          const br = bar.getBoundingClientRect()
          const tr = target.getBoundingClientRect()
          const cx = tr.left + tr.width / 2
          const cy = tr.top + tr.height / 2
          const hit = document.elementFromPoint(cx, cy)
          return {
            isActive: document.activeElement === target,
            fullyInsideBar: tr.left >= br.left - 1 && tr.right <= br.right + 1,
            hitMatches: Boolean(hit && target.contains(hit)),
          }
        })
        assert.deepEqual(
          reviewsFocusAudit,
          { isActive: true, fullyInsideBar: true, hitMatches: true },
          `P2-4: ${vp.width}x${vp.height} End key must scroll Reviews pill horizontally into visible hit-testable area`
        )

        // Login return ?open=question -> Esc must restore focus to Leave a Comment AND scroll it horizontally into view
        await page.goto('/product/jigg-custom-brush-name-pendant?open=question', {
          waitUntil: 'networkidle',
        })
        await page.locator('[role="dialog"]').first().waitFor({ state: 'visible' })
        await page.keyboard.press('Escape')
        await page.waitForFunction(
          () =>
            document.querySelector('[role="dialog"]') === null &&
            document.activeElement?.getAttribute('data-custom-pdp-pill') === 'leave-comment'
        )
        await page.waitForTimeout(80)

        const leaveFocusAudit = await page.evaluate(() => {
          const bar = document.querySelector<HTMLElement>('[data-testid="custom-pdp-pill-bar"]')
          const target = document.querySelector<HTMLElement>('[data-custom-pdp-pill="leave-comment"]')
          if (!bar || !target) return null
          const br = bar.getBoundingClientRect()
          const tr = target.getBoundingClientRect()
          const cx = tr.left + tr.width / 2
          const cy = tr.top + tr.height / 2
          const hit = document.elementFromPoint(cx, cy)
          return {
            isActive: document.activeElement === target,
            fullyInsideBar: tr.left >= br.left - 1 && tr.right <= br.right + 1,
            hitMatches: Boolean(hit && target.contains(hit)),
          }
        })
        assert.deepEqual(
          leaveFocusAudit,
          { isActive: true, fullyInsideBar: true, hitMatches: true },
          `P2-4: ${vp.width}x${vp.height} Esc from ?open=question must return focus to visible, hit-testable Leave a Comment pill`
        )
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
      } finally {
        await page.context().close()
      }
    }
  })

  it('P1-5 + P2-3 + P2-7: verifies 90+ char unbroken title / 125+ char comment / 9-level reply zero overflow across 360/390/768/1440, no-JS /contact fallback visible & clickable, and video-only single active player', async () => {
    // 1. P1-5: 4 viewport stress test for long unbroken title, long comment, and 9-level nested replies
    for (const vp of [
      { width: 360, height: 800, isMobile: true },
      { width: 390, height: 844, isMobile: true },
      { width: 768, height: 1024, isMobile: false },
      { width: 1440, height: 900, isMobile: false },
    ]) {
      const { page, consoleErrors, pageErrors } = await openContextPage(
        { width: vp.width, height: vp.height },
        { isMobile: vp.isMobile }
      )
      try {
        await page.goto('/product/overflow-stress-custom-pendant', {
          waitUntil: 'networkidle',
        })
        assert.equal(await page.locator('[data-pdp-qa-depth="9"]').count(), 1)
        await assertZeroOverflowAndNoBlur(
          page,
          `P1-5 stress ${vp.width}x${vp.height}`
        )
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
      } finally {
        await page.context().close()
      }
    }

    // 2. P2-3: javaScriptEnabled: false -> native /contact link is visible, height > 0, clickable
    const noJs = await openContextPage(
      { width: 390, height: 844 },
      { isMobile: true, javaScriptEnabled: false }
    )
    try {
      await noJs.page.goto('/product/jigg-custom-brush-name-pendant', {
        waitUntil: 'domcontentloaded',
      })
      const contactLink = noJs.page.locator('a[href="/contact"]').first()
      const visibleLinkMetrics = await noJs.page.evaluate(() => {
        const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href="/contact"]'))
        for (const link of links) {
          if (link.closest('[hidden]')) continue
          const rect = link.getBoundingClientRect()
          if (rect.width > 0 && rect.height > 0) {
            return {
              found: true,
              width: rect.width,
              height: rect.height,
              text: link.textContent?.trim() ?? '',
            }
          }
        }
        return { found: false, width: 0, height: 0, text: '' }
      })
      assert.equal(
        visibleLinkMetrics.found,
        true,
        'P2-3: No-JS custom PDP must expose a visible /contact link outside hidden streaming chunks'
      )
      assert.ok(visibleLinkMetrics.height > 0 && visibleLinkMetrics.width > 0)
      await Promise.all([
        noJs.page.waitForURL('**/contact'),
        contactLink.click(),
      ])
    } finally {
      await noJs.page.context().close()
    }

    // 3. P2-7: Video-only product has poster_url, slideCount === 1, and opening lightbox pauses stage video
    const vidCtx = await openContextPage({ width: 1440, height: 900 })
    try {
      await vidCtx.page.goto('/product/video-only-custom-pendant', {
        waitUntil: 'networkidle',
      })
      assert.equal(
        await vidCtx.page.getByTestId('custom-pdp-theater').getAttribute('data-slide-count'),
        '1'
      )
      const stageVideo = vidCtx.page.getByTestId('custom-pdp-theater-video')
      await stageVideo.waitFor({ state: 'visible' })
      assert.equal(
        await stageVideo.getAttribute('poster'),
        REAL_MOCKUP_IMAGES.videoPoster
      )

      // Open lightbox via Watch Video -> stage video MUST be paused (at most 1 playing video)
      await vidCtx.page.getByTestId('custom-pdp-watch-video').click()
      await vidCtx.page.locator('[role="dialog"]').first().waitFor({ state: 'visible' })
      const stagePaused = await stageVideo.evaluate((el: HTMLVideoElement) => el.paused)
      assert.equal(
        stagePaused,
        true,
        'P2-7: Background stage video must be paused while lightbox video is open'
      )
      await vidCtx.page.keyboard.press('Escape')
      assert.deepEqual(vidCtx.pageErrors, [])
      assert.deepEqual(vidCtx.consoleErrors, [])
    } finally {
      await vidCtx.page.context().close()
    }

    // Optional 2x DPR live visual verification screenshots
    const shotDir = process.env.ITEM258_SCREENSHOT_DIR
    if (shotDir) {
      const desktopShot = await openContextPage(
        { width: 1440, height: 900 },
        { deviceScaleFactor: 2, liveCdn: true }
      )
      try {
        await desktopShot.page.goto('/product/jigg-custom-brush-name-pendant', {
          waitUntil: 'networkidle',
        })
        await desktopShot.page.waitForTimeout(600)
        await desktopShot.page.screenshot({
          path: path.join(shotDir, 'item258-live-desktop.png'),
          fullPage: false,
        })
      } finally {
        await desktopShot.page.context().close()
      }

      const mobileShot = await openContextPage(
        { width: 390, height: 844 },
        { isMobile: true, deviceScaleFactor: 2, liveCdn: true }
      )
      try {
        await mobileShot.page.goto('/product/jigg-custom-brush-name-pendant', {
          waitUntil: 'networkidle',
        })
        await mobileShot.page.waitForTimeout(600)
        await mobileShot.page.screenshot({
          path: path.join(shotDir, 'item258-live-mobile.png'),
          fullPage: false,
        })
      } finally {
        await mobileShot.page.context().close()
      }
    }
  })
})
