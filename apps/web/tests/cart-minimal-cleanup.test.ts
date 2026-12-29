import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { formatVariantTitleDisplay } from '../src/lib/format.ts'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const WEB_ROOT = resolve(__dirname, '..')

const SAMPLE_CART = {
  id: 'cart_01TEST',
  currency_code: 'usd',
  item_count: 1,
  item_subtotal: '899.00',
  pre_discount_subtotal: '899.00',
  discount_total: '0.00',
  shipping_total: '0.00',
  tax_total: '0.00',
  total: '899.00',
  free_intl_shipping_remaining: '0.00',
  promotions: [],
  shipping_methods: [],
  items: [
    {
      id: 'item_01TEST',
      product_id: 'prod_01TEST',
      product_handle: 'rosary-tennis-necklace',
      product_title: 'Rosary Tennis Necklace',
      variant_id: 'var_01TEST',
      variant_title: '14K White Gold / 20 in',
      variant_sku: 'WP-193970',
      thumbnail: 'https://example.com/rosary.jpg',
      quantity: 1,
      unit_price: '899.00',
      line_total: '899.00',
    },
  ],
}

const iconStub = (props: Record<string, unknown>) => React.createElement('svg', props)

function transpileComponent<T>(relPath: string, mocks: Record<string, unknown>): T {
  const source = readFileSync(join(WEB_ROOT, relPath), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })
  const mod = { exports: {} as T }
  const req = (spec: string) => {
    if (spec in mocks) return mocks[spec]
    throw new Error(`Unexpected import ${spec} in ${relPath}`)
  }
  new Function('require', 'module', 'exports', 'React', outputText)(req, mod, mod.exports, React)
  return mod.exports
}

function makeCommonMocks(capturedDrawerProps?: { current: Record<string, unknown> | null }) {
  return {
    react: React,
    'next/link': {
      default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
        React.createElement('a', { href, ...rest }, children),
    },
    'lucide-react': {
      ArrowRight: iconStub,
      CheckCircle2: iconStub,
      Globe2: iconStub,
      Minus: iconStub,
      Plus: iconStub,
      ShoppingBag: iconStub,
      Tag: iconStub,
      Trash2: iconStub,
      Truck: iconStub,
      X: iconStub,
    },
    '@/components/ui/Drawer': {
      Drawer: ({
        title,
        description,
        children,
        ...rest
      }: {
        title: string
        description?: string
        children?: React.ReactNode
      }) => {
        if (capturedDrawerProps) {
          capturedDrawerProps.current = { title, description, ...rest }
        }
        return React.createElement(
          'div',
          { 'data-testid': 'mock-drawer' },
          React.createElement('h2', null, title),
          description
            ? React.createElement('p', { 'data-testid': 'drawer-description' }, description)
            : null,
          children
        )
      },
    },
    '@/components/ui/Button': {
      Button: ({
        children,
        variant: _v,
        size: _s,
        fullWidth: _fw,
        ...rest
      }: {
        children?: React.ReactNode
        variant?: string
        size?: string
        fullWidth?: boolean
      }) => React.createElement('button', rest, children),
      ButtonLink: ({
        href,
        children,
        variant: _v,
        size: _s,
        fullWidth: _fw,
        prefetch: _p,
        ...rest
      }: {
        href: string
        children?: React.ReactNode
        variant?: string
        size?: string
        fullWidth?: boolean
        prefetch?: boolean
      }) => React.createElement('a', { href, ...rest }, children),
    },
    '@/components/ui/Alert': {
      Alert: ({ children }: { children?: React.ReactNode }) =>
        React.createElement('div', { role: 'alert' }, children),
    },
    '@/components/ui/Card': {
      Card: ({
        children,
        padding: _p,
        ...rest
      }: {
        children?: React.ReactNode
        padding?: string
      }) => React.createElement('div', rest, children),
    },
    '@/components/layout/PageContainer': {
      PageContainer: ({
        children,
        width: _w,
        ...rest
      }: {
        children?: React.ReactNode
        width?: string
      }) => React.createElement('div', rest, children),
    },
    '@/components/storefront/SafeMediaImage': {
      SafeMediaImage: ({ src, alt }: { src?: string | null; alt: string }) =>
        React.createElement('img', { src: src ?? '', alt }),
    },
    '@/lib/format': {
      formatMajorDecimalCurrency: (val: string) => `$${val}`,
      formatVariantTitleDisplay,
    },
    '@/lib/tracking': {
      trackViewCart: () => {},
    },
    './FreeShippingProgress': {
      FreeShippingProgress: () =>
        React.createElement('div', { 'data-testid': 'free-shipping-progress' }, 'FreeShippingProgress'),
    },
    './CartProvider': {
      useCart: () => ({
        cart: SAMPLE_CART,
        itemCount: 1,
        cartConfirmedSeq: 1,
        loading: false,
        mutating: false,
        error: null,
        drawerOpen: true,
        setDrawerOpen: () => {},
        refreshCart: async () => {},
        updateItemQuantity: async () => {},
        removeItem: async () => {},
        applyPromo: async () => ({ ok: true }),
        removePromo: async () => ({ ok: true }),
        clearError: () => {},
      }),
    },
    '@/components/contact/ContactChannelsProvider': {
      useContactChannels: () => ({
        support: {
          hours_detail: '24 hours',
          concierge_title: '24/7 Support',
        },
        email: { address: 'support@365d4u.com' },
      }),
    },
  }
}

describe('cart minimal cleanup (CartDrawer & /cart)', () => {
  it('CartDrawer hides FreeShippingProgress, Drawer description, and internal SKU', () => {
    const capturedDrawerProps = { current: null as Record<string, unknown> | null }
    const { CartDrawer } = transpileComponent<{ CartDrawer: React.FC }>(
      'src/components/cart/CartDrawer.tsx',
      makeCommonMocks(capturedDrawerProps)
    )

    const html = renderToStaticMarkup(React.createElement(CartDrawer))

    assert.match(html, /Rosary Tennis Necklace/)
    assert.match(html, /14K White Gold \/ 20 in/)
    assert.match(html, /Proceed to Checkout/)
    assert.match(html, /View Shopping Bag/)

    assert.equal(capturedDrawerProps.current?.description, undefined)
    assert.doesNotMatch(html, /data-testid="drawer-description"/)
    assert.doesNotMatch(html, /Insured delivery &amp; taxes calculated at checkout\./)
    assert.doesNotMatch(html, /Insured delivery & taxes calculated at checkout\./)
    assert.doesNotMatch(html, /free-shipping-progress/)
    assert.doesNotMatch(html, /Free International Standard Shipping Unlocked/i)
    assert.doesNotMatch(html, /US orders always enjoy/i)
    assert.doesNotMatch(html, /SKU:/i)
    assert.doesNotMatch(html, /WP-193970/)
  })

  it('CartPageClient hides FreeShippingProgress, internal SKU, and redundant payment/warranty copy while keeping item details', () => {
    const { CartPageClient } = transpileComponent<{ CartPageClient: React.FC }>(
      'src/components/cart/CartPageClient.tsx',
      makeCommonMocks()
    )

    const html = renderToStaticMarkup(React.createElement(CartPageClient))

    assert.match(html, /Rosary Tennis Necklace/)
    assert.match(html, /14K White Gold \/ 20 in/)
    assert.match(html, /Proceed to Checkout/)

    assert.doesNotMatch(html, /free-shipping-progress/)
    assert.doesNotMatch(html, /Free International Standard Shipping Unlocked/i)
    assert.doesNotMatch(html, /US orders always enjoy/i)
    assert.doesNotMatch(html, /SKU:/i)
    assert.doesNotMatch(html, /WP-193970/)
    assert.doesNotMatch(html, /Encrypted PayPal/i)
    assert.doesNotMatch(html, /Credit\/Debit Card &amp; Apple Pay/i)
    assert.doesNotMatch(html, /Insured worldwide shipping/i)
    assert.doesNotMatch(html, /1\.5-year free warranty/i)
  })

  it('keeps CartDrawer and CartPageClient source clean with zero backdrop-blur', () => {
    const drawerSrc = readFileSync(join(WEB_ROOT, 'src/components/cart/CartDrawer.tsx'), 'utf8')
    const cartPageSrc = readFileSync(join(WEB_ROOT, 'src/components/cart/CartPageClient.tsx'), 'utf8')

    assert.doesNotMatch(drawerSrc, /FreeShippingProgress/)
    assert.doesNotMatch(drawerSrc, /Insured delivery & taxes calculated at checkout\./)
    assert.doesNotMatch(drawerSrc, /SKU:/i)
    assert.doesNotMatch(drawerSrc, /variant_sku/)
    assert.equal(drawerSrc.includes('backdrop-blur'), false)
    assert.equal(drawerSrc.includes('backdrop-filter'), false)

    assert.doesNotMatch(cartPageSrc, /FreeShippingProgress/)
    assert.doesNotMatch(cartPageSrc, /Free International Standard Shipping Unlocked/i)
    assert.doesNotMatch(cartPageSrc, /SKU:/i)
    assert.doesNotMatch(cartPageSrc, /variant_sku/)
    assert.doesNotMatch(cartPageSrc, /Encrypted PayPal/)
    assert.doesNotMatch(cartPageSrc, /Insured worldwide shipping/)
    assert.doesNotMatch(cartPageSrc, /1\.5-year free warranty/)
    assert.equal(cartPageSrc.includes('backdrop-blur'), false)
    assert.equal(cartPageSrc.includes('backdrop-filter'), false)
  })
})
