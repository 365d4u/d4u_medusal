import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import nextConfig from '../next.config.ts'
import robots from '../src/app/robots.ts'
import {
  ABOUT_PILLARS,
  CONTACT_CHANNELS,
  CRAFTSMANSHIP_SETTING_SHOWCASE,
  CUSTOM_PROCESS_STEPS,
  PROCESS_PAYMENT_PLANS,
  TRADE_IN_STEPS,
} from '../src/content/pages/brand.ts'
import { BLOG_ARTICLES, getBlogArticleBySlug } from '../src/content/pages/blog.ts'
import {
  EDITORIAL_CANONICAL_ROUTES,
  EDITORIAL_LEGACY_REDIRECTS,
  VERIFIED_EDITORIAL_MEDIA,
} from '../src/content/pages/editorial-routes.ts'
import {
  buildFaqJsonLd,
  FAQ_ITEMS,
  FAQ_OVERVIEW_PARAGRAPHS,
} from '../src/content/pages/faqs.ts'
import {
  PRIVACY_COOKIES,
  SMS_CONSENT_DISCLOSURES,
  TERMS_SECTIONS,
} from '../src/content/pages/legal.ts'
import {
  NON_US_SHIPPING_RATES,
  SHIPPING_CUSTOMS_BULLETS,
  US_SHIPPING_RATES,
} from '../src/content/pages/shipping.ts'
import {
  buildEditorialMetadata,
  serializeJsonLd,
  SITE_ORIGIN,
} from '../src/lib/editorial-metadata.ts'
import {
  ALLOWED_MEDIA_HOSTS,
  toSafeImageUrl,
  toSafeVideoUrl,
} from '../src/lib/media-url.ts'

const APP_DIR = path.resolve(import.meta.dirname, '../src/app')
const COMPONENTS_EDITORIAL_DIR = path.resolve(
  import.meta.dirname,
  '../src/components/editorial'
)
const SITE_FOOTER_PATH = path.resolve(
  import.meta.dirname,
  '../src/components/layout/SiteFooter.tsx'
)

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value)
    return out
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out)
    return out
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) collectStrings(entry, out)
  }
  return out
}

describe('Step 2B-2a canonical footer routes, redirects, and static rendering', () => {
  it('implements a concrete Next.js page.tsx for every canonical editorial route', () => {
    assert.ok(EDITORIAL_CANONICAL_ROUTES.length >= 17)

    for (const route of EDITORIAL_CANONICAL_ROUTES) {
      const relativeSegment = route.path.replace(/^\/+/, '')
      const pageFile = path.join(APP_DIR, relativeSegment, 'page.tsx')
      assert.equal(
        fs.existsSync(pageFile),
        true,
        `Missing static page.tsx for route ${route.path} at ${pageFile}`
      )

      const source = fs.readFileSync(pageFile, 'utf8')
      assert.equal(
        /dynamic\s*=\s*['"]force-dynamic['"]/.test(source),
        false,
        `Static route ${route.path} must not force-dynamic`
      )
      assert.equal(
        source.includes('/account/api/auth/session'),
        false,
        `Static route ${route.path} must never probe /account/api/auth/session`
      )
      assert.equal(
        source.includes('buildEditorialMetadata'),
        true,
        `Static route ${route.path} must declare canonical metadata via buildEditorialMetadata`
      )
    }
  })

  it('aligns every implemented Service & Information footer link in SiteFooter.tsx', () => {
    const footerSource = fs.readFileSync(SITE_FOOTER_PATH, 'utf8')
    const expectedFooterRoutes = [
      '/refund_returns',
      '/contact',
      '/faqs',
      '/shipping-policy',
      '/custom-jewelry-process',
      '/about',
      '/custom365d',
      '/terms-conditions',
      '/intellectual-property-rights',
      '/privacy-policy',
      '/trade-in-program-for-returning-customers',
      '/blog',
    ]

    const canonicalSet = new Set(EDITORIAL_CANONICAL_ROUTES.map((r) => r.path))
    for (const href of expectedFooterRoutes) {
      assert.equal(
        footerSource.includes(`href: '${href}'`),
        true,
        `SiteFooter.tsx must link to canonical route ${href}`
      )
      assert.equal(
        canonicalSet.has(href as `/${string}`),
        true,
        `Canonical registry must include footer route ${href}`
      )
    }
  })

  it('renders a single unified brand ownership & legal bottom bar in SiteFooter.tsx', () => {
    const footerSource = fs.readFileSync(SITE_FOOTER_PATH, 'utf8')
    const bottomBarMarker = 'border-t border-white/10'
    const bottomBarStart = footerSource.indexOf(bottomBarMarker)
    assert.ok(bottomBarStart !== -1, 'SiteFooter.tsx must contain the bottom bar divider')
    const bottomBarSource = footerSource.slice(bottomBarStart)

    assert.equal(
      bottomBarSource.includes('© 2026 365D4U · Custom365D'),
      true,
      'SiteFooter.tsx bottom bar must display unified © 2026 365D4U · Custom365D heading'
    )
    assert.match(
      bottomBarSource,
      /365d4u\.com\s+(?:&|&amp;)\s*(?:\{' '\}\s*)?<Link[\s\S]*?href="\/custom365d"[\s\S]*?>\s*custom365d\.com\s*<\/Link>\s*(?:\{' '\}\s*)?are operated by Masterpiece Innovation Design Co\., Limited\./,
      'SiteFooter.tsx bottom bar must state 365d4u.com & custom365d.com (linked to /custom365d) are operated by Masterpiece Innovation Design Co., Limited.'
    )
    assert.equal(
      bottomBarSource.includes('{footerEmail.address}'),
      true,
      'SiteFooter.tsx bottom bar must display the operational support email from ContactChannelsProvider'
    )
    assert.equal(
      bottomBarSource.includes('href={footerEmail.href}'),
      true,
      'SiteFooter.tsx bottom bar must use the operational support mailto link from ContactChannelsProvider'
    )
    assert.equal(
      bottomBarSource.includes('href="/privacy-policy"'),
      true,
      'SiteFooter.tsx bottom bar must link to /privacy-policy'
    )
    assert.equal(
      bottomBarSource.includes('href="/terms-conditions"'),
      true,
      'SiteFooter.tsx bottom bar must link to /terms-conditions'
    )
    assert.equal(
      bottomBarSource.includes('@custom365d'),
      false,
      'SiteFooter.tsx bottom bar must not repeat redundant @custom365d Instagram handle'
    )
    assert.equal(
      bottomBarSource.includes('instagram.com'),
      false,
      'SiteFooter.tsx bottom bar must not repeat Instagram link already present in upper social buttons'
    )
    assert.equal(
      bottomBarSource.includes('<svg'),
      false,
      'SiteFooter.tsx bottom bar must not contain redundant social SVG icons'
    )
    assert.equal(
      footerSource.includes('Official Website: https://'),
      false,
      'SiteFooter.tsx must not contain legacy robotic Official Website: https:// copy'
    )
    assert.equal(
      footerSource.includes('All rights reserved.'),
      false,
      'SiteFooter.tsx must not contain the redundant separate All rights reserved copyright block'
    )
    assert.equal(
      footerSource.includes('backdrop-blur'),
      false,
      'SiteFooter.tsx must use strictly solid surfaces with zero backdrop-blur'
    )
  })

  it('configures permanent (308) legacy redirects in next.config.ts', async () => {
    assert.equal(typeof nextConfig.redirects, 'function')
    const configured = await nextConfig.redirects!()

    for (const expected of EDITORIAL_LEGACY_REDIRECTS) {
      const match = configured.find(
        (rule) =>
          rule.source === expected.source &&
          rule.destination === expected.destination &&
          rule.permanent === true
      )
      assert.ok(
        match,
        `Expected permanent redirect ${expected.source} -> ${expected.destination}`
      )
    }
  })

  it('requires a signature for US UPS free shipping only above $500', () => {
    const ups = US_SHIPPING_RATES.filter(row => row.carrier === 'UPS')
    assert.deepEqual(
      ups.map(row => [row.orderValue, row.signature]),
      [
        ['$300–$500', 'Available if requested'],
        ['Over $500', 'Required upon delivery'],
      ]
    )
    for (const row of ups) {
      assert.equal(row.fee, 'Free')
      assert.equal(row.transitTime, '9–15 business days')
      assert.equal(row.advisory, true)
    }
  })

  it('uses the canonical shipping policy in page metadata and service links', () => {
    const page = fs.readFileSync(path.join(APP_DIR, 'shipping-policy/page.tsx'), 'utf8')
    assert.match(page, /buildEditorialMetadata\(\{\s*path: ['"]\/shipping-policy['"]/)
    for (const route of ['contact', 'refund_returns']) {
      const source = fs.readFileSync(path.join(APP_DIR, route, 'page.tsx'), 'utf8')
      assert.match(source, /href=["']\/shipping-policy["']/)
    }

    const meta = buildEditorialMetadata({
      path: '/shipping-policy',
      title: 'Shipping Policy',
      description: 'Shipping rates and transit times.',
    })
    assert.equal(meta.title, 'Shipping Policy')
    assert.equal(meta.alternates?.canonical, `${SITE_ORIGIN}/shipping-policy`)
    assert.equal(meta.openGraph?.url, `${SITE_ORIGIN}/shipping-policy`)
  })

  it('keeps both old shipping slugs as direct permanent redirects only', async () => {
    const configured = await nextConfig.redirects!()
    for (const source of ['/shipping-policy2', '/shipping-policy-page'] as const) {
      assert.equal(fs.existsSync(path.join(APP_DIR, source)), false)
      assert.equal(EDITORIAL_CANONICAL_ROUTES.some(route => route.path === source), false)
      const expected = { source, destination: '/shipping-policy', permanent: true }
      for (const rules of [EDITORIAL_LEGACY_REDIRECTS, configured]) {
        assert.deepEqual(rules.filter(rule => rule.source === source), [expected])
      }
    }
  })
})

describe('Step 2B-2a blog catalog and article completeness', () => {
  it('registers all four canonical SEO blog articles with unique slugs and valid media', () => {
    const expectedSlugs = [
      'thats-wrong-moissanites-on-pendant-with-hollow-back-shine-better',
      'paint-your-glory-with-canvas-champion-rings',
      'how-to-make-dental-impressions',
      'a-better-solution-for-a-more-comfortable-and-secure-grillz-fit',
    ]

    assert.equal(BLOG_ARTICLES.length, expectedSlugs.length)
    for (const slug of expectedSlugs) {
      const article = getBlogArticleBySlug(slug)
      assert.ok(article, `Missing blog article for slug ${slug}`)
      assert.equal(article.path, `/${slug}`)
      assert.ok(article.title.length > 10)
      assert.ok(article.excerpt.length > 20)
      assert.ok(article.blocks.length >= 4)
      assert.ok(
        toSafeImageUrl(article.coverImage),
        `Invalid cover image for blog article ${slug}: ${article.coverImage}`
      )
    }
  })
})

describe('Step 2B-2a strict R2 media allowlist and zero raw HTML injection', () => {
  it('ensures every editorial and blog media asset uses an allowlisted HTTPS R2 host', () => {
    const imageUrls: string[] = []
    const videoUrls: string[] = []

    for (const [key, url] of Object.entries(VERIFIED_EDITORIAL_MEDIA)) {
      if (url.endsWith('.mp4')) {
        videoUrls.push(url)
      } else {
        imageUrls.push(url)
      }
      const parsed = new URL(url)
      assert.equal(parsed.protocol, 'https:', `Media ${key} must use HTTPS`)
      assert.equal(
        ALLOWED_MEDIA_HOSTS.has(parsed.hostname.toLowerCase()),
        true,
        `Media ${key} host ${parsed.hostname} must be in ALLOWED_MEDIA_HOSTS`
      )
    }

    for (const item of CRAFTSMANSHIP_SETTING_SHOWCASE) {
      imageUrls.push(item.src)
    }

    for (const article of BLOG_ARTICLES) {
      imageUrls.push(article.coverImage)
      for (const block of article.blocks) {
        if (block.type === 'image') imageUrls.push(block.src)
        if (block.type === 'video') videoUrls.push(block.src)
      }
    }

    assert.ok(imageUrls.length >= 10)
    assert.ok(videoUrls.length >= 3)

    for (const img of imageUrls) {
      assert.equal(toSafeImageUrl(img), img, `Image URL rejected by allowlist: ${img}`)
    }
    for (const vid of videoUrls) {
      assert.equal(toSafeVideoUrl(vid), vid, `Video URL rejected by allowlist: ${vid}`)
    }

    // Legacy untrusted third-party URLs must never pass allowlist
    assert.equal(toSafeImageUrl('https://www.9-bill.com/index/legal'), null)
    assert.equal(toSafeImageUrl('https://www.9-bill.com/index/img'), null)
    assert.equal(
      toSafeImageUrl('https://b5s1ydl53m.feishu.cn/space/api/box/stream/download/asynccode/?code=abc'),
      null
    )
  })

  it('contains zero raw HTML tags, inline scripts, or event handlers in content modules', () => {
    const allStrings = collectStrings([
      ABOUT_PILLARS,
      CONTACT_CHANNELS,
      CUSTOM_PROCESS_STEPS,
      PROCESS_PAYMENT_PLANS,
      TRADE_IN_STEPS,
      BLOG_ARTICLES,
      FAQ_ITEMS,
      FAQ_OVERVIEW_PARAGRAPHS,
      PRIVACY_COOKIES,
      SMS_CONSENT_DISCLOSURES,
      TERMS_SECTIONS,
      US_SHIPPING_RATES,
      NON_US_SHIPPING_RATES,
      SHIPPING_CUSTOMS_BULLETS,
    ])

    assert.ok(allStrings.length > 100)
    const dangerousPattern =
      /<\/?(script|iframe|object|embed|img|style|div|span|a)\b|javascript:|on(click|error|load)\s*=|9-bill\.com|feishu\.cn/i

    for (const text of allStrings) {
      assert.equal(
        dangerousPattern.test(text),
        false,
        `Detected disallowed raw HTML / untrusted URL in editorial content: ${text.slice(0, 120)}`
      )
    }
  })

  it('never uses dangerouslySetInnerHTML on editorial templates except JSON-LD on /faqs', () => {
    const editorialComponentFiles = fs
      .readdirSync(COMPONENTS_EDITORIAL_DIR)
      .filter((name) => name.endsWith('.tsx'))
      .map((name) => path.join(COMPONENTS_EDITORIAL_DIR, name))

    for (const file of editorialComponentFiles) {
      const source = fs.readFileSync(file, 'utf8')
      assert.equal(
        source.includes('dangerouslySetInnerHTML'),
        false,
        `Editorial component ${path.basename(file)} must not use dangerouslySetInnerHTML`
      )
    }

    for (const route of EDITORIAL_CANONICAL_ROUTES) {
      const pageFile = path.join(APP_DIR, route.path.replace(/^\/+/, ''), 'page.tsx')
      const source = fs.readFileSync(pageFile, 'utf8')
      if (route.path === '/faqs') {
        assert.equal(source.includes('application/ld+json'), true)
        assert.equal(source.includes('serializeJsonLd'), true)
      } else {
        assert.equal(
          source.includes('dangerouslySetInnerHTML'),
          false,
          `Route ${route.path} must not use dangerouslySetInnerHTML`
        )
      }
    }
  })
})

describe('Step 2B-2a FAQPage JSON-LD XSS escaping and robots.ts rules', () => {
  it('includes installment options and eligibility in the payment FAQ and its structured answer', () => {
    const payment = FAQ_ITEMS.find(item => item.id === 'payment-methods')!
    const answer = buildFaqJsonLd().mainEntity.find(item => item.name === payment.question)!.acceptedAnswer.text
    for (const term of ['Klarna', 'Cash App Afterpay', 'Pay in 4', 'eligible U.S. orders in USD', 'provider approval']) {
      assert.ok(answer.includes(term))
    }
  })

  it('generates valid FAQPage JSON-LD and escapes HTML/script breakouts cleanly', () => {
    const faqLd = buildFaqJsonLd()
    assert.equal(faqLd['@context'], 'https://schema.org')
    assert.equal(faqLd['@type'], 'FAQPage')
    assert.equal(faqLd.mainEntity.length, FAQ_ITEMS.length)

    const serialized = serializeJsonLd(faqLd)
    assert.equal(serialized.includes('<'), false)
    assert.doesNotThrow(() => JSON.parse(serialized))

    const xssPayload = {
      name: '</script><script>alert("xss")</script> & \u2028\u2029',
    }
    const escaped = serializeJsonLd(xssPayload)
    assert.equal(escaped.includes('<'), false)
    assert.equal(escaped.includes('>'), false)
    assert.equal(escaped.includes('&'), false)
    assert.equal(escaped.includes('\\u003c/script\\u003e'), true)
    assert.equal(JSON.parse(escaped).name, xssPayload.name)
  })

  it('configures robots.ts to allow public pages and disallow private/API routes', () => {
    const config = robots()
    const rules = Array.isArray(config.rules) ? config.rules : [config.rules]
    assert.ok(rules.length >= 1)
    const primary = rules[0]
    assert.equal(primary.userAgent, '*')
    assert.equal(primary.allow, '/')

    const disallowed = Array.isArray(primary.disallow)
      ? primary.disallow
      : primary.disallow
        ? [primary.disallow]
        : []

    for (const privatePath of [
      '/pay',
      '/account',
      '/cart',
      '/checkout',
      '/shop/api',
      '/account/api',
    ]) {
      assert.equal(
        disallowed.includes(privatePath),
        true,
        `robots.ts must disallow ${privatePath}`
      )
    }
  })
})
