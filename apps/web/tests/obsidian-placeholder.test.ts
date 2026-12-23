import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { describe, it } from 'node:test'
import { PLACEHOLDER_JEWELRY_IMAGE, toSafeImageUrl } from '../src/lib/media-url.ts'
import { SITE_BRAND_ASSETS, SITE_UI_ASSETS } from '../src/lib/site-assets.ts'

const readSrc = (rel: string) =>
  readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')

describe('Obsidian Atelier placeholder (Plan B)', () => {
  it('replaces the legacy diamond wireframe / BESPOKE FINE JEWELRY placeholder across assets and public files', () => {
    assert.equal(
      SITE_UI_ASSETS.jewelryPlaceholder,
      'https://img.3654u.top/c365/site-assets/placeholders/placeholder-365d4u-obsidian-v2.webp'
    )
    assert.equal(PLACEHOLDER_JEWELRY_IMAGE, SITE_UI_ASSETS.jewelryPlaceholder)
    assert.equal(toSafeImageUrl(PLACEHOLDER_JEWELRY_IMAGE), PLACEHOLDER_JEWELRY_IMAGE)
    assert.doesNotMatch(PLACEHOLDER_JEWELRY_IMAGE, /jewelry-placeholder\.svg/)

    const legacySvgPath = new URL('../public/images/jewelry-placeholder.svg', import.meta.url)
    assert.equal(existsSync(legacySvgPath), false, 'Legacy diamond wireframe SVG should be removed')

    const obsidianWebpPath = new URL(
      '../public/images/placeholder-365d4u-obsidian-v2.webp',
      import.meta.url
    )
    assert.equal(existsSync(obsidianWebpPath), true, 'Obsidian Atelier static WebP should exist')
    const stat = statSync(obsidianWebpPath)
    assert.ok(stat.size > 2_000 && stat.size < 100_000, `Unexpected WebP size: ${stat.size}`)

    const header = readFileSync(obsidianWebpPath).subarray(0, 12).toString('ascii')
    assert.ok(header.startsWith('RIFF') && header.endsWith('WEBP'), 'Asset must be a valid WebP')
  })

  it('implements ObsidianPlaceholder with #0E0E0E surface, #242424 frame, official white logo, and zero backdrop-blur', () => {
    const src = readSrc('components/storefront/ObsidianPlaceholder.tsx')
    assert.match(src, /bg-\[#0E0E0E\]/)
    assert.match(src, /border-\[#242424\]/)
    assert.match(src, /SITE_BRAND_ASSETS\.logoLight/)
    assert.match(src, /opacity-\[0\.92\]/)
    assert.match(src, /data-obsidian-placeholder="true"/)
    assert.doesNotMatch(src, /BESPOKE FINE JEWELRY/i)
    const withoutComments = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '')
    assert.doesNotMatch(withoutComments, /backdrop-blur|backdrop-filter/i)
    assert.equal(
      SITE_BRAND_ASSETS.logoLight,
      'https://img.3654u.top/c365/brand/logo-365d4u-light.png'
    )
  })

  it('wires ObsidianPlaceholder into SafeMediaImage and product cards with crisp pill/play-button borders and zero backdrop-blur', () => {
    for (const rel of [
      'components/storefront/SafeMediaImage.tsx',
      'components/catalog/WaterfallProductCard.tsx',
      'components/hot/HighCustomProductCard.tsx',
      'components/pdp/ProductGalleryLightbox.tsx',
      'components/landing/LandingStoriesSection.tsx',
    ]) {
      const src = readSrc(rel)
      assert.match(src, /ObsidianPlaceholder/, `${rel} should render ObsidianPlaceholder`)
      assert.doesNotMatch(src, /BESPOKE FINE JEWELRY/i, `${rel} must not contain legacy copy`)
    }

    for (const rel of [
      'components/storefront/SafeMediaImage.tsx',
      'components/storefront/ObsidianPlaceholder.tsx',
      'components/storefront/ProductCard.tsx',
      'components/catalog/WaterfallProductCard.tsx',
      'components/hot/HighCustomProductCard.tsx',
      'components/landing/LandingStoriesSection.tsx',
    ]) {
      const src = readSrc(rel)
      const withoutComments = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, '')
      assert.doesNotMatch(
        withoutComments,
        /backdrop-blur|backdrop-filter/i,
        `${rel} must not use backdrop-blur`
      )
    }

    // Verify dark badges/play indicators have subtle hairline contrast border on obsidian backgrounds
    const waterfallSrc = readSrc('components/catalog/WaterfallProductCard.tsx')
    assert.match(waterfallSrc, /border border-white\/15 bg-\[#111111\]/)

    const productCardSrc = readSrc('components/storefront/ProductCard.tsx')
    assert.match(productCardSrc, /border border-white\/15 bg-\[#111111\]/)
  })
})
