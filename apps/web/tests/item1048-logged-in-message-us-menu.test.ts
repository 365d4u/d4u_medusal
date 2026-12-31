import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  buildLoginRedirectForLiveChat,
  sanitizeProductContext,
} from '../src/lib/live-chat/guards.ts'
import {
  getFloatingContactLayoutMode,
  shouldShowFloatingContact,
} from '../src/content/pages/contact-config.ts'
import {
  resolveMobileBottomTabBarVisibility,
  shouldShowMobileBottomTabBar,
} from '../src/lib/mobile-tabbar.ts'

const WEB_SRC = path.resolve(import.meta.dirname, '../src')

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), 'utf8')
}

function loadContactChannelMenuPanel() {
  const menuSrc = readSrc('components/storefront/ContactChannelMenuPanel.tsx')
  const { outputText } = ts.transpileModule(menuSrc, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })

  let mockLiveChat: {
    enabled: boolean
    isAuthenticated: boolean
    unreadCount?: number
    openLiveChat: (ctx?: unknown) => void
    preloadLiveChat: () => void
  } | null = null
  let mockFlag = true

  const channelDefs: Record<
    string,
    {
      id: string
      label: string
      displayValue: string
      href: string
      external?: boolean
    }
  > = {
    sms: {
      id: 'sms',
      label: 'iMessage / SMS',
      displayValue: '+1 (555) 111-2222',
      href: 'sms:+15551112222',
    },
    whatsapp: {
      id: 'whatsapp',
      label: 'WhatsApp',
      displayValue: '+1 (555) 222-3333',
      href: 'https://wa.me/15552223333',
      external: true,
    },
    phone: {
      id: 'phone',
      label: 'Call Us',
      displayValue: '+1 (555) 333-4444',
      href: 'tel:+15553334444',
    },
    email: {
      id: 'email',
      label: 'Email Support',
      displayValue: 'support@365d4u.com',
      href: 'mailto:support@365d4u.com',
    },
  }

  const mocks: Record<string, unknown> = {
    react: React,
    'next/link': {
      default: ({
        href,
        children,
        ...rest
      }: {
        href: string
        children: React.ReactNode
      }) => React.createElement('a', { href, ...rest }, children),
    },
    'lucide-react': new Proxy(
      {},
      {
        get: () => (props: Record<string, unknown>) =>
          React.createElement('svg', props),
      }
    ),
    '@/components/live-chat/ChatIcons': new Proxy(
      {},
      {
        get: () => (props: Record<string, unknown>) =>
          React.createElement('svg', props),
      }
    ),
    '@/components/contact/ContactChannelsProvider': {
      useContactChannels: () => ({
        surfaces: { quick: ['sms', 'whatsapp', 'phone', 'email'] },
        channels: channelDefs,
      }),
    },
    '@/components/live-chat/LiveChatProvider': {
      useOptionalLiveChat: () => mockLiveChat,
    },
    '@/components/tracking/TrackedContactLink': {
      TrackedContactLink: ({
        href,
        children,
        ...rest
      }: {
        href: string
        children: React.ReactNode
      }) => React.createElement('a', { href, ...rest }, children),
    },
    '@/lib/contact-channels': {
      getResolvedChannelDefinition: (_ctx: unknown, id: string) =>
        channelDefs[id] ?? null,
    },
    '@/content/pages/contact-config': {
      PROTECTED_CONTACT_CONFIG: {
        smsConsent: { href: '/sms-consent' },
      },
    },
    '@/lib/live-chat': {
      buildLoginRedirectForLiveChat,
      isLiveChatFeatureEnabled: () => mockFlag,
      sanitizeProductContext,
    },
  }

  const mod = {} as {
    ContactChannelMenuPanel: React.FC<{
      id: string
      pageType: string
      trackingPlacement: string
      testIdPrefix?: string
      onNavigateLinkClick?: () => void
    }>
  }
  new Function('require', 'exports', 'React', outputText)(
    (name: string) => mocks[name] ?? {},
    mod,
    React
  )

  return {
    ContactChannelMenuPanel: mod.ContactChannelMenuPanel,
    setState(flag: boolean, liveChatVal: typeof mockLiveChat) {
      mockFlag = flag
      mockLiveChat = liveChatVal
    },
  }
}

describe('Item 1048: Logged-in Message Us opens multi-channel menu with unified bottom Live Chat row', () => {
  it('renders Live Chat row matching SMS/WhatsApp/Call styling strictly below direct channels and above More contact options, while preserving guest bottom Sign-in', () => {
    const { ContactChannelMenuPanel, setState } = loadContactChannelMenuPanel()

    // 1. Logged-in with unreadCount = 3
    setState(true, {
      enabled: true,
      isAuthenticated: true,
      unreadCount: 3,
      openLiveChat: () => {},
      preloadLiveChat: () => {},
    })
    const authUnreadHtml = renderToStaticMarkup(
      React.createElement(ContactChannelMenuPanel, {
        id: 'panel-1048-auth',
        pageType: 'floating_contact_widget',
        trackingPlacement: 'floating_contact_widget',
        testIdPrefix: 'floating-contact',
      })
    )

    const smsIdx = authUnreadHtml.indexOf('data-testid="floating-contact-channel-sms"')
    const waIdx = authUnreadHtml.indexOf('data-testid="floating-contact-channel-whatsapp"')
    const phoneIdx = authUnreadHtml.indexOf('data-testid="floating-contact-channel-phone"')
    const emailIdx = authUnreadHtml.indexOf('data-testid="floating-contact-channel-email"')
    const liveChatIdx = authUnreadHtml.indexOf('data-testid="floating-contact-channel-live-chat"')
    const moreIdx = authUnreadHtml.indexOf('data-testid="floating-contact-more-options"')
    const optInIdx = authUnreadHtml.indexOf('data-testid="floating-contact-sms-consent"')

    assert.ok(smsIdx >= 0, 'iMessage / SMS must render')
    assert.ok(waIdx > smsIdx, 'WhatsApp must follow iMessage / SMS')
    assert.ok(phoneIdx > waIdx, 'Call us must follow WhatsApp')
    assert.ok(emailIdx > phoneIdx, 'Email must follow Call us')
    assert.ok(liveChatIdx > emailIdx, 'Live Chat must render at the bottom of direct channels')
    assert.ok(moreIdx > liveChatIdx, 'More contact options must follow Live Chat')
    assert.ok(optInIdx > moreIdx, 'SMS Opt-in & Consent must follow More contact options')

    // Matches SMS / WhatsApp / Call us white-row + 42px black circle + #111111/#555555 styling (no dark inverted card)
    const liveChatBtnMatch = authUnreadHtml.match(
      /<button[^>]*data-testid="floating-contact-channel-live-chat"[^>]*>/
    )
    assert.ok(liveChatBtnMatch, 'Live Chat button markup must exist')
    assert.match(liveChatBtnMatch[0], /bg-white/)
    assert.doesNotMatch(liveChatBtnMatch[0], /bg-\[#0B0B0B\]/)
    assert.match(authUnreadHtml, /data-testid="floating-contact-live-chat-online-dot"/)
    assert.match(authUnreadHtml, /bg-\[#22c55e\]/)
    assert.match(authUnreadHtml, /Order Support Chat/)
    assert.match(authUnreadHtml, /24\/7 Support · Order History/)
    assert.match(authUnreadHtml, /data-testid="floating-contact-live-chat-unread"/)
    assert.match(authUnreadHtml, />3<\/span>/)
    assert.doesNotMatch(authUnreadHtml, /floating-contact-signin-live-chat/)

    // 2. Logged-in with unreadCount = 0 omits unread pill
    setState(true, {
      enabled: true,
      isAuthenticated: true,
      unreadCount: 0,
      openLiveChat: () => {},
      preloadLiveChat: () => {},
    })
    const authZeroHtml = renderToStaticMarkup(
      React.createElement(ContactChannelMenuPanel, {
        id: 'panel-1048-zero',
        pageType: 'floating_contact_widget',
        trackingPlacement: 'floating_contact_widget',
        testIdPrefix: 'floating-contact',
      })
    )
    assert.match(authZeroHtml, /floating-contact-channel-live-chat/)
    assert.doesNotMatch(authZeroHtml, /floating-contact-live-chat-unread/)

    // 3. Logged-in with unreadCount = 128 clamps to 99+
    setState(true, {
      enabled: true,
      isAuthenticated: true,
      unreadCount: 128,
      openLiveChat: () => {},
      preloadLiveChat: () => {},
    })
    const authClampHtml = renderToStaticMarkup(
      React.createElement(ContactChannelMenuPanel, {
        id: 'panel-1048-clamp',
        pageType: 'floating_contact_widget',
        trackingPlacement: 'floating_contact_widget',
        testIdPrefix: 'floating-contact',
      })
    )
    assert.match(authClampHtml, />99\+<\/span>/)

    // 4. Guest state remains 100% unchanged (Item 1037 bottom Sign in to Live Chat & View History)
    setState(true, null)
    const guestHtml = renderToStaticMarkup(
      React.createElement(ContactChannelMenuPanel, {
        id: 'panel-1048-guest',
        pageType: 'floating_contact_widget',
        trackingPlacement: 'floating_contact_widget',
        testIdPrefix: 'floating-contact',
      })
    )
    assert.doesNotMatch(guestHtml, /floating-contact-channel-live-chat/)
    assert.match(guestHtml, /floating-contact-signin-live-chat/)
    assert.ok(
      guestHtml.indexOf('floating-contact-signin-live-chat') >
        guestHtml.indexOf('floating-contact-more-options'),
      'Guest Sign in to Live Chat must remain pinned below More contact options'
    )
  })

  it('keeps FloatingContactWidget & MobileBottomTabBar opening multi-channel menu for logged-in users, closing drawer on re-click, zero backdrop-blur, and payment route isolation', () => {
    const widgetSrc = readSrc('components/storefront/FloatingContactWidget.tsx')
    const menuSrc = readSrc('components/storefront/ContactChannelMenuPanel.tsx')
    const tabBarSrc = readSrc('components/layout/MobileBottomTabBar.tsx')

    // Zero backdrop-blur / backdrop-filter on contact widgets & menus (only MobileBottomTabBar pill <nav> is exempted)
    for (const [name, src] of [
      ['FloatingContactWidget.tsx', widgetSrc],
      ['ContactChannelMenuPanel.tsx', menuSrc],
    ] as const) {
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${name} must contain zero backdrop-blur / backdrop-filter`
      )
    }
    const authMenuMatch = tabBarSrc.match(/\{authMenuOpen \? \([\s\S]*?\) : null\}/)
    assert.ok(authMenuMatch, 'MobileBottomTabBar must render authMenuOpen block')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(authMenuMatch[0]),
      false,
      'MobileBottomTabBar authMenu overlay/panel must contain zero backdrop-blur / backdrop-filter'
    )

    // Desktop FloatingContactWidget:
    // - Renders ContactChannelMenuPanel whenever `open` is true (even when logged in)
    // - Never bypasses menu directly to toggleLiveChatDrawer()
    // - Closes live chat drawer if clicked while drawer is open
    // - Retains unread badge on floating trigger
    assert.equal(
      widgetSrc.includes('open && !liveChatActiveDesktop'),
      false,
      'FloatingContactWidget must allow ContactChannelMenuPanel to open for logged-in users'
    )
    assert.equal(
      widgetSrc.includes('liveChat?.toggleLiveChatDrawer()'),
      false,
      'FloatingContactWidget trigger must open multi-channel menu instead of bypassing straight to Live Chat drawer'
    )
    assert.ok(
      widgetSrc.includes('if (liveChat?.drawerOpen)') &&
        widgetSrc.includes('liveChat.closeLiveChat()'),
      'FloatingContactWidget must close Live Chat drawer when clicked while drawer is open'
    )
    assert.ok(
      widgetSrc.includes('data-testid="floating-contact-unread-badge"'),
      'FloatingContactWidget must retain unread badge for logged-in users'
    )

    // ContactChannelMenuPanel Live Chat click closes menu then opens Live Chat drawer in-place
    assert.match(
      menuSrc,
      /action: 'open_order_support_chat', method: 'in_app_drawer',[\s\S]*?onNavigateLinkClick\?\.\(\)\s*liveChat\?\.openLiveChat\(resolvedProductContext\)\s*\}\}/
    )

    // MobileBottomTabBar:
    // - Opens anchored ContactChannelMenuPanel (authMenuOpen) for logged-in users instead of jumping straight to drawer
    // - Preserves MobileMessageGuestSheet for guests
    // - Closes Live Chat drawer if tapped while drawer is open
    assert.ok(
      tabBarSrc.includes('const [authMenuOpen, setAuthMenuOpen] = useState(false)'),
      'MobileBottomTabBar must manage authMenuOpen state for logged-in channel menu'
    )
    assert.ok(
      tabBarSrc.includes('testIdPrefix="mobile-auth-message"'),
      'MobileBottomTabBar must render ContactChannelMenuPanel for logged-in users'
    )
    assert.ok(
      tabBarSrc.includes('if (liveChat?.drawerOpen)') &&
        tabBarSrc.includes('liveChat.closeLiveChat()'),
      'MobileBottomTabBar must close Live Chat drawer if tapped while open'
    )
    assert.ok(
      tabBarSrc.includes('<MobileMessageGuestSheet'),
      'MobileBottomTabBar must keep guest sheet unchanged'
    )

    // Payment routes remain 100% excluded
    for (const route of ['/checkout', '/pay/inv_123', '/payit/1001/sec']) {
      assert.equal(shouldShowFloatingContact(route), false)
      assert.equal(getFloatingContactLayoutMode(route), 'hidden')
      assert.equal(shouldShowMobileBottomTabBar(route), false)
      assert.equal(resolveMobileBottomTabBarVisibility(route, route), false)
    }
  })
})
