import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { createRequire } from 'node:module'
import type { Metadata } from 'next'
import { renderToStaticMarkup } from 'react-dom/server'
import { cloneElement, createElement, Fragment } from 'react'
import { buildEditorialMetadata } from '../src/lib/editorial-metadata.ts'
import {
  buildProductJsonLd,
  type StoreCustomProductPricing,
} from '../src/lib/custom-product-pricing.ts'
import { serializeJsonLd } from '../src/lib/catalog-api.ts'
import {
  buildProductPageMetadata,
  buildStorefrontPageMetadata,
  DEFAULT_BRAND_OG_IMAGE_ALT,
  DEFAULT_BRAND_OG_IMAGE_URL,
  findMatchingProductVariant,
  productOpenGraphProperties,
  type ProductMetadataInput,
  selectCategoryOgImage,
  SITE_NAME,
  SITE_ORIGIN,
  toPublicSeoImageUrl,
} from '../src/lib/seo-metadata.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)

// Use Next.js 15's actual metadata resolvers and meta tag renderers to verify
// zero duplicate `og:*` tags in rendered `<head>` HTML.
const { resolveOpenGraph, resolveTwitter } = require('next/dist/lib/metadata/resolvers/resolve-opengraph')
const { OpenGraphMetadata, TwitterMetadata } = require('next/dist/lib/metadata/generate/opengraph')
const { BasicMeta } = require('next/dist/lib/metadata/generate/basic')
const { resolveTitle } = require('next/dist/lib/metadata/resolvers/resolve-title')

const ROOT_METADATA_BASE = new URL(SITE_ORIGIN)
const ROOT_LAYOUT_METADATA: Metadata = {
  metadataBase: ROOT_METADATA_BASE,
  title: {
    default: '365D4U | Custom Fine Jewelry & Iced Out Chains',
    template: '%s | 365D4U',
  },
  description:
    'Custom fine jewelry crafted to order — VVS moissanite & 14K/18K gold chains, custom pendants, signature designs, and insured worldwide delivery.',
  openGraph: {
    title: '365D4U | Custom Fine Jewelry & Iced Out Chains',
    description:
      'Custom fine jewelry crafted to order — VVS moissanite & 14K/18K gold chains, custom pendants, signature designs, and insured worldwide delivery.',
    url: `${SITE_ORIGIN}/`,
    siteName: SITE_NAME,
    type: 'website',
    images: [{ url: DEFAULT_BRAND_OG_IMAGE_URL, alt: DEFAULT_BRAND_OG_IMAGE_ALT }],
  },
  twitter: {
    card: 'summary_large_image',
    title: '365D4U | Custom Fine Jewelry & Iced Out Chains',
    description:
      'Custom fine jewelry crafted to order — VVS moissanite & 14K/18K gold chains, custom pendants, signature designs, and insured worldwide delivery.',
    images: [{ url: DEFAULT_BRAND_OG_IMAGE_URL, alt: DEFAULT_BRAND_OG_IMAGE_ALT }],
  },
}

async function renderMergedNextHeadHtml(
  pageMeta: Metadata,
  pathname: string,
  product?: ProductMetadataInput
): Promise<string> {
  // Mirror Next.js shallow segment metadata merging from layout -> page
  const merged: Metadata = { ...ROOT_LAYOUT_METADATA, ...pageMeta }
  const metadataBase = merged.metadataBase ?? ROOT_METADATA_BASE
  const metadataContext = {
    trailingSlash: false,
    isStaticMetadataRouteFile: false,
  }
  const titleTemplate = '%s | 365D4U'
  const resolvedTitle = resolveTitle(merged.title, titleTemplate)
  const resolvedOpenGraph = await resolveOpenGraph(
    merged.openGraph,
    metadataBase,
    Promise.resolve(pathname),
    metadataContext,
    null
  )
  const resolvedTwitter = resolveTwitter(
    merged.twitter,
    metadataBase,
    metadataContext,
    null
  )
  const basicInput = {
    title: resolvedTitle,
    description: merged.description ?? null,
    other: merged.other ?? null,
  }

  return renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      // Next flattens the generated tag arrays and assigns keys before rendering.
      [
        BasicMeta({ metadata: basicInput }),
        OpenGraphMetadata({ openGraph: resolvedOpenGraph }),
        TwitterMetadata({ twitter: resolvedTwitter }),
      ].flat().filter(Boolean).map((element, key) => cloneElement(element, { key })),
      product && Object.entries(productOpenGraphProperties(product)).map(
        ([property, content]) => createElement('meta', { key: property, property, content })
      )
    )
  )
}

function collectMetaTagValues(html: string): Array<{ attr: 'name' | 'property'; key: string; content: string }> {
  const tags: Array<{ attr: 'name' | 'property'; key: string; content: string }> = []
  const re = /<meta\s+(name|property)="([^"]+)"\s+content="([^"]*)"\s*\/?>/g
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    tags.push({
      attr: match[1] as 'name' | 'property',
      key: match[2],
      content: match[3]
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>'),
    })
  }
  return tags
}

function assertZeroDuplicateOgTags(html: string, label: string) {
  const tags = collectMetaTagValues(html)
  const counts = new Map<string, number>()
  for (const tag of tags) {
    if (tag.key.startsWith('og:') || tag.key.startsWith('product:') || tag.key.startsWith('twitter:')) {
      assert.equal(tag.attr, tag.key.startsWith('twitter:') ? 'name' : 'property', tag.key)
      counts.set(tag.key, (counts.get(tag.key) ?? 0) + 1)
    }
  }
  for (const key of ['og:type', 'og:title', 'og:image', 'og:url']) {
    assert.equal(counts.get(key), 1, `${label}: missing or duplicate ${key}`)
  }
  for (const [key, count] of counts.entries()) {
    assert.equal(count, 1, `${label}: duplicate meta tag ${key} rendered ${count} times in ${html}`)
  }
}

describe('Item 427 Wave 2: Homepage, /shop, and /product-category OG & Twitter metadata', () => {
  it('validates DEFAULT_BRAND_OG_IMAGE_URL as a real raster CDN image and rejects videos/HLS', () => {
    assert.equal(toPublicSeoImageUrl(DEFAULT_BRAND_OG_IMAGE_URL), DEFAULT_BRAND_OG_IMAGE_URL)
    const dated = 'https://img.3654u.top/c365/2025/12/20260413-101129-scaled.jpg'
    assert.equal(toPublicSeoImageUrl(dated), dated)
    assert.equal(toPublicSeoImageUrl('https://img.3654u.top/c365/hero.mp4'), null)
    assert.equal(toPublicSeoImageUrl('https://img.3654u.top/c365/hero.mov'), null)
    assert.equal(toPublicSeoImageUrl('https://img.3654u.top/c365/stream/index.m3u8'), null)
    assert.equal(toPublicSeoImageUrl('https://img.3654u.top/c365/pending-media/pic.jpg'), null)
    assert.equal(toPublicSeoImageUrl('https://untrusted.example/pic.jpg'), null)
  })

  it('builds complete Homepage, /shop, and editorial OG/Twitter metadata with zero duplicate tags', async () => {
    const homeMeta = buildStorefrontPageMetadata({
      title: { absolute: '365D4U | Custom Fine Jewelry & Iced Out Chains' },
      ogTitle: '365D4U | Custom Fine Jewelry & Iced Out Chains',
      description: 'Shop custom fine jewelry, VVS moissanite & 14K/18K gold chains.',
      ogDescription: 'Bespoke fine jewelry crafted to order.',
      canonicalPath: '/',
    })
    const homeHtml = await renderMergedNextHeadHtml(homeMeta, '/')
    assertZeroDuplicateOgTags(homeHtml, 'Homepage')
    const homeTags = new Map(collectMetaTagValues(homeHtml).map((t) => [t.key, t.content]))
    assert.ok(homeHtml.includes('<title>365D4U | Custom Fine Jewelry &amp; Iced Out Chains</title>'))
    assert.equal(homeTags.get('og:site_name'), '365D4U')
    assert.equal(homeTags.get('og:type'), 'website')
    assert.equal(homeTags.get('og:url'), 'https://www.365d4u.com')
    assert.equal(homeTags.get('og:image'), DEFAULT_BRAND_OG_IMAGE_URL)
    assert.equal(homeTags.get('og:image:alt'), DEFAULT_BRAND_OG_IMAGE_ALT)
    assert.equal(homeTags.get('twitter:card'), 'summary_large_image')
    assert.equal(homeTags.get('twitter:image'), DEFAULT_BRAND_OG_IMAGE_URL)

    const shopMeta = buildStorefrontPageMetadata({
      title: 'Shop Fine Jewelry',
      ogTitle: 'Shop Fine Jewelry | 365D4U',
      description: 'Explore custom iced-out pendants and ready-to-ship pieces.',
      canonicalPath: '/shop',
    })
    const shopHtml = await renderMergedNextHeadHtml(shopMeta, '/shop')
    assertZeroDuplicateOgTags(shopHtml, '/shop')
    const shopTags = new Map(collectMetaTagValues(shopHtml).map((t) => [t.key, t.content]))
    assert.ok(shopHtml.includes('<title>Shop Fine Jewelry | 365D4U</title>'))
    assert.equal(shopTags.get('og:site_name'), '365D4U')
    assert.equal(shopTags.get('og:type'), 'website')
    assert.equal(shopTags.get('og:url'), 'https://www.365d4u.com/shop')
    assert.equal(shopTags.get('og:image'), DEFAULT_BRAND_OG_IMAGE_URL)
    assert.equal(shopTags.get('twitter:card'), 'summary_large_image')

    const editorialMeta = buildEditorialMetadata({
      path: '/about',
      title: 'About 365D4U',
      description: 'About our atelier.',
    })
    const editorialHtml = await renderMergedNextHeadHtml(editorialMeta, '/about')
    assertZeroDuplicateOgTags(editorialHtml, '/about')
    const editorialTags = new Map(collectMetaTagValues(editorialHtml).map((t) => [t.key, t.content]))
    assert.equal(editorialTags.get('og:image'), DEFAULT_BRAND_OG_IMAGE_URL)
    assert.equal(editorialTags.get('twitter:card'), 'summary_large_image')
  })

  it('prefers real non-video category product image on /product-category and falls back cleanly to brand OG image', async () => {
    const pickedFromSecond = selectCategoryOgImage([
      { image: 'https://img.3654u.top/c365/clip.mp4', hoverImage: 'https://img.3654u.top/c365/stream.m3u8' },
      { image: null, hoverImage: 'https://img.365d4u.com/c365/2026/03/chain-hover.jpg' },
    ])
    assert.equal(pickedFromSecond, 'https://img.365d4u.com/c365/2026/03/chain-hover.jpg')

    const fallbackWhenEmptyOrVideo = selectCategoryOgImage([
      { image: 'https://img.3654u.top/c365/only-video.mp4', hoverImage: null },
      { image: 'https://img.3654u.top/c365/hls.m3u8', hoverImage: null },
    ])
    assert.equal(fallbackWhenEmptyOrVideo, DEFAULT_BRAND_OG_IMAGE_URL)

    const catMeta = buildStorefrontPageMetadata({
      title: 'Ready To Ship',
      ogTitle: 'Ready To Ship | 365D4U',
      description: 'In-stock pieces ready for express dispatch.',
      canonicalPath: '/product-category/ready-to-ship',
      imageUrl: pickedFromSecond,
      imageAlt: 'Ready To Ship — 365D4U Fine Jewelry',
    })
    const catHtml = await renderMergedNextHeadHtml(catMeta, '/product-category/ready-to-ship')
    assertZeroDuplicateOgTags(catHtml, '/product-category/ready-to-ship')
    const catTags = new Map(collectMetaTagValues(catHtml).map((t) => [t.key, t.content]))
    assert.equal(catTags.get('og:url'), 'https://www.365d4u.com/product-category/ready-to-ship')
    assert.equal(catTags.get('og:image'), 'https://img.365d4u.com/c365/2026/03/chain-hover.jpg')
    assert.equal(catTags.get('og:type'), 'website')
    assert.equal(catTags.get('twitter:card'), 'summary_large_image')
  })

  it('wires metadataBase, OG, and Twitter across layout, homepage, /shop, and /product-category', () => {
    const layoutSrc = readFileSync(path.join(WEB_ROOT, 'src/app/layout.tsx'), 'utf8')
    assert.ok(layoutSrc.includes('metadataBase: new URL(SITE_ORIGIN)'))
    assert.ok(layoutSrc.includes('DEFAULT_BRAND_OG_IMAGE_URL'))
    assert.ok(layoutSrc.includes("card: 'summary_large_image'"))

    const homeSrc = readFileSync(path.join(WEB_ROOT, 'src/app/page.tsx'), 'utf8')
    assert.ok(homeSrc.includes('buildStorefrontPageMetadata'))
    assert.ok(homeSrc.includes("canonicalPath: '/'"))

    const shopSrc = readFileSync(path.join(WEB_ROOT, 'src/app/shop/page.tsx'), 'utf8')
    assert.ok(shopSrc.includes('buildStorefrontPageMetadata'))
    assert.ok(shopSrc.includes("canonicalPath: '/shop'"))

    const categorySrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/product-category/[...slug]/page.tsx'),
      'utf8'
    )
    assert.ok(categorySrc.includes('buildStorefrontPageMetadata'))
    assert.ok(categorySrc.includes('selectCategoryOgImage'))
  })
})

describe('Item 427 Wave 2: PDP OG commerce tags & Product / ProductGroup JSON-LD', () => {
  it('emits single-variant Ready-to-Ship PDP OG commerce tags + Product JSON-LD with zero duplicate OG tags and skips video/HLS media', async () => {
    const singleProduct = {
      id: 'prod_single_427',
      handle: '10mm-vvs-tennis-bracelet',
      title: '10mm VVS Tennis Bracelet',
      subtitle: 'Hand-set VVS moissanite tennis bracelet in 14K gold vermeil.',
      media: [
        { type: 'video' as const, url: 'https://img.3654u.top/c365/bracelet.mp4' },
        { type: 'image' as const, url: 'https://img.3654u.top/c365/hls/bracelet.m3u8' },
        { type: 'image' as const, url: 'https://img.365d4u.com/c365/bracelet-main.jpg' },
        { type: 'image' as const, url: 'https://img.365d4u.com/c365/bracelet-clasp.webp' },
      ],
      isCustomQuote: false,
      customPricing: null as StoreCustomProductPricing | null,
      currencyCode: 'USD',
      minPrice: '159.00',
      maxPrice: '159.00',
      optionGroups: [
        { id: 'opt_color', title: 'Color', values: [{ value: 'white_gold', label: 'White Gold' }] },
      ],
      defaultSelection: { opt_color: 'white_gold' },
      variants: [
        {
          id: 'variant_01SINGLE_427',
          title: 'White Gold',
          sku: 'D4U-TENNIS-10MM',
          price: '159.00',
          compareAtPrice: '199.00',
          currencyCode: 'USD',
          inStock: true,
          image: null,
          options: { opt_color: 'white_gold' },
        },
      ],
    }

    const meta = buildProductPageMetadata(singleProduct)
    const html = await renderMergedNextHeadHtml(meta, '/product/10mm-vvs-tennis-bracelet', singleProduct)
    assertZeroDuplicateOgTags(html, 'Single-variant PDP')

    const tags = new Map(collectMetaTagValues(html).map((t) => [t.key, t.content]))
    assert.equal(tags.get('og:type'), 'product')
    assert.equal(tags.get('og:url'), 'https://www.365d4u.com/product/10mm-vvs-tennis-bracelet')
    assert.equal(tags.get('og:title'), '10mm VVS Tennis Bracelet | 365D4U')
    assert.equal(tags.get('og:description'), singleProduct.subtitle)
    assert.equal(tags.get('og:image'), 'https://img.365d4u.com/c365/bracelet-main.jpg')
    assert.equal(tags.get('og:site_name'), '365D4U')
    assert.equal(tags.get('product:brand'), '365D4U')
    assert.equal(tags.get('product:condition'), 'new')
    assert.equal(tags.get('product:retailer_item_id'), 'variant_01SINGLE_427')
    assert.equal(tags.get('product:price:amount'), '159.00')
    assert.equal(tags.get('product:price:currency'), 'USD')
    assert.equal(tags.get('product:availability'), 'in stock')
    assert.equal(tags.get('twitter:card'), 'summary_large_image')
    assert.equal(html.includes('.m3u8'), false)
    assert.equal(html.includes('.mp4'), false)

    const jsonLd = buildProductJsonLd(singleProduct)
    assert.equal(jsonLd['@context'], 'https://schema.org')
    assert.equal(jsonLd['@type'], 'Product')
    assert.equal(jsonLd.productID, 'variant_01SINGLE_427')
    assert.equal(jsonLd.sku, 'D4U-TENNIS-10MM')
    assert.equal(jsonLd.url, 'https://www.365d4u.com/product/10mm-vvs-tennis-bracelet')
    assert.equal(jsonLd.description, singleProduct.subtitle)
    assert.deepEqual(jsonLd.brand, { '@type': 'Brand', name: '365D4U' })
    assert.deepEqual(jsonLd.image, [
      'https://img.365d4u.com/c365/bracelet-main.jpg',
      'https://img.365d4u.com/c365/bracelet-clasp.webp',
    ])
    assert.deepEqual(jsonLd.offers, {
      '@type': 'Offer',
      url: 'https://www.365d4u.com/product/10mm-vvs-tennis-bracelet',
      priceCurrency: 'USD',
      price: '159.00',
      itemCondition: 'https://schema.org/NewCondition',
      availability: 'https://schema.org/InStock',
    })
    assert.equal(serializeJsonLd(jsonLd).includes('.m3u8'), false)
  })

  it('aligns multi-variant Ready-to-Ship PDP OG to defaultSelection (never mixing variants) and emits ProductGroup + hasVariant JSON-LD', async () => {
    const multiProduct = {
      id: 'prod_multi_427',
      handle: '12mm-cuban-chain',
      title: '12mm Cuban Chain',
      subtitle: 'Heavyweight iced Cuban link chain.',
      media: [{ type: 'image' as const, url: 'https://img.3654u.top/c365/cuban.jpg' }],
      isCustomQuote: false,
      customPricing: null as StoreCustomProductPricing | null,
      currencyCode: 'USD',
      // Notice minPrice ($149.00) belongs to the out-of-stock 18" Silver variant,
      // while defaultSelection picks the in-stock 20" Gold variant ($249.00)!
      minPrice: '149.00',
      maxPrice: '249.00',
      optionGroups: [
        {
          id: 'opt_color',
          title: 'Color',
          values: [
            { value: 'silver', label: 'Silver' },
            { value: 'gold', label: 'Yellow Gold' },
          ],
        },
        {
          id: 'opt_len',
          title: 'Chain Length',
          values: [
            { value: '18', label: '18 inch' },
            { value: '20', label: '20 inch' },
          ],
        },
        {
          id: 'opt_metal',
          title: 'Material',
          values: [
            { value: '925', label: '925 Sterling Silver' },
            { value: '14k', label: '14K Gold Vermeil' },
          ],
        },
      ],
      defaultSelection: { opt_color: 'gold', opt_len: '20', opt_metal: '14k' },
      variants: [
        {
          id: 'variant_01CHEAP_OOS',
          title: 'Silver / 18 inch',
          sku: 'D4U-CUBAN-S18',
          price: '149.00',
          compareAtPrice: null,
          currencyCode: 'USD',
          inStock: false,
          image: null,
          options: { opt_color: 'silver', opt_len: '18', opt_metal: '925' },
        },
        {
          id: 'variant_02DEFAULT_INSTOCK',
          title: 'Yellow Gold / 20 inch',
          sku: 'D4U-CUBAN-G20',
          price: '249.00',
          compareAtPrice: '299.00',
          currencyCode: 'USD',
          inStock: true,
          image: 'https://img.3654u.top/c365/cuban-gold.jpg',
          options: { opt_color: 'gold', opt_len: '20', opt_metal: '14k' },
        },
      ],
    }

    assert.equal(
      findMatchingProductVariant(multiProduct.variants, multiProduct.defaultSelection)?.id,
      'variant_02DEFAULT_INSTOCK'
    )
    assert.equal(
      findMatchingProductVariant(multiProduct.variants, {})?.id,
      'variant_01CHEAP_OOS'
    )

    const meta = buildProductPageMetadata(multiProduct)
    const html = await renderMergedNextHeadHtml(meta, '/product/12mm-cuban-chain', multiProduct)
    assertZeroDuplicateOgTags(html, 'Multi-variant PDP')
    const tags = new Map(collectMetaTagValues(html).map((t) => [t.key, t.content]))
    // Strictly consistent with defaultSelection variant — NEVER mixes $149.00 with variant_02DEFAULT_INSTOCK
    assert.equal(tags.get('og:type'), 'product')
    assert.equal(tags.get('product:retailer_item_id'), 'variant_02DEFAULT_INSTOCK')
    assert.equal(tags.get('product:price:amount'), '249.00')
    assert.equal(tags.get('product:price:currency'), 'USD')
    assert.equal(tags.get('product:availability'), 'in stock')

    // Empty defaultSelection selects the first variant, including when out of stock.
    const emptySelectionMeta = productOpenGraphProperties({
      ...multiProduct,
      defaultSelection: {},
    })
    assert.equal(emptySelectionMeta['product:retailer_item_id'], 'variant_01CHEAP_OOS')
    assert.equal(emptySelectionMeta['product:price:amount'], '149.00')
    assert.equal(emptySelectionMeta['product:availability'], 'out of stock')

    // A missing or unpayable selection must never advertise another variant.
    assert.deepEqual(productOpenGraphProperties({
      ...multiProduct, defaultSelection: { opt_color: 'unknown' },
    }), { 'og:type': 'website' })
    for (const price of ['0.00', '9999999999999999.00']) {
      assert.deepEqual(productOpenGraphProperties({
        ...multiProduct,
        variants: [multiProduct.variants[0], { ...multiProduct.variants[1], price }],
      }), { 'og:type': 'website' })
    }

    const jsonLd = buildProductJsonLd(multiProduct)
    assert.equal(jsonLd['@context'], 'https://schema.org')
    assert.equal(jsonLd['@type'], 'ProductGroup')
    assert.equal(jsonLd.productGroupID, 'prod_multi_427')
    assert.equal(jsonLd.name, '12mm Cuban Chain')
    assert.equal(jsonLd.url, 'https://www.365d4u.com/product/12mm-cuban-chain')
    assert.deepEqual(jsonLd.variesBy, [
      'https://schema.org/color',
      'https://schema.org/size',
      'https://schema.org/material',
    ])
    const hasVariant = jsonLd.hasVariant as Array<Record<string, unknown>>
    assert.equal(hasVariant.length, 2)
    assert.equal(hasVariant[0]['@type'], 'Product')
    assert.equal(hasVariant[0].productID, 'variant_01CHEAP_OOS')
    assert.equal(hasVariant[0].sku, 'D4U-CUBAN-S18')
    assert.equal(hasVariant[0].color, 'Silver')
    assert.equal(hasVariant[0].size, '18 inch')
    assert.equal(hasVariant[0].material, '925 Sterling Silver')
    assert.deepEqual(hasVariant[0].offers, {
      '@type': 'Offer',
      url: 'https://www.365d4u.com/product/12mm-cuban-chain',
      priceCurrency: 'USD',
      price: '149.00',
      itemCondition: 'https://schema.org/NewCondition',
      availability: 'https://schema.org/OutOfStock',
    })

    assert.equal(hasVariant[1]['@type'], 'Product')
    assert.equal(hasVariant[1].productID, 'variant_02DEFAULT_INSTOCK')
    assert.equal(hasVariant[1].sku, 'D4U-CUBAN-G20')
    assert.equal(hasVariant[1].color, 'Yellow Gold')
    assert.equal(hasVariant[1].size, '20 inch')
    assert.equal(hasVariant[1].material, '14K Gold Vermeil')
    assert.deepEqual(hasVariant[1].image, [
      'https://img.3654u.top/c365/cuban-gold.jpg',
      'https://img.3654u.top/c365/cuban.jpg',
    ])
    assert.deepEqual(hasVariant[1].offers, {
      '@type': 'Offer',
      url: 'https://www.365d4u.com/product/12mm-cuban-chain',
      priceCurrency: 'USD',
      price: '249.00',
      itemCondition: 'https://schema.org/NewCondition',
      availability: 'https://schema.org/InStock',
    })
  })

  it('keeps Custom Quote PDP strictly descriptive (ZERO deposit/estimate price, offers, retailer_item_id, or availability) and falls back cleanly on video-only media', async () => {
    const customPricing: StoreCustomProductPricing = {
      pricing_mode: 'custom_quote',
      currency_code: 'USD',
      deposit_cents: 10000,
      estimated_total_min_cents: 120000,
      estimated_total_max_cents: 250000,
      estimated_price_note: '$1,200 – $2,500 est.',
      self_serve_deposit_enabled: true,
    }
    const customProduct = {
      id: 'prod_custom_427',
      handle: 'bespoke-diamond-crown-pendant',
      title: 'Bespoke Diamond Crown Pendant',
      subtitle: 'Custom 3D CAD commissioned pendant in solid 14K gold.',
      media: [
        { type: 'video' as const, url: 'https://img.3654u.top/c365/custom-reel.mp4' },
        { type: 'image' as const, url: 'https://img.3654u.top/c365/hls/custom.m3u8' },
      ],
      isCustomQuote: true,
      customPricing,
      currencyCode: 'USD',
      minPrice: '100.00',
      maxPrice: '100.00',
      defaultSelection: {},
      variants: [
        {
          id: 'variant_deposit_never_leak',
          title: 'Starter Deposit',
          sku: 'DEPOSIT-100',
          price: '100.00',
          currencyCode: 'USD',
          inStock: true,
          options: {},
        },
      ],
    }

    const meta = buildProductPageMetadata(customProduct)
    assert.equal(meta.other, undefined)
    const html = await renderMergedNextHeadHtml(meta, '/product/bespoke-diamond-crown-pendant', customProduct)
    assertZeroDuplicateOgTags(html, 'Custom Quote PDP')
    const tags = new Map(collectMetaTagValues(html).map((t) => [t.key, t.content]))
    assert.equal(tags.get('og:type'), 'website')
    assert.equal(tags.get('og:url'), 'https://www.365d4u.com/product/bespoke-diamond-crown-pendant')
    assert.equal(tags.get('og:title'), 'Bespoke Diamond Crown Pendant | 365D4U')
    // Video/HLS-only media falls back to real raster brand OG image
    assert.equal(tags.get('og:image'), DEFAULT_BRAND_OG_IMAGE_URL)
    assert.equal(tags.get('twitter:card'), 'summary_large_image')
    assert.equal(tags.has('product:price:amount'), false)
    assert.equal(tags.has('product:price:currency'), false)
    assert.equal(tags.has('product:retailer_item_id'), false)
    assert.equal(tags.has('product:availability'), false)
    assert.equal(html.includes('100.00'), false)
    assert.equal(html.includes('variant_deposit_never_leak'), false)
    assert.equal(html.includes('.m3u8'), false)
    assert.equal(html.includes('.mp4'), false)

    // Also guard pricing_mode === 'custom_quote' even if isCustomQuote were false
    const modeGuardedMeta = productOpenGraphProperties({
      ...customProduct,
      isCustomQuote: false,
    })
    assert.deepEqual(modeGuardedMeta, { 'og:type': 'website' })

    const jsonLd = buildProductJsonLd(customProduct)
    assert.equal(jsonLd['@context'], 'https://schema.org')
    assert.equal(jsonLd['@type'], 'Product')
    assert.equal(jsonLd.name, 'Bespoke Diamond Crown Pendant')
    assert.equal(jsonLd.url, 'https://www.365d4u.com/product/bespoke-diamond-crown-pendant')
    assert.deepEqual(jsonLd.brand, { '@type': 'Brand', name: '365D4U' })
    assert.equal('offers' in jsonLd, false)
    assert.equal('productID' in jsonLd, false)
    assert.equal('hasVariant' in jsonLd, false)
    assert.equal('image' in jsonLd, false, 'Video/HLS-only media must not emit image array')
    const serialized = serializeJsonLd(jsonLd)
    assert.equal(serialized.includes('100.00'), false)
    assert.equal(serialized.includes('1200'), false)
    assert.equal(serialized.includes('deposit'), false)
    assert.equal(serialized.includes('InStock'), false)
  })

  it('enforces zero backdrop-blur and anonymous loadCachedProductDetail(handle, null) on PDP metadata', () => {
    for (const rel of [
      'src/lib/seo-metadata.ts',
      'src/lib/editorial-metadata.ts',
      'src/lib/custom-product-pricing.ts',
      'src/app/layout.tsx',
      'src/app/page.tsx',
      'src/app/shop/page.tsx',
      'src/app/product-category/[...slug]/page.tsx',
      'src/app/product/[handle]/page.tsx',
    ]) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1')
      assert.equal(
        /backdrop-blur|backdrop-filter|backdropFilter/i.test(stripped),
        false,
        `${rel} must not introduce backdrop-blur`
      )
    }

    const pdpSrc = readFileSync(path.join(WEB_ROOT, 'src/app/product/[handle]/page.tsx'), 'utf8')
    assert.ok(pdpSrc.includes('loadCachedProductDetail(handle, null)'))
    assert.ok(pdpSrc.includes('buildProductPageMetadata(resolution.product)'))
    assert.equal(pdpSrc.includes('fetchStoreCatalogFeed'), false)
  })
})
