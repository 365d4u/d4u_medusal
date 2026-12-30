import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

test('account messages renders legacy history only after an explicit disabled response', () => {
  const source = readFileSync(new URL('../src/components/account/AccountMessagesClient.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  })
  let availability: string | null = null
  let flagEnabled = true
  const mocks: Record<string, unknown> = {
    react: React,
    'next/dynamic': { default: () => () => 'Live composer' },
    'next/link': {
      default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
        React.createElement('a', { href, ...rest }, children),
    },
    'next/navigation': { useSearchParams: () => new URLSearchParams() },
    'lucide-react': new Proxy({}, { get: () => () => null }),
    '@/components/contact/ContactChannelsProvider': {
      useContactChannels: () => ({ surfaces: { quick: [] }, channels: {} }),
    },
    '@/components/storefront/ContactChannelMenuPanel': {
      ChannelGlyph: () => null,
      getChannelDisplayLabel: (c: { label: string }) => c.label,
    },
    '@/components/tracking/TrackedContactLink': {
      TrackedContactLink: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
        React.createElement('a', { href, ...rest }, children),
    },
    '@/content/pages/contact-config': {
      SITE_CONTACT_CONFIG: {
        whatsapp: { id: 'whatsapp', label: 'WhatsApp', displayValue: '+1 (617) 309-7363', href: 'https://wa.me/16173097363', external: true },
        imessageSms: { id: 'sms', label: 'iMessage / SMS', displayValue: '+1 (929) 872-7151', href: 'sms:+19298727151' },
        call: { id: 'phone', label: 'Call Us', displayValue: '+1 (617) 309-7891', href: 'tel:+16173097891' },
        email: { id: 'email', label: 'Email Support', displayValue: 'support@365d4u.com', href: 'mailto:support@365d4u.com' },
      },
    },
    '@/lib/contact-channels': {
      getResolvedChannelDefinition: () => null,
    },
    '@/lib/chat-notice': {
      consumeChatFocus: () => null,
    },
    '@/components/live-chat/LiveChatMessageSkeleton': { LiveChatMessageSkeleton: () => null },
    '@/components/live-chat/LiveChatProvider': {
      useOptionalLiveChat: () => availability && { availability, enabled: availability === 'enabled' },
    },
    '@/lib/live-chat': {
      LiveChatTokenManager: class {},
      isLiveChatFeatureEnabled: () => flagEnabled,
      parseProductContextFromSearchParams: () => null,
    },
    './AccountShell': { AccountShell: ({ children }: { children: (ctx: unknown) => React.ReactNode }) =>
      children({ customer: { id: 'new' } }) },
    './AccountChatHistory': { AccountChatHistory: () => 'Legacy history' },
  }
  const exports = {} as { AccountMessagesClient: React.FC }
  new Function('require', 'exports', 'React', outputText)((name: string) => mocks[name], exports, React)
  const render = (state: string | null, featureFlag = true) => {
    flagEnabled = featureFlag
    availability = state
    return renderToStaticMarkup(React.createElement(exports.AccountMessagesClient))
  }
  // When NEXT_PUBLIC_LIVE_CHAT_ENABLED is false (default), ALWAYS falls back to Legacy history without mounting Live composer
  for (const state of [null, 'idle', 'loading', 'guest', 'forbidden', 'unavailable', 'enabled', 'disabled']) {
    assert.match(render(state, false), /Legacy history/)
    assert.doesNotMatch(render(state, false), /Live composer/)
  }
  // When NEXT_PUBLIC_LIVE_CHAT_ENABLED is 'true', preserves full availability state machine
  for (const state of [null, 'idle', 'loading', 'guest', 'forbidden', 'unavailable', 'enabled']) {
    assert.doesNotMatch(render(state, true), /Legacy history/)
  }
  assert.match(render('disabled', true), /Legacy history/)
  assert.match(render('unavailable', true), /Try again/)
  assert.match(render('forbidden', true), /Chat is unavailable for this account/)
  assert.match(render('guest', true), /Sign in/)
  assert.match(render('enabled', true), /Live composer/)
})

test('an empty conversation has a writable composer on the account page and in the drawer', () => {
  const source = readFileSync(new URL('../src/components/live-chat/OmniLiveChat.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  })
  const mocks: Record<string, unknown> = {
    react: React,
    'next/link': { default: ({ children }: { children: React.ReactNode }) => children },
    'next/navigation': { useRouter: () => ({}), usePathname: () => '/account/messages' },
    'lucide-react': new Proxy({}, { get: () => () => null }),
    '@/components/contact/ContactChannelsProvider': { useContactChannels: () => ({ surfaces: { quick: [] } }) },
    '@/components/layout/BrandLogo': { BRAND_LOGO_INTRINSIC_SIZE: { width: 12, height: 12 } },
    '@/components/live-chat/ChatEmojiPicker': { ChatEmojiPicker: () => null },
    '@/components/live-chat/ChatIcons': new Proxy({}, { get: () => () => null }),
    '@/components/live-chat/LiveChatMessageSkeleton': { LiveChatMessageSkeleton: () => null },
    '@/components/live-chat/LiveChatProvider': { useOptionalLiveChat: () => null },
    '@/lib/site-assets': { SITE_BRAND_ASSETS: { logoLight: '/logo.png' } },
    '@/lib/store-api': { subscribeSessionChanges: () => () => {} },
    '@/lib/live-chat': {
      CHAT_VIDEO_BOX_HEIGHT: 152,
      CHAT_VIDEO_BOX_WIDTH: 232,
      DEFAULT_EDIT_RECALL_CONFIG: { enabled: false, editWindowSeconds: 900, recallWindowSeconds: 120, maxEditChars: 2000 },
      DEFAULT_VIRTUAL_OVERSCAN: 6,
      DEFAULT_VIRTUAL_VIEWPORT_HEIGHT: 600,
      LIVE_CHAT_FILE_INPUT_ACCEPT:
        'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm',
      buildChatRowLayoutMetas: () => [],
      canEditChatMessage: () => false,
      canRecallChatMessage: () => false,
      clearChatMediaUrlCache: () => {},
      clearChatPlaybackUrlCache: () => {},
      computeChatImageBox: () => ({ width: 216, height: 162 }),
      computeScrollTopForIndex: () => 0,
      computeVirtualWindow: () => ({
        totalHeight: 0,
        offsets: [],
        heights: [],
        startIndex: 0,
        endIndex: -1,
        topSpacerHeight: 0,
        bottomSpacerHeight: 0,
      }),
      estimateChatRowHeight: () => 64,
      extractCustomerMonogram: () => 'A',
      formatChatFileSize: () => '',
      getCachedChatMediaUrl: () => null,
      getCachedChatPlaybackUrl: () => null,
      invalidateCachedChatPlaybackUrl: () => {},
      readCustomerIdentityFromChatToken: () => ({}),
      sanitizeProductContext: () => null,
      formatChannelFilterLabel: String,
      formatChannelHeaderTag: () => null,
      shouldGroupChatMessages: () => false,
    },
    '@/hooks/useOmniChat': { useOmniChat: () => ({
      availableChannels: ['live_chat'], channel: 'all', messages: [], pendingUploads: [], maxAttachments: 5, loading: false,
      editRecall: { enabled: false, editWindowSeconds: 900, recallWindowSeconds: 120, maxEditChars: 2000 },
      markVisibleRead: async () => {},
      editMessage: async () => ({ ok: true }),
      recallMessage: async () => ({ ok: true }),
      resolveMediaUrl: async () => '', resolveVideoPlaybackUrl: async () => ({ url: '', mimeType: 'video/mp4' }),
      retryPendingUpload: async () => {},
    }) },
  }
  const exports = {} as { OmniLiveChat: React.FC<{ variant: string; enabled: boolean }> }
  new Function('require', 'exports', 'React', outputText)((name: string) => mocks[name] ?? {}, exports, React)
  for (const variant of ['page', 'drawer']) {
    const html = renderToStaticMarkup(React.createElement(exports.OmniLiveChat, { variant, enabled: true }))
    assert.match(html, /How can we help today/)
    const input = html.match(/<textarea[^>]+>/)?.[0] ?? ''
    assert.match(input, /live-chat-input/)
    assert.doesNotMatch(input, /disabled|readonly/i)
    assert.match(html, /live-chat-send-btn/)
  }
})
