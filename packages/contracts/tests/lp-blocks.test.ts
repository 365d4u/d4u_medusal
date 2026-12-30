import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LP_BLOCK_CATALOG,
  LP_BLOCK_TYPES,
  LP_BLOCK_VARIANTS,
  LP_PAGE_SCHEMA_VERSION,
  isSafeLpHref,
  isSafeLpMediaUrl,
  lpPageSchema,
  validateLpPageConfig,
} from '../src/lp-blocks'

test('LP block catalog covers all 9 standard block types and variants', () => {
  assert.equal(LP_BLOCK_TYPES.length, 9)
  assert.equal(LP_BLOCK_CATALOG.length, 9)
  assert.deepEqual(
    LP_BLOCK_CATALOG.map((item) => item.type),
    [...LP_BLOCK_TYPES],
  )
  for (const entry of LP_BLOCK_CATALOG) {
    assert.ok(entry.variants.includes(entry.defaultVariant))
    assert.deepEqual(entry.variants, LP_BLOCK_VARIANTS[entry.type])
  }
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
  assert.equal(isSafeLpHref('https://www.365d4u.com/shop'), true)
  assert.equal(isSafeLpHref('javascript:alert(1)'), false)
  assert.equal(isSafeLpHref('http://insecure.test/foo'), false)
  assert.equal(isSafeLpHref('https://example.com/offer'), false)

  assert.equal(isSafeLpMediaUrl('/lp/images/pendant-hero.svg'), true)
  assert.equal(isSafeLpMediaUrl('https://img.3654u.top/c365/brand/logo-365d4u-dark.png'), true)
  assert.equal(isSafeLpMediaUrl('https://untrusted.example.org/pic.jpg'), false)
  assert.equal(isSafeLpMediaUrl('/lp/images/../secret.svg'), false)
})
