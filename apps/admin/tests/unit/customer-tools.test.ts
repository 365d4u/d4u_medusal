import { canPreviewUnifiedOrders } from '@d4u/contracts/customer-tools'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  buildStorefrontPreviewNavigateMessage,
  DEFAULT_PRODUCTION_STOREFRONT_ORIGIN,
  defaultPreviewRouteForAccess,
  formatAuthorizedOrderKindsScope,
  formatStorefrontPreviewRouteLabel,
  formatStorefrontPreviewSectionsScope,
  isValidPreviewHandshakeNonce,
  isValidSyncedStorefrontPath,
  parseStorefrontPreviewAckMessage,
  parseStorefrontPreviewExpiredMessage,
  parseStorefrontPreviewReadyMessage,
  parseStorefrontPreviewRouteMessage,
  resolveStorefrontDisplayOrigin,
  resolveStorefrontPreviewTarget,
  STOREFRONT_PREVIEW_MESSAGE_TYPES,
} from '../../src/lib/storefront-preview-handshake.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(THIS_DIR, '../../src')

test('proxy guard allows ONLY exact customer-tools/search and customer-tools/preview-codes', () => {
  const searchOk = validateAdminProxySegments(['customer-tools', 'search'])
  assert.equal(searchOk.ok, true)
  if (searchOk.ok) {
    assert.equal(searchOk.prefix, 'customer-tools')
    assert.equal(searchOk.adminPath, '/admin/customer-tools/search')
  }

  const codeOk = validateAdminProxySegments(['customer-tools', 'preview-codes'])
  assert.equal(codeOk.ok, true)
  if (codeOk.ok) {
    assert.equal(codeOk.prefix, 'customer-tools')
    assert.equal(codeOk.adminPath, '/admin/customer-tools/preview-codes')
  }

  for (const blocked of [
    ['customer-tools'],
    ['customer-tools', 'other'],
    ['customer-tools', 'search', 'extra'],
    ['customer-tools', 'preview-codes', '123'],
    ['customer-tools', '..'],
  ]) {
    const res = validateAdminProxySegments(blocked)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(blocked)} to be rejected`)
  }
})

test('storefront preview handshake enforces exact origin, exact source, and valid nonce', () => {
  const target = resolveStorefrontPreviewTarget('https://www.365d4u.com/shop?foo=bar')
  assert.equal(target.origin, DEFAULT_PRODUCTION_STOREFRONT_ORIGIN)
  assert.equal(target.entryUrl, 'https://www.365d4u.com/account/preview-orders')

  const localTarget = resolveStorefrontPreviewTarget('http://127.0.0.1:3001/')
  assert.equal(localTarget.origin, 'http://127.0.0.1:3001')
  assert.equal(localTarget.entryUrl, 'http://127.0.0.1:3001/account/preview-orders')

  const validNonce = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6'
  assert.equal(isValidPreviewHandshakeNonce(validNonce), true)
  assert.equal(isValidPreviewHandshakeNonce('short'), false)
  assert.equal(isValidPreviewHandshakeNonce('bad space nonce 1234567890'), false)

  const frameWin = {} as MessageEventSource
  const otherWin = {} as MessageEventSource

  // Ready accepted only when origin, source, type, and nonce all match
  assert.deepEqual(
    parseStorefrontPreviewReadyMessage(
      {
        origin: 'https://www.365d4u.com',
        source: frameWin,
        data: { type: STOREFRONT_PREVIEW_MESSAGE_TYPES.READY, nonce: validNonce },
      },
      'https://www.365d4u.com',
      frameWin
    ),
    { nonce: validNonce }
  )
  assert.equal(
    parseStorefrontPreviewReadyMessage(
      {
        origin: 'https://evil.example.com',
        source: frameWin,
        data: { type: STOREFRONT_PREVIEW_MESSAGE_TYPES.READY, nonce: validNonce },
      },
      'https://www.365d4u.com',
      frameWin
    ),
    null
  )
  assert.equal(
    parseStorefrontPreviewReadyMessage(
      {
        origin: 'https://www.365d4u.com',
        source: otherWin,
        data: { type: STOREFRONT_PREVIEW_MESSAGE_TYPES.READY, nonce: validNonce },
      },
      'https://www.365d4u.com',
      frameWin
    ),
    null
  )

  // Ack requires matching nonce
  assert.equal(
    parseStorefrontPreviewAckMessage(
      {
        origin: 'https://www.365d4u.com',
        source: frameWin,
        data: { type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ACK, nonce: validNonce },
      },
      'https://www.365d4u.com',
      frameWin,
      validNonce
    ),
    true
  )
  assert.equal(
    parseStorefrontPreviewAckMessage(
      {
        origin: 'https://www.365d4u.com',
        source: frameWin,
        data: { type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ACK, nonce: 'different_nonce_1234567890' },
      },
      'https://www.365d4u.com',
      frameWin,
      validNonce
    ),
    false
  )

  // Expired message validation
  assert.deepEqual(
    parseStorefrontPreviewExpiredMessage(
      {
        origin: 'https://www.365d4u.com',
        source: frameWin,
        data: { type: STOREFRONT_PREVIEW_MESSAGE_TYPES.EXPIRED, reason: 'expired' },
      },
      'https://www.365d4u.com',
      frameWin
    ),
    { reason: 'expired' }
  )
  assert.equal(
    parseStorefrontPreviewExpiredMessage(
      {
        origin: 'https://evil.example.com',
        source: frameWin,
        data: { type: STOREFRONT_PREVIEW_MESSAGE_TYPES.EXPIRED, reason: 'expired' },
      },
      'https://www.365d4u.com',
      frameWin
    ),
    null
  )

  // Scope formatting
  assert.equal(
    formatAuthorizedOrderKindsScope(['standard', 'custom', 'invoice'], 'zh-CN'),
    '标品 / 定制 / 账单'
  )
  assert.equal(
    formatAuthorizedOrderKindsScope(['standard', 'invoice'], 'en'),
    'Standard / Invoices'
  )

  // Route sync & bidirectional navigate helpers (Item 462)
  const validViewId = 'V'.repeat(43)
  assert.deepEqual(
    parseStorefrontPreviewRouteMessage(
      {
        origin: 'https://www.365d4u.com',
        source: frameWin,
        data: {
          type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE,
          nonce: validNonce,
          viewId: validViewId,
          routeKind: 'studio-detail',
          storefrontPath: '/account/custom-orders/studio/365D-2026%2001',
          allowedStudioOrders: true,
        },
      },
      'https://www.365d4u.com',
      frameWin,
      validNonce
    ),
    {
      viewId: validViewId,
      routeKind: 'studio-detail',
      storefrontPath: '/account/custom-orders/studio/365D-2026%2001',
      allowedStudioOrders: true,
    }
  )

  assert.deepEqual(
    parseStorefrontPreviewRouteMessage(
      {
        origin: 'https://www.365d4u.com',
        source: frameWin,
        data: {
          type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE,
          nonce: validNonce,
          viewId: validViewId,
          routeKind: 'messages',
          storefrontPath: '/account/messages',
          allowedStudioOrders: true,
          allowedChatHistory: true,
        },
      },
      'https://www.365d4u.com',
      frameWin,
      validNonce
    ),
    {
      viewId: validViewId,
      routeKind: 'messages',
      storefrontPath: '/account/messages',
      allowedStudioOrders: true,
      allowedChatHistory: true,
    }
  )

  // Backward compatibility: legacy chat-history route messages remain accepted
  assert.deepEqual(
    parseStorefrontPreviewRouteMessage(
      {
        origin: 'https://www.365d4u.com',
        source: frameWin,
        data: {
          type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE,
          nonce: validNonce,
          viewId: validViewId,
          routeKind: 'chat-history',
          storefrontPath: '/account/chat-history',
          allowedStudioOrders: true,
          allowedChatHistory: true,
        },
      },
      'https://www.365d4u.com',
      frameWin,
      validNonce
    ),
    {
      viewId: validViewId,
      routeKind: 'chat-history',
      storefrontPath: '/account/chat-history',
      allowedStudioOrders: true,
      allowedChatHistory: true,
    }
  )

  // Reject mismatched origin, nonce, viewId, or spoofed/query storefrontPath
  for (const badRouteData of [
    {
      type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE,
      nonce: 'wrong_nonce_1234567890',
      viewId: validViewId,
      routeKind: 'products',
      storefrontPath: '/account/products',
    },
    {
      type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE,
      nonce: validNonce,
      viewId: 'Z'.repeat(43),
      routeKind: 'products',
      storefrontPath: '/account/products',
    },
    {
      type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE,
      nonce: validNonce,
      viewId: validViewId,
      routeKind: 'products',
      storefrontPath: '/account/orders',
    },
    {
      type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE,
      nonce: validNonce,
      viewId: validViewId,
      routeKind: 'messages',
      storefrontPath: '/account/messages?thread=abc',
    },
    {
      type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE,
      nonce: validNonce,
      viewId: validViewId,
      routeKind: 'chat-history',
      storefrontPath: '/account/chat-history?thread=abc',
    },
    {
      type: STOREFRONT_PREVIEW_MESSAGE_TYPES.ROUTE,
      nonce: validNonce,
      viewId: validViewId,
      routeKind: 'studio-detail',
      storefrontPath: '/account/custom-orders/studio/365D-1?evil=1',
    },
  ]) {
    assert.equal(
      parseStorefrontPreviewRouteMessage(
        {
          origin: 'https://www.365d4u.com',
          source: frameWin,
          data: badRouteData,
        },
        'https://www.365d4u.com',
        frameWin,
        validNonce,
        validViewId
      ),
      null
    )
  }

  assert.equal(isValidSyncedStorefrontPath('products', '/account/products'), true)
  assert.equal(isValidSyncedStorefrontPath('orders', '/account/orders'), true)
  assert.equal(isValidSyncedStorefrontPath('messages', '/account/messages'), true)
  assert.equal(isValidSyncedStorefrontPath('messages', '/account/messages/extra'), false)
  assert.equal(isValidSyncedStorefrontPath('chat-history', '/account/messages'), true)
  assert.equal(isValidSyncedStorefrontPath('chat-history', '/account/chat-history'), true)
  assert.equal(isValidSyncedStorefrontPath('chat-history', '/account/chat-history/extra'), false)
  assert.equal(isValidSyncedStorefrontPath('custom-orders', '/account/custom-orders'), true)
  assert.equal(isValidSyncedStorefrontPath('custom-detail', '/account/custom-orders/co_123'), true)
  assert.equal(
    isValidSyncedStorefrontPath('studio-detail', '/account/custom-orders/studio/365D-901'),
    true
  )
  assert.equal(
    isValidSyncedStorefrontPath('studio-detail', '/account/custom-orders/studio/bad_lower'),
    false
  )

  assert.equal(
    resolveStorefrontDisplayOrigin('http://127.0.0.1:3001'),
    DEFAULT_PRODUCTION_STOREFRONT_ORIGIN
  )
  assert.equal(
    resolveStorefrontDisplayOrigin('https://www.365d4u.com'),
    'https://www.365d4u.com'
  )
  assert.equal(canPreviewUnifiedOrders(['standard'], false), true)
  assert.equal(canPreviewUnifiedOrders(['custom'], true), true)
  assert.equal(canPreviewUnifiedOrders(['custom']), false)
  assert.equal(canPreviewUnifiedOrders(['invoice'], true), false)
  assert.equal(isValidSyncedStorefrontPath('orders', '/account/orders/ORD_1'), true)
  assert.equal(isValidSyncedStorefrontPath('orders', '/account/orders/ORD_1/extra'), false)
  assert.deepEqual(defaultPreviewRouteForAccess(true), {
    routeKind: 'orders',
    storefrontPath: '/account/orders',
  })
  assert.deepEqual(defaultPreviewRouteForAccess(false, true), {
    routeKind: 'messages',
    storefrontPath: '/account/messages',
  })
  assert.deepEqual(defaultPreviewRouteForAccess(false, false), {
    routeKind: 'orders',
    storefrontPath: '/account/orders',
  })
  assert.equal(
    formatStorefrontPreviewRouteLabel('products', 'zh-CN'),
    '个人中心 → Product Orders'
  )
  assert.equal(
    formatStorefrontPreviewRouteLabel('studio-detail', 'zh-CN'),
    '产品订单详情'
  )
  assert.equal(
    formatStorefrontPreviewRouteLabel('orders', 'zh-CN'),
    '个人中心 → Product Orders'
  )
  assert.equal(
    formatStorefrontPreviewRouteLabel('messages', 'zh-CN'),
    '个人中心 → Messages'
  )
  assert.equal(
    formatStorefrontPreviewRouteLabel('messages', 'en'),
    'Account → Messages'
  )
  assert.equal(
    formatStorefrontPreviewRouteLabel('chat-history', 'zh-CN'),
    '个人中心 → Messages'
  )
  assert.equal(
    formatStorefrontPreviewRouteLabel('chat-history', 'en'),
    'Account → Messages'
  )
  assert.equal(
    formatStorefrontPreviewSectionsScope({
      allowedUnifiedOrders: true,
      allowedChatHistory: true,
    }),
    'Product Orders / Messages'
  )
  assert.equal(
    formatStorefrontPreviewSectionsScope({
      allowedUnifiedOrders: true,
      allowedChatHistory: false,
    }),
    'Product Orders'
  )
  assert.equal(
    formatStorefrontPreviewSectionsScope({
      allowedUnifiedOrders: false,
      allowedChatHistory: true,
    }),
    'Messages'
  )
  assert.equal(
    formatStorefrontPreviewSectionsScope({
      allowedUnifiedOrders: false,
      allowedChatHistory: false,
    }),
    ''
  )
  assert.deepEqual(
    buildStorefrontPreviewNavigateMessage({
      nonce: validNonce,
      viewId: validViewId,
      target: 'orders',
    }),
    {
      type: STOREFRONT_PREVIEW_MESSAGE_TYPES.NAVIGATE,
      nonce: validNonce,
      viewId: validViewId,
      target: 'orders',
    }
  )
  assert.deepEqual(
    buildStorefrontPreviewNavigateMessage({
      nonce: validNonce,
      viewId: validViewId,
      target: 'messages',
    }),
    {
      type: STOREFRONT_PREVIEW_MESSAGE_TYPES.NAVIGATE,
      nonce: validNonce,
      viewId: validViewId,
      target: 'messages',
    }
  )
  assert.deepEqual(
    buildStorefrontPreviewNavigateMessage({
      nonce: validNonce,
      viewId: validViewId,
      target: 'chat-history',
    }),
    {
      type: STOREFRONT_PREVIEW_MESSAGE_TYPES.NAVIGATE,
      nonce: validNonce,
      viewId: validViewId,
      target: 'chat-history',
    }
  )
})

test('Admin customer search & preview dialog enforce Customer View rename, Chat History gating, sandbox, zero backdrop-blur, zero jargon, and 0 /invoices routes', () => {
  const dialogSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/customers/storefront-orders-dialog.tsx'),
    'utf8'
  )
  const customersPageSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/customers/page.tsx'),
    'utf8'
  )

  assert.equal(
    dialogSrc.includes('sandbox="allow-scripts allow-same-origin"'),
    true,
    'Preview iframe must use strict sandbox="allow-scripts allow-same-origin"'
  )
  assert.equal(dialogSrc.includes('allow-forms'), false)
  assert.equal(dialogSrc.includes('allow-popups'), false)
  assert.equal(dialogSrc.includes('allow-top-navigation'), false)
  assert.equal(dialogSrc.includes('referrerPolicy="no-referrer"'), true)

  for (const [name, src] of [
    ['storefront-orders-dialog.tsx', dialogSrc],
    ['customers/page.tsx', customersPageSrc],
  ] as const) {
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(src),
      false,
      `${name} must not contain backdrop-blur/backdrop-filter`
    )
    assert.equal(
      /HttpOnly|\bRedis\b|\bJWT\b|\bBFF\b/i.test(src),
      false,
      `${name} must not contain developer jargon`
    )
    assert.equal(
      src.includes('前台订单视角'),
      false,
      `${name} must rename all 前台订单视角 copy to 前台客户视角`
    )
  }

  assert.equal(customersPageSrc.includes('搜索邮箱、姓名、电话、#订单号或 CO 单号'), true)
  assert.equal(customersPageSrc.includes('可见订单数'), true)
  assert.equal(customersPageSrc.includes('前台客户视角'), true)
  assert.equal(customersPageSrc.includes('res.allowed_chat_history === true'), true)
  assert.equal(customersPageSrc.includes('360° 档案'), true)
  assert.equal(dialogSrc.includes('前台客户视角'), true)
  assert.equal(dialogSrc.includes('res.allowed_chat_history === true'), true)
  assert.equal(dialogSrc.includes('preview-locator-bar'), true)
  assert.equal(dialogSrc.includes('preview-switch-products'), false)
  assert.equal(dialogSrc.includes('Product Orders'), true)
  assert.equal(dialogSrc.includes('preview-switch-orders'), true)
  assert.equal(dialogSrc.includes('All Orders'), false)
  assert.equal(dialogSrc.includes('/account/orders'), true)
  assert.equal(dialogSrc.includes('preview-switch-chat-history'), true)
  assert.equal(dialogSrc.includes('/account/messages'), true)
  assert.equal(dialogSrc.includes('Messages'), true)
  assert.equal(dialogSrc.includes('Chat History'), false)
  assert.equal(dialogSrc.includes('/account/chat-history'), false)

  // Confirm 0 /invoices routes in Admin App Router
  assert.equal(existsSync(path.join(ADMIN_SRC, 'app/(console)/invoices')), false)
  assert.equal(existsSync(path.join(ADMIN_SRC, 'app/invoices')), false)
})
