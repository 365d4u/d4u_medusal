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

const WEB_SRC = path.resolve(import.meta.dirname, '../src')

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), 'utf8')
}

describe('Item 1037: Message Us guest Sign in to Live Chat & View History pinned below all contact channels', () => {
  it('renders all displayed contact channels and More contact options strictly above Sign in to Live Chat & View History in ContactChannelMenuPanel', () => {
    const menuSrc = readSrc('components/storefront/ContactChannelMenuPanel.tsx')
    assert.equal(
      menuSrc.includes('backdrop-blur'),
      false,
      'ContactChannelMenuPanel must contain zero backdrop-blur'
    )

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
      openLiveChat: () => void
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
        label: 'Text / iMessage',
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
      }>
    }
    new Function('require', 'exports', 'React', outputText)(
      (name: string) => mocks[name] ?? {},
      mod,
      React
    )

    const renderPanel = (flag: boolean, liveChatVal: typeof mockLiveChat) => {
      mockFlag = flag
      mockLiveChat = liveChatVal
      return renderToStaticMarkup(
        React.createElement(mod.ContactChannelMenuPanel, {
          id: 'panel-1037',
          pageType: 'floating_contact_widget',
          trackingPlacement: 'floating_contact_widget',
          testIdPrefix: 'floating-contact',
        })
      )
    }

    const guestHtml = renderPanel(true, null)
    const smsIdx = guestHtml.indexOf('data-testid="floating-contact-channel-sms"')
    const waIdx = guestHtml.indexOf('data-testid="floating-contact-channel-whatsapp"')
    const phoneIdx = guestHtml.indexOf('data-testid="floating-contact-channel-phone"')
    const emailIdx = guestHtml.indexOf('data-testid="floating-contact-channel-email"')
    const moreIdx = guestHtml.indexOf('data-testid="floating-contact-more-options"')
    const signInIdx = guestHtml.indexOf('data-testid="floating-contact-signin-live-chat"')

    assert.ok(smsIdx >= 0, 'sms channel should render')
    assert.ok(waIdx > smsIdx, 'whatsapp channel should follow sms')
    assert.ok(phoneIdx > waIdx, 'phone channel should follow whatsapp')
    assert.ok(emailIdx > phoneIdx, 'email channel should follow phone')
    assert.ok(moreIdx > emailIdx, 'More contact options should follow direct channels')
    assert.ok(
      signInIdx > moreIdx,
      'Guest order sign-in prompt must render below all displayed contact channels'
    )
    assert.match(guestHtml, /Have an order\? Sign in to track &amp; chat/)
    assert.match(guestHtml, /bg-\[#0B0B0B\]/)
    assert.doesNotMatch(guestHtml, /Sign in to Live Chat/)

    // When authenticated, Start Live Chat remains available and guest sign-in prompt is hidden
    const authHtml = renderPanel(true, {
      enabled: true,
      isAuthenticated: true,
      openLiveChat: () => {},
      preloadLiveChat: () => {},
    })
    assert.match(authHtml, /floating-contact-channel-live-chat/)
    assert.doesNotMatch(authHtml, /floating-contact-signin-live-chat/)

    // When feature flag is OFF, guest sign-in prompt stays hidden
    const offHtml = renderPanel(false, null)
    assert.doesNotMatch(offHtml, /floating-contact-signin-live-chat/)
    assert.match(offHtml, /floating-contact-channel-sms/)
  })

  it('keeps MobileMessageGuestSheet contact channels strictly above the guest sign-in card with zero backdrop-blur', () => {
    const mobileSheetSrc = readSrc('components/layout/MobileMessageGuestSheet.tsx')
    assert.equal(
      mobileSheetSrc.includes('backdrop-blur'),
      false,
      'MobileMessageGuestSheet must contain zero backdrop-blur'
    )
    const contactPanelIdx = mobileSheetSrc.indexOf(
      'data-testid="mobile-message-contact-panel"'
    )
    const signInPanelIdx = mobileSheetSrc.indexOf(
      'data-testid="mobile-message-signin-panel"'
    )
    assert.ok(contactPanelIdx >= 0, 'mobile contact panel must exist')
    assert.ok(
      signInPanelIdx > contactPanelIdx,
      'mobile guest sign-in panel must render below all contact channels'
    )
  })
})
