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
  resolveCategoryRoute,
  resolveLegacyCategoryShortcut,
} from '../src/lib/catalog-api.ts'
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
  video: 'https://img.3654u.top/c365/2025/12/jigg-showcase.mp4',
  ring: 'https://img.3654u.top/c365/2025/11/single-custom-ring.jpg',
  chain: 'https://img.3654u.top/c365/2025/11/rts-cuban-chain.jpg',
}

describe('Item 258 Unit: Unified Navigation, Single-Hop 308 Redirects & Static Hygiene', () => {
  it('enforces unified 3-item primary navigation without Signature Designs and exposes 8 canonical custom categories', () => {
    assert.deepEqual(
      DEFAULT_NAV_MENU.map((m) => m.name),
      ['Custom', 'Ready To Ship', 'Woman']
    )
    assert.deepEqual(
      DEFAULT_NAV_MENU[0].children.map((c) => c.name),
      ['Pendant', 'Chain', 'Ring', 'Bracelet', 'Earrings', 'Grillz', 'Watch', 'Glasses']
    )
    assert.equal(CANONICAL_CUSTOM_NAV_CATEGORIES.length, 8)

    const projected = projectNavCategoryTree([
      {
        name: 'Signature Designs',
        slug: 'semi-custom',
        children: [
          { name: 'Pendant Personalized', slug: 'pendant-personalized', children: [] },
          { name: 'Chain Personalized', slug: 'chain-personalized', children: [] },
        ],
      },
      {
        name: 'Full&Semi Rings',
        slug: 'fullsemi',
        children: [{ name: 'Signet Rings', slug: 'signet-rings' }],
      },
      {
        name: 'Custom',
        slug: 'high-custom',
        children: [
          { name: 'Others Pendant', slug: 'others-pendant', children: [] },
          {
            name: 'Pendant',
            slug: 'pendant',
            children: [{ name: 'Multiple Letters', slug: 'multiple-letters' }],
          },
        ],
      },
      { name: 'Ready To Ship', slug: 'ready-to-ship', children: [] },
    ])

    assert.deepEqual(
      projected.map((m) => m.name),
      ['Custom', 'Ready To Ship', 'Woman']
    )
    assert.deepEqual(
      projected[0].children.map((c) => c.slug),
      ['pendant', 'chain', 'ring', 'bracelet', 'earrings', 'grillz', 'watch', 'glasses']
    )
    assert.equal(
      projected[0].children.some((c) => c.slug.includes('personalized')),
      false
    )

    // Defensive sanitizer strips stale Signature Designs props
    const sanitized = sanitizeNavMenuItems([
      { key: 'full-custom', name: 'Custom', href: '/full-custom', children: [] },
      {
        key: 'semi-custom',
        name: 'Signature Designs',
        href: '/semi-custom',
        children: [],
      },
      { key: 'ready-to-ship', name: 'Ready To Ship', href: '/ready-to-ship', children: [] },
      { key: 'woman', name: 'Woman', href: '/shop?tag=woman', hideShopAll: true, children: [] },
    ])
    assert.deepEqual(
      sanitized.map((m) => m.name),
      ['Custom', 'Ready To Ship', 'Woman']
    )
    assert.equal(sanitized[0].children.length, 8)
  })

  it('canonicalizes legacy semi-custom / fullsemi / *-personalized / others-pendant slugs and routes in a single 308 hop', async () => {
    assert.equal(canonicalizeLegacyCustomSlug('semi-custom'), 'high-custom')
    assert.equal(canonicalizeLegacyCustomSlug('fullsemi'), 'ring')
    assert.equal(canonicalizeLegacyCustomSlug('others-pendant'), 'pendant')
    assert.equal(canonicalizeLegacyCustomSlug('pendant-personalized'), 'pendant')
    assert.equal(canonicalizeLegacyCustomSlug('chain-personalized'), 'chain')
    assert.equal(isLegacyRedirectedCategoryHandle('semi-custom'), true)
    assert.equal(isLegacyRedirectedCategoryHandle('fullsemi'), true)
    assert.equal(isLegacyRedirectedCategoryHandle('others-pendant'), true)
    assert.equal(isLegacyRedirectedCategoryHandle('bracelet-personalized'), true)
    assert.equal(isLegacyRedirectedCategoryHandle('high-custom'), false)
    assert.equal(isLegacyRedirectedCategoryHandle('pendant'), false)

    const index = buildCategoryIndex([
      { id: 'cat_hc', name: 'Custom', handle: 'high-custom', parent_category_id: null, rank: 0 },
      { id: 'cat_pen', name: 'Pendant', handle: 'pendant', parent_category_id: 'cat_hc', rank: 1 },
      { id: 'cat_chn', name: 'Chain', handle: 'chain', parent_category_id: 'cat_hc', rank: 2 },
      { id: 'cat_rng', name: 'Ring', handle: 'ring', parent_category_id: 'cat_hc', rank: 3 },
      { id: 'cat_sc', name: 'Signature Designs', handle: 'semi-custom', parent_category_id: null, rank: 4 },
      { id: 'cat_fs', name: 'Full&Semi', handle: 'fullsemi', parent_category_id: null, rank: 5 },
      { id: 'cat_pp', name: 'Pendant Personalized', handle: 'pendant-personalized', parent_category_id: 'cat_sc', rank: 6 },
      { id: 'cat_op', name: 'Others Pendant', handle: 'others-pendant', parent_category_id: 'cat_hc', rank: 7 },
    ], [])

    assert.deepEqual(resolveCategoryRoute(['semi-custom'], index), {
      kind: 'redirect',
      destination: '/product-category/high-custom',
    })
    assert.deepEqual(resolveCategoryRoute(['fullsemi'], index), {
      kind: 'redirect',
      destination: '/product-category/high-custom/ring',
    })
    assert.deepEqual(resolveCategoryRoute(['pendant-personalized'], index), {
      kind: 'redirect',
      destination: '/product-category/high-custom/pendant',
    })
    assert.deepEqual(resolveCategoryRoute(['semi-custom', 'chain-personalized'], index), {
      kind: 'redirect',
      destination: '/product-category/high-custom/chain',
    })
    assert.deepEqual(resolveCategoryRoute(['others-pendant'], index), {
      kind: 'redirect',
      destination: '/product-category/high-custom/pendant',
    })
    assert.equal(
      resolveLegacyCategoryShortcut('semi-custom', { type: 'pendant-personalized' }, index),
      '/product-category/high-custom/pendant'
    )
    assert.equal(
      resolveLegacyCategoryShortcut('semi-custom', { type: 'fullsemi' }, index),
      '/product-category/high-custom/ring'
    )

    // Announcement/internal href sanitizer smoothly canonicalizes legacy links
    assert.equal(toSafeInternalHref('/semi-custom/'), '/product-category/high-custom')
    assert.equal(
      toSafeInternalHref('/semi-custom?type=pendant-personalized'),
      '/product-category/high-custom/pendant'
    )
    assert.equal(
      toSafeInternalHref('/product-category/fullsemi/'),
      '/product-category/high-custom/ring'
    )
    assert.equal(
      toSafeInternalHref('/product-category/others-pendant'),
      '/product-category/high-custom/pendant'
    )

    // Verify next.config.ts defines permanent 308 redirects for retired semi-custom taxonomy
    const redirects = (await nextConfig.redirects?.()) as
      | Array<{ source: string; destination: string; permanent?: boolean }>
      | undefined
    assert.ok(Array.isArray(redirects))
    for (const source of [
      '/semi-custom',
      '/product-category/semi-custom',
      '/product-category/fullsemi',
      '/product-category/others-pendant',
    ]) {
      const rule:
        | { source: string; destination: string; permanent?: boolean }
        | undefined = redirects.find((r) => r.source === source)
      assert.ok(rule, `Missing next.config.ts redirect for ${source}`)
      assert.equal(rule.permanent, true)
    }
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
    assert.equal(
      detailSrc.includes('Bespoke · Made to Order'),
      false,
      'Custom PDP Lookbook Theater must not overlay Bespoke · Made to Order badge'
    )
    assert.equal(
      footerSrc.includes('Signature Designs'),
      false,
      'SiteFooter must not link to retired Signature Designs'
    )
  })
})

describe('Item 258 Chromium E2E: Unified Nav, 308 Redirects, Dual-Track PDP & C1+C3 Hybrid', () => {
  let upstream: Server | undefined
  let nextProc: ChildProcess | undefined
  let workspace: string | undefined
  let browser: Browser | undefined
  let origin = ''

  let wishlistSaved = false
  let wishlistCount = 87

  const MOCK_CATEGORIES = [
    { id: 'cat_hc', name: 'Custom', handle: 'high-custom', parent_category_id: null, rank: 0 },
    { id: 'cat_pen', name: 'Pendant', handle: 'pendant', parent_category_id: 'cat_hc', rank: 1 },
    { id: 'cat_chn', name: 'Chain', handle: 'chain', parent_category_id: 'cat_hc', rank: 2 },
    { id: 'cat_rng', name: 'Ring', handle: 'ring', parent_category_id: 'cat_hc', rank: 3 },
    { id: 'cat_brc', name: 'Bracelet', handle: 'bracelet', parent_category_id: 'cat_hc', rank: 4 },
    { id: 'cat_ear', name: 'Earrings', handle: 'earrings', parent_category_id: 'cat_hc', rank: 5 },
    { id: 'cat_grz', name: 'Grillz', handle: 'grillz', parent_category_id: 'cat_hc', rank: 6 },
    { id: 'cat_wtc', name: 'Watch', handle: 'watch', parent_category_id: 'cat_hc', rank: 7 },
    { id: 'cat_gls', name: 'Glasses', handle: 'glasses', parent_category_id: 'cat_hc', rank: 8 },
    { id: 'cat_rts', name: 'Ready To Ship', handle: 'ready-to-ship', parent_category_id: null, rank: 9 },
  ]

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
    'estimated-range-custom-pendant': {
      id: 'prod_range_custom',
      sales_channel_id: 'sc_default',
      region_id: 'reg_usd',
      handle: 'estimated-range-custom-pendant',
      title: 'Bespoke Iced Crest Medallion',
      subtitle: 'Hand-carved medallion with custom crest engraving and VVS halo.',
      requires_quote: true,
      custom_pricing: {
        pricing_mode: 'custom_quote',
        currency_code: 'USD',
        deposit_cents: 10000,
        estimated_total_min_cents: 95000,
        estimated_total_max_cents: 150000,
        estimated_price_note: 'Final quote varies by karat and pendant diameter.',
        self_serve_deposit_enabled: false,
      },
      currency_code: 'usd',
      from_price: null,
      favorites_count: 12,
      is_ready_to_ship: false,
      media: [
        { id: 'r1', type: 'image', url: REAL_MOCKUP_IMAGES.main, alt: 'Medallion front' },
        { id: 'r2', type: 'image', url: REAL_MOCKUP_IMAGES.next, alt: 'Medallion side' },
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
        res.end(
          JSON.stringify({
            count: MOCK_CATEGORIES.length,
            product_categories: MOCK_CATEGORIES,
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
                  { name: 'Pendant', slug: 'pendant', children: [{ name: 'Name Pendants', slug: 'name-pendants' }] },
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
              { slug: 'ready-to-ship', name: 'Ready To Ship', url: '/ready-to-ship', children: [] },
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
            JSON.stringify({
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
                  review_date: '2026-01-15 12:00:00',
                  media: [],
                  children: [
                    {
                      id: 'qa_1_reply',
                      product_id: 'prod_jigg_custom',
                      parent_id: 'qa_1',
                      reviewer_name: '365D4U Concierge',
                      content:
                        "Color noted. Full white gold pops cleanly under light — let us know your letters and size and we'll quote you right away.",
                      review_date: '2026-01-15 14:20:00',
                      media: [],
                      children: [],
                    },
                  ],
                },
              ],
            })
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
                  review_date: '2026-10-12 10:00:00',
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
            JSON.stringify({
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
                  review_date: '2026-01-15 12:00:00',
                  media: [],
                  children: [
                    {
                      id: 'qa_1_reply',
                      product_id: 'prod_jigg_custom',
                      parent_id: 'qa_1',
                      reviewer_name: '365D4U Concierge',
                      content:
                        "Color noted. Full white gold pops cleanly under light — let us know your letters and size and we'll quote you right away.",
                      review_date: '2026-01-15 14:20:00',
                      media: [],
                      children: [],
                    },
                  ],
                },
              ],
            })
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
                review_date: '2026-10-12 10:00:00',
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
    options: { isMobile?: boolean; deviceScaleFactor?: number; liveCdn?: boolean } = {}
  ): Promise<{ page: Page; consoleErrors: string[]; pageErrors: string[] }> {
    const context = await browser!.newContext({
      baseURL: origin,
      viewport,
      isMobile: options.isMobile ?? false,
      hasTouch: options.isMobile ?? false,
      deviceScaleFactor: options.deviceScaleFactor ?? 1,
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
      const overflow = document.documentElement.scrollWidth - window.innerWidth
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

  it('enforces single-hop 308 permanent redirects for all retired semi-custom and personalized routes', async () => {
    const cases: Array<[string, string]> = [
      ['/semi-custom', '/product-category/high-custom'],
      ['/semi-custom?type=pendant-personalized', '/product-category/high-custom/pendant'],
      ['/product-category/semi-custom', '/product-category/high-custom'],
      ['/product-category/fullsemi', '/product-category/high-custom/ring'],
      ['/product-category/chain-personalized', '/product-category/high-custom/chain'],
      ['/product-category/others-pendant', '/product-category/high-custom/pendant'],
    ]

    for (const [source, expectedDest] of cases) {
      const res = await fetch(`${origin}${source}`, { redirect: 'manual' })
      assert.equal(res.status, 308, `Expected HTTP 308 for ${source}, got ${res.status}`)
      const location = res.headers.get('location') ?? ''
      const normalizedLoc = location.startsWith('http')
        ? new URL(location).pathname + new URL(location).search
        : location
      assert.equal(
        normalizedLoc,
        expectedDest,
        `Expected ${source} -> ${expectedDest}, got ${location}`
      )

      // Confirm single-hop: destination directly returns HTTP 200 (no redirect chain)
      const destRes = await fetch(`${origin}${normalizedLoc}`, { redirect: 'manual' })
      assert.equal(
        destRes.status,
        200,
        `Expected single-hop destination ${normalizedLoc} to return HTTP 200, got ${destRes.status}`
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

      // Header has strictly 3 primary nav items: Custom, Ready To Ship, Woman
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

      // Hover Custom -> mega menu shows Shop All Custom + 8 canonical categories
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
      assert.equal(await page.locator('nav[aria-label="Breadcrumb"]').count(), 1)
      assert.equal((await page.getByTestId('pdp-price').textContent())?.trim(), '$290.00')
      assert.equal(await page.getByTestId('pdp-add-to-bag').count(), 1)

      const stdJsonLd = JSON.parse(
        (await page.locator('script[type="application/ld+json"]').first().textContent()) ?? '{}'
      ) as Record<string, unknown>
      assert.ok('offers' in stdJsonLd, 'Standard PDP must preserve Schema.org Offer JSON-LD')

      await assertZeroOverflowAndNoBlur(page, 'desktop standard PDP')
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
    } finally {
      await page.context().close()
    }

    // Mobile drawer check
    const mobile = await openContextPage(
      { width: 390, height: 844 },
      { isMobile: true }
    )
    try {
      await mobile.page.goto('/product/ready-to-ship-cuban-chain', { waitUntil: 'networkidle' })
      await mobile.page.locator('header button[aria-label="Menu"]').click()
      const mobileNav = mobile.page.locator('nav[aria-label="Mobile navigation"]')
      await mobileNav.waitFor({ state: 'visible' })
      const mobileNavText = (await mobileNav.textContent()) ?? ''
      assert.ok(mobileNavText.includes('Custom'))
      assert.ok(mobileNavText.includes('Ready To Ship'))
      assert.ok(mobileNavText.includes('Woman'))
      assert.equal(mobileNavText.includes('Signature Designs'), false)
      assert.ok(mobileNavText.includes('Shop All'))
      assert.ok(mobileNavText.includes('Pendant'))
    } finally {
      await mobile.page.context().close()
    }
  })

  it('renders C1+C3 Hybrid Custom PDP: Lookbook Theater (multi + video + single), Quote Bar, Get Price menu, 5-Pill Bar, Item 247 auth, Item 241 wishlist, and mobile sticky bar hygiene', async () => {
    const { page, consoleErrors, pageErrors } = await openContextPage({
      width: 1440,
      height: 900,
    })
    try {
      await page.goto('/product/jigg-custom-brush-name-pendant', {
        waitUntil: 'networkidle',
      })

      assert.equal(await page.locator('[data-custom-pdp-hybrid="true"]').count(), 1)

      // Section 1: C3 Full-Bleed Obsidian Lookbook Theater
      const theater = page.getByTestId('custom-pdp-theater')
      await theater.waitFor({ state: 'visible' })
      const theaterMetrics = await theater.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return {
          width: Math.round(r.width),
          bg: getComputedStyle(el).backgroundColor,
          text: el.textContent ?? '',
        }
      })
      assert.equal(theaterMetrics.width, 1440, 'Lookbook theater must span full viewport width')
      assert.equal(theaterMetrics.bg, 'rgb(6, 6, 6)', 'Theater background must be obsidian #060606')
      assert.equal(
        theaterMetrics.text.includes('Bespoke · Made to Order'),
        false,
        'Hero stage must have zero Bespoke overlay badges'
      )

      // Distinct prev & next peek frames + arrow/keyboard switching + Watch Video + Lightbox
      assert.equal(await page.getByTestId('custom-pdp-theater-peek-left').count(), 1)
      assert.equal(await page.getByTestId('custom-pdp-theater-peek-right').count(), 1)
      assert.equal(
        (await page.getByTestId('custom-pdp-theater-counter').textContent())?.trim(),
        '1 / 4'
      )
      await page.getByTestId('custom-pdp-theater-next').click()
      assert.equal(
        (await page.getByTestId('custom-pdp-theater-counter').textContent())?.trim(),
        '2 / 4'
      )
      await page.keyboard.press('ArrowLeft')
      assert.equal(
        (await page.getByTestId('custom-pdp-theater-counter').textContent())?.trim(),
        '1 / 4'
      )

      // Watch Video chip plays video slide
      await page.getByTestId('custom-pdp-watch-video').click()
      await page.getByTestId('custom-pdp-theater-video').waitFor({ state: 'visible' })
      assert.equal(
        (await page.getByTestId('custom-pdp-theater-counter').textContent())?.trim(),
        '4 / 4'
      )
      await page.getByTestId('custom-pdp-watch-video').click()
      await page.getByTestId('custom-pdp-theater-zoom-trigger').waitFor({ state: 'visible' })

      // Click main image -> opens fullscreen lightbox
      await page.getByTestId('custom-pdp-theater-zoom-trigger').click()
      await page.locator('[role="dialog"]').first().waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')

      // Section 2: C1 Wide Split Editorial Header & Quote Bar
      const eyebrowText = (await page.getByTestId('pdp-eyebrow-row').textContent()) ?? ''
      assert.ok(eyebrowText.includes('Custom'))
      assert.ok(eyebrowText.includes('Pendant'))
      assert.ok(eyebrowText.includes('Best Seller'))
      assert.equal(/question/i.test(eyebrowText), false)

      assert.equal((await page.getByTestId('pdp-price').textContent())?.trim(), 'Custom Quote')
      assert.equal(
        (await page.getByTestId('pdp-custom-deposit-label').textContent())?.trim(),
        'Start with $100 deposit · 100% credited'
      )

      // Safe Item 233 JSON-LD (zero offers, zero deposit leak)
      const jsonLdRaw =
        (await page.locator('script[type="application/ld+json"]').first().textContent()) ?? ''
      const jsonLd = JSON.parse(jsonLdRaw) as Record<string, unknown>
      assert.equal(jsonLd['@type'], 'Product')
      assert.equal('offers' in jsonLd, false)
      assert.equal(jsonLdRaw.includes('100'), false)

      // Get Price -> opens in-place anchored ContactChannelMenuPanel, keeps FloatingContactWidget closed
      const getPriceBtn = page.getByTestId('pdp-custom-quote-cta')
      assert.equal((await getPriceBtn.textContent())?.trim(), 'Get Price')
      await getPriceBtn.click()
      await page.getByTestId('pdp-custom-quote-panel').waitFor({ state: 'visible' })
      assert.equal(
        await page.getByTestId('floating-contact-widget').getAttribute('data-open'),
        'false'
      )
      assert.equal(
        await page.getByTestId('pdp-custom-quote-more-options').getAttribute('href'),
        '/contact'
      )
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.querySelector('[data-testid="pdp-custom-quote-panel"]') === null
      )

      // Section 3: C1 5-Pill Bar (Comments default active, How to Start, FAQ, Reviews)
      const pills = page.locator('[data-testid="custom-pdp-pill-bar"] > button')
      assert.equal(await pills.count(), 5)
      assert.equal(
        await page.locator('[data-custom-pdp-pill="comments"]').getAttribute('aria-selected'),
        'true'
      )
      const commentsText = (await page.locator('[data-custom-pdp-panel="comments"]').textContent()) ?? ''
      assert.ok(commentsText.includes('dontak95'))
      assert.ok(commentsText.includes('365D4U Concierge'))

      await page.locator('[data-custom-pdp-pill="how-to-start"]').click()
      const howText = (await page.locator('[data-custom-pdp-panel="how-to-start"]').textContent()) ?? ''
      assert.ok(howText.includes('01') && howText.includes('2D Sketch'))
      assert.ok(howText.includes('04') && howText.includes('Insured Ship'))
      assert.ok(howText.includes('1.5-Year Free Warranty'))
      assert.equal(
        await page.getByTestId('pdp-custom-process-guide-link').getAttribute('href'),
        '/custom-jewelry-process'
      )

      await page.locator('[data-custom-pdp-pill="faq"]').click()
      const faqText = (await page.locator('[data-custom-pdp-panel="faq"]').textContent()) ?? ''
      assert.ok(faqText.includes('diamond tester'))
      assert.ok(faqText.includes('100% credited'))

      await page.locator('[data-custom-pdp-pill="reviews"]').click()
      const reviewsText = (await page.locator('[data-custom-pdp-panel="reviews"]').textContent()) ?? ''
      assert.ok(reviewsText.includes('Marcus K.'))
      assert.ok(reviewsText.includes('Write a Review'))

      // Item 247: Unauthenticated click on Leave a Comment -> 0 modals, direct redirect to /account/login?next=...open=question
      await page.locator('[data-custom-pdp-pill="leave-comment"]').click()
      await page.waitForURL((u) => u.pathname === '/account/login')
      const loginUrl = new URL(page.url())
      assert.equal(
        loginUrl.searchParams.get('next'),
        '/product/jigg-custom-brush-name-pendant?open=question'
      )

      // Authenticate + return with ?open=question -> auto-opens AskQuestionModal with data-clarity-mask="true"
      await page.context().addCookies([
        { name: ACCESS_COOKIE_NAME, value: 'at_item258_valid', url: origin, httpOnly: true },
        { name: REFRESH_COOKIE_NAME, value: 'rt_item258_valid', url: origin, httpOnly: true },
      ])
      await page.goto('/product/jigg-custom-brush-name-pendant?open=question', {
        waitUntil: 'networkidle',
      })
      const modalDialog = page.locator('[role="dialog"]').first()
      await modalDialog.waitFor({ state: 'visible' })
      assert.ok(
        (await page.locator('[data-clarity-mask="true"]').count()) >= 1,
        'Feedback modal must preserve Item 242 data-clarity-mask="true"'
      )
      await page.keyboard.press('Escape')

      // Item 241: Real-time wishlist toggle 87 -> 88 -> 87
      const wishBtn = page.getByTestId('pdp-wishlist-button')
      const favCount = page.getByTestId('pdp-favorites-count')
      assert.equal((await favCount.textContent())?.trim(), '87')
      await wishBtn.click()
      await page.waitForFunction(
        () => document.querySelector('[data-testid="pdp-wishlist-button"]')?.getAttribute('data-saved') === 'true'
      )
      assert.equal((await favCount.textContent())?.trim(), '88')
      await wishBtn.click()
      await page.waitForFunction(
        () => document.querySelector('[data-testid="pdp-wishlist-button"]')?.getAttribute('data-saved') === 'false'
      )
      assert.equal((await favCount.textContent())?.trim(), '87')

      // Single-image custom product: pure obsidian center spotlight with ZERO peek frames / ZERO duplicate images
      await page.goto('/product/single-photo-custom-ring', { waitUntil: 'networkidle' })
      assert.equal(await page.getByTestId('custom-pdp-theater-peek-left').count(), 0)
      assert.equal(await page.getByTestId('custom-pdp-theater-peek-right').count(), 0)
      assert.equal(await page.getByTestId('custom-pdp-theater-prev').count(), 0)
      assert.equal(await page.getByTestId('custom-pdp-theater-controls').count(), 0)
      assert.equal((await page.getByTestId('pdp-price').textContent())?.trim(), 'Est. $650')

      // Estimated range custom product
      await page.goto('/product/estimated-range-custom-pendant', { waitUntil: 'networkidle' })
      assert.equal(
        (await page.getByTestId('pdp-price').textContent())?.trim(),
        'Est. $950 – $1,500'
      )
      // 2-slide product has right peek only (never duplicates same slide on left)
      assert.equal(await page.getByTestId('custom-pdp-theater-peek-left').count(), 0)
      assert.equal(await page.getByTestId('custom-pdp-theater-peek-right').count(), 1)

      await assertZeroOverflowAndNoBlur(page, 'desktop custom PDP')
      assert.deepEqual(pageErrors, [])
      assert.deepEqual(consoleErrors, [])
    } finally {
      await page.context().close()
    }

    // Mobile 360px & 390px: zero overflow, sticky bar Get Price + zero overlap with S2 chat circle
    for (const vp of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
    ]) {
      const { page, consoleErrors, pageErrors } = await openContextPage(vp, {
        isMobile: true,
      })
      try {
        await page.goto('/product/jigg-custom-brush-name-pendant', {
          waitUntil: 'networkidle',
        })
        await assertZeroOverflowAndNoBlur(page, `mobile ${vp.width}x${vp.height} top`)

        await page.evaluate(() => {
          const footer = document.querySelector('footer')
          if (footer) {
            const spacer = document.createElement('div')
            spacer.style.height = '1200px'
            footer.parentElement?.insertBefore(spacer, footer)
          }
          window.scrollTo(0, 820)
          window.dispatchEvent(new Event('scroll'))
        })

        const stickyBar = page.locator(
          '[data-pdp-sticky-bar="true"][data-pdp-sticky-visible="true"]'
        )
        await stickyBar.waitFor({ state: 'visible' })
        const stickyCta = stickyBar.locator('[data-pdp-sticky-cta-mobile="true"]')
        assert.equal((await stickyCta.textContent())?.trim(), 'Get Price')

        // Verify zero coordinate overlap between mobile sticky bar and bottom-right S2 chat circle
        const overlapCheck = await page.evaluate(() => {
          const bar = document.querySelector('[data-pdp-sticky-bar="true"]')?.getBoundingClientRect()
          const s2 = document
            .querySelector('[data-testid="floating-contact-trigger"]')
            ?.getBoundingClientRect()
          if (!bar || !s2) return null
          return { barTop: bar.top, s2Bottom: s2.bottom }
        })
        assert.ok(overlapCheck)
        assert.ok(
          overlapCheck.s2Bottom <= overlapCheck.barTop + 1,
          `S2 mobile trigger (bottom=${overlapCheck.s2Bottom}) overlaps sticky bar (top=${overlapCheck.barTop})`
        )

        await stickyCta.click()
        await page.getByTestId('pdp-sticky-quote-panel').waitFor({ state: 'visible' })
        await assertZeroOverflowAndNoBlur(page, `mobile ${vp.width}x${vp.height} sticky open`)
        assert.deepEqual(pageErrors, [])
        assert.deepEqual(consoleErrors, [])
      } finally {
        await page.context().close()
      }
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
