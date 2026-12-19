import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  ANNOUNCEMENT_ROTATE_INTERVAL_MS,
  DESKTOP_NAV_MIN_WIDTH,
  HEADER_HEIGHT_CSS_VAR,
  HEADER_HEIGHT_SSR_FALLBACK_PX,
  HEADER_MAIN_NAV_HEIGHT_DESKTOP_PX,
  HEADER_MAIN_NAV_HEIGHT_MOBILE_PX,
  MEGA_MENU_MIN_COLUMN_WIDTH_PX,
  MEGA_MENU_SCROLL_CLASSES,
  getMegaMenuColumnCountAtWidth,
  getMegaMenuGridClass,
  getMegaMenuSubtitle,
  isCompactMegaMenu,
  resolveHeaderAnnouncements,
} from '../src/lib/site-header-layout.ts'
import {
  fetchTopAnnouncements,
  projectTopAnnouncements,
} from '../src/lib/storefront-api.ts'

describe('Item 138: SiteHeader & Mega-Menu responsive layout invariants', () => {
  it('activates desktop nav & Mega-Menu at 1024px (lg) and disables below lg', () => {
    assert.equal(DESKTOP_NAV_MIN_WIDTH, 1024)
    for (const narrowWidth of [375, 768, 900, 1023]) {
      assert.equal(
        getMegaMenuColumnCountAtWidth(6, narrowWidth),
        0,
        `Desktop mega-menu must not activate at ${narrowWidth}px`
      )
    }
    assert.ok(getMegaMenuColumnCountAtWidth(6, 1024) > 0)
  })

  it('guarantees readable column widths (>= 160px) across 1024px-1440px for 1..10 category groups', () => {
    const viewports = [1024, 1180, 1280, 1440]
    const groupCounts = [1, 2, 3, 4, 5, 6, 7, 8, 10]

    for (const width of viewports) {
      const containerInnerWidth = Math.min(width, 1340) - 64 // px-8 on desktop
      for (const groups of groupCounts) {
        const cols = getMegaMenuColumnCountAtWidth(groups, width)
        assert.ok(cols >= 1 && cols <= 6, `Expected 1..6 cols, got ${cols}`)

        const gapPx = width >= 1280 ? 28 : 24
        const availableWidth = isCompactMegaMenu(groups)
          ? Math.min(containerInnerWidth, 980) - 300 - 32
          : containerInnerWidth
        const colWidth = (availableWidth - (cols - 1) * gapPx) / cols

        assert.ok(
          colWidth >= MEGA_MENU_MIN_COLUMN_WIDTH_PX,
          `Column width ${colWidth.toFixed(1)}px fell below ${MEGA_MENU_MIN_COLUMN_WIDTH_PX}px for ${groups} groups at ${width}px`
        )
      }
    }
  })

  it('selects balanced grid layouts for compact (1-2), medium (3-5), 6-group Custom, and 7+ group menus', () => {
    assert.equal(isCompactMegaMenu(0), false)
    assert.equal(isCompactMegaMenu(1), true)
    assert.equal(isCompactMegaMenu(2), true)
    assert.equal(isCompactMegaMenu(3), false)
    assert.equal(isCompactMegaMenu(6), false)

    assert.equal(getMegaMenuGridClass(2), 'grid-cols-2')
    assert.equal(getMegaMenuGridClass(5), 'grid-cols-3 lg:grid-cols-5')
    assert.equal(getMegaMenuGridClass(6), 'grid-cols-3 xl:grid-cols-6')
    assert.equal(getMegaMenuGridClass(8), 'grid-cols-3 lg:grid-cols-4 xl:grid-cols-5')

    // Custom (6 groups): 3x2 balanced rows at 1024px/1180px, 6x1 sweep at 1280px/1440px
    assert.equal(getMegaMenuColumnCountAtWidth(6, 1024), 3)
    assert.equal(getMegaMenuColumnCountAtWidth(6, 1180), 3)
    assert.equal(getMegaMenuColumnCountAtWidth(6, 1280), 6)
    assert.equal(getMegaMenuColumnCountAtWidth(6, 1440), 6)

    // Subtitles defined for main collections, null fallback for retired/unknown keys
    assert.ok(getMegaMenuSubtitle('full-custom'))
    assert.equal(getMegaMenuSubtitle('semi-custom'), null)
    assert.ok(getMegaMenuSubtitle('ready-to-ship'))
    assert.equal(getMegaMenuSubtitle('unknown-key'), null)
  })

  it('enforces viewport-height scroll safety and removes legacy flyout squeeze in SiteHeader.tsx', () => {
    assert.match(MEGA_MENU_SCROLL_CLASSES, /max-h-\[calc\(100dvh-/)
    assert.match(MEGA_MENU_SCROLL_CLASSES, /\boverflow-y-auto\b/)
    assert.match(MEGA_MENU_SCROLL_CLASSES, /\boverscroll-contain\b/)

    const webRoot = path.resolve(import.meta.dirname, '..')
    const headerSource = readFileSync(
      path.join(webRoot, 'src/components/layout/SiteHeader.tsx'),
      'utf8'
    )

    // Desktop primary nav & mobile hamburger switch at lg (1024px), not md (768px)
    assert.match(headerSource, /items-center justify-start lg:hidden/)
    assert.match(headerSource, /aria-label="Primary"[\s\S]*?hidden lg:flex/)
    assert.equal(
      headerSource.includes('aria-label="Primary" className="hidden md:flex'),
      false,
      'Primary nav must not activate at md (768px)'
    )

    // Primary nav list uses flex-nowrap to prevent multi-row wrapping on desktop
    assert.match(headerSource, /<ul className="flex flex-nowrap items-center justify-center/)

    // Legacy nested left-full flyouts removed (eliminates hidden horizontal scrollWidth overflow)
    assert.equal(
      headerSource.includes('left-full pl-[14px]'),
      false,
      'Legacy nested left-full flyout must be replaced by responsive Mega-Menu'
    )

    // Viewport-height scroll safety & Escape dismissal wired
    assert.ok(headerSource.includes('MEGA_MENU_SCROLL_CLASSES'))
    assert.ok(headerSource.includes("e.key === 'Escape'"))
    assert.ok(headerSource.includes('data-testid="desktop-mega-menu"'))

    // Zero auth/session probes in SiteHeader
    assert.equal(headerSource.includes('/account/api/auth/session'), false)
    assert.equal(headerSource.includes('fetchAccountSession'), false)
    assert.equal(headerSource.includes('d4u_cust_at'), false)
  })

  it('Item 220/221/223: enforces empty-hide announcement behavior, sticky-header placement, dynamic --d4u-header-height sync, zero bounce, and zero backdrop-blur', async () => {
    assert.equal(ANNOUNCEMENT_ROTATE_INTERVAL_MS, 5000)
    assert.equal(HEADER_HEIGHT_CSS_VAR, '--d4u-header-height')
    assert.match(
      MEGA_MENU_SCROLL_CLASSES,
      /max-h-\[calc\(100dvh-var\(--d4u-header-height,105px\)-12px\)\]/
    )

    // Explicit empty announcements array must hide the bar (never inject stale fallback copy)
    assert.deepEqual(resolveHeaderAnnouncements([], { text: 'Ignored', href: '/shop' }), [])
    assert.deepEqual(resolveHeaderAnnouncements(undefined, undefined), [])
    assert.deepEqual(resolveHeaderAnnouncements([{ text: '   ', href: '/shop' }]), [])
    assert.deepEqual(
      resolveHeaderAnnouncements(undefined, { text: '  VIP Drop  ', href: '  /shop  ' }),
      [{ text: 'VIP Drop', href: '/shop' }]
    )
    assert.deepEqual(
      resolveHeaderAnnouncements([{ text: 'No Link', href: '   ' }]),
      [{ text: 'No Link', href: null }]
    )

    // projectTopAnnouncements normalizes safe links and strips blank/unsafe links to null
    assert.deepEqual(
      projectTopAnnouncements({
        data: {
          top_ads: [
            { text: 'Flash Drop', link_url: '/semi-custom/' },
            { text: 'Plain Notice', link_url: '   ' },
            { text: 'Unsafe Link', link_url: 'javascript:alert(1)' },
          ],
        },
      }),
      [
        { text: 'Flash Drop', href: '/product-category/high-custom' },
        { text: 'Plain Notice', href: null },
        { text: 'Unsafe Link', href: null },
      ]
    )

    // fetchTopAnnouncements returns [] on empty backend list, network error, or missing key
    assert.deepEqual(await fetchTopAnnouncements({ env: {} }), [])
    assert.deepEqual(
      await fetchTopAnnouncements({
        env: {
          MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
          MEDUSA_PUBLISHABLE_KEY: 'pk_test_empty',
        },
        fetchImpl: async () =>
          new Response(JSON.stringify({ data: { top_ads: [] } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      }),
      []
    )
    assert.deepEqual(
      await fetchTopAnnouncements({
        env: {
          MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
          MEDUSA_PUBLISHABLE_KEY: 'pk_test_err',
        },
        fetchImpl: async () => new Response('down', { status: 503 }),
      }),
      []
    )

    const webRoot = path.resolve(import.meta.dirname, '..')
    const headerSource = readFileSync(
      path.join(webRoot, 'src/components/layout/SiteHeader.tsx'),
      'utf8'
    )
    const cssSource = readFileSync(
      path.join(webRoot, 'src/app/globals.css'),
      'utf8'
    )

    // Announcement region must sit inside sticky top-0 <header> above the white main nav row
    const stickyHeaderIdx = headerSource.indexOf('<header')
    const announcementIdx = headerSource.indexOf('data-testid="top-announcement-bar"')
    const mainNavIdx = headerSource.indexOf('data-testid="header-main-nav"')
    const headerCloseIdx = headerSource.indexOf('</header>')
    assert.ok(
      stickyHeaderIdx > 0 &&
        announcementIdx > stickyHeaderIdx &&
        mainNavIdx > announcementIdx &&
        headerCloseIdx > mainNavIdx,
      'Announcement bar must sit inside <header> above the white main nav row'
    )
    assert.match(headerSource, /<header[\s\S]*?className="sticky top-0 z-40 shrink-0 bg-white border-b border-\[#ece9e2\]"/)
    assert.ok(headerSource.includes('ResizeObserver'))
    assert.ok(headerSource.includes('HEADER_HEIGHT_CSS_VAR'))
    assert.ok(headerSource.includes('removeProperty(HEADER_HEIGHT_CSS_VAR)'))
    assert.equal(headerSource.includes('DEFAULT_TOP_ANNOUNCEMENT'), false)
    assert.equal(headerSource.includes('d4u-header-ad-enter'), false)
    assert.equal(headerSource.includes('backdrop-blur'), false)

    // CSS defines responsive SSR fallback values for --d4u-header-height and replaces legacy bounce keyframes
    assert.match(cssSource, /--d4u-header-height:\s*90px;/)
    assert.match(cssSource, /@media\s*\(min-width:\s*1024px\)\s*\{[\s\S]*?--d4u-header-height:\s*105px;/)
    assert.match(cssSource, /@media\s*\(min-width:\s*1280px\)\s*\{[\s\S]*?--d4u-header-height:\s*105px;/)
    assert.equal(cssSource.includes('d4u-header-ad-enter'), false)
    assert.ok(cssSource.includes('.d4u-announcement-swap'))
    assert.match(cssSource, /prefers-reduced-motion:\s*reduce/)
  })

  it('Item 230: locks compact luxury header proportions (68px desktop / 56px mobile), symmetric nav grid, and refined utility icons', () => {
    assert.equal(HEADER_MAIN_NAV_HEIGHT_MOBILE_PX, 56)
    assert.equal(HEADER_MAIN_NAV_HEIGHT_DESKTOP_PX, 68)
    assert.deepEqual(HEADER_HEIGHT_SSR_FALLBACK_PX, {
      mobile: 90,
      desktop: 105,
    })

    const webRoot = path.resolve(import.meta.dirname, '..')
    const headerSource = readFileSync(
      path.join(webRoot, 'src/components/layout/SiteHeader.tsx'),
      'utf8'
    )

    // Compact heights & symmetric 3-column desktop grid for exact nav centering
    assert.ok(headerSource.includes('h-[56px] lg:h-[68px]'))
    assert.ok(headerSource.includes('lg:grid-cols-[176px_1fr_176px]'))
    assert.ok(headerSource.includes('h-[34px] lg:h-[38px] xl:h-[40px]'))

    // Legacy bloated logo box and tall desktop nav row padding removed
    assert.equal(headerSource.includes('xl:h-[80px]'), false)
    assert.equal(headerSource.includes('xl:py-[20px]'), false)
    assert.equal(headerSource.includes('lg:h-[64px]'), false)
    assert.equal(headerSource.includes('lg:py-[12px]'), false)
    assert.equal(headerSource.includes('xl:py-[16px]'), false)

    // Refined primary nav typography & uniform circular icon hit targets with 1.65 stroke weight
    assert.ok(headerSource.includes('text-[14.5px] font-medium tracking-[0.01em]'))
    assert.ok(headerSource.includes('gap-6 xl:gap-9'))
    assert.ok(headerSource.includes('inline-flex h-9 w-9 items-center justify-center rounded-full'))
    assert.ok(headerSource.includes('strokeWidth={1.65}'))
    assert.equal(headerSource.includes('backdrop-blur'), false)
  })
})
