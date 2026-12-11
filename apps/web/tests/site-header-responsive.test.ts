import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  DESKTOP_NAV_MIN_WIDTH,
  MEGA_MENU_MIN_COLUMN_WIDTH_PX,
  MEGA_MENU_SCROLL_CLASSES,
  getMegaMenuColumnCountAtWidth,
  getMegaMenuGridClass,
  getMegaMenuSubtitle,
  isCompactMegaMenu,
} from '../src/lib/site-header-layout.ts'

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

    // Subtitles defined for main collections, null fallback for unknown keys
    assert.ok(getMegaMenuSubtitle('full-custom'))
    assert.ok(getMegaMenuSubtitle('semi-custom'))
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
})
