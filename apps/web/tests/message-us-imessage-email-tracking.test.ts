import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  DEFAULT_CONTACT_CHANNELS_VIEW,
  getResolvedChannelDefinition,
  resolveContactChannelsView,
  buildFallbackContactChannelsResponse,
} from '../src/lib/contact-channels.ts'
import {
  PROTECTED_CONTACT_CONFIG,
  SITE_CONTACT_CONFIG,
  FLOATING_CONTACT_CHANNELS,
} from '../src/content/pages/contact-config.ts'
import {
  buildLoginRedirectForLiveChat,
  sanitizeProductContext,
} from '../src/lib/live-chat/guards.ts'
import {
  buildStoreTrackingEventPayload,
  contactChannelForHref,
  createFirstPartyStoreAdapter,
  createGa4Adapter,
  createMetaPixelAdapter,
  mapWebEventToGa4,
  recordContactLinkBehavior,
  resetAttributionSyncCacheForTests,
  resetGa4RuntimeForTests,
  resetMetaPixelStateForTests,
  resetSiteBehaviorCollectorForTests,
  setTrackingAdaptersForTests,
  trackContact,
} from '../src/lib/tracking/index.ts'
import { handleTrackingEventsPost } from '../src/lib/tracking/bff.ts'
import { handleTrackingBehaviorPost } from '../src/lib/tracking/behavior-bff.ts'
import { parseStoreTrackingEvent } from '../../../packages/contracts/src/tracking.ts'
import { parseSiteBehaviorIngestRequest } from '../../../packages/contracts/src/inquiry-tracking.ts'

const WEB_SRC = path.resolve(import.meta.dirname, '../src')

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), 'utf8')
}

function loadMenuPanelWithView(view = DEFAULT_CONTACT_CHANNELS_VIEW, authenticated = true) {
  const menuSrc = readSrc('components/storefront/ContactChannelMenuPanel.tsx')
  const { outputText } = ts.transpileModule(menuSrc, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })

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
      useContactChannels: () => view,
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
      TrackedContactLink: ({ href, channel, children, ...rest }: { href: string; channel?: string; children: React.ReactNode }) => {
        const trackId =
          channel === 'whatsapp'
            ? 'whatsapp_cta'
            : channel === 'sms' || channel === 'imessage'
              ? 'sms_cta'
              : channel === 'email'
                ? 'web_email_cta'
                : undefined
        return React.createElement('a', { href, 'data-track-id': trackId, ...rest }, children)
      },
    },
    '@/lib/contact-channels': {
      getResolvedChannelDefinition,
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
    }>
  }
  new Function('require', 'exports', 'React', outputText)((name: string) => mocks[name] ?? {}, mod, React)
  return mod.ContactChannelMenuPanel
}

describe('Message Us redesign: pure iMessage + imessage: protocol + Email channel + Meta CAPI/GA4/Behavior tracking', () => {
  const origin = 'https://www.365d4u.com'
  const env = {
    APP_ORIGIN: origin,
    MEDUSA_BACKEND_URL: 'http://medusa.local:9000',
    MEDUSA_PUBLISHABLE_KEY: 'pk_local',
    BUSINESS_ENVIRONMENT: 'production',
  }

  beforeEach(() => {
    process.env.NEXT_PUBLIC_META_PIXEL_ID = '1111111111111111'
    process.env.NEXT_PUBLIC_GA4_MEASUREMENT_ID = 'G-TEST12345'
    resetAttributionSyncCacheForTests()
    resetMetaPixelStateForTests()
    resetGa4RuntimeForTests()
    resetSiteBehaviorCollectorForTests()
  })

  it('renders pure iMessage (imessage:) and Email (mailto:support@365d4u.com) with Order Support Chat and preserves SMS Opt-in & Consent', () => {
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.label, 'iMessage')
    assert.equal(SITE_CONTACT_CONFIG.imessageSms.href, 'imessage:+19298727151')
    assert.deepEqual(
      FLOATING_CONTACT_CHANNELS.map((c) => c.id),
      ['sms', 'whatsapp', 'phone', 'email']
    )

    // Even when backend returns legacy public_label="iMessage / SMS" & "Email Support", panel displays "iMessage" and "Email"
    const legacyPayload = buildFallbackContactChannelsResponse()
    legacyPayload.channels.sms!.public_label = 'iMessage / SMS'
    legacyPayload.channels.email!.public_label = 'Email Support'
    const view = resolveContactChannelsView({ payload: legacyPayload, loaded: true })

    const Panel = loadMenuPanelWithView(view, true)
    const html = renderToStaticMarkup(
      React.createElement(Panel, {
        id: 'panel-imessage-email',
        pageType: 'floating_contact_widget',
        trackingPlacement: 'floating_contact_widget',
        testIdPrefix: 'floating-contact',
      })
    )

    assert.match(html, /data-testid="floating-contact-channel-sms"/)
    assert.match(html, /href="imessage:\+19298727151"/)
    assert.match(html, />iMessage<\/span>/)
    assert.doesNotMatch(html, /iMessage\s*\/\s*SMS/)

    assert.match(html, /data-testid="floating-contact-channel-email"/)
    assert.match(html, /href="mailto:support@365d4u\.com"/)
    assert.match(html, /data-track-id="web_email_cta"/)
    assert.match(html, />Email<\/span>/)
    assert.match(html, />support@365d4u\.com<\/span>/)

    assert.match(html, /data-testid="floating-contact-channel-whatsapp"/)
    assert.match(html, /data-testid="floating-contact-channel-phone"/)
    assert.match(html, /data-testid="floating-contact-channel-live-chat"/)
    assert.match(html, /data-testid="floating-contact-sms-consent"/)
    assert.match(html, /href="\/sms-consent"/)
    assert.equal(/backdrop-blur|backdrop-filter/i.test(html), false)
  })

  it('infers sms channel for imessage: links and email channel for mailto: links', () => {
    assert.equal(contactChannelForHref('imessage:+19298727151'), 'sms')
    assert.equal(contactChannelForHref('sms:+19298727151'), 'sms')
    assert.equal(contactChannelForHref('mailto:support@365d4u.com'), 'email')
  })

  it('fires GA4 contact + Meta Pixel Contact + Store CAPI (shared event_id) + site behavior for Email and iMessage with zero 400s and strict sensitive-route isolation', async () => {
    const gaCalls: unknown[][] = []
    const fbqCalls: unknown[][] = []
    const storePayloads: Record<string, unknown>[] = []
    const behaviorPayloads: Record<string, unknown>[] = []

    const location = {
      origin,
      hostname: 'www.365d4u.com',
      href: `${origin}/shop`,
      pathname: '/shop',
      search: '',
      hash: '',
    }
    const win = {
      location,
      dataLayer: [] as unknown[],
      gtag: (...args: unknown[]) => gaCalls.push(args),
      fbq: Object.assign((...args: unknown[]) => fbqCalls.push(args), {
        queue: fbqCalls,
        callMethod: (...args: unknown[]) => fbqCalls.push(args),
      }),
    }
    Object.assign(globalThis, {
      window: win,
      document: {
        cookie: '',
        referrer: '',
        title: '365D4U Shop',
        visibilityState: 'visible',
        querySelector: () => null,
        createElement: () => ({ setAttribute() {} }),
        head: { appendChild() {} },
      },
    })

    const firstParty = createFirstPartyStoreAdapter({
      fetchImpl: async (_url, init) => {
        storePayloads.push(JSON.parse(String(init?.body)))
        return Response.json({ queued: true }, { status: 202 })
      },
    })
    setTrackingAdaptersForTests([
      firstParty,
      createGa4Adapter({ enabled: true, measurementId: 'G-TEST12345' }),
      createMetaPixelAdapter(),
    ])

    for (const [channel, href, expectedBehaviorName, expectedBehaviorChannel, expectedTargetType] of [
      ['email', 'mailto:support@365d4u.com', 'contact_other', 'email', 'email'],
      ['sms', 'imessage:+19298727151', 'inquiry_click', 'sms', 'direct_chat'],
    ] as const) {
      const event = trackContact({
        channel,
        placement: 'floating_contact_widget',
        pageType: 'floating_contact_widget',
      })
      assert.ok(event, `trackContact(${channel}) must return dispatched event`)

      // 1. GA4 event
      const gaMapped = mapWebEventToGa4(event, { href: location.href, origin, title: '365D4U Shop' })
      assert.equal(gaMapped?.name, 'contact')
      assert.equal(gaMapped?.params.channel, channel)
      assert.equal(gaMapped?.params.placement, 'floating_contact_widget')
      assert.equal(gaMapped?.params.event_id, event.event_id)

      const gaEventCall = gaCalls.find(
        (call) =>
          call[0] === 'event' &&
          call[1] === 'contact' &&
          (call[2] as Record<string, unknown>)?.event_id === event.event_id
      )
      assert.ok(gaEventCall, `Ga4Adapter must emit gtag('event', 'contact') for ${channel}`)

      // 2. Meta Pixel + First-party CAPI share exact event_id
      const fbqCall = fbqCalls.find(
        (call) =>
          call[0] === 'track' &&
          call[1] === 'Contact' &&
          (call[3] as Record<string, unknown>)?.eventID === event.event_id
      )
      assert.ok(fbqCall, `MetaPixelAdapter must emit fbq('track', 'Contact') with shared eventID for ${channel}`)
      assert.deepEqual(fbqCall[2], {
        content_category: channel,
        channel,
        placement: 'floating_contact_widget',
        content_name: 'floating_contact_widget',
      })

      const wire = buildStoreTrackingEventPayload(event)!
      assert.equal(wire.event_id, event.event_id)
      parseStoreTrackingEvent(wire)
      const storeReq = new Request(`${origin}/api/tracking/events`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', 'user-agent': 'Visitor/1' },
        body: JSON.stringify(wire),
      })
      const storeRes = await handleTrackingEventsPost(storeReq, {
        env,
        fetchImpl: async () => Response.json({ event_id: wire.event_id, queued: true }, { status: 202 }),
      })
      assert.equal(storeRes.status, 202, `/api/tracking/events must return 202 for ${channel}`)

      // 3. Site behavior v2.0
      const behaviorEv = recordContactLinkBehavior({
        href,
        placement: 'floating_contact_widget',
        pathname: '/shop',
        environment: 'production',
        anonymousId: '11111111-1111-4111-8111-111111111111',
        fetchImpl: async (_url, init) => {
          behaviorPayloads.push(JSON.parse(String(init?.body)))
          return Response.json({ accepted: 1 }, { status: 202 })
        },
      })
      assert.ok(behaviorEv, `recordContactLinkBehavior must emit for ${href}`)
      assert.equal(behaviorEv.event_name, expectedBehaviorName)
      assert.equal(behaviorEv.channel, expectedBehaviorChannel)
      assert.equal(behaviorEv.target_type, expectedTargetType)
      parseSiteBehaviorIngestRequest({ events: [behaviorEv] })

      const bReq = new Request(`${origin}/api/tracking/behavior`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ events: [behaviorEv] }),
      })
      const bRes = await handleTrackingBehaviorPost(bReq, {
        env,
        fetchImpl: async () => Response.json({ accepted: 1 }, { status: 202 }),
      })
      assert.equal(bRes.status, 202, `/api/tracking/behavior must return 202 for ${href}`)
    }

    assert.equal(storePayloads.length, 2)
    assert.ok(behaviorPayloads.length >= 2)

    // 4. Hard isolation: /sms-consent and all 3 payment pages must emit ZERO behavior events for email or imessage
    for (const isolatedPath of ['/sms-consent', '/checkout', '/pay/secret_tok', '/payit/1001/sec']) {
      location.pathname = isolatedPath
      assert.equal(
        recordContactLinkBehavior({
          href: 'mailto:support@365d4u.com',
          placement: 'floating_contact_widget',
          pathname: isolatedPath,
          environment: 'production',
        }),
        null,
        `Zero behavior events allowed on ${isolatedPath} for email`
      )
      assert.equal(
        recordContactLinkBehavior({
          href: 'imessage:+19298727151',
          placement: 'floating_contact_widget',
          pathname: isolatedPath,
          environment: 'production',
        }),
        null,
        `Zero behavior events allowed on ${isolatedPath} for imessage`
      )
    }
  })
})
