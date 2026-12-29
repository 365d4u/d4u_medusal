import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  getFloatingContactLayoutMode,
  PROTECTED_CONTACT_CONFIG,
  shouldShowFloatingContact,
} from '../src/content/pages/contact-config.ts'
import { EDITORIAL_CANONICAL_ROUTES } from '../src/content/pages/editorial-routes.ts'
import {
  MOBILE_TABBAR_ITEMS,
  resolveMobileBottomTabBarVisibility,
  shouldShowMobileBottomTabBar,
} from '../src/lib/mobile-tabbar.ts'

const WEB_SRC = path.resolve(import.meta.dirname, '../src')

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), 'utf8')
}

describe('Item 1019: Site-wide Message Us copy & Obsidian Chat-Bubble Launcher', () => {
  it('replaces floating launcher icon with project chat bubble SVG (zero 365D4U Logo, zero headset icon, zero backdrop-blur)', () => {
    const widgetSrc = readSrc('components/storefront/FloatingContactWidget.tsx')

    // Uses existing project fine-line chat bubble SVG icon
    assert.match(
      widgetSrc,
      /import\s*\{\s*MessageBubbleIcon\s*\}\s*from\s*['"]@\/components\/live-chat\/ChatIcons['"]/
    )
    assert.match(widgetSrc, /data-testid="floating-contact-chat-icon"/)
    assert.match(widgetSrc, /data-testid="floating-contact-mobile-chat-icon"/)

    // Strictly removes 365D4U Logo & headset icon from launcher button
    assert.equal(
      widgetSrc.includes('SITE_BRAND_ASSETS'),
      false,
      'FloatingContactWidget must not load SITE_BRAND_ASSETS logo'
    )
    assert.equal(
      widgetSrc.includes('BRAND_LOGO_INTRINSIC_SIZE'),
      false,
      'FloatingContactWidget must not import BRAND_LOGO_INTRINSIC_SIZE'
    )
    assert.equal(
      widgetSrc.includes('floating-contact-brand-logo'),
      false,
      'FloatingContactWidget must not render floating-contact-brand-logo'
    )
    assert.equal(
      /Headphones|Headset|headset/i.test(widgetSrc),
      false,
      'FloatingContactWidget must never use a headset icon'
    )

    // Pure black #0b0b0b pill, vertically elevated desktop focal zone & 62px scale, glowing #22c55e green dot, Message Us + 24/7 Support, upward chevron, 0 backdrop-blur
    assert.match(widgetSrc, /bg-\[#0b0b0b\]/)
    assert.match(widgetSrc, /border-\[#2d2d2d\]/)
    assert.match(widgetSrc, /rounded-full/)
    assert.match(widgetSrc, /lg:right-\[32px\]/)
    assert.match(widgetSrc, /xl:right-\[36px\]/)
    assert.match(widgetSrc, /lg:bottom-\[clamp\(120px,16vh,184px\)\]/)
    assert.match(widgetSrc, /lg:bottom-\[28px\]/)
    assert.match(widgetSrc, /lg:max-h-\[calc\(100dvh-clamp\(120px,16vh,184px\)-98px\)\]/)
    assert.match(widgetSrc, /lg:h-\[62px\]/)
    assert.match(widgetSrc, /lg:h-\[29px\]/)
    assert.match(widgetSrc, /lg:text-\[15\.5px\]/)
    assert.match(widgetSrc, /lg:h-\[9px\]/)
    assert.match(widgetSrc, /bg-\[#22c55e\]/)
    assert.match(widgetSrc, /testId="floating-contact-online-dot"/)
    assert.match(widgetSrc, /data-testid="floating-contact-label"/)
    assert.match(widgetSrc, />\s*Message Us\s*</)
    assert.match(widgetSrc, />\s*24\/7 Support\s*</)
    assert.match(widgetSrc, /data-testid="floating-contact-trigger-chevron"/)
    assert.match(widgetSrc, /data-testid="floating-contact-unread-badge"/)
    assert.equal(
      widgetSrc.includes('backdrop-blur'),
      false,
      'FloatingContactWidget must contain zero backdrop-blur'
    )
    assert.equal(
      widgetSrc.includes('Contact us'),
      false,
      'FloatingContactWidget must not retain legacy Contact us copy'
    )

    // Plan A secondary white outlined OrderHelp pill + aligned LiveChatDesktopDrawer anchor (0 backdrop-blur)
    const orderHelpCss = readSrc('components/storefront/OrderHelp.module.css')
    assert.match(orderHelpCss, /background:\s*#ffffff;/)
    assert.match(orderHelpCss, /color:\s*#0b0b0b;/)
    assert.match(orderHelpCss, /border:\s*1px solid #d6d3cd;/)
    assert.match(orderHelpCss, /@media \(min-width: 1024px\)/)
    assert.equal(orderHelpCss.includes('backdrop-filter'), false)

    const liveChatDrawerSrc = readSrc('components/live-chat/LiveChatDesktopDrawer.tsx')
    assert.match(liveChatDrawerSrc, /lg:right-\[32px\] lg:bottom-\[28px\]/)
    assert.match(liveChatDrawerSrc, /xl:right-\[36px\] xl:bottom-\[28px\]/)
    assert.equal(liveChatDrawerSrc.includes('backdrop-blur'), false)
  })

  it('aligns MobileBottomTabBar center hero button & MobileMessageGuestSheet with chat bubble icon, luminous green dot, Message Us & 24/7 Support', () => {
    const tabBarSrc = readSrc('components/layout/MobileBottomTabBar.tsx')
    const guestSheetSrc = readSrc('components/layout/MobileMessageGuestSheet.tsx')
    const panelSrc = readSrc('components/storefront/ContactChannelMenuPanel.tsx')

    // Mobile 5-tab bar uses project MessageBubbleIcon + luminous green dot + Message Us label (no logo, no headset, no blur)
    assert.match(
      tabBarSrc,
      /import\s*\{\s*MessageBubbleIcon\s*\}\s*from\s*['"]@\/components\/live-chat\/ChatIcons['"]/
    )
    assert.match(tabBarSrc, /data-testid="mobile-tab-message-icon"/)
    assert.match(tabBarSrc, /data-testid="mobile-tab-message-online-dot"/)
    assert.match(tabBarSrc, /bg-\[#22c55e\]/)
    assert.match(tabBarSrc, />\s*Message Us\s*</)
    assert.equal(tabBarSrc.includes('SITE_BRAND_ASSETS'), false)
    assert.equal(/Headphones|Headset|headset/i.test(tabBarSrc), false)
    assert.equal(tabBarSrc.includes('backdrop-blur'), false)

    assert.deepEqual(
      MOBILE_TABBAR_ITEMS.map((item) => item.label),
      ['Home', 'Bag', 'Message Us', 'Orders', 'Me']
    )

    // Guest sheet and desktop panel both present Message Us + 24/7 Support + green status dot with zero blur
    assert.match(guestSheetSrc, />\s*Message Us\s*</)
    assert.match(guestSheetSrc, /data-testid="mobile-message-support-status"/)
    assert.match(guestSheetSrc, />\s*24\/7 Support\s*</)
    assert.match(guestSheetSrc, /bg-\[#22c55e\]/)
    assert.equal(guestSheetSrc.includes('backdrop-blur'), false)

    assert.match(panelSrc, /Message Us/)
    assert.match(panelSrc, /24\/7 Support/)
    assert.match(panelSrc, /bg-\[#22c55e\]/)
    assert.equal(panelSrc.includes('backdrop-blur'), false)
  })

  it('unifies visible Contact us copy to Message Us across footer, /contact page, OrderHelp, Story player, Track & Account while preserving /contact route & support@365d4u.com', () => {
    const footerSrc = readSrc('components/layout/SiteFooter.tsx')
    assert.match(footerSrc, /label:\s*'Message Us',\s*href:\s*'\/contact'/)

    const contactPageSrc = readSrc('app/contact/page.tsx')
    assert.match(contactPageSrc, /path:\s*'\/contact'/)
    assert.match(contactPageSrc, /title:\s*'Message Us'/)
    assert.match(contactPageSrc, /title="Message Us"/)
    assert.match(contactPageSrc, /\{\s*label:\s*'Message Us'\s*\}/)

    const contactRouteSpec = EDITORIAL_CANONICAL_ROUTES.find(
      (route) => route.path === '/contact'
    )
    assert.ok(contactRouteSpec, 'Canonical /contact route must remain registered')
    assert.equal(contactRouteSpec.title, 'Message Us')

    // Key storefront & account surfaces updated to Message Us
    assert.match(readSrc('components/storefront/OrderHelp.tsx'), />Message Us<\/Link>/)
    assert.match(readSrc('components/hot/HotStoryPlayer.tsx'), /<span>Message Us<\/span>/)
    assert.match(readSrc('components/track/OrderTrackView.tsx'), /Message Us/)
    assert.equal(readSrc('components/track/OrderTrackView.tsx').includes('Contact Us'), false)
    assert.match(readSrc('components/account/AccountChatHistory.tsx'), /heading="Message Us"/)
    assert.match(readSrc('components/account/AccountChatHistory.tsx'), /<span>Message Us<\/span>/)
    assert.match(readSrc('app/custom365d/QuickContacts.tsx'), /Message Us/)
    assert.match(readSrc('app/pay/not-found.tsx'), /Message Us/)
    assert.match(readSrc('components/checkout/unified/CardStatusBanners.tsx'), /Message Us/)
    assert.match(readSrc('components/invoice/InvoiceReceipt.tsx'), /<a href="\/contact">Message Us<\/a>/)

    // Protected support email preserved, Crisp stays retired
    assert.equal(PROTECTED_CONTACT_CONFIG.email.displayValue, 'support@365d4u.com')
    assert.equal(
      readSrc('components/storefront/FloatingContactWidget.tsx').toLowerCase().includes('crisp'),
      false
    )
  })

  it('strictly preserves zero floating launcher and zero mobile TabBar on all 3 payment routes (/checkout, /pay/*, /payit/*)', () => {
    const paymentRoutes = [
      '/checkout',
      '/checkout/return',
      '/pay/inv_123.token',
      '/payit/1001/secret',
    ]

    for (const route of paymentRoutes) {
      assert.equal(
        shouldShowFloatingContact(route),
        false,
        `FloatingContactWidget must stay hidden on ${route}`
      )
      assert.equal(
        getFloatingContactLayoutMode(route),
        'hidden',
        `FloatingContactWidget layoutMode must stay hidden on ${route}`
      )
      assert.equal(
        shouldShowMobileBottomTabBar(route),
        false,
        `MobileBottomTabBar must stay hidden on ${route}`
      )
      assert.equal(
        resolveMobileBottomTabBarVisibility(route, route),
        false,
        `MobileBottomTabBar dual guard must stay hidden on ${route}`
      )
    }
  })
})
