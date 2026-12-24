import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { describe, it } from 'node:test'
import nextConfig from '../next.config.ts'
import {
  ALLOWED_MEDIA_HOSTS,
  decodeHtmlEntities,
  toSafeImageUrl,
  toSafeInternalHref,
  toSafeMediaUrl,
  toSafeVideoUrl,
} from '../src/lib/media-url.ts'
import { handleCatalogShelfQuery } from '../src/lib/catalog-shelf-bff.ts'
import { buildCategoryIndex } from '../src/lib/catalog-api.ts'
import { handleNewsletterSubscribe } from '../src/lib/newsletter-bff.ts'
import {
  isHighIntentPublicPrefetchHref,
  resolveDirectPrimaryNavHref,
} from '../src/lib/site-header-layout.ts'
import {
  buildCatalogShelfUpstreamPath,
  DEFAULT_NAV_MENU,
  DEFAULT_TOP_ANNOUNCEMENT,
  DEFAULT_TOP_ANNOUNCEMENT_HREF,
  fetchHomepageData,
  fetchHomeReviews,
  fetchLivestreamLink,
  hasMojibakeCorruption,
  projectCategorySpotlights,
  projectHomepageSettings,
  projectHomeReviews,
  projectNavCategoryTree,
  projectProductCard,
  sanitizeNavMenuItems,
} from '../src/lib/storefront-api.ts'

describe('Step 2B-1 media URL allowlist and internal href sanitizer', () => {
  it('allows only strict HTTPS URLs on img.3654u.top and img.365d4u.com', () => {
    assert.deepEqual([...ALLOWED_MEDIA_HOSTS].sort(), [
      'img.3654u.top',
      'img.365d4u.com',
    ])

    assert.equal(
      toSafeMediaUrl('https://img.3654u.top/c365/2026/04/hero.jpg'),
      'https://img.3654u.top/c365/2026/04/hero.jpg'
    )
    assert.equal(
      toSafeMediaUrl('https://img.365d4u.com/products/cuban-chain.png'),
      'https://img.365d4u.com/products/cuban-chain.png'
    )

    // Rejects http, arbitrary hosts, spoofs, credentials, non-default ports, queries, and dangerous schemes
    const rejected = [
      'http://img.3654u.top/c365/2026/04/hero.jpg',
      'https://img.3654u.top.evil.com/a.jpg',
      'https://evil-img.3654u.top/a.jpg',
      'https://images.unsplash.com/photo-123.jpg',
      'https://user:pass@img.3654u.top/a.jpg',
      'https://img.3654u.top:8443/a.jpg',
      'https://img.3654u.top/a.jpg?token=secret',
      '//img.3654u.top/a.jpg',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'https://img.3654u.top/',
      '',
      null,
    ]
    for (const candidate of rejected) {
      assert.equal(
        toSafeMediaUrl(candidate),
        null,
        `Expected ${String(candidate)} to be rejected`
      )
    }
  })

  it('separates safe images from safe videos cleanly', () => {
    const imgUrl = 'https://img.3654u.top/c365/2026/09/chain-600x600.png'
    const vidUrl = 'https://img.3654u.top/c365/2026/03/h265/01PC.mp4'

    assert.equal(toSafeImageUrl(imgUrl), imgUrl)
    assert.equal(toSafeImageUrl(vidUrl), null)
    assert.equal(toSafeVideoUrl(vidUrl), vidUrl)
    assert.equal(toSafeVideoUrl(imgUrl), null)
  })

  it('decodes catalog HTML entities and normalizes legacy links safely', () => {
    assert.equal(decodeHtmlEntities('Full&amp;Semi Rings'), 'Full&Semi Rings')
    assert.equal(decodeHtmlEntities('365D4U &quot;Iced&quot;'), '365D4U "Iced"')

    assert.equal(
      toSafeInternalHref('/list/?tags=new-arrival-2026'),
      '/shop?tag=new-arrival-2026'
    )
    assert.equal(
      toSafeInternalHref('/full-custom/?type=chain'),
      '/product-category/high-custom/chain'
    )
    assert.equal(toSafeInternalHref('/semi-custom/'), '/product-category/high-custom')
    assert.equal(
      toSafeInternalHref('/semi-custom/?type=pendant-personalized'),
      '/product-category/high-custom/pendant'
    )
    assert.equal(
      toSafeInternalHref('https://www.365d4u.com/product/cuban-chain/'),
      '/product/cuban-chain'
    )
    assert.equal(toSafeInternalHref('javascript:alert(1)'), '/shop')
    assert.equal(toSafeInternalHref('https://evil.example.com/phish'), '/shop')
    assert.equal(toSafeInternalHref('//evil.example.com/phish'), '/shop')
  })
})

describe('Step 2B-1 POST /shop/api/newsletter BFF security & validation', () => {
  const prodEnv = {
    NODE_ENV: 'production',
    APP_ORIGIN: 'https://www.365d4u.com',
    MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
    MEDUSA_PUBLISHABLE_KEY: 'pk_test_newsletter_key',
  }

  it('enforces strict same-origin CSRF and application/json Content-Type', async () => {
    const crossOriginReq = new Request('https://www.365d4u.com/shop/api/newsletter', {
      method: 'POST',
      headers: {
        Origin: 'https://attacker.example.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'vip@example.com' }),
    })
    const res403 = await handleNewsletterSubscribe(crossOriginReq, { env: prodEnv })
    assert.equal(res403.status, 403)
    assert.equal(res403.headers.get('cache-control'), 'no-store')
    assert.equal(res403.headers.get('referrer-policy'), 'no-referrer')

    const badMimeReq = new Request('https://www.365d4u.com/shop/api/newsletter', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'text/plain',
      },
      body: JSON.stringify({ email: 'vip@example.com' }),
    })
    const res415 = await handleNewsletterSubscribe(badMimeReq, { env: prodEnv })
    assert.equal(res415.status, 415)
  })

  it('rejects smuggled non-allowlisted fields and invalid emails', async () => {
    const smuggledReq = new Request('https://www.365d4u.com/shop/api/newsletter', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: 'vip@example.com',
        type: 'review',
        rating: 5,
      }),
    })
    const resSmuggled = await handleNewsletterSubscribe(smuggledReq, { env: prodEnv })
    assert.equal(resSmuggled.status, 400)
    const smuggledBody = (await resSmuggled.json()) as { code?: string }
    assert.equal(smuggledBody.code, 'INVALID_INPUT')

    const badEmailReq = new Request('https://www.365d4u.com/shop/api/newsletter', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'not-an-email' }),
    })
    const resBadEmail = await handleNewsletterSubscribe(badEmailReq, { env: prodEnv })
    assert.equal(resBadEmail.status, 400)
    const badEmailBody = (await resBadEmail.json()) as { code?: string }
    assert.equal(badEmailBody.code, 'INVALID_EMAIL')
  })

  it('forwards strictly { type: "newsletter", email } to Medusa /store/feedback', async () => {
    let capturedUrl = ''
    let capturedKey = ''
    let capturedPayload: Record<string, unknown> = {}

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      capturedKey = headers['x-publishable-api-key'] ?? ''
      capturedPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const req = new Request('https://www.365d4u.com/shop/api/newsletter', {
      method: 'POST',
      headers: {
        Origin: 'https://www.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: '  Collector@Example.COM  ' }),
    })

    const res = await handleNewsletterSubscribe(req, {
      env: prodEnv,
      fetchImpl: mockFetch,
    })
    assert.equal(res.status, 200)
    assert.equal(capturedUrl, 'http://127.0.0.1:9000/store/feedback')
    assert.equal(capturedKey, 'pk_test_newsletter_key')
    assert.deepEqual(capturedPayload, {
      type: 'newsletter',
      email: 'collector@example.com',
    })

    const body = (await res.json()) as { success?: boolean; message?: string }
    assert.equal(body.success, true)
    assert.ok(body.message && body.message.length > 0)
  })
})

describe('Step 2B-1 Storefront homepage DTO projection & fault-tolerant degradation', () => {
  it('projects legacy & flash sale product cards, validates CDN hosts, and computes honest discounts', () => {
    const card = projectProductCard(
      {
        id: 100918,
        medusa_id: 'prod_clover_1',
        name: '10mm Unisex Clover Bracelet &amp; Diamond Clasp',
        url: '/product/10mm-unisex-clover-bracelet/',
        price: '290.00',
        regular_price: '590.00',
        image: 'https://img.3654u.top/c365/2025/10/clover-main.jpg',
        gallery_images: [
          { type: 'video', url: 'https://img.3654u.top/c365/2025/10/clover.mp4' },
          { type: 'image', url: 'https://evil.example.com/spoof.jpg' },
          { type: 'image', url: 'https://img.3654u.top/c365/2025/10/clover-alt.jpg' },
        ],
        seckill_enabled: true,
        seckill_price: '290.00',
        seckill: { total: 10, sold: 90, end_ts: 0, active: 1 },
      },
      { isFlashSale: true }
    )

    assert.ok(card)
    assert.equal(card.id, 'prod_clover_1')
    assert.equal(card.handle, '10mm-unisex-clover-bracelet')
    assert.equal(card.href, '/product/10mm-unisex-clover-bracelet')
    assert.equal(card.title, '10mm Unisex Clover Bracelet & Diamond Clasp')
    assert.equal(card.image, 'https://img.3654u.top/c365/2025/10/clover-main.jpg')
    assert.equal(card.hoverImage, 'https://img.3654u.top/c365/2025/10/clover-alt.jpg')
    assert.equal(card.price, '290.00')
    assert.equal(card.compareAtPrice, '590.00')
    assert.equal(card.discountPercent, 51)
    assert.equal(card.badge, 'Flash -51%')
    assert.equal(card.flashRemaining, 10)

    // Equal regular_price must NOT emit strikethrough compareAtPrice
    const noDiscount = projectProductCard({
      id: 101411,
      name: 'Brush Letter Pendant',
      url: '/product/brush-letter-pendant/',
      price: '100.00',
      regular_price: '100.00',
      image: 'https://evil.example.com/blocked.jpg',
    })
    assert.ok(noDiscount)
    assert.equal(noDiscount.image, null)
    assert.equal(noDiscount.compareAtPrice, null)
    assert.equal(noDiscount.discountPercent, null)
  })

  it('preserves the live-sale hero, accessible label and complete statement video pair', () => {
    const previewUrl = 'https://img.3654u.top/c365/preview.mp4'
    const videoUrl = 'https://img.3654u.top/c365/statement.mp4'
    const settings = projectHomepageSettings({
      slides: [
        { pc_image_url: 'https://img.3654u.top/c365/live.jpg', alt: 'Live collection', show_during_live_sale: true },
        { pc_image_url: 'https://img.3654u.top/c365/regular.jpg' },
      ],
      statement_video: { preview_url: previewUrl, video_url: videoUrl },
    })
    assert.deepEqual(settings.statementVideo, { previewUrl, videoUrl })
    assert.deepEqual(settings.slides.filter(s => s.showDuringLiveSale).map(s => s.alt), ['Live collection'])
    assert.equal(projectHomepageSettings({
      statement_video: { preview_url: previewUrl, video_url: 'https://untrusted.invalid/video.mp4' },
    }).statementVideo, null)
    assert.equal(projectHomepageSettings({ statement_video: { video_url: videoUrl } }).statementVideo, null)
  })

  it('projects homepage settings, merges categories cleanly, and strips private fields from reviews', () => {
    const settings = projectHomepageSettings({
      data: {
        top_ads: [
          {
            text: '🎊 CNY Factory Break in February — Start Your Custom NOW! Only $100 Down!',
            link_url: '/semi-custom/',
          },
        ],
        slides: [
          {
            pc_image_url: 'https://img.3654u.top/c365/2026/04/hero-pc.jpg',
            mobile_image_url: 'https://img.3654u.top/c365/2026/04/hero-mb.jpg',
            link_url: '/list/?tags=new-arrival-2026',
          },
          {
            // Unsafe external host slide must be dropped completely
            pc_image_url: 'https://images.unsplash.com/photo-fake.jpg',
            link_url: 'javascript:alert(1)',
          },
        ],
        categories: [
          {
            name: 'Full&amp;Semi Rings',
            slug: 'fullsemi',
            pc_image_url: 'https://img.3654u.top/c365/2025/11/rings.jpg',
            link_url: '/product-category/fullsemi/',
          },
        ],
      },
    })

    assert.equal(
      settings.announcement.text,
      '🎊 CNY Factory Break in February — Start Your Custom NOW! Only $100 Down!'
    )
    assert.equal(settings.announcement.href, '/product-category/high-custom')
    assert.equal(settings.slides.length, 1)
    assert.equal(settings.slides[0].href, '/shop?tag=new-arrival-2026')

    const spotlights = projectCategorySpotlights(
      settings.cmsCategories,
      {
        product_categories: [
          { id: 'pcat_1', name: 'Chain', handle: 'chain' },
          { id: 'pcat_2', name: 'Full&Semi Rings', handle: 'fullsemi' },
        ],
      },
      [
        {
          id: 'p1',
          handle: 'cuban-chain',
          title: '12mm Cuban Chain',
          subtitle: null,
          href: '/product/cuban-chain',
          image: 'https://img.3654u.top/c365/2026/09/cuban.png',
          hoverImage: null,
          video: null,
          video_url: null,
          video_width: null,
          video_height: null,
          price: '350.00',
          compareAtPrice: null,
          currencyCode: 'USD',
          hasFromPrefix: true,
          requiresQuote: false,
          isReadyToShip: false,
          inStock: true,
          discountPercent: null,
          badge: null,
          primaryTag: null,
          sale: null,
          ratingAvg: null,
          reviewCount: 0,
          favoritesCount: 0,
          isFlashSale: false,
          flashEndTs: null,
          flashRemaining: null,
          flashSold: null,
          isSemiCustom: false,
        },
      ]
    )
    assert.equal(spotlights.length, 2)
    assert.equal(spotlights[0].handle, 'chain')
    assert.equal(spotlights[0].image, 'https://img.3654u.top/c365/2026/09/cuban.png')
    assert.equal(spotlights[1].handle, 'fullsemi')
    assert.equal(spotlights[1].image, 'https://img.3654u.top/c365/2025/11/rings.jpg')

    const reviews = projectHomeReviews({
      reviews: [
        {
          id: 83,
          reviewer_name: 'Return Customer',
          reviewer_email: 'private@secret.com',
          ip_address: '10.0.0.1',
          rating: 5,
          title: 'Best Service!',
          content: 'Top craftsmanship and fast insured shipping.',
          review_date: '2025-06-17 21:18:01.000000',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/2025/10/r1.jpeg' },
          ],
        },
        {
          id: 99,
          reviewer_name: 'Blocked Host',
          rating: 5,
          content: 'Should drop unsafe media host.',
          media: [{ type: 'image', url: 'https://evil.example.com/bad.jpg' }],
        },
      ],
    })
    assert.equal(reviews.length, 1)
    assert.equal('reviewer_email' in reviews[0], false)
    assert.equal('ip_address' in reviews[0], false)
    assert.equal(reviews[0].mediaType, 'image')
  })

  it('degrades cleanly when publishable key is missing or individual endpoints fail', async () => {
    const noKeyData = await fetchHomepageData({ env: {} })
    assert.equal(noKeyData.announcement.text, DEFAULT_TOP_ANNOUNCEMENT)
    assert.equal(noKeyData.announcement.href, DEFAULT_TOP_ANNOUNCEMENT_HREF)
    assert.deepEqual(noKeyData.slides, [])
    assert.deepEqual(noKeyData.freshDrops, [])
    assert.deepEqual(noKeyData.flashSale, [])
    assert.deepEqual(noKeyData.bestSellers, [])

    const noKeyReviews = await fetchHomeReviews({ env: {} })
    assert.deepEqual(noKeyReviews, [])

    // Partial failure: live sale & homepage_settings fail, Step 2A fresh drops succeeds
    const partialFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/store/catalog/products?feed=fresh')) {
        return new Response(
          JSON.stringify({
            products: [
              {
                id: 'prod_resilient',
                handle: 'resilient-pendant',
                title: 'Resilient Pendant',
                subtitle: null,
                thumbnail: 'https://img.3654u.top/c365/2026/09/pendant.png',
                hover_image: null,
                currency_code: 'usd',
                from_price: '390.00',
                compare_at_price: null,
                has_price_range: true,
                is_ready_to_ship: false,
                requires_quote: false,
                in_stock: true,
                sale: null,
                rating_avg: null,
                review_count: 0,
                category_handles: ['pendant'],
                created_at: '2026-12-01T00:00:00.000Z',
              },
            ],
            count: 1,
            limit: 12,
            offset: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('Upstream error', { status: 500 })
    }

    const partialData = await fetchHomepageData({
      env: {
        MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
        MEDUSA_PUBLISHABLE_KEY: 'pk_test_partial',
      },
      fetchImpl: partialFetch,
    })
    assert.equal(partialData.freshDrops.length, 1)
    assert.equal(partialData.freshDrops[0].title, 'Resilient Pendant')
    assert.deepEqual(partialData.flashSale, [])
    assert.deepEqual(partialData.slides, [])
  })
})

describe('Step 2B-1 next.config.ts image allowlist and private storefront headers', () => {
  it('restricts images.remotePatterns strictly to img.3654u.top and img.365d4u.com and protects cart/checkout/share-collection', async () => {
    const patterns = nextConfig.images?.remotePatterns ?? []
    assert.equal(patterns.length, 2)
    assert.deepEqual(
      patterns.map((p) => ({
        protocol: p.protocol,
        hostname: p.hostname,
        port: p.port,
        pathname: p.pathname,
      })),
      [
        {
          protocol: 'https',
          hostname: 'img.3654u.top',
          port: '',
          pathname: '/**',
        },
        {
          protocol: 'https',
          hostname: 'img.365d4u.com',
          port: '',
          pathname: '/**',
        },
      ]
    )

    const rules = await nextConfig.headers!()
    const bySource = new Map(
      rules.map((r) => [r.source, new Map(r.headers.map((h) => [h.key, h.value]))])
    )
    for (const source of [
      '/cart',
      '/cart/:path*',
      '/checkout',
      '/checkout/:path*',
      '/share-collection',
    ]) {
      const hdrs = bySource.get(source)
      assert.ok(hdrs, `Missing headers rule for ${source}`)
      assert.equal(hdrs.get('Cache-Control'), 'no-store, max-age=0')
      assert.equal(hdrs.get('Referrer-Policy'), 'no-referrer')
      assert.equal(hdrs.get('X-Robots-Tag'), 'noindex, nofollow')
      assert.equal(hdrs.get('X-Content-Type-Options'), 'nosniff')
    }
  })
})

describe('Step 2B-1 v2 1:1 parity projections & catalog shelf BFF', () => {
  it('exposes only an enabled livestream with a valid label and HTTPS destination', async () => {
    const read = (livestream: unknown) => fetchLivestreamLink({
      env: { MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000', MEDUSA_PUBLISHABLE_KEY: 'pk_test' },
      fetchImpl: async () => Response.json({ data: { livestream } }),
    })
    const link = { label: 'Live now', url: 'https://live.example.test/watch?id=1' }
    const enabled = { ...link, enabled: true, extra: 'ignored' }
    assert.deepEqual(await read(enabled), link)
    for (const invalid of [null, link, { ...enabled, enabled: false }, { ...enabled, enabled: 'true' },
      { ...enabled, label: ' ' }, { ...enabled, label: 'x'.repeat(33) }, { ...enabled, url: 'javascript:alert(1)' },
      { ...enabled, url: 'https://user:pass@example.test/' }, { ...enabled, url: 'http://example.test' }]) {
      assert.equal(await read(invalid), null)
    }
  })

  it('hides Group Product only in Ready To Ship navigation and keeps category lookups', () => {
    const tree = [
      { name: 'Ready To Ship', slug: 'ready-to-ship', children: [
        { name: 'Earrings', slug: 'earrings' },
        { name: 'Group Product', slug: 'ready-to-ship-113' },
        { name: 'Watch', slug: 'watch' },
        { name: 'Glasses', slug: 'glasses' },
      ] },
      { name: 'Custom', slug: 'high-custom', children: [{ name: 'Group Product', slug: 'group-product' }] },
    ]
    const expected = ['Earrings', 'Watch', 'Glasses']
    const nav = projectNavCategoryTree(tree)
    assert.deepEqual(nav[1].children.map(child => child.name), expected)
    const index = buildCategoryIndex([], tree)
    assert.deepEqual(index.byPath.get('ready-to-ship')?.children.map(child => child.name), expected)
    assert.equal(index.byPath.get('high-custom')?.children[0].name, 'Group Product')
    assert.ok(index.byPath.has('ready-to-ship/ready-to-ship-113'))
  })

  it('projects unified 3-item navigation hierarchy (Custom, Ready To Ship, Woman) and merges legacy semi-custom children', () => {
    const nav = projectNavCategoryTree([
      {
        name: 'Signature Designs',
        slug: 'semi-custom',
        children: [{ name: 'Chain', slug: 'chain-personalized', children: [] }],
      },
      {
        name: 'Custom',
        slug: 'high-custom',
        children: [
          {
            name: 'Pendant',
            slug: 'pendant',
            children: [{ name: 'Multiple Letters', slug: 'multiple-letters' }],
          },
        ],
      },
      {
        name: 'Uncategorized',
        slug: 'uncategorized',
        children: [],
      },
    ])

    assert.deepEqual(
      nav.map((i) => i.name),
      ['Custom', 'Ready To Ship', 'Woman']
    )
    assert.equal(nav[0].children[0].href, '/full-custom?type=pendant')
    assert.equal(
      nav[0].children[0].children[0].href,
      '/full-custom?type=pendant&subtype=multiple-letters'
    )
    assert.deepEqual(
      nav[0].children.map((c) => c.slug),
      ['pendant', 'chain', 'ring', 'bracelet', 'earrings', 'grillz', 'watch', 'glasses']
    )
    assert.equal(nav[2].hideShopAll, true)
  })

  it('preserves original primaryTag types (0 orange, 1 black ribbon) and projects category banners & videos safely', () => {
    const ribbonCard = projectProductCard({
      id: 101,
      name: 'Iced Ring',
      url: '/product/iced-ring/',
      price: '390.00',
      is_semi: true,
      image: 'https://img.3654u.top/c365/2026/09/ring.jpg',
      tags: [{ name: 'New Arrival 2026!!', type: 1 }],
    })
    assert.deepEqual(ribbonCard?.primaryTag, { name: 'New Arrival 2026!!', type: 1 })

    const orangeCard = projectProductCard({
      id: 102,
      name: 'Brush Pendant',
      url: '/product/brush-pendant/',
      price: '100.00',
      is_semi: false,
      image: 'https://img.3654u.top/c365/2026/09/pendant.jpg',
      tags: [{ name: 'Free chain deal', type: 0 }],
    })
    assert.deepEqual(orangeCard?.primaryTag, { name: 'Free chain deal', type: 0 })

    const settings = projectHomepageSettings({
      data: {
        categories: [
          {
            id: 21,
            name: 'Chain',
            slug: 'chain',
            link_url: '/full-custom/?type=chain',
            pc_image_url: 'https://img.3654u.top/c365/2025/11/chain.jpg',
            pc_video_url: 'https://img.3654u.top/c365/2025/11/chain.mp4',
          },
        ],
        videos: [
          {
            title: 'Showcase 1',
            video_url: 'https://img.3654u.top/c365/2025/10/demo.mp4',
            poster_url: '',
          },
          {
            title: 'Blocked Video',
            video_url: 'https://evil.example.com/bad.mp4',
          },
        ],
      },
    })
    assert.equal(settings.categoryBanners.length, 1)
    assert.equal(
      settings.categoryBanners[0].desktopVideo,
      'https://img.3654u.top/c365/2025/11/chain.mp4'
    )
    assert.equal(settings.videos.length, 1)
    assert.equal(
      settings.videos[0].videoUrl,
      'https://img.3654u.top/c365/2025/10/demo.mp4'
    )
  })

  it('replaces only the stale homepage showcase clips and honors later CMS choices', () => {
    const entries = [
      'https://img.3654u.top/c365/2025/10/h265/thm/CD25MAY457%E8%A7%86%E9%A2%91.mp4',
      'https://img.3654u.top/c365/2025/10/h265/thm/PD-C0373%E8%A7%86%E9%A2%91.mp4',
      'https://img.3654u.top/c365/2025/09/h265/thm/PD-C0286%E8%A7%86%E9%A2%91.mp4',
    ].map(video_url => ({ video_url, poster_url: 'https://img.3654u.top/old.jpg' }))

    const { videos } = projectHomepageSettings({ data: { videos: entries } })
    assert.deepEqual(videos.map(v => v.videoUrl), [
      '/videos/showcase/ct26novl019744.mp4',
      '/videos/showcase/ct26oct5256.mp4',
      '/videos/showcase/20261218-170705.mp4',
    ])
    for (const video of videos) {
      assert.equal(video.posterUrl, null)
      assert.ok(statSync(new URL('../public' + video.videoUrl, import.meta.url)).size > 0)
    }

    const replacement = {
      video_url: 'https://img.3654u.top/c365/replacement.mp4',
      poster_url: 'https://img.3654u.top/c365/replacement.jpg',
    }
    const updated = projectHomepageSettings({ videos: [entries[2], replacement] })
    assert.equal(updated.videos[0].videoUrl, videos[2].videoUrl)
    assert.equal(updated.videos[1].videoUrl, replacement.video_url)
    assert.equal(updated.videos[1].posterUrl, replacement.poster_url)
  })

  it('validates /shop/api/catalog-shelf params and returns strictly projected DTOs', async () => {
    const badKind = await handleCatalogShelfQuery(
      new Request('https://www.365d4u.com/shop/api/catalog-shelf?kind=evil&key=abc')
    )
    assert.equal(badKind.status, 400)

    const badKey = await handleCatalogShelfQuery(
      new Request('https://www.365d4u.com/shop/api/catalog-shelf?kind=tag&key=../../secret')
    )
    assert.equal(badKey.status, 400)

    let capturedUpstreamUrl = ''
    const mockFetch: typeof fetch = async (input) => {
      capturedUpstreamUrl = String(input)
      return new Response(
        JSON.stringify({
          products: [
            {
              id: 'prod_500',
              handle: 'cursive-pendant',
              title: 'Cursive Pendant',
              subtitle: null,
              thumbnail: 'https://img.3654u.top/c365/2026/09/cursive.jpg',
              hover_image: 'https://img.3654u.top/c365/2026/09/cursive-alt.jpg',
              currency_code: 'usd',
              from_price: null,
              compare_at_price: null,
              has_price_range: false,
              is_ready_to_ship: false,
              requires_quote: true,
              in_stock: false,
              sale: null,
              rating_avg: 4.9,
              review_count: 14,
              category_handles: ['pendant'],
              created_at: '2026-11-20T00:00:00.000Z',
              internal_secret_field: 'must-not-leak',
            },
          ],
          count: 1,
          limit: 12,
          offset: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const okRes = await handleCatalogShelfQuery(
      new Request('https://www.365d4u.com/shop/api/catalog-shelf?kind=collection&key=cursive'),
      {
        env: {
          MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
          MEDUSA_PUBLISHABLE_KEY: 'pk_test_shelf',
        },
        fetchImpl: mockFetch,
      }
    )
    assert.equal(okRes.status, 200)
    assert.equal(
      capturedUpstreamUrl,
      'http://127.0.0.1:9000/store/catalog/products?legacy_collection=cursive&sort=date&limit=12'
    )
    const body = (await okRes.json()) as {
      products: Array<Record<string, unknown>>
    }
    assert.equal(body.products.length, 1)
    assert.equal(body.products[0].title, 'Cursive Pendant')
    assert.equal(body.products[0].requiresQuote, true)
    assert.equal(body.products[0].price, null)
    assert.equal(
      body.products[0].hoverImage,
      'https://img.3654u.top/c365/2026/09/cursive-alt.jpg'
    )
    assert.equal('internal_secret_field' in body.products[0], false)
  })
})

describe('Step 2B-1 v2.1 de-WP-ification: Step 2A catalog projection, Custom Quote, and review mojibake filter', () => {
  it('projects Step 2A CatalogProductCard with major decimal pricing, hover_image allowlist, sale badge, and strict DTO isolation', () => {
    const pricedCard = projectProductCard({
      id: 'prod_step2a_1',
      handle: '14k-iced-cuban-chain',
      title: '14K Iced Cuban Chain',
      subtitle: 'Hand-set VVS Moissanite',
      thumbnail: 'https://img.3654u.top/c365/2026/10/cuban-1.jpg',
      hover_image: 'https://img.3654u.top/c365/2026/10/cuban-2.jpg',
      currency_code: 'usd',
      from_price: '390.00',
      compare_at_price: '520.00',
      has_price_range: true,
      is_ready_to_ship: true,
      requires_quote: false,
      in_stock: true,
      sale: {
        active: true,
        label: 'Holiday Drop',
        ends_at: '2026-12-31T23:59:59.000Z',
        remaining: 7,
        is_live: false,
      },
      rating_avg: 4.94,
      review_count: 18,
      category_handles: ['chain', 'ready-to-ship'],
      created_at: '2026-12-01T12:00:00.000Z',
      metadata: { internal_cost: 99 },
    })

    assert.ok(pricedCard)
    assert.equal(pricedCard.price, '390.00')
    assert.equal(pricedCard.compareAtPrice, '520.00')
    assert.equal(pricedCard.hasFromPrefix, true)
    assert.equal(pricedCard.requiresQuote, false)
    assert.equal(pricedCard.isReadyToShip, true)
    assert.equal(pricedCard.discountPercent, 25)
    assert.equal(pricedCard.badge, 'Holiday Drop')
    assert.equal(pricedCard.hoverImage, 'https://img.3654u.top/c365/2026/10/cuban-2.jpg')
    assert.equal(pricedCard.ratingAvg, 4.9)
    assert.equal(pricedCard.reviewCount, 18)
    assert.equal(pricedCard.flashRemaining, 7)
    assert.equal('metadata' in pricedCard, false)

    // Single fixed price: has_price_range = false -> no "From" prefix; rejects unsafe hover_image host
    const fixedCard = projectProductCard({
      id: 'prod_step2a_fixed',
      handle: 'tennis-bracelet',
      title: 'VVS Tennis Bracelet',
      subtitle: null,
      thumbnail: 'https://img.365d4u.com/products/tennis-1.jpg',
      hover_image: 'https://evil.example.com/spoof.jpg',
      currency_code: 'usd',
      from_price: '450.00',
      compare_at_price: '450.00',
      has_price_range: false,
      is_ready_to_ship: true,
      requires_quote: false,
      in_stock: true,
      sale: null,
      rating_avg: null,
      review_count: 0,
      category_handles: ['bracelet'],
      created_at: '2026-12-01T12:00:00.000Z',
    })
    assert.ok(fixedCard)
    assert.equal(fixedCard.price, '450.00')
    assert.equal(fixedCard.compareAtPrice, null)
    assert.equal(fixedCard.hasFromPrefix, false)
    assert.equal(fixedCard.hoverImage, null)
    assert.equal(fixedCard.badge, 'Ready to Ship')
  })

  it('projects Custom Quote fallback when requires_quote is true or from_price is null', () => {
    const quoteCard = projectProductCard({
      id: 'prod_quote_1',
      handle: 'bespoke-diamond-pendant',
      title: 'Bespoke Diamond Pendant',
      subtitle: null,
      thumbnail: 'https://img.3654u.top/c365/2026/10/bespoke.jpg',
      hover_image: null,
      currency_code: 'usd',
      from_price: null,
      compare_at_price: null,
      has_price_range: false,
      is_ready_to_ship: false,
      requires_quote: true,
      in_stock: false,
      sale: null,
      rating_avg: null,
      review_count: 0,
      category_handles: ['pendant'],
      created_at: '2026-12-01T12:00:00.000Z',
    })

    assert.ok(quoteCard)
    assert.equal(quoteCard.requiresQuote, true)
    assert.equal(quoteCard.price, null)
    assert.equal(quoteCard.compareAtPrice, null)

    // Even if a payload sets requires_quote=true alongside a stray price, quote wins
    const forcedQuote = projectProductCard({
      id: 'prod_quote_2',
      handle: 'custom-crest-ring',
      title: 'Custom Crest Ring',
      from_price: '50.00',
      requires_quote: true,
      thumbnail: 'https://img.3654u.top/c365/2026/10/ring.jpg',
    })
    assert.ok(forcedQuote)
    assert.equal(forcedQuote.requiresQuote, true)
    assert.equal(forcedQuote.price, null)
  })

  it('builds canonical Step 2A /store/catalog/products shelf query paths for tags and collections', () => {
    assert.equal(
      buildCatalogShelfUpstreamPath('tag', 'new-arrival-2026', 12),
      '/store/catalog/products?tag=new-arrival-2026&sort=date&limit=12'
    )
    assert.equal(
      buildCatalogShelfUpstreamPath('tag', 'all', 12),
      '/store/catalog/products?sort=date&limit=12'
    )
    assert.equal(
      buildCatalogShelfUpstreamPath('tag', 'flash-sale', 12),
      '/store/catalog/products?feed=flash&sort=date&limit=12'
    )
    assert.equal(
      buildCatalogShelfUpstreamPath('collection', '3d-twine', 12),
      '/store/catalog/products?legacy_collection=3d-twine&sort=date&limit=12'
    )
  })

  it('filters legacy WP ???? mojibake reviews, keeps honest ratings, and prioritizes real-photo reviews', () => {
    assert.equal(hasMojibakeCorruption('Love this piece ????'), true)
    assert.equal(hasMojibakeCorruption('???'), true)
    assert.equal(hasMojibakeCorruption('Broken \uFFFD char'), true)
    assert.equal(hasMojibakeCorruption('Is this solid 14k gold?'), false)

    const projected = projectHomeReviews({
      reviews: [
        {
          id: 1,
          reviewer_name: 'Text Only Client',
          rating: 5,
          title: 'Great chain',
          content: 'Super clean setting and fast delivery.',
          media: [],
        },
        {
          id: 2,
          reviewer_name: 'Corrupted Content',
          rating: 5,
          title: 'Awesome',
          content: 'Best piece ever ????????',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/2025/10/bad.jpeg' },
          ],
        },
        {
          id: 3,
          reviewer_name: 'Corrupted Title',
          rating: 5,
          title: 'Fire ????',
          content: 'Clean stones and solid weight.',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/2025/10/bad2.jpeg' },
          ],
        },
        {
          id: 4,
          reviewer_name: 'Empty Punctuation',
          rating: 5,
          content: '??? ...',
          media: [],
        },
        {
          id: 5,
          reviewer_name: 'Unrated Photo Client',
          reviewer_email: 'hidden@example.com',
          ip_address: '192.168.1.1',
          rating: null,
          title: 'Custom pendant',
          content: 'Came out even better than the 3D CAD render.',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/2025/10/photo-unrated.jpeg' },
          ],
        },
        {
          id: 6,
          reviewer_name: 'Verified Photo Client',
          rating: 5,
          title: 'Passed diamond tester',
          content: 'Incredible shine in person and secure clasp.',
          media: [
            { type: 'image', url: 'https://img.3654u.top/judgeme/2025/10/photo-rated.jpeg' },
          ],
        },
      ],
    })

    // Corrupted (2, 3, 4) are filtered out; remaining 3 are ranked: photo+rated (6), photo+unrated (5), text-only (1)
    assert.deepEqual(
      projected.map((r) => r.id),
      ['6', '5', '1']
    )
    assert.equal(projected[0].rating, 5)
    assert.equal(projected[1].rating, null)
    assert.equal('reviewer_email' in projected[1], false)
    assert.equal('ip_address' in projected[1], false)
  })

  it('enforces single-row tab behavior, zero First Deposit copy, and zero emojis in OurServiceSection', async () => {
    const { readFile } = await import('node:fs/promises')
    const baseDir = new URL('../src/components/storefront/', import.meta.url)

    const [productCardSrc, shelfSrc, tabRailSrc, serviceSrc] = await Promise.all([
      readFile(new URL('ProductCard.tsx', baseDir), 'utf8'),
      readFile(new URL('ProductShelfCarousel.tsx', baseDir), 'utf8'),
      readFile(new URL('EditorialTabRail.tsx', baseDir), 'utf8'),
      readFile(new URL('OurServiceSection.tsx', baseDir), 'utf8'),
    ])

    assert.equal(/First\s*Deposit|Desposit/i.test(productCardSrc), false)
    assert.ok(productCardSrc.includes('Custom Quote'))
    assert.ok(productCardSrc.includes('tabular-nums'))
    assert.ok(productCardSrc.includes('data-hover-image'))

    assert.ok(shelfSrc.includes('<EditorialTabRail'))
    assert.ok(tabRailSrc.includes('flex-nowrap'))
    assert.ok(tabRailSrc.includes('overflow-x-auto'))
    assert.equal(tabRailSrc.includes('md:flex-wrap'), false)
    assert.equal(shelfSrc.includes('md:flex-wrap'), false)

    assert.equal(/[💎⚙️🤝]/u.test(serviceSrc), false)
    assert.ok(serviceSrc.includes('Reliable Bespoke Fine Jewelry'))
    assert.ok(serviceSrc.includes('Collaborative Design &amp; Transparent Craftsmanship'))
    assert.ok(serviceSrc.includes('Concierge Service &amp; Guaranteed Care'))
  })
})

describe('Item 156: Zero hover white-flash on product cards & zero hover clipping on BrandScrollMarquee', () => {
  it('never fades out the base image on hover and gates hover_image reveal on load readiness in ProductCard and WaterfallProductCard', async () => {
    const { readFile } = await import('node:fs/promises')
    const [productCardSrc, waterfallCardSrc] = await Promise.all([
      readFile(
        new URL('../src/components/storefront/ProductCard.tsx', import.meta.url),
        'utf8'
      ),
      readFile(
        new URL('../src/components/catalog/WaterfallProductCard.tsx', import.meta.url),
        'utf8'
      ),
    ])

    // Strip comments so assertions verify executable JSX/className code
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    const cleanProductCard = stripComments(productCardSrc)
    const cleanWaterfallCard = stripComments(waterfallCardSrc)

    for (const [label, src] of [
      ['ProductCard.tsx', cleanProductCard],
      ['WaterfallProductCard.tsx', cleanWaterfallCard],
    ] as const) {
      // Rule A: NEVER fade out the base image on hover (root cause of light background bleed-through flash)
      assert.doesNotMatch(
        src,
        /group-hover:opacity-0/,
        `${label} must never apply group-hover:opacity-0 to base images`
      )
      assert.doesNotMatch(
        src,
        /md:opacity-0/,
        `${label} must never fade out the base image with md:opacity-0 on hover`
      )

      // Rule B: Gate hover_image reveal on real image readiness (complete + naturalWidth + onLoad)
      assert.ok(
        src.includes('img.complete') && src.includes('img.naturalWidth > 0'),
        `${label} must verify img.complete && img.naturalWidth > 0 before revealing hover image`
      )
      assert.ok(
        src.includes('onLoad='),
        `${label} must wire onLoad readiness handler for hover image`
      )
      assert.ok(
        src.includes('onError='),
        `${label} must wire onError guard so broken hover images never reveal`
      )
      assert.ok(
        src.includes('data-hover-image="true"'),
        `${label} must retain data-hover-image="true" on the secondary hover image`
      )

      // Rule C: GPU-composited matching hover zoom with backface-hidden & isolate
      assert.ok(
        src.includes('transform-gpu') &&
          src.includes('backface-hidden') &&
          src.includes('md:group-hover:scale-[1.04]'),
        `${label} must apply GPU-composited backface-hidden matching hover scale`
      )
      assert.ok(
        src.includes('isolate'),
        `${label} media container must isolate compositing to prevent Safari rounded-corner flicker`
      )
    }

    // Preserve WaterfallProductCard slot-recycling ghost-flash guard & video decoder release
    assert.ok(cleanWaterfallCard.includes('!isPosterReady'))
    assert.ok(cleanWaterfallCard.includes('releaseVideoElement'))
  })

  it('keeps BrandScrollMarquee hover scale inside padded clipping section so CHANDELIER labels never clip', async () => {
    const { readFile } = await import('node:fs/promises')
    const marqueeSrc = await readFile(
      new URL('../src/components/storefront/BrandScrollMarquee.tsx', import.meta.url),
      'utf8'
    )

    // Outer <section> owns both overflow-hidden AND generous vertical padding
    assert.match(marqueeSrc, /<section[\s\S]*?overflow-hidden[\s\S]*?py-\[18px\]\s+md:py-\[24px\]/)
    // Inner track wrapper must NOT have a zero-padding overflow-hidden box that slices scaled icon labels
    assert.doesNotMatch(marqueeSrc, /<div\s+className="w-full overflow-hidden">/)
    // Icons use object-contain + GPU-composited subtle hover scale
    assert.ok(marqueeSrc.includes('Chandelier Setting'))
    assert.ok(marqueeSrc.includes('object-contain'))
    assert.ok(marqueeSrc.includes('transform-gpu'))
    assert.ok(marqueeSrc.includes('backface-hidden'))
  })
})

describe('Item 348 Stage 2: Direct primary nav, click feedback, selective prefetch & lazy home media', () => {
  it('maps parameterless Custom and Ready To Ship primary entries directly while keeping parameterized & legacy redirect compatibility', () => {
    assert.equal(resolveDirectPrimaryNavHref('/full-custom'), '/product-category/high-custom')
    assert.equal(resolveDirectPrimaryNavHref('/full-custom/'), '/product-category/high-custom')
    assert.equal(resolveDirectPrimaryNavHref('/ready-to-ship'), '/product-category/ready-to-ship')
    assert.equal(resolveDirectPrimaryNavHref('/ready-to-ship/'), '/product-category/ready-to-ship')
    // Parameterized subcategory links stay untouched
    assert.equal(
      resolveDirectPrimaryNavHref('/full-custom?type=chain'),
      '/full-custom?type=chain'
    )
    assert.equal(
      resolveDirectPrimaryNavHref('/ready-to-ship?type=earrings&subtype=studs'),
      '/ready-to-ship?type=earrings&subtype=studs'
    )

    // DEFAULT_NAV_MENU, sanitizeNavMenuItems, and projectNavCategoryTree emit canonical primary hrefs
    assert.equal(DEFAULT_NAV_MENU[0].href, '/product-category/high-custom')
    assert.equal(DEFAULT_NAV_MENU[1].href, '/product-category/ready-to-ship')
    assert.equal(DEFAULT_NAV_MENU[2].href, '/shop?tag=woman')

    const sanitized = sanitizeNavMenuItems([
      { key: 'full-custom', name: 'Custom', href: '/full-custom', children: [] },
      { key: 'ready-to-ship', name: 'Ready To Ship', href: '/ready-to-ship', children: [] },
    ])
    assert.equal(sanitized[0].href, '/product-category/high-custom')
    assert.equal(sanitized[1].href, '/product-category/ready-to-ship')
    assert.equal(sanitized[0].children[0].href, '/full-custom?type=pendant')

    const projected = projectNavCategoryTree([
      { name: 'Custom', slug: 'high-custom', children: [] },
      { name: 'Ready To Ship', slug: 'ready-to-ship', children: [] },
    ])
    assert.equal(projected[0].href, '/product-category/high-custom')
    assert.equal(projected[1].href, '/product-category/ready-to-ship')

    // Legacy 308 redirect routes stay intact for external links
    const fullCustomPageSrc = readFileSync(
      new URL('../src/app/full-custom/page.tsx', import.meta.url),
      'utf8'
    )
    const rtsPageSrc = readFileSync(
      new URL('../src/app/ready-to-ship/page.tsx', import.meta.url),
      'utf8'
    )
    assert.ok(fullCustomPageSrc.includes('permanentRedirect('))
    assert.ok(rtsPageSrc.includes('permanentRedirect('))

    // SiteFooter renders canonical primary URLs directly
    const footerSrc = readFileSync(
      new URL('../src/components/layout/SiteFooter.tsx', import.meta.url),
      'utf8'
    )
    assert.ok(footerSrc.includes("href: '/product-category/high-custom'"))
    assert.ok(footerSrc.includes("href: '/product-category/ready-to-ship'"))
    assert.equal(footerSrc.includes("href: '/full-custom'"), false)
    assert.equal(footerSrc.includes("href: '/ready-to-ship'"), false)
  })

  it('restricts default prefetch to curated high-intent public entries and wires header/banner click feedback with zero backdrop-blur', () => {
    for (const allowed of [
      '/product-category/high-custom',
      '/product-category/ready-to-ship',
      '/shop',
      '/shop?tag=woman',
      '/customer-says',
    ]) {
      assert.equal(isHighIntentPublicPrefetchHref(allowed), true)
    }
    for (const disallowed of [
      '/product/cuban-chain',
      '/full-custom?type=chain',
      '/ready-to-ship?type=earrings',
      '/account',
      '/account/custom-orders',
      '/privacy-policy',
    ]) {
      assert.equal(isHighIntentPublicPrefetchHref(disallowed), false)
    }

    const headerSrc = readFileSync(
      new URL('../src/components/layout/SiteHeader.tsx', import.meta.url),
      'utf8'
    )
    assert.ok(headerSrc.includes('useLinkStatus'))
    assert.ok(headerSrc.includes('data-testid="header-nav-progress"'))
    assert.ok(headerSrc.includes('resolveDirectPrimaryNavHref'))
    assert.ok(headerSrc.includes('isHighIntentPublicPrefetchHref'))

    const categoryShowcaseSrc = readFileSync(
      new URL('../src/components/storefront/CategoryShowcase.tsx', import.meta.url),
      'utf8'
    )
    const liveSaleSrc = readFileSync(
      new URL('../src/components/storefront/LiveSaleSection.tsx', import.meta.url),
      'utf8'
    )
    assert.ok(categoryShowcaseSrc.includes('<CardNavigationFeedback />'))
    assert.ok(liveSaleSrc.includes('<CardNavigationFeedback />'))

    // Never add a root app/loading.tsx or category loading.tsx that breaks direct 404/308 status codes
    assert.equal(existsSync(new URL('../src/app/loading.tsx', import.meta.url)), false)
    assert.equal(
      existsSync(new URL('../src/app/product-category/[...slug]/loading.tsx', import.meta.url)),
      false
    )
  })

  it('lazy-mounts off-screen home videos, keeps Hero LCP high priority, and removes non-hero eager shelf image hints', () => {
    const settings = projectHomepageSettings({
      data: {
        slides: [
          {
            pc_image_url: 'https://img.3654u.top/c365/2026/04/hero-pc.jpg',
            mobile_image_url: 'https://img.3654u.top/c365/2026/04/hero-mb.jpg',
            pc_video_url: 'https://img.3654u.top/c365/2026/04/hero-pc.mp4',
          },
        ],
        categories: [
          {
            id: 1,
            name: 'Chain',
            slug: 'chain',
            pc_image_url: 'https://img.3654u.top/c365/2026/04/cat-pc.jpg',
            pc_video_url: 'https://img.3654u.top/c365/2026/04/cat-pc.mp4',
          },
        ],
      },
    })
    // Desktop-only pc_video_url must NOT bleed into mobileVideo
    assert.equal(settings.slides[0].desktopVideo, 'https://img.3654u.top/c365/2026/04/hero-pc.mp4')
    assert.equal(settings.slides[0].mobileVideo, null)
    assert.equal(settings.categoryBanners[0].desktopVideo, 'https://img.3654u.top/c365/2026/04/cat-pc.mp4')
    assert.equal(settings.categoryBanners[0].mobileVideo, null)

    const heroSrc = readFileSync(
      new URL('../src/components/storefront/HeroBanner.tsx', import.meta.url),
      'utf8'
    )
    const categorySrc = readFileSync(
      new URL('../src/components/storefront/CategoryShowcase.tsx', import.meta.url),
      'utf8'
    )
    const videoShowcaseSrc = readFileSync(
      new URL('../src/components/storefront/VideoShowcaseSection.tsx', import.meta.url),
      'utf8'
    )
    const liveSaleSrc = readFileSync(
      new URL('../src/components/storefront/LiveSaleSection.tsx', import.meta.url),
      'utf8'
    )
    const lazyVideoSrc = readFileSync(
      new URL('../src/components/storefront/LazyAmbientVideo.tsx', import.meta.url),
      'utf8'
    )
    const homePageSrc = readFileSync(
      new URL('../src/app/page.tsx', import.meta.url),
      'utf8'
    )
    const shelfSrc = readFileSync(
      new URL('../src/components/storefront/ProductShelfCarousel.tsx', import.meta.url),
      'utf8'
    )
    const whatsHotSrc = readFileSync(
      new URL('../src/components/storefront/WhatsHotShowcase.tsx', import.meta.url),
      'utf8'
    )

    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')

    // Hero retains SSR <picture> + fetchPriority="high" on first slide and uses LazyAmbientVideo
    assert.ok(heroSrc.includes("fetchPriority={idx === 0 ? 'high' : 'auto'}"))
    assert.ok(heroSrc.includes("loading={idx === 0 ? 'eager' : 'lazy'}"))
    assert.ok(heroSrc.includes('<LazyAmbientVideo'))
    assert.equal(/<video\b/.test(stripComments(heroSrc)), false)

    // CategoryShowcase, VideoShowcaseSection, LiveSaleSection delegate videos to LazyAmbientVideo (zero raw autoPlay <video>)
    for (const [label, src] of [
      ['CategoryShowcase.tsx', categorySrc],
      ['VideoShowcaseSection.tsx', videoShowcaseSrc],
      ['LiveSaleSection.tsx', liveSaleSrc],
    ] as const) {
      assert.ok(src.includes('<LazyAmbientVideo'), `${label} must use LazyAmbientVideo`)
      assert.equal(
        /<video\b/.test(stripComments(src)),
        false,
        `${label} must not mount raw eager <video> tags`
      )
    }
    assert.equal(categorySrc.includes('loading="eager"'), false)
    assert.ok(categorySrc.includes('loading="lazy"'))

    // LazyAmbientVideo enforces IntersectionObserver (250px), preload="none", reduced-motion, saveData,
    // and Safari-safe decoded-frame opacity gating (no black flash on scroll or mid-load pause)
    assert.ok(lazyVideoSrc.includes('IntersectionObserver'))
    assert.ok(lazyVideoSrc.includes("rootMargin = '250px 0px'"))
    assert.ok(lazyVideoSrc.includes('preload="none"'))
    assert.ok(lazyVideoSrc.includes('prefers-reduced-motion: reduce'))
    assert.ok(lazyVideoSrc.includes('saveData'))
    assert.ok(lazyVideoSrc.includes('data-lazy-video-ready='))
    assert.ok(lazyVideoSrc.includes('video.readyState >= 2'))
    assert.ok(lazyVideoSrc.includes('video.videoWidth > 0'))
    assert.ok(videoShowcaseSrc.includes('data-lazy-video-poster="true"'))
    assert.ok(liveSaleSrc.includes('data-lazy-video-poster="true"'))

    // Below-the-fold product shelves no longer force eager / high priority images
    assert.equal(homePageSrc.includes('priorityImages'), false)
    assert.equal(shelfSrc.includes('priorityImages || idx < 4'), false)
    assert.equal(whatsHotSrc.includes('priority={idx < 4}'), false)

    // Zero backdrop-blur / backdrop-filter across all Stage 2 modified/new files
    for (const rel of [
      '../src/components/layout/SiteHeader.tsx',
      '../src/components/layout/SiteFooter.tsx',
      '../src/components/storefront/EditorialSectionHeader.tsx',
      '../src/components/storefront/LazyAmbientVideo.tsx',
      '../src/components/storefront/HeroBanner.tsx',
      '../src/components/storefront/CategoryShowcase.tsx',
      '../src/components/storefront/VideoShowcaseSection.tsx',
      '../src/components/storefront/LiveSaleSection.tsx',
      '../src/app/shop/loading.tsx',
      '../src/app/customer-says/loading.tsx',
    ]) {
      const code = readFileSync(new URL(rel, import.meta.url), 'utf8').replace(
        /\/\*[\s\S]*?\*\//g,
        ''
      )
      assert.equal(/backdrop-blur|backdrop-filter/i.test(code), false, `Found backdrop-blur in ${rel}`)
    }
  })
})
