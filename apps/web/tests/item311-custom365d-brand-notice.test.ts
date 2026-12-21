import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Metadata } from 'next'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import robots from '../src/app/robots.ts'
import * as contactConfig from '../src/content/pages/contact-config.ts'
import * as contactChannelsLib from '../src/lib/contact-channels.ts'
import { EDITORIAL_CANONICAL_ROUTES } from '../src/content/pages/editorial-routes.ts'
import * as editorialMetadata from '../src/lib/editorial-metadata.ts'
import * as paymentMethodsRegistry from '../src/lib/payment-methods-registry.ts'
import * as siteHeaderLayout from '../src/lib/site-header-layout.ts'
import { buildStorefrontSitemap } from '../src/lib/sitemap-builder.ts'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const WEB_ROOT = resolve(__dirname, '..')

function loadTsxModule<T>(relPath: string, mocks: Record<string, unknown> = {}): T {
  const source = readFileSync(join(WEB_ROOT, relPath), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })
  const mod = { exports: {} as T }
  const req = (spec: string) => {
    if (spec === 'react') return React
    if (spec === '@/components/tracking/TrackedContactLink') return loadTsxModule(
      'src/components/tracking/TrackedContactLink.tsx', { '@/lib/tracking': {} }
    )
    if (spec === './QuickContacts') return loadQuickContacts()
    if (spec === '@/components/storefront/ContactChannelMenuPanel') return loadTsxModule(
      'src/components/storefront/ContactChannelMenuPanel.tsx',
      {
        'next/link': nextLinkStub,
        'lucide-react': lucideStub,
        '@/content/pages/contact-config': contactConfig,
        '@/lib/contact-channels': contactChannelsLib,
        '@/lib/crisp': {},
        '@/lib/tracking': {},
      }
    )
    if (spec === '@/components/contact/ContactChannelsProvider' && !(spec in mocks)) return {
      useContactChannels: () => contactChannelsLib.DEFAULT_CONTACT_CHANNELS_VIEW,
    }
    if (spec === '@/components/chat/CrispChatProvider') return {
      useIsCrispEnabled: () => false,
      useCrispUiState: () => ({ unreadCount: 0, chatOpen: false, loadFailed: false, canRetryLoad: true }),
    }
    if (spec === '@/components/chat/ContactLiveChatCard') return {
      ContactLiveChatCard: () => null,
    }
    if (spec === '@/components/contact/DynamicContactSurfaces') return loadTsxModule(
      'src/components/contact/DynamicContactSurfaces.tsx',
      {
        'next/link': nextLinkStub,
        'lucide-react': lucideStub,
        '@/content/pages/contact-config': contactConfig,
        '@/lib/contact-channels': contactChannelsLib,
      }
    )
    if (spec === '@/components/contact/SmsContactProvider') return loadTsxModule(
      'src/components/contact/SmsContactProvider.tsx',
      {
        'next/navigation': { usePathname: () => '/custom365d' },
        '@/lib/sms-rotation': {
          DEFAULT_PRIMARY_SMS_CONTACT: {
            id: 'primary',
            phone: contactConfig.SITE_CONTACT_CONFIG.imessageSms.e164,
            display: contactConfig.SITE_CONTACT_CONFIG.imessageSms.displayValue,
            href: contactConfig.SITE_CONTACT_CONFIG.imessageSms.href,
          },
        },
      }
    )
    if (spec in mocks) return mocks[spec]
    throw new Error(`Unexpected import ${spec} in ${relPath}`)
  }
  new Function('require', 'module', 'exports', 'React', outputText)(
    req,
    mod,
    mod.exports,
    React
  )
  return mod.exports
}

const lucideStub = new Proxy(
  {},
  {
    get: (_target, prop) => (props: Record<string, unknown>) =>
      React.createElement('svg', { 'data-icon': String(prop), ...props }),
  }
)

const nextLinkStub = {
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: Record<string, unknown>) =>
    React.createElement(
      'a',
      { href: String(href), ...rest },
      children as React.ReactNode
    ),
}

function loadQuickContacts(channels = contactChannelsLib.DEFAULT_CONTACT_CHANNELS_VIEW) {
  return loadTsxModule<{ QuickContacts: React.ComponentType }>('src/app/custom365d/QuickContacts.tsx', {
    'next/link': nextLinkStub,
    'lucide-react': lucideStub,
    '@/lib/contact-channels': contactChannelsLib,
    '@/components/contact/ContactChannelsProvider': { useContactChannels: () => channels },
  })
}

describe('Item 311: Official Custom365D -> 365D4U brand notice page (/custom365d)', () => {
  const pageMod = loadTsxModule<{
    default: React.ComponentType
    metadata: Metadata
  }>('src/app/custom365d/page.tsx', {
    'next/link': nextLinkStub,
    'lucide-react': lucideStub,
    '@/content/pages/contact-config': contactConfig,
    '@/lib/editorial-metadata': editorialMetadata,
  })

  const renderedHtml = renderToStaticMarkup(React.createElement(pageMod.default))
  const pageSource = readFileSync(
    join(WEB_ROOT, 'src/app/custom365d/page.tsx'),
    'utf8'
  )

  it('renders approved English copy, channels, gift offer, safety checks, and FAQs verbatim', () => {
    const expectedPhrases = [
      'To our',
      'Custom365D Clients',
      'Our original Instagram account is currently unavailable.',
      'We’re processing orders as usual.',
      'If you’ve contacted us and ordered before,',
      'your next shipment includes a complimentary',
      '1.4″ silver cross pendant set with moissanite.',
      'Brand information &amp; order FAQs',
      'Instagram accounts',
      '365D4U and Custom365D',
      'Current account',
      '@365d4u',
      'Previous account',
      '@custom365d',
      'Masterpiece Innovation Design Co., Limited',
      'Customer care',
      'Get help with your order',
      'Include your order number or design reference when you contact us privately.',
      'Order support',
      'support@365d4u.com',
      'iMessage / SMS',
      '+1 (929) 872-7151',
      'WhatsApp',
      '+1 (617) 309-7363',
      'Phone',
      '+1 (617) 309-7891',
      'Before you pay',
      'If you receive an unexpected invoice or a change in payment instructions, pause before paying.',
      'Start a new conversation there to confirm the request. Avoid using links or phone numbers in the message.',
      'Never share your password, verification codes or full card number by email, text or direct message.',
      'Orders &amp; aftercare',
      'Frequently asked questions',
      'How can I check on my custom order?',
      'Why do my older receipts mention Custom365D?',
      'What happens to my warranty or trade-in eligibility?',
      'Unsure about a message?',
      'Check with our team before you pay.',
      'Email support',
      'Contact page',
    ]

    for (const phrase of expectedPhrases) {
      assert.equal(
        renderedHtml.includes(phrase),
        true,
        `Expected /custom365d rendered HTML to include: ${phrase}`
      )
    }

    // Current Instagram account is an external link; previous @custom365d is plain text
    assert.match(
      renderedHtml,
      /<a[^>]*href="https:\/\/www\.instagram\.com\/365d4u\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>[\s\S]*@365d4u/
    )
    assert.doesNotMatch(renderedHtml, /<a[^>]*>[^<]*@custom365d/)

    // Contact channel hrefs
    assert.match(renderedHtml, /href="mailto:support@365d4u\.com"/)
    assert.match(renderedHtml, /href="sms:\+19298727151"/)
    assert.match(
      renderedHtml,
      /href="https:\/\/wa\.me\/16173097363"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/
    )
    assert.match(renderedHtml, /href="tel:\+16173097891"/)

    // Relative internal links only — no hardcoded https://www.365d4u.com/... internal links and no trailing slash on /refund_returns
    assert.match(renderedHtml, /href="\/"[^>]*>www\.365d4u\.com<\/a>/)
    assert.match(renderedHtml, /href="\/refund_returns"[^>]*>limited warranty<\/a>/)
    assert.match(
      renderedHtml,
      /href="\/trade-in-program-for-returning-customers"[^>]*>program terms<\/a>/
    )
    assert.match(renderedHtml, /href="\/contact"[^>]*>[\s\S]*Contact page/)
    assert.doesNotMatch(renderedHtml, /href="https?:\/\/www\.365d4u\.com/)
    assert.doesNotMatch(renderedHtml, /href="\/refund_returns\//)

    // Keep the original notice available without crowding the three direct actions.
    const [landing, ...info] = renderedHtml.split('<details')
    assert.match(landing, /src="\/images\/custom365d-cross.webp"/)
    assert.doesNotMatch(landing, /Get order support|href="\/contact"|mailto:|instagram\.com|username/i)
    assert.deepEqual(
      Array.from(landing.matchAll(/<a [^>]*?href="([^"]+)"/g), (match) => match[1]),
      ['sms:+19298727151', 'https://wa.me/16173097363', 'tel:+16173097891']
    )
    assert.match(landing, /iMessage \/ SMS[\s\S]*WhatsApp[\s\S]*Call us/)
    assert.ok(landing.indexOf('tel:+16173097891') < landing.indexOf('<figure'))
    assert.equal(info.length, 4)
    assert.doesNotMatch(info[0].split('>')[0], /\sopen/)
    // First FAQ is open inside the initially closed brand disclosure.
    const detailsMatches = (renderedHtml.match(/<details\b[^>]*>/g) ?? []).slice(1)
    assert.equal(detailsMatches.length, 3)
    const openAttrRe = /\sopen(?:=""|(?=\s|>))/
    assert.match(detailsMatches[0], openAttrRe)
    assert.doesNotMatch(detailsMatches[1], openAttrRe)
    assert.doesNotMatch(detailsMatches[2], openAttrRe)

    // Does not duplicate standalone preview mini-header or mini-footer
    assert.equal(renderedHtml.includes('Back to top'), false)
    assert.equal(renderedHtml.includes('mini-footer'), false)
    assert.equal(renderedHtml.includes('site-topbar'), false)
  })

  it('follows quick menu availability, order and number changes without adding chat or hidden channels', () => {
    const view = contactChannelsLib.DEFAULT_CONTACT_CHANNELS_VIEW
    const { QuickContacts } = loadQuickContacts({
      ...view,
      sms: null,
      phone: { publicLabel: 'Call Us', phone: '+14155550123', display: '+1 (415) 555-0123', href: 'tel:+14155550123' },
      surfaces: { ...view.surfaces, quick: ['live_chat', 'phone', 'sms', 'whatsapp'] },
    })
    const html = renderToStaticMarkup(React.createElement(QuickContacts))
    assert.deepEqual(Array.from(html.matchAll(/href="([^"]+)"/g), (m) => m[1]), [
      'tel:+14155550123', 'https://wa.me/16173097363',
    ])
    assert.ok(html.includes('+1 (415) 555-0123'))
    const { QuickContacts: Fallback } = loadQuickContacts({
      ...view, surfaces: { ...view.surfaces, quick: [] },
    })
    assert.match(renderToStaticMarkup(React.createElement(Fallback)), /href="\/contact"/)
  })

  it('guards the temporary gift offer behind a top-level boolean constant and sets sticky-header scroll margins', () => {
    assert.match(
      pageSource,
      /^const\s+SHOW_RETURNING_CUSTOMER_GIFT_OFFER\s*=\s*true\b/m,
      'Temporary gift offer must be controlled by a top-level boolean constant'
    )

    for (const anchorId of ['brand', 'contact', 'verification', 'faq']) {
      assert.match(
        renderedHtml,
        new RegExp(`<section[^>]*id="${anchorId}"[^>]*class="[^"]*scroll-mt-`),
        `Section #${anchorId} must apply scroll-margin-top for the sticky SiteHeader`
      )
    }
  })

  it('exports indexable canonical SEO metadata without duplicate brand suffix or noindex', () => {
    const { metadata } = pageMod
    assert.equal(typeof metadata.title, 'string')
    assert.equal(
      String(metadata.title).includes('365D4U'),
      false,
      'Page metadata title must not duplicate the root layout | 365D4U suffix'
    )
    assert.ok(String(metadata.description || '').length > 50)
    assert.equal(metadata.alternates?.canonical, 'https://www.365d4u.com/custom365d')
    assert.equal(metadata.openGraph?.url, 'https://www.365d4u.com/custom365d')
    assert.equal(metadata.robots, undefined)
    assert.equal(/noindex|nofollow/i.test(pageSource), false)
  })

  it('registers /custom365d in EDITORIAL_CANONICAL_ROUTES, sitemap, and allows crawling in robots.ts', async () => {
    assert.equal(
      EDITORIAL_CANONICAL_ROUTES.some((r) => r.path === '/custom365d'),
      true,
      'EDITORIAL_CANONICAL_ROUTES must include /custom365d'
    )

    const sitemapEntries = await buildStorefrontSitemap({
      siteUrl: 'https://www.365d4u.com',
      env: {},
    })
    assert.equal(
      sitemapEntries.some((entry) => entry.url === 'https://www.365d4u.com/custom365d'),
      true,
      'sitemap.ts / buildStorefrontSitemap must include https://www.365d4u.com/custom365d'
    )

    const robotsConfig = robots()
    const rules = Array.isArray(robotsConfig.rules)
      ? robotsConfig.rules
      : [robotsConfig.rules]
    for (const rule of rules) {
      const disallowed = Array.isArray(rule.disallow)
        ? rule.disallow
        : rule.disallow
          ? [rule.disallow]
          : []
      assert.equal(
        disallowed.some((p) => p === '/custom365d' || '/custom365d'.startsWith(`${p}/`)),
        false,
        'robots.ts must not disallow /custom365d'
      )
    }
  })

  it('links to /custom365d from SiteFooter Information column and bottom brand statement', () => {
    const { SiteFooter } = loadTsxModule<{
      SiteFooter: React.ComponentType
    }>('src/components/layout/SiteFooter.tsx', {
      'next/link': nextLinkStub,
      '@/components/layout/NewsletterForm': {
        NewsletterForm: () => React.createElement('form'),
      },
      '@/lib/payment-methods-registry': paymentMethodsRegistry,
      '@/lib/site-header-layout': siteHeaderLayout,
      '@/content/pages/contact-config': contactConfig,
    })

    const footerHtml = renderToStaticMarkup(React.createElement(SiteFooter))

    // Information column entry
    assert.match(
      footerHtml,
      /<h4[^>]*>Information<\/h4>[\s\S]*?<a[^>]*href="\/custom365d"[^>]*>Custom365D Notice<\/a>/
    )

    // Bottom brand legal line links custom365d.com -> /custom365d
    assert.match(
      footerHtml,
      /365d4u\.com &amp; <a[^>]*href="\/custom365d"[^>]*>custom365d\.com<\/a> are operated by Masterpiece Innovation Design Co\., Limited\./
    )
  })

  it('enforces static RSC purity and zero backdrop-blur / backdrop-filter across modified files', () => {
    assert.equal(/['"]use client['"]/.test(pageSource), false)
    assert.equal(/force-dynamic/.test(pageSource), false)
    assert.equal(pageSource.includes('dangerouslySetInnerHTML'), false)
    assert.equal(pageSource.includes('/account/api/auth/session'), false)

    for (const rel of [
      'src/app/custom365d/page.tsx',
      'src/components/layout/SiteFooter.tsx',
      'src/content/pages/editorial-routes.ts',
    ]) {
      const src = readFileSync(join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must use strictly solid surfaces with zero backdrop-blur or backdrop-filter`
      )
    }
  })
})
