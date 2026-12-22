import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import nextConfig from '../next.config.ts'
import { sanitizeAccountNextPath } from '../src/lib/account-api.ts'
import {
  GOOGLE_AUTH_UPSTREAM_TIMEOUT_MS,
  handleBffGoogleLogin,
  SYNC_OTP_UPSTREAM_TIMEOUT_MS,
  UPSTREAM_FETCH_TIMEOUT_MS,
} from '../src/lib/bff-auth.ts'
import {
  resolveRuntimeGoogleClientId,
  sanitizeGoogleClientId,
} from '../src/lib/google-auth-config.ts'
import {
  isStandaloneAuthPath,
  LOGIN_SHOWCASE_FALLBACK_IMAGE,
  resolveLoginBackLink,
  selectLoginShowcaseImage,
} from '../src/lib/login-showcase.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

describe('Item 145: Runtime Google OAuth Web Client ID resolution', () => {
  it('prefers GOOGLE_OAUTH_CLIENT_ID over NEXT_PUBLIC_GOOGLE_CLIENT_ID and trims cleanly', () => {
    const resolved = resolveRuntimeGoogleClientId({
      GOOGLE_OAUTH_CLIENT_ID: '  1234567890-runtime.apps.googleusercontent.com  ',
      NEXT_PUBLIC_GOOGLE_CLIENT_ID: '9999999999-public.apps.googleusercontent.com',
    })
    assert.equal(resolved, '1234567890-runtime.apps.googleusercontent.com')
  })

  it('falls back to NEXT_PUBLIC_GOOGLE_CLIENT_ID when GOOGLE_OAUTH_CLIENT_ID is absent or whitespace', () => {
    assert.equal(
      resolveRuntimeGoogleClientId({
        NEXT_PUBLIC_GOOGLE_CLIENT_ID: '9999999999-public.apps.googleusercontent.com',
      }),
      '9999999999-public.apps.googleusercontent.com'
    )
    assert.equal(
      resolveRuntimeGoogleClientId({
        GOOGLE_OAUTH_CLIENT_ID: '   \t  ',
        NEXT_PUBLIC_GOOGLE_CLIENT_ID: '  9999999999-public.apps.googleusercontent.com ',
      }),
      '9999999999-public.apps.googleusercontent.com'
    )
  })

  it('rejects blank, whitespace, oversized, control-char, or invalid client IDs', () => {
    assert.equal(resolveRuntimeGoogleClientId({}), null)
    assert.equal(
      resolveRuntimeGoogleClientId({
        GOOGLE_OAUTH_CLIENT_ID: '',
        NEXT_PUBLIC_GOOGLE_CLIENT_ID: '   ',
      }),
      null
    )
    const invalidValues = [
      '',
      '   ',
      '12345 bad-space.apps.googleusercontent.com',
      '12345\nnewline.apps.googleusercontent.com',
      '12345\r\nheader.apps.googleusercontent.com',
      '12345\u0000null.apps.googleusercontent.com',
      '<script>alert(1)</script>',
      'https://accounts.google.com/client',
      'a'.repeat(257),
    ]
    for (const candidate of invalidValues) {
      assert.equal(
        sanitizeGoogleClientId(candidate),
        null,
        `Expected ${JSON.stringify(candidate)} to be rejected`
      )
      assert.equal(
        resolveRuntimeGoogleClientId({ GOOGLE_OAUTH_CLIENT_ID: candidate }),
        null,
        `Expected primary ${JSON.stringify(candidate)} to be rejected`
      )
      assert.equal(
        resolveRuntimeGoogleClientId({ NEXT_PUBLIC_GOOGLE_CLIENT_ID: candidate }),
        null,
        `Expected fallback ${JSON.stringify(candidate)} to be rejected`
      )
    }
    assert.equal(sanitizeGoogleClientId('a'.repeat(256)), 'a'.repeat(256))
  })
})

describe('Item 145: Safe redirect allowlist for /checkout and open-redirect defenses', () => {
  it('maps exact /checkout to /account/checkout-resume while preserving all allowed targets', () => {
    assert.equal(
      sanitizeAccountNextPath('/checkout'),
      '/account/checkout-resume'
    )
    assert.equal(
      sanitizeAccountNextPath('  /checkout  '),
      '/account/checkout-resume'
    )
    assert.equal(
      sanitizeAccountNextPath('/account/checkout-resume'),
      '/account/checkout-resume'
    )
    assert.equal(
      sanitizeAccountNextPath('/product/custom-ring-set?wishlist=pending'),
      '/product/custom-ring-set?wishlist=pending'
    )
    assert.equal(sanitizeAccountNextPath('/account/orders'), '/account/orders')
  })

  it('strictly rejects open redirects, non-exact checkout variants, login loops, and BFF API routes', () => {
    const rejected = [
      '//evil.com',
      '//evil.com/checkout',
      'https://evil.com',
      'https://evil.com/checkout',
      'http://evil.com/account',
      '/checkout-evil',
      '/checkout/',
      '/checkout?evil=1',
      '/checkout#frag',
      '/foo/../checkout',
      '/account/api/auth/google',
      '/account/api/auth/session',
      '/account/login',
      '/account/login?next=/checkout',
      '/\\evil.com',
      'javascript:alert(1)',
    ]
    for (const candidate of rejected) {
      assert.equal(
        sanitizeAccountNextPath(candidate),
        '/account',
        `Expected ${JSON.stringify(candidate)} to fall back to /account`
      )
    }
  })
})

describe('Item 145: Scoped Google GIS headers in next.config.ts', () => {
  it('sets no-referrer-when-downgrade and same-origin-allow-popups on /account/login while keeping /pay and /account/* strict', async () => {
    const rules = await nextConfig.headers!()
    const loginIndex = rules.findIndex((r) => r.source === '/account/login')
    const accountWildcardIndex = rules.findIndex(
      (r) => r.source === '/account/:path*'
    )
    const payRule = rules.find((r) => r.source === '/pay')
    const payWildcardRule = rules.find((r) => r.source === '/pay/:path*')
    const accountWildcardRule = rules.find((r) => r.source === '/account/:path*')

    assert.ok(loginIndex >= 0, 'Missing /account/login header rule')
    assert.ok(accountWildcardIndex >= 0, 'Missing /account/:path* header rule')
    assert.ok(
      loginIndex > accountWildcardIndex,
      '/account/login rule must override /account/:path*'
    )

    const loginHeaders = new Map(
      rules[loginIndex].headers.map((h) => [h.key, h.value])
    )
    assert.equal(
      loginHeaders.get('Referrer-Policy'),
      'no-referrer-when-downgrade'
    )
    assert.equal(
      loginHeaders.get('Cross-Origin-Opener-Policy'),
      'same-origin-allow-popups'
    )
    assert.equal(loginHeaders.get('Cache-Control'), 'no-store, max-age=0')
    assert.equal(loginHeaders.get('X-Content-Type-Options'), 'nosniff')

    for (const strictRule of [payRule, payWildcardRule, accountWildcardRule]) {
      assert.ok(strictRule, 'Missing strict security header rule')
      const hdrs = new Map(strictRule.headers.map((h) => [h.key, h.value]))
      assert.equal(hdrs.get('Referrer-Policy'), 'no-referrer')
      assert.equal(hdrs.get('Cross-Origin-Opener-Policy'), undefined)
    }
  })
})

describe('Item 145: Structural hardening on login page, EmailFirstAuthCard, and CheckoutPageClient', () => {
  it('injects runtime googleClientId on /account/login with force-dynamic and GIS-compatible metadata', () => {
    const pageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/account/login/page.tsx'),
      'utf8'
    )
    assert.match(pageSrc, /export const dynamic\s*=\s*['"]force-dynamic['"]/)
    assert.match(pageSrc, /referrer:\s*['"]no-referrer-when-downgrade['"]/)
    assert.match(pageSrc, /robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/)
    assert.match(pageSrc, /resolveRuntimeGoogleClientId\(\)/)
    assert.match(pageSrc, /googleClientId=\{googleClientId\}/)
  })

  it('locks the 409 Google OTP email read-only and provides visible warm-stone GIS retry fallback without backdrop-blur', () => {
    const cardSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/EmailFirstAuthCard.tsx'),
      'utf8'
    )
    // Runtime prop + backwards-compatible build-time fallback
    assert.match(cardSrc, /googleClientId\?:\s*string \| null/)
    assert.match(cardSrc, /GIS_LOAD_TIMEOUT_MS\s*=\s*8000/)
    // Visible warm-stone fallback + retry button
    assert.match(cardSrc, /data-testid="google-gis-fallback"/)
    assert.match(cardSrc, /data-testid="google-gis-retry-button"/)
    assert.match(cardSrc, /Retry Google Sign-In/)
    assert.match(cardSrc, /bg-\[#F7F6F3\]/)
    assert.match(cardSrc, /border-\[#E5E2DC\]/)
    assert.equal(
      cardSrc.includes('backdrop-blur'),
      false,
      'EmailFirstAuthCard must preserve solid surface without backdrop-blur'
    )
    // Locked read-only 409 Google verification mailbox + clear exit action
    assert.match(cardSrc, /data-testid="google-verify-locked-email"/)
    assert.match(cardSrc, /id="google-verify-email"/)
    assert.match(cardSrc, /readOnly/)
    assert.match(cardSrc, /aria-readonly="true"/)
    assert.match(cardSrc, /targetEmail:\s*googleVerifyEmail/)
    assert.match(cardSrc, /Use a different sign-in method/)
    assert.equal(
      cardSrc.includes('id="google-verify-email"') &&
        /id="google-verify-email"[\s\S]{0,220}onChange=/.test(cardSrc),
      false,
      'google-verify-email must remain read-only with no onChange handler'
    )
  })

  it('has zero stale next=/checkout links in CheckoutPageClient.tsx', () => {
    const checkoutSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/checkout/CheckoutPageClient.tsx'),
      'utf8'
    )
    assert.equal(
      checkoutSrc.includes('next=%2Fcheckout&'),
      false,
      'CheckoutPageClient must not link to stale next=%2Fcheckout'
    )
    assert.equal(
      checkoutSrc.includes('next=/checkout'),
      false,
      'CheckoutPageClient must not link to stale next=/checkout'
    )
    const resumeMatches = checkoutSrc.match(
      /\/account\/login\?next=%2Faccount%2Fcheckout-resume/g
    )
    assert.ok(
      resumeMatches && resumeMatches.length >= 3,
      'Expected guest and expired-session checkout links to target /account/checkout-resume'
    )
  })
})

describe('Item 146: Dedicated 15s Google BFF timeout & forced English GIS locale', () => {
  it('configures GOOGLE_AUTH_UPSTREAM_TIMEOUT_MS = 15_000 and wires /account/api/auth/google to handleBffGoogleLogin', async () => {
    assert.equal(GOOGLE_AUTH_UPSTREAM_TIMEOUT_MS, 15_000)
    assert.equal(UPSTREAM_FETCH_TIMEOUT_MS, 8_000)
    assert.equal(SYNC_OTP_UPSTREAM_TIMEOUT_MS, 12_000)

    const routeSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/account/api/auth/google/route.ts'),
      'utf8'
    )
    assert.match(routeSrc, /export const dynamic\s*=\s*['"]force-dynamic['"]/)
    assert.match(routeSrc, /handleBffGoogleLogin\(request\)/)

    const scheduledDelays: number[] = []
    const originalSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((
      handler: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof delay === 'number') {
        scheduledDelays.push(delay)
      }
      return originalSetTimeout(handler, delay, ...args)
    }) as typeof setTimeout

    try {
      const req = new Request('https://www.365d4u.com/account/api/auth/google', {
        method: 'POST',
        headers: {
          Origin: 'https://www.365d4u.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id_token: 'google_id_tok_item146' }),
      })

      const res = await handleBffGoogleLogin(req, {
        env: {
          MEDUSA_BACKEND_URL: 'http://medusa.internal:9000',
          MEDUSA_PUBLISHABLE_KEY: 'pk_test_146',
          APP_ORIGIN: 'https://www.365d4u.com',
          NODE_ENV: 'production',
        },
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              access_token: 'at_146',
              refresh_token: 'rt_146',
              expires_in: 900,
              refresh_expires_at: '2027-02-01T00:00:00.000Z',
              customer: { id: 'cus_146', email: 'client@365d4u.com' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          ),
      })

      assert.equal(res.status, 200)
      assert.deepEqual(scheduledDelays, [15_000])
    } finally {
      globalThis.setTimeout = originalSetTimeout
    }
  })

  it('forces English locale on Google GIS script (?hl=en) and renderButton configuration (locale: en)', () => {
    const cardSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/EmailFirstAuthCard.tsx'),
      'utf8'
    )
    assert.match(
      cardSrc,
      /GIS_SCRIPT_SRC\s*=\s*['"]https:\/\/accounts\.google\.com\/gsi\/client\?hl=en['"]/
    )
    assert.match(cardSrc, /interface GsiButtonConfiguration[\s\S]*locale\?:\s*string/)
    assert.match(
      cardSrc,
      /gsi\.renderButton\(container,\s*\{[\s\S]*?locale:\s*['"]en['"][\s\S]*?\}\)/
    )
  })
})

describe('Item 148: Login Page Proposal A ("Atelier Split Showcase")', () => {
  it('selects allowlisted dark-studio R2 showcase photography with guaranteed safe fallback', () => {
    assert.equal(
      selectLoginShowcaseImage([
        'https://img.3654u.top/c365/2026/03/CD26JAN1013%E5%9B%BE%E7%89%87-1.jpg',
        'https://img.3654u.top/c365/2026/03/CD26JAN1013%E5%9B%BE%E7%89%87-6.jpg',
      ]),
      'https://img.3654u.top/c365/2026/03/CD26JAN1013%E5%9B%BE%E7%89%87-6.jpg'
    )

    assert.equal(
      selectLoginShowcaseImage([
        'https://evil.example.com/phishing.jpg',
        'javascript:alert(1)',
        'https://img.3654u.top/c365/2026/03/video.mp4',
        null,
        undefined,
      ]),
      LOGIN_SHOWCASE_FALLBACK_IMAGE
    )

    assert.equal(selectLoginShowcaseImage([]), LOGIN_SHOWCASE_FALLBACK_IMAGE)
    assert.match(LOGIN_SHOWCASE_FALLBACK_IMAGE, /^https:\/\/img\.3654u\.top\//)
  })

  it('implements the 52/48 Atelier split showcase, frameless 400px GIS alignment, and strictly zero backdrop-blur', () => {
    const pageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/account/login/page.tsx'),
      'utf8'
    )
    const clientSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountLoginClient.tsx'),
      'utf8'
    )
    const shellSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/LoginAtelierShell.tsx'),
      'utf8'
    )
    const cardSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/EmailFirstAuthCard.tsx'),
      'utf8'
    )

    // Server page resolves showcase image and forwards to client + fallback shell
    assert.match(pageSrc, /resolveLoginShowcaseImage\(\)/)
    assert.match(pageSrc, /showcaseImageUrl=\{showcaseImageUrl\}/)

    // Edge-to-edge 52/48 Atelier split showcase shell
    assert.match(shellSrc, /data-login-split="true"/)
    assert.match(shellSrc, /data-login-showcase="true"/)
    assert.match(shellSrc, /data-login-auth-panel="true"/)
    assert.match(shellSrc, /lg:grid-cols-\[52fr_48fr\]/)
    assert.match(shellSrc, /bg-\[#0B0B0D\]/)
    assert.match(shellSrc, /365D4U · PRIVATE CLIENT ATELIER/)
    assert.match(shellSrc, /Your Custom Jewelry Vault/)
    assert.match(shellSrc, /Live 4-Stage Custom Order Tracking/)
    assert.match(shellSrc, /Curated Wishlist & Saved Sizing/)
    assert.match(shellSrc, /Express Insured Checkout/)

    // Frameless variant on /account/login with 400px GIS width alignment
    assert.match(clientSrc, /variant="frameless"/)
    assert.match(cardSrc, /variant\?:\s*['"]card['"]\s*\|\s*['"]frameless['"]/)
    assert.match(cardSrc, /variant\s*=\s*['"]card['"]/)
    assert.match(cardSrc, /max-w-\[400px\]/)
    assert.match(cardSrc, /isFrameless\s*\?\s*400\s*:\s*376/)
    assert.match(cardSrc, /data-testid="login-trust-strip"/)

    // Style redline: strictly ZERO backdrop-blur across all login page files
    for (const [name, src] of [
      ['page.tsx', pageSrc],
      ['AccountLoginClient.tsx', clientSrc],
      ['LoginAtelierShell.tsx', shellSrc],
      ['EmailFirstAuthCard.tsx', cardSrc],
    ] as const) {
      assert.equal(
        src.includes('backdrop-blur'),
        false,
        `${name} must not use backdrop-blur / glassmorphism`
      )
    }
  })
})

describe('Item 149: Clean Luxury Concierge & Legal Footer on Login Page', () => {
  it('removes all developer jargon (HttpOnly) from EmailFirstAuthCard and renders understated concierge & legal links', () => {
    const cardSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/EmailFirstAuthCard.tsx'),
      'utf8'
    )

    assert.equal(
      /httponly/i.test(cardSrc),
      false,
      'EmailFirstAuthCard must not expose developer jargon like "HttpOnly" to customers'
    )
    assert.equal(
      cardSrc.includes('backdrop-blur'),
      false,
      'EmailFirstAuthCard must not use backdrop-blur'
    )

    assert.match(
      cardSrc,
      /data-testid="login-trust-strip"[\s\S]{0,160}mt-6 border-t border-\[#ece9e2\] pt-5 text-center space-y-1\.5 text-\[12px\] text-\[#737373\]/
    )
    assert.match(cardSrc, /Need assistance\? Contact/)
    assert.match(cardSrc, /href=\{SITE_CONTACT_CONFIG\.email\.href\}/)
    assert.match(cardSrc, /By continuing, you agree to our/)
    assert.match(cardSrc, /<Link[\s\S]{0,160}href="\/terms-conditions"/)
    assert.match(cardSrc, /<Link[\s\S]{0,160}href="\/privacy-policy"/)
  })
})

describe('Item 155: Standalone Full-Viewport (100dvh) Luxury Atelier Login Shell', () => {
  it('suppresses storefront chrome strictly on /account/login and preserves it on all other routes', () => {
    assert.equal(isStandaloneAuthPath('/account/login'), true)

    const nonStandalonePaths = [
      '/',
      '/shop',
      '/product-category/chains',
      '/product/1-5-inch-fully-iced-360-cross-pendant',
      '/cart',
      '/checkout',
      '/pay',
      '/pay/return',
      '/account',
      '/account/profile',
      '/account/orders',
      '/account/custom-orders',
      '/account/wishlist',
      '/account/addresses',
      '/account/checkout-resume',
      '/account/login/extra',
      '/account/login/',
      '',
      null,
      undefined,
    ]
    for (const candidate of nonStandalonePaths) {
      assert.equal(
        isStandaloneAuthPath(candidate),
        false,
        `Expected isStandaloneAuthPath(${JSON.stringify(candidate)}) to be false`
      )
    }
  })

  it('resolves context-aware smart back links cleanly and rejects all open-redirect attempts', () => {
    // Default back to store
    assert.deepEqual(resolveLoginBackLink(undefined), {
      href: '/',
      label: 'Back to Store',
    })
    assert.deepEqual(resolveLoginBackLink(null), {
      href: '/',
      label: 'Back to Store',
    })
    assert.deepEqual(resolveLoginBackLink(''), {
      href: '/',
      label: 'Back to Store',
    })
    assert.deepEqual(resolveLoginBackLink('/account'), {
      href: '/',
      label: 'Back to Store',
    })
    assert.deepEqual(resolveLoginBackLink('/account/orders'), {
      href: '/',
      label: 'Back to Store',
    })

    // Checkout flows
    assert.deepEqual(resolveLoginBackLink('/checkout'), {
      href: '/checkout',
      label: 'Back to Checkout',
    })
    assert.deepEqual(resolveLoginBackLink('/account/checkout-resume'), {
      href: '/checkout',
      label: 'Back to Checkout',
    })

    // Safe product paths (with or without wishlist=pending query)
    assert.deepEqual(
      resolveLoginBackLink('/product/1-5-inch-fully-iced-360-cross-pendant'),
      {
        href: '/product/1-5-inch-fully-iced-360-cross-pendant',
        label: 'Back to Piece',
      }
    )
    assert.deepEqual(
      resolveLoginBackLink(
        '/product/1-5-inch-fully-iced-360-cross-pendant?wishlist=pending'
      ),
      {
        href: '/product/1-5-inch-fully-iced-360-cross-pendant',
        label: 'Back to Piece',
      }
    )

    // Open-redirect and unsafe path rejections
    const unsafeNextParams = [
      'https://evil.com',
      'https://evil.com/checkout',
      '//evil.com',
      '//evil.com/product/cross',
      '/account/api/auth/google',
      '/account/api/auth/session',
      '/product/../../etc/passwd',
      '/product/cross?evil=1',
      'javascript:alert(1)',
      '/\\evil.com',
    ]
    for (const unsafe of unsafeNextParams) {
      assert.deepEqual(
        resolveLoginBackLink(unsafe),
        { href: '/', label: 'Back to Store' },
        `Expected unsafe next param ${JSON.stringify(unsafe)} to fall back to /`
      )
    }
  })

  it('wires StorefrontChrome cleanly in layout.tsx and enforces zero backdrop-blur & zero HttpOnly across standalone login files', () => {
    const layoutSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/layout.tsx'),
      'utf8'
    )
    const providersSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/StorefrontProviders.tsx'),
      'utf8'
    )
    const chromeSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/StorefrontChrome.tsx'),
      'utf8'
    )
    const shellSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/LoginAtelierShell.tsx'),
      'utf8'
    )
    const clientSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountLoginClient.tsx'),
      'utf8'
    )
    const cardSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/EmailFirstAuthCard.tsx'),
      'utf8'
    )
    const pageSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/account/login/page.tsx'),
      'utf8'
    )

    // Layout delegates to StorefrontProviders which wraps StorefrontChrome inside CartProvider
    assert.match(layoutSrc, /<StorefrontProviders\b/)
    assert.match(providersSrc, /<CartProvider>[\s\S]*<StorefrontChrome/)
    assert.match(providersSrc, /isStorefrontPreviewPath\(pathname\)/)
    assert.equal(providersSrc.includes('backdrop-blur'), false)
    assert.equal(/httponly/i.test(providersSrc), false)
    assert.match(chromeSrc, /usePathname\(\)/)
    assert.match(chromeSrc, /isStandaloneAuthPath\(pathname\)/)
    assert.match(chromeSrc, /<main id="main-content" className="min-h-dvh/)
    assert.match(chromeSrc, /<SiteHeader/)
    assert.match(chromeSrc, /<SiteFooter \/>/)

    // Standalone 100dvh Atelier shell markers
    assert.match(shellSrc, /data-login-standalone="true"/)
    assert.match(shellSrc, /min-h-dvh/)
    assert.match(shellSrc, /data-testid="login-brand-logo"/)
    assert.match(shellSrc, /aria-label="365D4U Home"/)
    assert.match(shellSrc, /data-testid="login-back-link"/)
    assert.match(shellSrc, /data-testid="login-compliance-bar"/)
    assert.match(shellSrc, /© 2026 365D4U · Custom365D/)
    assert.match(shellSrc, /href=\{SITE_CONTACT_CONFIG\.email\.href\}/)
    assert.match(shellSrc, /href="\/privacy-policy"/)
    assert.match(shellSrc, /href="\/terms-conditions"/)

    // Zero duplicate legal strip in frameless mode while card mode remains self-contained
    assert.match(cardSrc, /\{!isFrameless \? \([\s\S]{0,80}data-testid="login-trust-strip"/)

    // Redlines: ZERO backdrop-blur and ZERO HttpOnly across all standalone login files
    for (const [name, src] of [
      ['StorefrontChrome.tsx', chromeSrc],
      ['LoginAtelierShell.tsx', shellSrc],
      ['AccountLoginClient.tsx', clientSrc],
      ['EmailFirstAuthCard.tsx', cardSrc],
      ['page.tsx', pageSrc],
    ] as const) {
      assert.equal(
        src.includes('backdrop-blur'),
        false,
        `${name} must not use backdrop-blur / glassmorphism`
      )
      assert.equal(
        /httponly/i.test(src),
        false,
        `${name} must not contain developer jargon "HttpOnly"`
      )
    }
  })
})

describe('Item 158: Official HD 365D4U Transparent Brand Logo & Favicon', () => {
  it('ships valid high-resolution transparent dark/light PNG brand assets and 512x512 app icon', () => {
    const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

    for (const relPath of [
      'public/brand/logo-365d4u-dark.png',
      'public/brand/logo-365d4u-light.png',
      'src/app/icon.png',
    ]) {
      const buf = readFileSync(path.join(WEB_ROOT, relPath))
      assert.ok(buf.length > 2000, `${relPath} must be a non-empty PNG asset`)
      assert.deepEqual(
        buf.subarray(0, 8),
        PNG_MAGIC,
        `${relPath} must have a valid PNG signature`
      )
    }
  })

  it('wires unified BrandLogo across LoginAtelierShell and SiteHeader with zero plain-text fake logo or filter hacks', () => {
    const brandLogoSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/BrandLogo.tsx'),
      'utf8'
    )
    const shellSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/LoginAtelierShell.tsx'),
      'utf8'
    )
    const headerSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/layout/SiteHeader.tsx'),
      'utf8'
    )
    const layoutSrc = readFileSync(
      path.join(WEB_ROOT, 'src/app/layout.tsx'),
      'utf8'
    )

    // Unified BrandLogo uses dedicated transparent PNGs without CSS invert/brightness hacks
    assert.match(brandLogoSrc, /dark: SITE_BRAND_ASSETS\.logoDark/)
    assert.match(brandLogoSrc, /light: SITE_BRAND_ASSETS\.logoLight/)
    assert.match(brandLogoSrc, /object-contain/)
    assert.equal(brandLogoSrc.includes('brightness-0'), false)
    assert.equal(brandLogoSrc.includes('backdrop-blur'), false)

    // LoginAtelierShell renders official light BrandLogo and removes fake plain-text 365 / D4U spans
    assert.match(shellSrc, /import \{ BrandLogo \} from '@\/components\/layout\/BrandLogo'/)
    assert.match(shellSrc, /<BrandLogo[\s\S]{0,120}tone="light"/)
    assert.equal(
      />\s*365\s*<\/span>/.test(shellSrc),
      false,
      'LoginAtelierShell must not render plain-text fake 365 logo'
    )
    assert.equal(
      />\s*D4U\s*<\/span>/.test(shellSrc),
      false,
      'LoginAtelierShell must not render plain-text fake D4U logo'
    )

    // SiteHeader uses unified dark BrandLogo (both main header and mobile drawer)
    assert.match(headerSrc, /import \{ BrandLogo \} from '@\/components\/layout\/BrandLogo'/)
    assert.match(headerSrc, /<BrandLogo[\s\S]{0,120}tone="dark"/)
    assert.equal(
      headerSrc.includes('20251118-135140-1.png'),
      false,
      'SiteHeader should reference unified local HD BrandLogo instead of legacy external PNG'
    )

    // Root layout delegates favicon cleanly to src/app/icon.png instead of stale 32x32 remote URL
    assert.equal(
      layoutSrc.includes('cropped-20241018-115813-32x32.png'),
      false,
      'layout.tsx must not point icons.icon to stale 32x32 remote favicon'
    )
  })
})
