import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  isAppleIMessageDevice,
  type AppleDeviceNavigatorLike,
} from '../src/lib/imessage-device.ts'
import { isAppleIMessageDevice as isLpAppleIMessageDevice } from '../../lp/src/kit/imessage-device.ts'
import {
  DEFAULT_CONTACT_CHANNELS_VIEW,
  getResolvedChannelDefinition,
} from '../src/lib/contact-channels.ts'
import { PROTECTED_CONTACT_CONFIG } from '../src/content/pages/contact-config.ts'
import {
  buildLoginRedirectForLiveChat,
  sanitizeProductContext,
} from '../src/lib/live-chat/guards.ts'
import { createOtpCooldownState, getOtpStatus, hasAnyActiveOtpDeadline } from '../src/lib/otp-cooldown-state.ts'

const WEB_SRC = path.resolve(import.meta.dirname, '../src')
const LP_SRC = path.resolve(import.meta.dirname, '../../lp/src')

function readWebSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), 'utf8')
}

function transpileCjs(source: string): string {
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  }).outputText
}

function loadContactChannelMenuPanel(authenticated = true) {
  const outputText = transpileCjs(readWebSrc('components/storefront/ContactChannelMenuPanel.tsx'))
  const mocks: Record<string, unknown> = {
    react: React,
    'next/link': {
      default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
        React.createElement('a', { href, ...rest }, children),
    },
    'lucide-react': new Proxy({}, {
      get: () => (props: Record<string, unknown>) => React.createElement('svg', props),
    }),
    '@/components/live-chat/ChatIcons': new Proxy({}, {
      get: () => (props: Record<string, unknown>) => React.createElement('svg', props),
    }),
    '@/components/contact/ContactChannelsProvider': {
      useContactChannels: () => DEFAULT_CONTACT_CHANNELS_VIEW,
    },
    '@/components/live-chat/LiveChatProvider': {
      useOptionalLiveChat: () =>
        authenticated
          ? {
              enabled: true,
              isAuthenticated: true,
              unreadCount: 0,
              openLiveChat: () => {},
              preloadLiveChat: () => {},
            }
          : null,
    },
    '@/components/tracking/TrackedContactLink': {
      TrackedContactLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
        React.createElement('a', { href, ...rest }, children),
    },
    '@/lib/contact-channels': {
      getResolvedChannelDefinition,
      isAppleIMessageDevice,
    },
    '@/content/pages/contact-config': {
      PROTECTED_CONTACT_CONFIG,
    },
    '@/lib/live-chat': {
      buildLoginRedirectForLiveChat,
      isLiveChatFeatureEnabled: () => true,
      isLiveChatPaymentRoute: () => false,
      sanitizeProductContext,
    },
    '@/lib/tracking': {
      recordContactLinkBehavior: () => {},
      trackContact: () => {},
      registerGuardedLinkClick: () => {},
      trackChatHistoryAuthClick: () => null,
    },
    '@/lib/tracking/temp-guest-signin-meta': {
      trackTempGuestSignInMetaContact: () => {},
    },
  }

  const mod = {} as {
    ContactChannelMenuPanel: React.FC<{
      id: string
      pageType: string
      trackingPlacement: string
      testIdPrefix?: string
      supportsIMessage?: boolean
    }>
    ChannelGlyph: React.FC<{ id: string }>
    getChannelDisplayLabel: (channel: { id: string; label: string }) => string
  }
  new Function('require', 'exports', 'React', outputText)((name: string) => mocks[name] ?? {}, mod, React)
  return mod
}

function loadMobileMessageGuestSheet() {
  const menuMod = loadContactChannelMenuPanel(false)
  const outputText = transpileCjs(readWebSrc('components/layout/MobileMessageGuestSheet.tsx'))
  const mocks: Record<string, unknown> = {
    react: React,
    'next/link': {
      default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
        React.createElement('a', { href, ...rest }, children),
    },
    'lucide-react': new Proxy({}, {
      get: () => (props: Record<string, unknown>) => React.createElement('svg', props),
    }),
    '@/components/contact/ContactChannelsProvider': {
      useContactChannels: () => DEFAULT_CONTACT_CHANNELS_VIEW,
    },
    '@/components/storefront/ContactChannelMenuPanel': {
      ChannelGlyph: menuMod.ChannelGlyph,
      getChannelDisplayLabel: menuMod.getChannelDisplayLabel,
    },
    '@/components/tracking/TrackedContactLink': {
      TrackedContactLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
        React.createElement('a', { href, ...rest }, children),
    },
    '@/content/pages/contact-config': {
      PROTECTED_CONTACT_CONFIG,
    },
    '@/lib/account-api': {
      describeAccountError: () => 'err',
      isValidAccountEmail: () => true,
      loginWithAccountPassword: async () => ({}),
      normalizeAccountEmail: (v: string) => v.trim().toLowerCase(),
      normalizeOtpCode: (v: string) => v.replace(/\D/g, ''),
      requestAccountOtp: async () => ({ cooldown_seconds: 60 }),
      verifyAccountOtp: async () => ({ customer: {} }),
    },
    '@/lib/contact-channels': {
      getResolvedChannelDefinition,
      isAppleIMessageDevice,
    },
    '@/lib/mobile-tabbar': {
      MOBILE_TABBAR_GOOGLE_LOGIN_HREF: '/account/login?google=1',
    },
    '@/lib/otp-cooldown-state': {
      createOtpCooldownState,
      getOtpStatus,
      hasAnyActiveOtpDeadline,
      pruneExpiredOtpCooldowns: (s: unknown) => s,
      recordOtpRateLimited: (s: unknown) => s,
      recordOtpSent: (s: unknown) => s,
      resolveContinueEmailOtpAction: () => ({ action: 'send_new_otp' }),
      resolveSwitchToOtpAction: () => ({ action: 'send_new_otp' }),
    },
    '@/lib/store-api': {
      StoreApiError: class extends Error {},
    },
    '@/lib/tracking': {
      registerGuardedLinkClick: () => {},
      trackChatHistoryAuthClick: () => null,
      trackOpenContactWidget: () => {},
    },
  }

  const mod = {} as {
    MobileMessageGuestSheet: React.FC<{
      id: string
      supportsIMessage?: boolean
      onClose: () => void
      onAuthenticated: () => void
    }>
  }
  new Function('require', 'exports', 'React', outputText)((name: string) => mocks[name] ?? {}, mod, React)
  return mod.MobileMessageGuestSheet
}

interface DeviceCase {
  name: string
  nav: AppleDeviceNavigatorLike | null
  expected: boolean
}

const DEVICE_MATRIX: DeviceCase[] = [
  // Apple devices -> show iMessage
  {
    name: 'iPhone Safari (iOS 18)',
    nav: {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    },
    expected: true,
  },
  {
    name: 'iPhone Chrome (CriOS)',
    nav: {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    },
    expected: true,
  },
  {
    name: 'iPad Safari (classic iPad UA)',
    nav: {
      userAgent:
        'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
      platform: 'iPad',
      maxTouchPoints: 5,
    },
    expected: true,
  },
  {
    name: 'iPadOS 13+ Desktop Mode (Macintosh UA + MacIntel + maxTouchPoints > 1)',
    nav: {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    },
    expected: true,
  },
  {
    name: 'iPadOS 13+ Desktop Mode fallback (platform MacIntel + maxTouchPoints > 1 even with minimal UA)',
    nav: {
      userAgent: 'Mozilla/5.0',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    },
    expected: true,
  },
  {
    name: 'macOS Chrome (userAgentData.platform = macOS)',
    nav: {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'MacIntel',
      maxTouchPoints: 0,
      userAgentData: { platform: 'macOS' },
    },
    expected: true,
  },
  {
    name: 'macOS Safari (no userAgentData)',
    nav: {
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 0,
    },
    expected: true,
  },
  {
    name: 'iOS via UA-CH (userAgentData.platform = iOS)',
    nav: {
      userAgent: 'Mozilla/5.0',
      userAgentData: { platform: 'iOS' },
    },
    expected: true,
  },

  // Non-Apple devices -> hide iMessage
  {
    name: 'Android Chrome (Pixel / Samsung with UA-CH)',
    nav: {
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.104 Mobile Safari/537.36',
      platform: 'Linux armv81',
      maxTouchPoints: 5,
      userAgentData: { platform: 'Android' },
    },
    expected: false,
  },
  {
    name: 'Android Chrome (UA fallback without UA-CH)',
    nav: {
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; SM-S928U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      platform: 'Linux armv81',
      maxTouchPoints: 5,
    },
    expected: false,
  },
  {
    name: 'Windows Chrome (UA-CH + Windows NT UA)',
    nav: {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 0,
      userAgentData: { platform: 'Windows' },
    },
    expected: false,
  },
  {
    name: 'Windows Edge (UA-CH + Edg UA)',
    nav: {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      platform: 'Win32',
      maxTouchPoints: 0,
      userAgentData: { platform: 'Windows' },
    },
    expected: false,
  },
  {
    name: 'Windows Firefox (no UA-CH)',
    nav: {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
      platform: 'Win32',
      maxTouchPoints: 0,
    },
    expected: false,
  },
  {
    name: 'Linux Firefox (no UA-CH)',
    nav: {
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
      platform: 'Linux x86_64',
      maxTouchPoints: 0,
    },
    expected: false,
  },
  {
    name: 'Linux Chrome (UA-CH = Linux)',
    nav: {
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Linux x86_64',
      maxTouchPoints: 0,
      userAgentData: { platform: 'Linux' },
    },
    expected: false,
  },
  {
    name: 'ChromeOS (UA-CH = Chrome OS)',
    nav: {
      userAgent:
        'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Linux x86_64',
      maxTouchPoints: 0,
      userAgentData: { platform: 'Chrome OS' },
    },
    expected: false,
  },
  {
    name: 'Explicit Android UA-CH overrides spoofed Macintosh UA string',
    nav: {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      platform: 'MacIntel',
      maxTouchPoints: 5,
      userAgentData: { platform: 'Android' },
    },
    expected: false,
  },
  {
    name: 'Explicit Windows UA-CH overrides spoofed iPhone UA string',
    nav: {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      userAgentData: { platform: 'Windows' },
    },
    expected: false,
  },
  {
    name: 'Windows Phone legacy UA containing iPhone token',
    nav: {
      userAgent:
        'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/52.0.2743.116 Mobile Safari/537.36 Edge/15.15254 like iPhone OS',
      platform: 'Win32',
    },
    expected: false,
  },
  {
    name: 'Null / unknown navigator safely returns false',
    nav: null,
    expected: false,
  },
  {
    name: 'Empty navigator object safely returns false',
    nav: {},
    expected: false,
  },
]

describe('Item 1190: Apple device gate for Message Us iMessage channel', () => {
  it('classifies every UA / UA-CH / iPadOS desktop mode case identically across web and LP detectors', () => {
    for (const tc of DEVICE_MATRIX) {
      assert.equal(
        isAppleIMessageDevice(tc.nav),
        tc.expected,
        `apps/web isAppleIMessageDevice failed for: ${tc.name}`
      )
      assert.equal(
        isLpAppleIMessageDevice(tc.nav),
        tc.expected,
        `apps/lp isAppleIMessageDevice failed for: ${tc.name}`
      )
    }
  })

  it('shows iMessage in ContactChannelMenuPanel on Apple devices and hides it cleanly on non-Apple devices while preserving WhatsApp, Call us, Email, Order Support Chat and SMS Opt-in & Consent', () => {
    const { ContactChannelMenuPanel } = loadContactChannelMenuPanel(true)

    for (const tc of DEVICE_MATRIX) {
      const supportsIMessage = isAppleIMessageDevice(tc.nav)
      const html = renderToStaticMarkup(
        React.createElement(ContactChannelMenuPanel, {
          id: 'panel-1190',
          pageType: 'floating_contact_widget',
          trackingPlacement: 'floating_contact_widget',
          testIdPrefix: 'floating-contact',
          supportsIMessage,
        })
      )

      if (tc.expected) {
        assert.match(html, /data-testid="floating-contact-channel-sms"/, tc.name)
        assert.match(html, /href="imessage:\+19298727151"/, tc.name)
        assert.match(html, />iMessage<\/span>/, tc.name)
        assert.ok(
          html.indexOf('data-testid="floating-contact-channel-sms"') <
            html.indexOf('data-testid="floating-contact-channel-whatsapp"'),
          `iMessage should appear before WhatsApp on ${tc.name}`
        )
      } else {
        assert.doesNotMatch(html, /data-testid="floating-contact-channel-sms"/, tc.name)
        assert.doesNotMatch(html, /href="imessage:/, tc.name)
        assert.doesNotMatch(html, />iMessage<\/span>/, tc.name)

        // First direct contact action must be WhatsApp, followed by Call us, Email, Order Support Chat
        const actionIds = Array.from(
          html.matchAll(/data-contact-channel-id="([^"]+)"/g),
          (m) => m[1]
        )
        assert.deepEqual(
          actionIds,
          ['whatsapp', 'phone', 'email', 'live_chat'],
          `Unexpected channel order for ${tc.name}`
        )
      }

      // Common preserved channels and compliance link across all devices
      assert.match(html, /data-testid="floating-contact-channel-whatsapp"/, tc.name)
      assert.match(html, /data-testid="floating-contact-channel-phone"/, tc.name)
      assert.match(html, /data-testid="floating-contact-channel-email"/, tc.name)
      assert.match(html, /data-testid="floating-contact-channel-live-chat"/, tc.name)
      assert.match(html, /data-testid="floating-contact-sms-consent"/, tc.name)
      assert.match(html, /href="\/sms-consent"/, tc.name)
    }
  })

  it('gates iMessage identically in MobileMessageGuestSheet while preserving WhatsApp, Call us, Email and SMS Opt-in & Consent', () => {
    const MobileMessageGuestSheet = loadMobileMessageGuestSheet()

    const appleHtml = renderToStaticMarkup(
      React.createElement(MobileMessageGuestSheet, {
        id: 'mobile-sheet-apple',
        supportsIMessage: true,
        onClose: () => {},
        onAuthenticated: () => {},
      })
    )
    assert.match(appleHtml, /data-testid="mobile-message-channel-sms"/)
    assert.match(appleHtml, /href="imessage:\+19298727151"/)
    assert.match(appleHtml, /data-testid="mobile-message-channel-whatsapp"/)
    assert.match(appleHtml, /data-testid="mobile-message-channel-phone"/)
    assert.match(appleHtml, /data-testid="mobile-message-channel-email"/)
    assert.match(appleHtml, /href="\/sms-consent"/)

    const nonAppleHtml = renderToStaticMarkup(
      React.createElement(MobileMessageGuestSheet, {
        id: 'mobile-sheet-android',
        supportsIMessage: false,
        onClose: () => {},
        onAuthenticated: () => {},
      })
    )
    assert.doesNotMatch(nonAppleHtml, /data-testid="mobile-message-channel-sms"/)
    assert.doesNotMatch(nonAppleHtml, /href="imessage:/)
    const mobileActionIds = Array.from(
      nonAppleHtml.matchAll(/data-contact-channel-id="([^"]+)"/g),
      (m) => m[1]
    )
    assert.deepEqual(mobileActionIds, ['whatsapp', 'phone', 'email'])
    assert.match(nonAppleHtml, /href="\/sms-consent"/)
  })

  it('wires hydration-safe useSyncExternalStore + isAppleIMessageDevice across all web and LP Message Us menus', () => {
    const menuSrc = readWebSrc('components/storefront/ContactChannelMenuPanel.tsx')
    const guestSheetSrc = readWebSrc('components/layout/MobileMessageGuestSheet.tsx')
    const liveChatSrc = readWebSrc('components/live-chat/OmniLiveChat.tsx')
    const lpIslandSrc = fs.readFileSync(path.join(LP_SRC, 'kit/LpMessageUsIsland.tsx'), 'utf8')

    for (const [label, src] of [
      ['ContactChannelMenuPanel.tsx', menuSrc],
      ['MobileMessageGuestSheet.tsx', guestSheetSrc],
      ['OmniLiveChat.tsx', liveChatSrc],
      ['LpMessageUsIsland.tsx', lpIslandSrc],
    ]) {
      assert.match(src, /useSyncExternalStore/, `${label} must use hydration-safe useSyncExternalStore`)
      assert.match(src, /isAppleIMessageDevice/, `${label} must gate iMessage via isAppleIMessageDevice`)
    }
  })
})
