import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LP_BLOCK_CATALOG,
  LP_BLOCK_TYPES,
  LP_BLOCK_VARIANTS,
  LP_PAGE_SCHEMA_VERSION,
  isSafeLpHref,
  isSafeLpMediaUrl,
  isSafeLpVideoUrl,
  lpPageSchema,
  validateLpPageConfig,
} from '../src/lp-blocks'

test('LP block catalog covers all 11 standard block types and 24 variants', () => {
  assert.equal(LP_BLOCK_TYPES.length, 11)
  assert.equal(LP_BLOCK_CATALOG.length, 11)
  assert.deepEqual(
    LP_BLOCK_CATALOG.map((item) => item.type),
    [...LP_BLOCK_TYPES],
  )
  let totalVariants = 0
  for (const entry of LP_BLOCK_CATALOG) {
    assert.ok(entry.variants.includes(entry.defaultVariant))
    assert.deepEqual(entry.variants, LP_BLOCK_VARIANTS[entry.type])
    totalVariants += entry.variants.length
  }
  assert.equal(totalVariants, 24)
})

test('lpPageSchema validates a complete multi-block page with defaults', () => {
  const result = validateLpPageConfig({
    schemaVersion: LP_PAGE_SCHEMA_VERSION,
    slug: 'holiday-pendants',
    title: 'Holiday Custom Pendants',
    description: 'Bespoke solid gold pendants crafted to order by 365D4U.',
    ogImage: '/lp/images/pendant-hero.svg',
    shell: {
      headerMode: 'minimal',
      showMessageUs: true,
    },
    blocks: [
      {
        type: 'hero',
        variant: 'editorial-split',
        eyebrow: '365D4U High Custom Atelier',
        headline: 'Your Emblem in Solid Gold.',
        subheadline: '48-hour 3D CAD rendering and master micro-pavé craftsmanship.',
        primaryCta: {
          label: 'Start Your Custom Pendant',
          href: '/product-category/high-custom',
          ctaId: 'holiday_hero_primary',
          event: 'lead',
          trackId: 'lp_primary_cta',
        },
        media: {
          src: '/lp/images/pendant-hero.svg',
          alt: 'Bespoke custom pendant',
        },
      },
      {
        type: 'trust-bar',
        variant: 'inline-metrics',
        items: [
          { value: '48 Hours', label: 'First 3D CAD render turnaround' },
          { value: '585 / 750', label: 'Hallmarked 14K & 18K solid gold' },
        ],
      },
      {
        type: 'closing-cta',
        variant: 'obsidian-atelier',
        title: 'Review Your 3D Pendant in 48 Hours.',
        primaryCta: {
          label: 'Start Custom Order',
          href: '/product-category/high-custom',
        },
      },
    ],
  })

  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.data.slug, 'holiday-pendants')
    assert.equal(result.data.shell.headerMode, 'minimal')
    assert.equal(result.data.shell.showMessageUs, true)
    assert.equal(result.data.blocks.length, 3)
  }
})

test('lpPageSchema rejects unknown block types, unknown variants, invalid URLs, and reserved slugs', () => {
  const unknownBlock = validateLpPageConfig({
    slug: 'bad-block-page',
    title: 'Bad Block',
    description: 'Description',
    blocks: [{ type: 'carousel-3d', title: 'Nope' }],
  })
  assert.equal(unknownBlock.ok, false)

  const unknownVariant = validateLpPageConfig({
    slug: 'bad-variant-page',
    title: 'Bad Variant',
    description: 'Description',
    blocks: [
      {
        type: 'closing-cta',
        variant: 'glassmorphic-blur',
        title: 'Hello',
        primaryCta: { label: 'Go', href: '/shop' },
      },
    ],
  })
  assert.equal(unknownVariant.ok, false)

  const reservedSlug = lpPageSchema.safeParse({
    slug: '_catalog',
    title: 'Catalog',
    description: 'Reserved',
    blocks: [
      {
        type: 'closing-cta',
        title: 'Hello',
        primaryCta: { label: 'Go', href: '/shop' },
      },
    ],
  })
  assert.equal(reservedSlug.success, false)

  assert.equal(isSafeLpHref('/product-category/high-custom'), true)
  assert.equal(isSafeLpHref('#ring-lookbook'), true)
  assert.equal(isSafeLpHref('?contact=1'), true)
  assert.equal(isSafeLpHref('https://www.365d4u.com/shop'), true)
  assert.equal(isSafeLpHref('javascript:alert(1)'), false)
  assert.equal(isSafeLpHref('http://insecure.test/foo'), false)
  assert.equal(isSafeLpHref('https://example.com/offer'), false)

  assert.equal(isSafeLpMediaUrl('/lp/images/pendant-hero.svg'), true)
  assert.equal(isSafeLpMediaUrl('https://img.3654u.top/c365/brand/logo-365d4u-dark.png'), true)
  assert.equal(isSafeLpMediaUrl('https://img.3654u.top/c365/2026/04/output.mp4'), false)
  assert.equal(isSafeLpMediaUrl('https://untrusted.example.org/pic.jpg'), false)
  assert.equal(isSafeLpMediaUrl('/lp/images/../secret.svg'), false)

  assert.equal(isSafeLpVideoUrl('/lp/videos/atelier-clip.mp4'), true)
  assert.equal(isSafeLpVideoUrl('/lp/videos/atelier-clip.webm'), true)
  assert.equal(isSafeLpVideoUrl('https://img.3654u.top/c365/2026/04/output.mp4'), true)
  assert.equal(isSafeLpVideoUrl('https://img.3654u.top/c365/2026/03/CT25NOV2065%E8%A7%86%E9%A2%91-.mp4'), true)
  assert.equal(isSafeLpVideoUrl('https://img.365d4u.com/2024/12/25.mp4'), true)
  assert.equal(isSafeLpVideoUrl('https://media.365d4u.com/reels/custom-ring.webm'), true)
  assert.equal(isSafeLpVideoUrl('https://untrusted.example.org/reel.mp4'), false)
  assert.equal(isSafeLpVideoUrl('https://img.3654u.top/c365/photo.jpg'), false)
  assert.equal(isSafeLpVideoUrl('/lp/videos/../escape.mp4'), false)
})

test('product-item and waterfall-showcase schemas validate valid blocks and reject invalid configs', () => {
  const valid = validateLpPageConfig({
    slug: 'fine-jewelry-drop',
    title: 'Fine Jewelry Drop',
    description: 'Curated solid gold & VVS moissanite collection by 365D4U.',
    blocks: [
      {
        type: 'product-item',
        variant: 'product-grid',
        surface: 'stone',
        title: 'Best Sellers',
        columns: 4,
        enableFilters: true,
        filters: [
          { id: 'all', label: 'All' },
          { id: 'chains', label: 'Chains' },
        ],
        items: [
          {
            id: 'prod_chain_1',
            productHandle: '12mm-20-inch-snake-head-cuban-chain',
            category: 'chains',
            badge: 'Ready to Ship',
            title: '12mm Snake Head Cuban Chain',
            image: {
              src: 'https://img.3654u.top/c365/2025/10/01-10-1.jpg',
              alt: '12mm Snake Head Cuban Chain',
            },
            hoverImage: {
              src: 'https://img.3654u.top/c365/2025/10/04-9-1.jpg',
              alt: '12mm Snake Head Cuban Chain alternate angle',
            },
            videoUrl: 'https://img.3654u.top/c365/2026/03/CT25NOV2065%E8%A7%86%E9%A2%91-.mp4',
            videoDuration: '0:12',
            priceUsd: 399,
            compareAtPriceUsd: 480,
            showKlarnaHint: true,
            swatches: [
              { label: '14K Yellow Gold', hex: '#D4AF37', active: true },
              { label: 'White Gold', hex: '#E5E7EB' },
            ],
            specs: ['925 Sterling Silver', 'D-Color VVS Moissanite'],
            primaryCta: {
              label: 'View Piece',
              href: '/product/12mm-20-inch-snake-head-cuban-chain',
              event: 'view_item',
            },
            secondaryCta: {
              label: 'Ask a Jeweler',
              href: '?contact=1',
              event: 'contact',
            },
          },
        ],
      },
      {
        type: 'waterfall-showcase',
        variant: 'editorial-mosaic',
        surface: 'obsidian',
        title: 'Atelier Visual Archive',
        columns: 3,
        initialCount: 6,
        enableLightbox: true,
        items: [
          {
            id: 'wf_photo_1',
            mediaType: 'image',
            aspectRatio: 'tall',
            title: 'Custom Floral Studs',
            meta: '14K Solid Gold · VVS',
            priceLabel: 'From $290',
            image: {
              src: 'https://img.3654u.top/c365/2025/10/01-10-1.jpg',
              alt: 'Custom Floral Studs',
            },
            cta: {
              label: 'View Piece',
              href: '/product/9mm-cluster-flower-earring-stud',
            },
          },
          {
            id: 'wf_video_1',
            mediaType: 'video',
            aspectRatio: 'portrait',
            title: 'Atelier Setting Reel',
            image: {
              src: 'https://img.3654u.top/c365/2025/10/04-9-1.jpg',
              alt: 'Atelier Setting Reel Poster',
            },
            videoUrl: 'https://img.3654u.top/c365/2026/04/output.mp4',
            videoDuration: '0:18',
            cta: {
              label: 'Ask a Jeweler',
              href: '?contact=1',
            },
          },
        ],
      },
    ],
  })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    const firstBlock = valid.data.blocks[0]
    assert.equal(firstBlock?.type, 'product-item')
    if (firstBlock?.type === 'product-item') {
      assert.equal(firstBlock.items[0]?.preferVideo, true)
      assert.equal(
        firstBlock.items[0]?.videoUrl,
        'https://img.3654u.top/c365/2026/03/CT25NOV2065%E8%A7%86%E9%A2%91-.mp4',
      )
    }
  }

  // product-item with preferVideo: false is valid; invalid videoUrl is rejected
  const preferVideoFalse = validateLpPageConfig({
    slug: 'prefer-video-false',
    title: 'Static Fallback',
    description: 'Explicit preferVideo false.',
    blocks: [
      {
        type: 'product-item',
        title: 'Products',
        items: [
          {
            id: 'p_static',
            title: 'Static Priority Item',
            image: { src: 'https://img.3654u.top/c365/2025/10/01-10-1.jpg', alt: 'Item' },
            videoUrl: 'https://img.3654u.top/c365/2026/04/output.mp4',
            preferVideo: false,
            primaryCta: { label: 'Shop', href: '/shop' },
          },
        ],
      },
    ],
  })
  assert.equal(preferVideoFalse.ok, true)

  const badProductVideo = validateLpPageConfig({
    slug: 'bad-product-video',
    title: 'Bad Product Video',
    description: 'Untrusted video on product-item.',
    blocks: [
      {
        type: 'product-item',
        title: 'Products',
        items: [
          {
            id: 'p_bad_vid',
            title: 'Untrusted Video',
            image: { src: 'https://img.3654u.top/c365/2025/10/01-10-1.jpg', alt: 'Item' },
            videoUrl: 'https://evil.cdn.test/clip.mp4',
            primaryCta: { label: 'Shop', href: '/shop' },
          },
        ],
      },
    ],
  })
  assert.equal(badProductVideo.ok, false)

  // Missing videoUrl for mediaType: 'video' must fail
  const missingVideoUrl = validateLpPageConfig({
    slug: 'bad-video-card',
    title: 'Bad Video Card',
    description: 'Missing videoUrl',
    blocks: [
      {
        type: 'waterfall-showcase',
        title: 'Showcase',
        items: [
          {
            id: 'wf_bad',
            mediaType: 'video',
            title: 'No URL',
            image: { src: 'https://img.3654u.top/c365/2025/10/01-10-1.jpg', alt: 'Poster' },
          },
        ],
      },
    ],
  })
  assert.equal(missingVideoUrl.ok, false)

  // Untrusted video host must fail
  const badVideoHost = validateLpPageConfig({
    slug: 'bad-video-host',
    title: 'Bad Video Host',
    description: 'Untrusted video host',
    blocks: [
      {
        type: 'waterfall-showcase',
        title: 'Showcase',
        items: [
          {
            id: 'wf_bad_host',
            mediaType: 'video',
            title: 'Bad Host',
            image: { src: 'https://img.3654u.top/c365/2025/10/01-10-1.jpg', alt: 'Poster' },
            videoUrl: 'https://cdn.evil.test/video.mp4',
          },
        ],
      },
    ],
  })
  assert.equal(badVideoHost.ok, false)

  // compareAtPriceUsd < priceUsd must fail
  const badComparePrice = validateLpPageConfig({
    slug: 'bad-price-card',
    title: 'Bad Price',
    description: 'Invalid compare price',
    blocks: [
      {
        type: 'product-item',
        title: 'Products',
        items: [
          {
            id: 'p_bad',
            title: 'Bad Compare Price',
            image: { src: 'https://img.3654u.top/c365/2025/10/01-10-1.jpg', alt: 'Item' },
            priceUsd: 400,
            compareAtPriceUsd: 200,
            primaryCta: { label: 'Shop', href: '/shop' },
          },
        ],
      },
    ],
  })
  assert.equal(badComparePrice.ok, false)
})

test('isSafeLpHref permits valid imessage: and mailto: contact links while rejecting malformed schemes', () => {
  assert.equal(isSafeLpHref('imessage:+19298727151'), true)
  assert.equal(isSafeLpHref('mailto:support@365d4u.com'), true)
  assert.equal(isSafeLpHref('imessage:12345'), false)
  assert.equal(isSafeLpHref('imessage:javascript:alert(1)'), false)
  assert.equal(isSafeLpHref('javascript:alert(1)'), false)
})
