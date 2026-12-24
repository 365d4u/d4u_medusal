import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  MOBILE_TABBAR_HIDDEN_PREFIXES,
  MOBILE_TABBAR_ITEMS,
  getActiveMobileTabId,
  resolveMobileBottomTabBarVisibility,
  shouldHideFloatingContactOnMobile,
  shouldHideOrderHelpOnMobile,
  shouldShowMobileBottomTabBar,
  shouldSimplifyMobileHeader,
} from '../src/lib/mobile-tabbar.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC_ROOT = path.resolve(__dirname, '../src')

describe('Item 567: Sitewide Non-Payment Mobile Bottom Tab Bar Adaptation', () => {
  it('shows mobile Tab Bar on all non-payment storefront, PDP, and account routes while strictly hiding payment and preview routes', () => {
    const shownRoutes = [
      '/',
      '/shop',
      '/product/moissanite-cuban-chain',
      '/product/custom-pendant/',
      '/product-category/high-custom',
      '/product-category/ready-to-ship',
      '/product-tag/moissanite',
      '/brand/custom365d',
      '/ready-to-ship',
      '/full-custom',
      '/semi-custom',
      '/search',
      '/cart',
      '/customer-says',
      '/share-collection',
      '/timeline',
      '/about',
      '/contact',
      '/faqs',
      '/blog',
      '/custom365d',
      '/privacy-policy',
      '/terms-conditions',
      '/shipping-policy',
      '/refund_returns',
      '/sms-consent',
      '/intellectual-property-rights',
      '/custom-jewelry-process',
      '/account',
      '/account/products',
      '/account/orders',
      '/account/custom-orders',
      '/account/custom-orders/co_123',
      '/account/custom-orders/studio/D4U-2026-01',
      '/account/chat-history',
      '/account/wishlist',
      '/account/addresses',
      '/account/profile',
    ]

    for (const route of shownRoutes) {
      assert.equal(
        shouldShowMobileBottomTabBar(route),
        true,
        `Expected mobile Tab Bar visible on ${route}`
      )
      assert.equal(
        resolveMobileBottomTabBarVisibility(route, route),
        true,
        `Expected dual-source Tab Bar visibility true on ${route}`
      )
    }

    const hiddenRoutes = [
      '',
      null,
      undefined,
      '/checkout',
      '/checkout/',
      '/checkout/return',
      '/checkout/success',
      '/pay',
      '/pay/tok_abc123',
      '/pay/tok_abc123/thank-you',
      '/pay/deposit/custom-pendant',
      '/pay/return',
      '/payit',
      '/payit/42/secret-token',
      '/preview',
      '/preview/landing/drf_123',
      '/preview/category/cpd_123',
      '/preview/other',
      '/account/preview-orders',
      '/account/preview-orders/VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV',
      '/account/checkout-resume',
      '/account/login',
      '/tracking',
      '/_not-found',
    ]

    for (const route of hiddenRoutes) {
      assert.equal(
        shouldShowMobileBottomTabBar(route),
        false,
        `Expected mobile Tab Bar hidden on ${String(route)}`
      )
    }

    // Hidden prefix list guards
    assert.equal(
      MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/product' as never),
      false,
      '/product must not be in MOBILE_TABBAR_HIDDEN_PREFIXES'
    )
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/checkout'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/pay'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/payit'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/preview'))
    assert.ok(MOBILE_TABBAR_HIDDEN_PREFIXES.includes('/account/preview-orders'))

    // Dual-source fallback protection on static 404 for payment & preview routes
    assert.equal(
      resolveMobileBottomTabBarVisibility('/_not-found', '/checkout/bad'),
      false
    )
    assert.equal(
      resolveMobileBottomTabBarVisibility('/_not-found', '/pay/invalid'),
      false
    )
    assert.equal(
      resolveMobileBottomTabBarVisibility('/_not-found', '/payit/99/bad'),
      false
    )
    assert.equal(
      resolveMobileBottomTabBarVisibility('/_not-found', '/preview/category/bad'),
      false
    )
    assert.equal(
      resolveMobileBottomTabBarVisibility('/product/cuban-chain', '/product/cuban-chain'),
      true
    )
  })

  it('matches active Tab accurately across storefront, PDP, cart, and account subpages', () => {
    assert.equal(getActiveMobileTabId('/'), 'home')
    assert.equal(getActiveMobileTabId('/cart'), 'bag')
    assert.equal(getActiveMobileTabId('/cart/'), 'bag')
    assert.equal(getActiveMobileTabId('/account/chat-history'), 'message')
    assert.equal(getActiveMobileTabId('/account/products'), 'orders')
    assert.equal(getActiveMobileTabId('/account/orders'), 'orders')
    assert.equal(getActiveMobileTabId('/account/custom-orders'), 'orders')
    assert.equal(getActiveMobileTabId('/account/custom-orders/co_123'), 'orders')
    assert.equal(
      getActiveMobileTabId('/account/custom-orders/studio/D4U-2026-01'),
      'orders'
    )
    assert.equal(getActiveMobileTabId('/account'), 'me')
    assert.equal(getActiveMobileTabId('/account/wishlist'), 'me')
    assert.equal(getActiveMobileTabId('/account/addresses'), 'me')
    assert.equal(getActiveMobileTabId('/account/profile'), 'me')

    // Non-tab storefront routes show Tab Bar without falsely highlighting a tab
    for (const neutral of [
      '/shop',
      '/product/moissanite-cross',
      '/product-category/high-custom',
      '/search',
      '/customer-says',
      '/share-collection',
      '/privacy-policy',
    ]) {
      assert.equal(getActiveMobileTabId(neutral), null)
    }

    // Hidden payment & preview routes return null
    for (const hidden of [
      '/checkout',
      '/pay/tok_123',
      '/payit/1/tok_123',
      '/preview/landing/drf_1',
    ]) {
      assert.equal(getActiveMobileTabId(hidden), null)
    }
  })

  it('declutters duplicate mobile contact/order-help/header controls on PDP while keeping payment & preview untouched', () => {
    assert.equal(shouldHideFloatingContactOnMobile('/product/cuban-chain'), true)
    assert.equal(shouldHideOrderHelpOnMobile('/product/cuban-chain'), true)
    assert.equal(shouldSimplifyMobileHeader('/product/cuban-chain', undefined, false), true)

    for (const excluded of ['/checkout', '/pay/tok_1', '/payit/1/tok', '/preview/landing/1']) {
      assert.equal(shouldHideFloatingContactOnMobile(excluded), false)
      assert.equal(shouldHideOrderHelpOnMobile(excluded), false)
      assert.equal(shouldSimplifyMobileHeader(excluded, undefined, false), false)
    }
  })

  it('adapts all personal center secondary subpages with hideMobileChrome and mobile safe bottom clearance', () => {
    const accountSubpages = [
      'components/account/AccountWishlistClient.tsx',
      'components/account/AccountAddressesClient.tsx',
      'components/account/AccountProfileClient.tsx',
      'components/account/AccountStandardOrdersClient.tsx',
      'components/account/StudioOrderDetailClient.tsx',
      'components/AccountOrdersClient.tsx',
      'components/OrderDetailClient.tsx',
    ]

    for (const rel of accountSubpages) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      assert.match(
        src,
        /<AccountShell[^>]*hideMobileChrome/,
        `${rel} must pass hideMobileChrome to AccountShell`
      )
      assert.ok(
        src.includes('max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))]'),
        `${rel} must include mobile Tab Bar safe bottom clearance`
      )
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(src),
        false,
        `${rel} must not introduce backdrop-blur`
      )
    }
  })

  it('ensures PDP sticky bar, floating contact dock, cart, and catalog pages clear the mobile Tab Bar with zero backdrop-blur', () => {
    const pdpStickySrc = readFileSync(
      path.join(SRC_ROOT, 'components/pdp/ProductStickyActionBar.tsx'),
      'utf8'
    )
    assert.ok(
      pdpStickySrc.includes(
        'bottom-[calc(71px+max(0.5rem,env(safe-area-inset-bottom,0px)))] md:bottom-0'
      ),
      'ProductStickyActionBar must stack cleanly above MobileBottomTabBar on mobile and keep md:bottom-0 on desktop'
    )
    assert.equal(/backdrop-blur|backdrop-filter/i.test(pdpStickySrc), false)

    const floatingContactSrc = readFileSync(
      path.join(SRC_ROOT, 'components/storefront/FloatingContactWidget.tsx'),
      'utf8'
    )
    assert.ok(
      floatingContactSrc.includes('bottom-[calc(env(safe-area-inset-bottom,0px)+88px)] md:bottom-[84px]'),
      'FloatingContactWidget PDP dock must clear MobileBottomTabBar on mobile'
    )
    assert.ok(
      floatingContactSrc.includes('vh - stickyRect.top'),
      'FloatingContactWidget PDP dock must measure lifted sticky bar top from viewport bottom'
    )
    assert.equal(/backdrop-blur|backdrop-filter/i.test(floatingContactSrc), false)

    for (const rel of [
      'components/cart/CartPageClient.tsx',
      'components/catalog/CatalogBrowseView.tsx',
      'components/catalog/CategoryPageRenderer.tsx',
    ]) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      assert.match(
        src,
        /pb-\[calc\(1(?:0[4-9]|1[0-6])px\+env\(safe-area-inset-bottom,0px\)\)\]/,
        `${rel} must reserve 104px-116px + env(safe-area-inset-bottom) mobile clearance`
      )
      assert.equal(/backdrop-blur|backdrop-filter/i.test(src), false)
    }
  })

  it('aligns mobile Tab Bar 4th tab copy to Orders and Personal Center widescreen navigation to Product Orders', () => {
    const ordersTab = MOBILE_TABBAR_ITEMS.find((item) => item.id === 'orders')
    assert.equal(ordersTab?.label, 'Orders')
    assert.equal(ordersTab?.href, '/account/products')

    const tabBarSrc = readFileSync(
      path.join(SRC_ROOT, 'components/layout/MobileBottomTabBar.tsx'),
      'utf8'
    )
    assert.match(
      tabBarSrc,
      /data-testid="mobile-tab-orders"[\s\S]*?>\s*Orders\s*<\/span>/
    )

    const accountShellSrc = readFileSync(
      path.join(SRC_ROOT, 'components/account/AccountShell.tsx'),
      'utf8'
    )
    assert.match(
      accountShellSrc,
      /key:\s*'products',\s*label:\s*'Product Orders',\s*href:\s*'\/account\/products'/
    )

    const overviewSrc = readFileSync(
      path.join(SRC_ROOT, 'components/account/AccountOverviewClient.tsx'),
      'utf8'
    )
    assert.match(
      overviewSrc,
      /title:\s*'Product Orders',\s*href:\s*'\/account\/products'/
    )
  })
})
