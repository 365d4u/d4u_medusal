import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const lpRoot = join(import.meta.dirname, '..')
const distDir = join(lpRoot, 'dist')
const srcDir = join(lpRoot, 'src')

function walkFiles(dir, extFilter) {
  const results = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, extFilter))
    } else if (extFilter.some((ext) => entry.name.endsWith(ext))) {
      results.push(full)
    }
  }
  return results.sort()
}

const REQUIRED_FOOTER_LINKS = [
  // Service (6)
  ['/customer-says', 'Customer Reviews'],
  ['/refund_returns', 'Refund &amp; Returns'],
  ['/contact', 'Message Us'],
  ['/faqs', 'FAQs'],
  ['/shipping-policy', 'Shipping Policy'],
  ['/custom-jewelry-process', 'Custom Jewelry Process'],
  // Information (7)
  ['/about', 'About'],
  ['/custom365d', 'Custom365D Notice'],
  ['/terms-conditions', 'Terms &amp; Conditions'],
  ['/intellectual-property-rights', 'INTELLECTUAL PROPERTY RIGHTS'],
  ['/privacy-policy', 'Privacy Policy'],
  ['/trade-in-program-for-returning-customers', 'Trade-In Program'],
  ['/blog', 'Blog'],
  // Category (5)
  ['/shop', 'Shop'],
  ['/product-category/high-custom', 'Custom'],
  ['/product-category/ready-to-ship', 'Ready To Ship'],
  ['/shop?tag=woman', 'Woman'],
  ['/account/orders', 'Product Orders'],
]

const REQUIRED_PAYMENT_BADGES = [
  'paypal',
  'apple-pay',
  'visa',
  'mastercard',
  'maestro',
  'amex',
  'jcb',
  'diners',
  'discover',
  'unionpay',
  'klarna',
  'afterpay',
  'ssl-secure',
  'secure-checkout',
]

test('Zero broken policy links (/refund-returns, /terms-of-service) across all built LP HTML', () => {
  const htmlFiles = walkFiles(distDir, ['.html'])
  assert.ok(htmlFiles.length >= 4, `Expected >= 4 built HTML files, found ${htmlFiles.length}`)

  for (const file of htmlFiles) {
    const html = readFileSync(file, 'utf8')
    assert.ok(
      !html.includes('/refund-returns'),
      `Forbidden broken link /refund-returns found in ${file}`,
    )
    assert.ok(
      !html.includes('/terms-of-service'),
      `Forbidden broken link /terms-of-service found in ${file}`,
    )
  }
})

test('Zero glass-blur rules in LP source and built CSS', () => {
  const forbiddenSourceRe = new RegExp(`\\b${'backdrop'}-${'blur'}|${'backdrop'}-${'filter'}\\s*:\\s*blur`, 'i')
  const forbiddenCssRe = new RegExp(`${'backdrop'}-${'filter'}\\s*:[^;]*blur`, 'i')

  const sourceFiles = walkFiles(srcDir, ['.astro', '.tsx', '.ts', '.css'])
  for (const file of sourceFiles) {
    const text = readFileSync(file, 'utf8')
    assert.ok(
      !forbiddenSourceRe.test(text),
      `Forbidden blur utility found in ${file}`,
    )
  }

  const cssFiles = walkFiles(distDir, ['.css'])
  assert.ok(cssFiles.length >= 1, 'Expected built CSS file(s)')
  for (const file of cssFiles) {
    const css = readFileSync(file, 'utf8')
    assert.ok(
      !forbiddenCssRe.test(css),
      `Forbidden blur rule found in built CSS ${file}`,
    )
  }
})

test('/lp/ standard header matches 1:1 storefront SiteHeader structure and 4 pure icon controls', () => {
  const indexHtml = readFileSync(join(distDir, 'lp', 'index.html'), 'utf8')
  const ringsHtml = readFileSync(join(distDir, 'lp', 'pinterest-custom-rings', 'index.html'), 'utf8')

  for (const [label, html] of [
    ['/lp/', indexHtml],
    ['/lp/pinterest-custom-rings/', ringsHtml],
  ]) {
    assert.ok(html.includes('data-lp-header-mode="standard"'), `${label}: missing standard header mode`)
    assert.ok(html.includes('data-testid="top-announcement-bar"'), `${label}: missing top announcement bar`)
    assert.ok(html.includes('bg-[#111111]'), `${label}: missing #111111 announcement bar surface`)
    assert.ok(html.includes('max-w-[1340px]'), `${label}: missing max-w-[1340px] header container`)
    assert.ok(html.includes('h-[56px] lg:h-[68px]'), `${label}: missing storefront header height`)
    assert.ok(html.includes('border-[#ece9e2]'), `${label}: missing storefront header border`)

    // Primary 3 nav items
    assert.ok(html.includes('href="/product-category/high-custom"'), `${label}: missing Custom nav link`)
    assert.ok(html.includes('href="/product-category/ready-to-ship"'), `${label}: missing Ready To Ship nav link`)
    assert.ok(html.includes('href="/shop?tag=woman"'), `${label}: missing Woman nav link`)

    // 4 pure icon utility controls
    assert.ok(html.includes('data-testid="header-contact-button"'), `${label}: missing Mail contact icon button`)
    assert.ok(html.includes('data-testid="header-search-button"'), `${label}: missing Search icon button`)
    assert.ok(html.includes('data-testid="header-account-link"'), `${label}: missing Account icon link`)
    assert.ok(html.includes('data-testid="header-cart-button"'), `${label}: missing Cart icon link`)

    // No legacy text capsule buttons in header
    assert.ok(!html.includes('>Account</span>'), `${label}: legacy text Account capsule should be removed`)
    assert.ok(!html.includes('>Cart</span>'), `${label}: legacy text Cart capsule should be removed`)
  }
})

test('/lp/custom-pendant/ and 404 preserve minimal ad header without announcement bar', () => {
  const pendantHtml = readFileSync(join(distDir, 'lp', 'custom-pendant', 'index.html'), 'utf8')
  const notFoundHtml = readFileSync(join(distDir, 'lp', '404.html'), 'utf8')

  for (const [label, html] of [
    ['/lp/custom-pendant/', pendantHtml],
    ['/lp/404.html', notFoundHtml],
  ]) {
    assert.ok(html.includes('data-lp-header-mode="minimal"'), `${label}: missing minimal header mode`)
    assert.ok(!html.includes('data-testid="top-announcement-bar"'), `${label}: minimal header must not render announcement bar`)
    assert.ok(html.includes('data-track-id="lp_secondary_cta"'), `${label}: missing Start Inquiry CTA tracking anchor`)
    assert.ok(html.includes('Start Inquiry'), `${label}: missing Start Inquiry CTA label`)
  }
})

test('Unified 4-column storefront footer with newsletter, social pills, 14 badges, and fixed policy links', () => {
  const targets = [
    ['/lp/', readFileSync(join(distDir, 'lp', 'index.html'), 'utf8')],
    ['/lp/custom-pendant/', readFileSync(join(distDir, 'lp', 'custom-pendant', 'index.html'), 'utf8')],
    ['/lp/pinterest-custom-rings/', readFileSync(join(distDir, 'lp', 'pinterest-custom-rings', 'index.html'), 'utf8')],
  ]

  for (const [label, html] of targets) {
    assert.ok(html.includes('data-testid="lp-site-footer"'), `${label}: missing footer`)
    assert.ok(html.includes('bg-[#0f1014]'), `${label}: missing #0f1014 footer background`)
    assert.ok(html.includes('max-w-[1200px]'), `${label}: missing max-w-[1200px] footer container`)

    // 4 columns
    assert.ok(html.includes('data-footer-column="service"'), `${label}: missing Service column`)
    assert.ok(html.includes('data-footer-column="information"'), `${label}: missing Information column`)
    assert.ok(html.includes('data-footer-column="category"'), `${label}: missing Category column`)
    assert.ok(html.includes('data-footer-column="newsletter"'), `${label}: missing Newsletter column`)
    assert.ok(html.includes('JOIN 365D4U FAMILY'), `${label}: missing JOIN 365D4U FAMILY heading`)
    assert.ok(html.includes('aria-label="newsletter"'), `${label}: missing newsletter form`)

    // All 18 footer links across 3 columns
    for (const [href, linkText] of REQUIRED_FOOTER_LINKS) {
      assert.ok(html.includes(`href="${href}"`), `${label}: missing footer link href="${href}"`)
      assert.ok(html.includes(linkText), `${label}: missing footer link text "${linkText}"`)
    }

    // 4 social capsules
    for (const social of ['Instagram', 'TikTok', 'Facebook', 'YouTube']) {
      assert.ok(html.includes(`aria-label="${social}"`), `${label}: missing social capsule ${social}`)
    }

    // Payment & Security badges
    assert.ok(html.includes('data-testid="footer-payment-badges"'), `${label}: missing footer-payment-badges`)
    for (const badgeId of REQUIRED_PAYMENT_BADGES) {
      assert.ok(
        html.includes(`data-payment-badge="${badgeId}"`),
        `${label}: missing payment badge ${badgeId}`,
      )
    }

    // Ownership & legal bar
    assert.ok(html.includes('Masterpiece Innovation Design Co., Limited.'), `${label}: missing entity copy`)
    assert.ok(html.includes('custom365d.com'), `${label}: missing custom365d.com link`)
    assert.ok(html.includes('support@365d4u.com'), `${label}: missing support@365d4u.com`)
  }
})

test('Message Us widget aligns desktop docking height and offset with FloatingContactWidget', () => {
  const indexHtml = readFileSync(join(distDir, 'lp', 'index.html'), 'utf8')
  const pendantHtml = readFileSync(join(distDir, 'lp', 'custom-pendant', 'index.html'), 'utf8')

  for (const [label, html] of [
    ['/lp/', indexHtml],
    ['/lp/custom-pendant/', pendantHtml],
  ]) {
    assert.ok(html.includes('data-testid="lp-message-us-widget"'), `${label}: missing Message Us widget`)
    assert.ok(
      html.includes('lg:bottom-[clamp(120px,16vh,184px)]'),
      `${label}: missing elevated desktop docking bottom offset`,
    )
    assert.ok(
      html.includes('lg:right-[32px] xl:right-[36px]'),
      `${label}: missing desktop docking right offset`,
    )
    assert.ok(html.includes('lg:h-[62px]'), `${label}: missing desktop 62px trigger height`)
  }
})
