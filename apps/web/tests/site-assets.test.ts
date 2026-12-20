import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { VERIFIED_EDITORIAL_MEDIA } from '../src/content/pages/editorial-routes.ts'
import { PLACEHOLDER_JEWELRY_IMAGE, toSafeImageUrl } from '../src/lib/media-url.ts'
import {
  FOOTER_PAYMENT_BADGES,
  getActiveFooterPaymentBadges,
} from '../src/lib/payment-methods-registry.ts'
import { SITE_BRAND_ASSETS, SITE_UI_ASSETS } from '../src/lib/site-assets.ts'

const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
const cdn = 'https://img.3654u.top/c365'
const ui = `${cdn}/site-assets`

describe('Item 225 + Item 301: fixed storefront assets', () => {
  it('uses all 29 distinct CDN objects, including the 12 active + 1 reserved payment badges', () => {
    assert.deepEqual(SITE_BRAND_ASSETS, {
      logoDark: `${cdn}/brand/logo-365d4u-dark.png`,
      logoLight: `${cdn}/brand/logo-365d4u-light.png`,
      favicon: `${cdn}/brand/favicon.ico`,
      appleTouchIcon: `${cdn}/brand/apple-touch-icon.png`,
    })
    assert.equal(PLACEHOLDER_JEWELRY_IMAGE, `${ui}/placeholders/jewelry-placeholder.svg`)
    const urls = [
      ...Object.values(SITE_BRAND_ASSETS),
      PLACEHOLDER_JEWELRY_IMAGE,
      ...Object.values(SITE_UI_ASSETS.settings),
      ...Object.values(SITE_UI_ASSETS.paymentBadges),
      ...Object.values(SITE_UI_ASSETS.live),
    ]
    assert.equal(new Set(urls).size, 29)
    for (const url of urls) assert.equal(toSafeImageUrl(url), url)
  })

  it('serves a multi-size favicon with embedded PNG frames', () => {
    const ico = readFileSync(new URL('../src/app/favicon.ico', import.meta.url))
    assert.equal(ico.subarray(0, 4).toString('hex'), '00000100')
    assert.equal(ico.readUInt16LE(4), 3)
    for (const [index, size] of [16, 32, 48].entries()) {
      const entry = 6 + index * 16
      assert.equal(ico[entry], size)
      assert.equal(ico[entry + 1], size)
      const offset = ico.readUInt32LE(entry + 12)
      const length = ico.readUInt32LE(entry + 8)
      const png = ico.subarray(offset, offset + length)
      assert.equal(png.length, length)
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
      assert.equal(png.readUInt32BE(16), size)
      assert.equal(png.readUInt32BE(20), size)
    }
  })

  it('declares local and CDN icons in the root layout', () => {
    const layout = read('app/layout.tsx')
    assert.match(layout, /icons:\s*\{\s*icon:\s*\[[^\]]*'\/favicon\.ico'[^\]]*SITE_BRAND_ASSETS\.favicon/)
    assert.match(layout, /apple:\s*\{\s*url: SITE_BRAND_ASSETS\.appleTouchIcon/)
  })

  it('normalizes a trusted CDN override and rejects origins outside the media allowlist', async () => {
    const previous = process.env.NEXT_PUBLIC_R2_PUBLIC_URL
    const moduleUrl = new URL('../src/lib/site-assets.ts', import.meta.url)
    try {
      process.env.NEXT_PUBLIC_R2_PUBLIC_URL = 'https://img.365d4u.com/'
      const alternate = await import(`${moduleUrl}?alternate`)
      assert.equal(alternate.SITE_BRAND_ASSETS.logoLight, 'https://img.365d4u.com/c365/brand/logo-365d4u-light.png')
      assert.equal(alternate.SITE_UI_ASSETS.live.iconWhite, 'https://img.365d4u.com/c365/site-assets/live/live-icon-white.png')
      process.env.NEXT_PUBLIC_R2_PUBLIC_URL = 'https://img.3654u.top.invalid'
      const fallback = await import(`${moduleUrl}?fallback`)
      assert.equal(fallback.SITE_BRAND_ASSETS.logoDark, `${cdn}/brand/logo-365d4u-dark.png`)
    } finally {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_R2_PUBLIC_URL
      else process.env.NEXT_PUBLIC_R2_PUBLIC_URL = previous
    }
  })

  it('keeps logo dimensions and shows the uncropped dark mark on About', () => {
    const logo = read('components/layout/BrandLogo.tsx')
    assert.match(logo, /width: 512,\s+height: 467/)
    assert.match(logo, /src=\{BRAND_LOGO_ASSETS\[tone\]\}/)
    assert.match(logo, /width=\{BRAND_LOGO_INTRINSIC_SIZE.width\}/)
    assert.match(logo, /height=\{BRAND_LOGO_INTRINSIC_SIZE.height\}/)
    assert.equal(VERIFIED_EDITORIAL_MEDIA.brandEmblem, SITE_BRAND_ASSETS.logoDark)
    const about = read('app/about/page.tsx')
    assert.match(about, /emblemUrl = toSafeImageUrl\(VERIFIED_EDITORIAL_MEDIA.brandEmblem\)/)
    assert.match(about, /src=\{emblemUrl\}[^>]+w-\[170px\] sm:w-\[210px\][^>]+h-auto[^>]+object-contain/)
  })

  it('preserves the two original craft label mappings independently', () => {
    const marquee = read('components/storefront/BrandScrollMarquee.tsx')
    const labels = ['Lab', 'Mosaic', 'Woven', 'Chandelier', 'Enamel', 'Galaxy', 'Honeycomb', 'Invisible']
    const editorial = [
      'settingLab', 'settingInvisible', 'settingWoven', 'settingHoneycomb',
      'settingMosaic', 'settingChandelier', 'settingEnamel', 'settingGalaxy',
    ] as const
    editorial.forEach((key, i) => {
      const id = `0${i + 1}`
      const url = `${ui}/settings/setting-${id}.png`
      assert.equal(VERIFIED_EDITORIAL_MEDIA[key], url)
      assert.ok(marquee.includes(`alt: '${labels[i]} Setting', src: SITE_UI_ASSETS.settings['${id}']`))
    })
  })

  it('maps each footer badge (12 active + 1 reserved Klarna) and Live images to their CDN files', () => {
    const footer = read('components/layout/SiteFooter.tsx')
    assert.ok(footer.includes('getActiveFooterPaymentBadges()'))
    const expectedBadges = [
      ['PayPal', 'paypal', 'paypal'],
      ['Apple Pay', 'applePay', 'apple-pay'],
      ['VISA', 'visa', 'visa'],
      ['Mastercard', 'mastercard', 'mastercard'],
      ['Maestro', 'maestro', 'maestro'],
      ['JCB', 'jcb', 'jcb'],
      ['American Express', 'amex', 'amex'],
      ['Diners Club International', 'dinersClub', 'diners-club'],
      ['Discover', 'discover', 'discover'],
      ['Klarna', 'klarna', 'klarna'],
      ['UnionPay Debit Card', 'debitCard', 'debit-card'],
      ['SSL Secure', 'sslSecure', 'ssl-secure'],
      ['Secure Checkout', 'secureCheckout', 'secure-checkout'],
    ] as const
    assert.equal(FOOTER_PAYMENT_BADGES.length, expectedBadges.length)
    expectedBadges.forEach(([label, key, file], index) => {
      assert.equal(SITE_UI_ASSETS.paymentBadges[key], `${ui}/payment-badges/${file}.png`)
      assert.equal(FOOTER_PAYMENT_BADGES[index].alt, label)
      assert.equal(FOOTER_PAYMENT_BADGES[index].src, `${ui}/payment-badges/${file}.png`)
    })
    const active = getActiveFooterPaymentBadges()
    assert.equal(active.length, 12)
    assert.equal(active.some((badge) => badge.id === 'klarna'), false)
    assert.deepEqual(SITE_UI_ASSETS.live, {
      iconWhite: `${ui}/live/live-icon-white.png`,
      posterDesktop: `${ui}/live/live-poster-desktop.png`,
      posterMobile: `${ui}/live/live-poster-mobile.png`,
    })
    const live = read('components/storefront/LiveSaleSection.tsx')
    assert.ok(live.includes('src={SITE_UI_ASSETS.live.iconWhite}'))
    assert.ok(live.includes('media="(max-width: 767px)" srcSet={SITE_UI_ASSETS.live.posterMobile}'))
    assert.ok(live.includes('src={SITE_UI_ASSETS.live.posterDesktop}'))
  })

  it('never falls back to a dated thumbnail or a local brand or placeholder URL', () => {
    for (const file of [
      'app/about/page.tsx', 'content/pages/editorial-routes.ts', 'lib/site-assets.ts',
      'lib/media-url.ts', 'components/layout/BrandLogo.tsx', 'components/layout/SiteFooter.tsx',
      'components/storefront/BrandScrollMarquee.tsx', 'components/storefront/LiveSaleSection.tsx',
    ]) {
      assert.doesNotMatch(read(file), /20251022-101954-1\.jpg|20251103-1817|logoPNG\.png|05_35_18-PM-|2025\/11\/live-icon-white|['"`]\/(?:brand\/logo-|images\/jewelry-placeholder)/, file)
    }
  })
})
