import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  isCustomerLiveChatEligible,
  type AccountCustomerProfile,
} from '../src/lib/account-api.ts'
import {
  LiveChatApiError,
  LiveChatTokenManager,
  consumeChatEventStream,
  isLiveChatOrderRequiredError,
  requestChatSession,
} from '../src/lib/live-chat/client.ts'
import {
  buildLoginRedirectForLiveChat,
  evaluateLiveChatAutoProbe,
  isLiveChatPaymentRoute,
  readLiveChatAuthHint,
  readLiveChatEligibilityHint,
  sanitizeProductContext,
  setLiveChatAuthHint,
  setLiveChatEligibilityHint,
} from '../src/lib/live-chat/guards.ts'

const WEB_SRC = path.resolve(import.meta.dirname, '../src')

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(WEB_SRC, relPath), 'utf8')
}

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

function loadContactChannelMenuPanel(
  trackChatHistoryAuthClick = (_click: unknown) => {},
  trackTempGuestSignInMetaContact = (_input: unknown) => {},
) {
  const menuSrc = readSrc('components/storefront/ContactChannelMenuPanel.tsx')
  const { outputText } = ts.transpileModule(menuSrc, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })

  let mockLiveChat: {
    availability?: string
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
      displayValue: '+1 (929) 872-7151',
      href: 'sms:+19298727151',
    },
    whatsapp: {
      id: 'whatsapp',
      label: 'WhatsApp',
      displayValue: '+1 (617) 309-7363',
      href: 'https://wa.me/16173097363',
      external: true,
    },
    phone: {
      id: 'phone',
      label: 'Call Us',
      displayValue: '+1 (617) 309-7891',
      href: 'tel:+16173097891',
    },
  }

  const guarded: Array<() => void> = []
  const contacts: unknown[] = []
  const behaviors: unknown[] = []
  const mocks: Record<string, unknown> = {
    react: React,
    '@/lib/tracking/temp-guest-signin-meta': { trackTempGuestSignInMetaContact },
    '@/lib/tracking': {
      registerGuardedLinkClick: (_anchor: unknown, callback: () => void) => guarded.push(callback),
      trackChatHistoryAuthClick,
      trackContact: (input: unknown) => contacts.push(input),
      recordContactLinkBehavior: (input: unknown) => behaviors.push(input),
    },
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
        surfaces: { quick: ['sms', 'whatsapp', 'phone'] },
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
      isLiveChatPaymentRoute,
      isLiveChatFeatureEnabled: () => mockFlag,
      sanitizeProductContext,
    },
  }

  const mod = {} as {
    ContactChannelMenuPanel: React.FC<{
      id: string
      pageType: string
      trackingPlacement: string
      onNavigateLinkClick?: () => void
      testIdPrefix?: string
      productId?: string
      productHandle?: string
    }>
  }
  const entries = new Map<string, { href?: string; onClick: () => void; ref?: (anchor: unknown) => void }>()
  const captureReact = {
    ...React,
    createElement(type: React.ElementType, props: Record<string, unknown>, ...children: React.ReactNode[]) {
      const id = props?.['data-testid']
      if (typeof id === 'string' && typeof props.onClick === 'function') {
        entries.set(id, props as { href?: string; onClick: () => void })
      }
      return React.createElement(type, props, ...children)
    },
  }
  new Function('require', 'exports', 'React', outputText)(
    (name: string) => mocks[name] ?? {},
    mod,
    captureReact
  )

  return {
    contacts, behaviors, entries, guarded,
    ContactChannelMenuPanel: mod.ContactChannelMenuPanel,
    setState(flag: boolean, liveChatVal: typeof mockLiveChat) {
      mockFlag = flag
      mockLiveChat = liveChatVal
    },
  }
}

describe('Item 1091: Order-Gated Live Chat frontend contract & 3-state UI routing', () => {
  it('treats customer.live_chat_eligible as true unless explicitly false and skips auto-probe when ineligible', () => {
    assert.equal(isCustomerLiveChatEligible({ live_chat_eligible: false }), false)
    assert.equal(isCustomerLiveChatEligible({ live_chat_eligible: true }), true)
    assert.equal(isCustomerLiveChatEligible({}), true)
    assert.equal(isCustomerLiveChatEligible(null), true)
    assert.equal(isCustomerLiveChatEligible(undefined), true)

    const storage = createMemoryStorage()
    assert.equal(readLiveChatEligibilityHint(storage), null)
    setLiveChatEligibilityHint(false, storage)
    assert.equal(readLiveChatEligibilityHint(storage), false)
    setLiveChatEligibilityHint(true, storage)
    assert.equal(readLiveChatEligibilityHint(storage), true)
    setLiveChatEligibilityHint(null, storage)
    assert.equal(readLiveChatEligibilityHint(storage), null)

    // Authenticated 0-order customer on storefront or /account/* skips chat-session probe completely
    assert.deepEqual(
      evaluateLiveChatAutoProbe({
        pathname: '/',
        sessionVersion: 0,
        hasAuthHint: true,
        eligibilityHint: false,
        availability: 'idle',
        lastProbedKey: null,
      }),
      { action: 'mark_order_required', probeKey: null }
    )
    assert.deepEqual(
      evaluateLiveChatAutoProbe({
        pathname: '/account/messages',
        sessionVersion: 0,
        hasAuthHint: true,
        eligibilityHint: false,
        availability: 'order_required',
        lastProbedKey: null,
      }),
      { action: 'skip', probeKey: null }
    )
  })

  it('recognizes 403 LIVE_CHAT_ORDER_REQUIRED without logging out while preserving 401 and generic 403', async () => {
    const storage = createMemoryStorage()
    setLiveChatAuthHint(true, storage)

    const orderRequiredFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          code: 'LIVE_CHAT_ORDER_REQUIRED',
          message: 'Order Support Chat is available for customers with an order.',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )

    const res = await requestChatSession(orderRequiredFetch, undefined, {
      syncAuthHint: true,
      storage,
    })
    assert.deepEqual(res, {
      status: 'order_required',
      message: 'Order Support Chat is available for customers with an order.',
    })
    // Must NOT treat 403 LIVE_CHAT_ORDER_REQUIRED as logout
    assert.equal(readLiveChatAuthHint(storage), true)
    assert.equal(readLiveChatEligibilityHint(storage), false)

    // TokenManager preserves authHint and throws LIVE_CHAT_ORDER_REQUIRED from fetchAuthorized
    const manager = new LiveChatTokenManager({
      fetchImpl: orderRequiredFetch,
      storage,
    })
    const ensured = await manager.ensureSession(true)
    assert.equal(ensured.status, 'order_required')
    assert.equal(readLiveChatAuthHint(storage), true)
    assert.equal(readLiveChatEligibilityHint(storage), false)
    await assert.rejects(
      () => manager.fetchAuthorized('/bootstrap'),
      (err: unknown) =>
        err instanceof LiveChatApiError &&
        err.status === 403 &&
        err.code === 'LIVE_CHAT_ORDER_REQUIRED'
    )

    // Generic 403 remains forbidden
    const generic403Fetch: typeof fetch = async () =>
      new Response(JSON.stringify({ code: 'ACCOUNT_SUSPENDED' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    assert.deepEqual(
      await requestChatSession(generic403Fetch, undefined, { storage }),
      { status: 'forbidden' }
    )

    // 401 still clears authHint and returns unauthenticated
    const unauth401Fetch: typeof fetch = async () =>
      new Response(JSON.stringify({ code: 'UNAUTHORIZED' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    assert.deepEqual(
      await requestChatSession(unauth401Fetch, undefined, {
        syncAuthHint: true,
        storage,
      }),
      { status: 'unauthenticated' }
    )
    assert.equal(readLiveChatAuthHint(storage), false)
    assert.equal(readLiveChatEligibilityHint(storage), null)
  })

  it('forwards only emitted guest event IDs and still navigates if the temporary helper throws', () => {
    const sent: unknown[] = []
    let emitted: { event_id: string } | null = null
    const { ContactChannelMenuPanel, entries, guarded, contacts, behaviors, setState } =
      loadContactChannelMenuPanel(() => emitted, input => {
        sent.push(input)
        throw new Error('Pixel blocked')
      })
    for (const placement of ['floating_contact_widget', 'mobile_chat_drawer', 'pdp_custom_cta', 'high_custom_story_player']) {
      let navigations = 0
      const render = () => renderToStaticMarkup(React.createElement(ContactChannelMenuPanel, {
        id: 'panel', pageType: 'product', trackingPlacement: placement, testIdPrefix: 'test',
        onNavigateLinkClick: () => { navigations++ },
      }))
      setState(true, null)
      render()
      const guest = entries.get('test-signin-live-chat')!
      guest.ref!({})
      const capture = guarded.pop()!
      emitted = { event_id: 'capture-id' }
      capture()
      emitted = null
      guest.onClick()
      capture()
      guest.onClick()
      assert.deepEqual(sent.splice(0), [{ eventId: 'capture-id', placement }])
      emitted = { event_id: 'fallback-id' }
      guest.onClick()
      assert.deepEqual(sent.splice(0), [{ eventId: 'fallback-id', placement }])
      assert.equal(navigations, 3)
      assert.deepEqual([contacts, behaviors], [[], []])
      setState(true, { enabled: true, isAuthenticated: true, openLiveChat() {}, preloadLiveChat() {} })
      render()
      entries.get('test-channel-live-chat')!.onClick()
      assert.deepEqual(sent, [])
      contacts.length = behaviors.length = 0
    }
  })

  it('tracks each guest and eligible entry once without blocking navigation or chat on failure', () => {
    const clicks: unknown[] = []
    const { ContactChannelMenuPanel, entries, guarded, setState } = loadContactChannelMenuPanel(click => {
      clicks.push(click)
      throw new Error('analytics unavailable')
    })
    for (const placement of ['floating_contact_widget', 'mobile_chat_drawer', 'pdp_custom_cta', 'high_custom_story_player']) {
      const effects: string[] = []
      const render = () => renderToStaticMarkup(React.createElement(ContactChannelMenuPanel, {
        id: 'panel', pageType: placement, trackingPlacement: placement, testIdPrefix: 'test',
        onNavigateLinkClick: () => effects.push('navigate'),
      }))
      setState(true, null)
      entries.clear()
      render()
      const guest = entries.get('test-signin-live-chat')
      assert.equal(guest?.href, '/account/login?next=%2Faccount%2Fmessages')
      guest.ref?.({})
      assert.equal(guarded.length, 1)
      guarded.pop()!()
      assert.deepEqual(clicks.splice(0), [{ placement, action: 'order_support_sign_in', method: 'login_page' }])
      assert.equal(effects.length, 0)
      guest.onClick()
      assert.deepEqual(clicks.splice(0), [{ placement, action: 'order_support_sign_in', method: 'login_page' }])
      assert.deepEqual(effects.splice(0), ['navigate'])

      setState(true, {
        availability: 'enabled', enabled: true, isAuthenticated: true,
        openLiveChat: () => effects.push('open'), preloadLiveChat: () => {},
      })
      entries.clear()
      render()
      const chat = entries.get('test-channel-live-chat')
      assert.ok(chat)
      chat.onClick()
      assert.deepEqual(clicks.splice(0), [{ placement, action: 'open_order_support_chat', method: 'in_app_drawer' }])
      assert.deepEqual(effects, ['navigate', 'open'])
    }
  })

  it('records one Contact and drawer behavior per eligible desktop, mobile and PDP click only', () => {
    const { ContactChannelMenuPanel, entries, setState, contacts, behaviors } = loadContactChannelMenuPanel()
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const location = { pathname: '/shop' }
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location } })
    try {
      for (const placement of ['floating_contact_widget', 'mobile_chat_drawer', 'pdp_custom_cta']) {
        location.pathname = placement === 'pdp_custom_cta' ? '/product/ring' : '/shop'
        const render = () => renderToStaticMarkup(React.createElement(ContactChannelMenuPanel, {
          id: 'panel', pageType: 'product', trackingPlacement: placement, testIdPrefix: 'test',
        }))
        setState(true, null)
        assert.doesNotMatch(render(), /live_chat_cta/)
        entries.get('test-signin-live-chat')!.onClick()
        entries.get('test-sms-consent')!.onClick()
        assert.deepEqual([contacts, behaviors], [[], []])
        setState(true, { enabled: true, isAuthenticated: true, openLiveChat() {}, preloadLiveChat() {} })
        assert.match(render(), /data-track-id="live_chat_cta"/)
        const chat = entries.get('test-channel-live-chat')!
        chat.onClick()
        assert.deepEqual(contacts.splice(0), [{ channel: 'live_chat', placement, pageType: 'product',
          productId: undefined, productHandle: undefined }])
        assert.deepEqual(behaviors.splice(0), [{ opensLiveChatDrawer: true, placement, domEvent: undefined }])
        for (const path of ['/sms-consent', '/checkout', '/pay/card', '/payit/card']) {
          location.pathname = path
          chat.onClick()
          assert.deepEqual([contacts, behaviors], [[], []])
        }
      }
    } finally {
      if (previous) Object.defineProperty(globalThis, 'window', previous)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  })

  it('preserves the OrderHelp Chat history link when its tracking throws', () => {
    const { outputText } = ts.transpileModule(readSrc('components/storefront/OrderHelp.tsx'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    })
    const clicks: unknown[] = []
    const guarded = new Map<string, () => void>()
    const links = new Map<string, (event: { preventDefault(): void }) => void>()
    const mocks: Record<string, unknown> = {
      react: { ...React, useState: () => [true, () => {}] },
      'next/link': { default: ({ href, onClick, children, ref }: React.ComponentProps<'a'>) => {
        if (typeof ref === 'function') ref({ href } as HTMLAnchorElement)
        if (href && onClick) links.set(href, onClick as () => void)
        return React.createElement('a', { href }, children)
      } },
      'lucide-react': { Package: 'svg', X: 'svg' },
      './OrderHelp.module.css': { default: {} },
      '@/lib/tracking': {
        registerGuardedLinkClick: (anchor: HTMLAnchorElement, callback: () => void) => guarded.set(anchor.href, callback),
        trackChatHistoryAuthClick(click: unknown) {
          clicks.push(click)
          throw new Error('analytics unavailable')
        },
      },
    }
    const mod = {} as { OrderHelp: React.FC }
    new Function('require', 'exports', 'React', outputText)((id: string) => mocks[id] ?? {}, mod, React)
    const html = renderToStaticMarkup(React.createElement(mod.OrderHelp))
    assert.match(html, /href="\/account\/chat-history">Chat history/)
    const click = links.get('/account/chat-history')
    assert.ok(click)
    assert.equal(guarded.get('/account/chat-history'), click)
    let prevented = false
    click({ preventDefault() { prevented = true } })
    assert.equal(prevented, false)
    assert.deepEqual(clicks, [{ placement: 'order_help_modal', action: 'chat_history_link', method: 'chat_history_page' }])
  })

  it('implements 3-state Message Us & PDP Custom Quote routing in ContactChannelMenuPanel', () => {
    const { ContactChannelMenuPanel, setState } = loadContactChannelMenuPanel()

    // State A: Guest -> 3 direct channels + original Obsidian bottom sign-in button with updated order copy (no "Live Chat")
    setState(true, null)
    const guestHtml = renderToStaticMarkup(
      React.createElement(ContactChannelMenuPanel, {
        id: 'panel-guest',
        pageType: 'floating_contact_widget',
        trackingPlacement: 'floating_contact_widget',
        testIdPrefix: 'floating-contact',
      })
    )
    assert.match(guestHtml, /floating-contact-channel-sms/)
    assert.match(guestHtml, /floating-contact-channel-whatsapp/)
    assert.match(guestHtml, /floating-contact-channel-phone/)
    assert.match(guestHtml, /floating-contact-signin-live-chat/)
    assert.match(guestHtml, /Have an order\? Sign in to track &amp; chat/)
    assert.match(guestHtml, /bg-\[#0B0B0B\]/)
    assert.doesNotMatch(guestHtml, /Live Chat/)
    assert.doesNotMatch(guestHtml, /floating-contact-channel-live-chat/)

    // State B: Logged in, live_chat_eligible === false (0 orders) -> ONLY 3 channels, completely hides chat row & guest prompt
    setState(true, {
      availability: 'order_required',
      enabled: false,
      isAuthenticated: true,
      unreadCount: 5,
      openLiveChat: () => {},
      preloadLiveChat: () => {},
    })
    const zeroOrderHtml = renderToStaticMarkup(
      React.createElement(ContactChannelMenuPanel, {
        id: 'panel-zero-order',
        pageType: 'pdp_custom',
        trackingPlacement: 'pdp_custom_cta',
        testIdPrefix: 'pdp-custom-quote',
        productId: 'prod_1',
        productHandle: 'custom-chain',
      })
    )
    assert.match(zeroOrderHtml, /pdp-custom-quote-channel-sms/)
    assert.match(zeroOrderHtml, /pdp-custom-quote-channel-whatsapp/)
    assert.match(zeroOrderHtml, /pdp-custom-quote-channel-phone/)
    assert.doesNotMatch(zeroOrderHtml, /pdp-custom-quote-channel-live-chat/)
    assert.doesNotMatch(zeroOrderHtml, /pdp-custom-quote-signin-live-chat/)
    assert.doesNotMatch(zeroOrderHtml, /Order Support Chat/)
    assert.doesNotMatch(zeroOrderHtml, /Have an order\?/)

    // State C: Logged in, live_chat_eligible !== false -> white row "Order Support Chat" / "24/7 Support · Order History" + green dot + unread
    setState(true, {
      availability: 'enabled',
      enabled: true,
      isAuthenticated: true,
      unreadCount: 2,
      openLiveChat: () => {},
      preloadLiveChat: () => {},
    })
    const eligibleHtml = renderToStaticMarkup(
      React.createElement(ContactChannelMenuPanel, {
        id: 'panel-eligible',
        pageType: 'floating_contact_widget',
        trackingPlacement: 'floating_contact_widget',
        testIdPrefix: 'floating-contact',
      })
    )
    assert.match(eligibleHtml, /floating-contact-channel-live-chat/)
    assert.match(eligibleHtml, /Order Support Chat/)
    assert.match(eligibleHtml, /24\/7 Support · Order History/)
    assert.match(eligibleHtml, /floating-contact-live-chat-online-dot/)
    assert.match(eligibleHtml, /floating-contact-live-chat-unread/)
    assert.doesNotMatch(eligibleHtml, /floating-contact-signin-live-chat/)
  })

  it('hides Messages nav item in AccountShellFrame when customer.live_chat_eligible === false and shows it otherwise', () => {
    const shellSrc = readSrc('components/account/AccountShell.tsx')
    const { outputText } = ts.transpileModule(shellSrc, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    })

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
      'next/navigation': {
        usePathname: () => '/account',
        useRouter: () => ({ replace: () => {} }),
      },
      'lucide-react': new Proxy(
        {},
        {
          get: () => (props: Record<string, unknown>) =>
            React.createElement('svg', props),
        }
      ),
      '@/lib/account-api': {},
      '@/lib/account-session-guard': {},
      '@/lib/store-api': { subscribeSessionChanges: () => () => {} },
      '@/components/cart/CartProvider': { useCart: () => ({ clearCartLocal: () => {} }) },
      '@/components/live-chat/LiveChatProvider': {
        useOptionalLiveChat: () => ({ enabled: true, unreadCount: 4 }),
      },
      '@/lib/live-chat': { isLiveChatFeatureEnabled: () => true },
      '@/components/layout/PageContainer': {
        PageContainer: ({ children }: { children: React.ReactNode }) =>
          React.createElement('div', null, children),
      },
      '@/components/ui/Alert': { Alert: () => null },
      '@/components/ui/Button': { Button: () => null },
      '@/components/ui/Card': { Card: () => null },
    }

    const mod = {} as {
      AccountShellFrame: React.FC<{
        customer: AccountCustomerProfile
        activeTab: string
        children?: React.ReactNode
      }>
    }
    new Function('require', 'exports', 'React', outputText)(
      (name: string) => mocks[name] ?? {},
      mod,
      React
    )

    const baseCustomer: AccountCustomerProfile = {
      id: 'cust_1091',
      email: 'client@example.test',
      first_name: 'Elena',
      last_name: 'Vance',
      phone: null,
      has_password: true,
      linked_providers: [],
      active_session_count: 1,
      custom_orders_summary: { active_count: 0, pending_review_count: 0 },
    }

    // live_chat_eligible === false -> hides Messages from both desktop & mobile nav and hides unread badge
    const hiddenHtml = renderToStaticMarkup(
      React.createElement(
        mod.AccountShellFrame,
        {
          customer: { ...baseCustomer, live_chat_eligible: false },
          activeTab: 'overview',
        },
        'Content'
      )
    )
    assert.doesNotMatch(hiddenHtml, /href="\/account\/messages"/)
    assert.doesNotMatch(hiddenHtml, /data-account-mobile-nav-key="chat-history"/)
    assert.doesNotMatch(hiddenHtml, /account-sidebar-messages-unread/)

    // live_chat_eligible === true -> shows Messages
    const shownHtml = renderToStaticMarkup(
      React.createElement(
        mod.AccountShellFrame,
        {
          customer: { ...baseCustomer, live_chat_eligible: true },
          activeTab: 'overview',
        },
        'Content'
      )
    )
    assert.match(shownHtml, /href="\/account\/messages"/)
    assert.match(shownHtml, /Messages/)

    // live_chat_eligible omitted -> compatible fallback (shows Messages)
    const fallbackHtml = renderToStaticMarkup(
      React.createElement(
        mod.AccountShellFrame,
        {
          customer: baseCustomer,
          activeTab: 'overview',
        },
        'Content'
      )
    )
    assert.match(fallbackHtml, /href="\/account\/messages"/)
  })

  it('renders Haute Atelier pre-sales gate card on /account/messages direct visit for 0-order customers with zero backdrop-blur', () => {
    const messagesSrc = readSrc('components/account/AccountMessagesClient.tsx')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(messagesSrc),
      false,
      'AccountMessagesClient must contain zero backdrop-blur'
    )

    const { outputText } = ts.transpileModule(messagesSrc, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    })

    const mocks: Record<string, unknown> = {
      react: React,
      'next/dynamic': { default: () => () => 'Live composer' },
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
      'next/navigation': { useSearchParams: () => new URLSearchParams() },
      'lucide-react': new Proxy({}, { get: () => () => null }),
      '@/components/contact/ContactChannelsProvider': {
        useContactChannels: () => ({ surfaces: { quick: [] }, channels: {} }),
      },
      '@/components/storefront/ContactChannelMenuPanel': {
        ChannelGlyph: () => null,
        getChannelDisplayLabel: (c: { id: string; label: string }) =>
          c.id === 'phone' && c.label === 'Call Us' ? 'Call us' : c.label,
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
      '@/content/pages/contact-config': {
        SITE_CONTACT_CONFIG: {
          whatsapp: {
            id: 'whatsapp',
            label: 'WhatsApp',
            displayValue: '+1 (617) 309-7363',
            href: 'https://wa.me/16173097363',
            external: true,
          },
          imessageSms: {
            id: 'sms',
            label: 'iMessage / SMS',
            displayValue: '+1 (929) 872-7151',
            href: 'sms:+19298727151',
          },
          call: {
            id: 'phone',
            label: 'Call Us',
            displayValue: '+1 (617) 309-7891',
            href: 'tel:+16173097891',
          },
          email: {
            id: 'email',
            label: 'Email Support',
            displayValue: 'support@365d4u.com',
            href: 'mailto:support@365d4u.com',
          },
        },
      },
      '@/lib/contact-channels': {
        getResolvedChannelDefinition: () => null,
      },
      '@/lib/chat-notice': { consumeChatFocus: () => null },
      '@/components/live-chat/LiveChatMessageSkeleton': {
        LiveChatMessageSkeleton: () => null,
      },
      '@/components/live-chat/LiveChatProvider': {
        useOptionalLiveChat: () => ({
          availability: 'order_required',
          enabled: false,
          isAuthenticated: true,
        }),
      },
      '@/lib/live-chat': {
        LiveChatTokenManager: class {},
        isLiveChatFeatureEnabled: () => true,
        parseProductContextFromSearchParams: () => null,
      },
      './AccountShell': {
        AccountShell: ({
          children,
        }: {
          children: (ctx: unknown) => React.ReactNode
        }) =>
          children({
            customer: { id: 'cust_zero', live_chat_eligible: false },
          }),
      },
      './AccountChatHistory': { AccountChatHistory: () => 'Legacy history' },
    }

    const mod = {} as { AccountMessagesClient: React.FC }
    new Function('require', 'exports', 'React', outputText)(
      (name: string) => mocks[name] ?? {},
      mod,
      React
    )

    const html = renderToStaticMarkup(React.createElement(mod.AccountMessagesClient))
    assert.match(html, /data-testid="account-messages-order-gate"/)
    assert.match(html, /Order Support Chat/)
    assert.match(html, /24\/7 Pre-Sales Support/)
    assert.match(html, /Reach our support team directly below\./)
    assert.doesNotMatch(html, /concierge/i)
    assert.match(html, /messages-gate-channel-whatsapp/)
    assert.match(html, /messages-gate-channel-sms/)
    assert.match(html, /messages-gate-channel-phone/)
    assert.match(html, /messages-gate-channel-email/)
    assert.match(html, /support@365d4u\.com/)
    assert.match(html, /messages-gate-browse-cta/)
    assert.match(html, /messages-gate-account-cta/)
    assert.doesNotMatch(html, /Live composer/)
    assert.doesNotMatch(html, /role="alert"/)
  })

  it('keeps Plan B2 NoticeLiveChatDrawer independent of order_required gating in LiveChatProvider', () => {
    const providerSrc = readSrc('components/live-chat/LiveChatProvider.tsx')
    assert.match(
      providerSrc,
      /\{activeNoticeHandoff && !drawerOpen && !onPaymentRoute && !onFullScreenMessagesRoute \? \(\s*<NoticeLiveChatDrawer/
    )
    assert.match(providerSrc, /syncCustomerEligibility/)
    assert.match(providerSrc, /mark_order_required/)
  })

  it('Item 1123: hard-breaks on 403 LIVE_CHAT_ORDER_REQUIRED with zero secondary chat-session retries until re-login or eligible=true', async () => {
    const storage = createMemoryStorage()
    setLiveChatAuthHint(true, storage)

    let chatSessionCalls = 0
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/account/api/chat-session')) {
        chatSessionCalls += 1
        return new Response(
          JSON.stringify({
            code: 'LIVE_CHAT_ORDER_REQUIRED',
            message: 'Order Support Chat requires an order.',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }

    const manager = new LiveChatTokenManager({
      fetchImpl: mockFetch,
      storage,
    })

    let listenerCalls = 0
    const unsub = manager.subscribeOrderRequired(() => {
      listenerCalls += 1
    })

    // First call hits /account/api/chat-session once and trips the circuit breaker.
    const first = await manager.ensureSession(false)
    assert.equal(first.status, 'order_required')
    assert.equal(chatSessionCalls, 1)
    assert.equal(listenerCalls, 1)
    assert.equal(manager.isOrderRequiredTripped, true)
    assert.equal(readLiveChatAuthHint(storage), true)
    assert.equal(readLiveChatEligibilityHint(storage), false)

    // Subsequent ensureSession(false), ensureSession(true), fetchAuthorized, and SSE stream
    // MUST short-circuit locally with ZERO additional network calls.
    const second = await manager.ensureSession(false)
    assert.equal(second.status, 'order_required')
    const forced = await manager.ensureSession(true)
    assert.equal(forced.status, 'order_required')

    await assert.rejects(
      () => manager.fetchAuthorized('/bootstrap'),
      (err: unknown) => isLiveChatOrderRequiredError(err)
    )

    const ac = new AbortController()
    await assert.rejects(
      () =>
        consumeChatEventStream(manager, {
          surface: 'site',
          signal: ac.signal,
          onEvent: () => {},
        }),
      (err: unknown) => isLiveChatOrderRequiredError(err)
    )

    assert.equal(
      chatSessionCalls,
      1,
      'Must make zero secondary chat-session requests after 403 LIVE_CHAT_ORDER_REQUIRED'
    )

    // A brand-new TokenManager sharing the same storage with eligibilityHint=false also makes 0 calls.
    const secondTabManager = new LiveChatTokenManager({
      fetchImpl: mockFetch,
      storage,
    })
    assert.equal(secondTabManager.isOrderRequiredTripped, true)
    const tab2Res = await secondTabManager.ensureSession(false)
    assert.equal(tab2Res.status, 'order_required')
    assert.equal(chatSessionCalls, 1)

    // Clearing the session (logout/re-login) or explicitly resetting on eligible=true unlocks the breaker.
    manager.clear()
    assert.equal(manager.isOrderRequiredTripped, false)
    assert.equal(readLiveChatEligibilityHint(storage), null)

    // Re-trip and verify explicit resetOrderRequired + eligibilityHint=true unlocks.
    await manager.ensureSession(false)
    assert.equal(chatSessionCalls, 2)
    assert.equal(manager.isOrderRequiredTripped, true)
    setLiveChatEligibilityHint(true, storage)
    manager.resetOrderRequired()
    assert.equal(manager.isOrderRequiredTripped, false)

    unsub()
  })

  it('Item 1123: trips breaker when an already-open tab refreshes an expired JWT (401) and receives 403 LIVE_CHAT_ORDER_REQUIRED', async () => {
    const storage = createMemoryStorage()
    setLiveChatAuthHint(true, storage)

    let sessionCallCount = 0
    let streamCallCount = 0
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/account/api/chat-session')) {
        sessionCallCount += 1
        if (sessionCallCount === 1) {
          // Tab opened before order gate was enabled: receives a valid token.
          return new Response(
            JSON.stringify({
              enabled: true,
              token: 'jwt_before_gate',
              expires_at: new Date(Date.now() + 300_000).toISOString(),
              chat_api_base_url: 'https://chat.365d4u.com',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        // Order gate is now active on backend.
        return new Response(
          JSON.stringify({ code: 'LIVE_CHAT_ORDER_REQUIRED' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.includes('/v1/chat/stream')) {
        streamCallCount += 1
        // Old JWT expired -> 401 triggers refresh in fetchAuthorized.
        return new Response(JSON.stringify({ code: 'UNAUTHORIZED' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const manager = new LiveChatTokenManager({ fetchImpl: mockFetch, storage })
    let trippedCount = 0
    manager.subscribeOrderRequired(() => {
      trippedCount += 1
    })

    // Initial connect succeeds before gate
    const init = await manager.ensureSession(false)
    assert.equal(init.status, 'enabled')
    assert.equal(sessionCallCount, 1)

    // Token expires -> /v1/chat/stream returns 401 -> refresh hits 403 LIVE_CHAT_ORDER_REQUIRED
    await assert.rejects(
      () => manager.fetchAuthorized('/stream'),
      (err: unknown) => isLiveChatOrderRequiredError(err)
    )
    assert.equal(streamCallCount, 1)
    assert.equal(sessionCallCount, 2)
    assert.equal(trippedCount, 1)
    assert.equal(manager.isOrderRequiredTripped, true)

    // Any further retry attempts produce ZERO network calls
    await assert.rejects(
      () => manager.fetchAuthorized('/stream'),
      (err: unknown) => isLiveChatOrderRequiredError(err)
    )
    await assert.rejects(
      () => manager.fetchAuthorized('/bootstrap'),
      (err: unknown) => isLiveChatOrderRequiredError(err)
    )
    assert.equal(sessionCallCount, 2)
    assert.equal(streamCallCount, 1)
  })

  it('Item 1123: LiveChatProvider and useOmniChat stop SSE reconnect, 5s polling, and visibility/pageshow retries on 403 LIVE_CHAT_ORDER_REQUIRED', () => {
    const providerSrc = readSrc('components/live-chat/LiveChatProvider.tsx')
    assert.match(providerSrc, /tokenManager\.subscribeOrderRequired/)
    assert.match(providerSrc, /isLiveChatOrderRequiredError\(err\)/)
    assert.match(providerSrc, /tokenManager\.isOrderRequiredTripped/)
    assert.match(providerSrc, /tokenManager\.resetOrderRequired\(\)/)

    const hookSrc = readSrc('hooks/useOmniChat.ts')
    assert.match(hookSrc, /isLiveChatOrderRequiredError\(err\)/)
    assert.match(hookSrc, /tokenManager\.isOrderRequiredTripped/)
    assert.match(hookSrc, /stopPolling\(\)/)
  })
})
