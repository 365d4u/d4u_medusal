import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  humanizeOptionValue,
  projectCanonicalProductDetail,
} from '../src/lib/catalog-api.ts'
import { buildProductJsonLd } from '../src/lib/custom-product-pricing.ts'
import { formatVariantTitleDisplay } from '../src/lib/format.ts'
import { formatStickyVariantSummary } from '../src/lib/pdp-sticky-bar.ts'
import { projectUnifiedOrderDisplay } from '../src/lib/store-unified-orders-ui.ts'
import {
  LEGACY_MATERIAL_DISPLAY_LABELS,
  formatOptionValueDisplayLabel,
} from '../../../packages/contracts/src/product-option-display.ts'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const WEB_ROOT = resolve(__dirname, '..')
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
  new Function('require', 'module', 'exports', 'React', outputText)(
    req,
    mod,
    mod.exports,
    React
  )
  return mod.exports
}

describe('Item 990: storefront material display label normalization', () => {
  it('humanizeOptionValue delegates to @d4u/contracts for all 4 legacy glued Material slugs without regressing normal slugs', () => {
    assert.equal(humanizeOptionValue('brassmoissanites'), 'Brass moissanites')
    assert.equal(humanizeOptionValue('  BrassMoissanites  '), 'Brass moissanites')
    assert.equal(humanizeOptionValue('brasscz'), 'Brass CZ')
    assert.equal(humanizeOptionValue('BRASSCZ'), 'Brass CZ')
    assert.equal(humanizeOptionValue('brassmoissanitescz'), 'Brass moissanites & CZ')
    assert.equal(
      humanizeOptionValue('s925-silvermoissanitescz'),
      'S925 Silver moissanites & CZ'
    )
    assert.equal(
      humanizeOptionValue('S925-SilverMoissanitesCZ'),
      'S925 Silver moissanites & CZ'
    )

    // Parity with packages/contracts
    for (const [slug, expected] of Object.entries(LEGACY_MATERIAL_DISPLAY_LABELS)) {
      assert.equal(humanizeOptionValue(slug), expected)
      assert.equal(formatOptionValueDisplayLabel(slug), expected)
    }

    // Normal non-glued slugs retain existing display behavior
    assert.equal(humanizeOptionValue('s925-silver-moissanites'), 'S925 Silver Moissanites')
    assert.equal(humanizeOptionValue('silver-material'), 'Silver Material')
    assert.equal(humanizeOptionValue('brass-material'), 'Brass Material')
    assert.equal(humanizeOptionValue('14k-gold-color'), '14k Gold Color')
    assert.equal(humanizeOptionValue('18'), '18')
  })

  it('projectCanonicalProductDetail formats Material option labels while preserving raw underlying slugs for variant matching', () => {
    const rawDetail = {
      id: 'prod_990_cross',
      handle: 'iced-cross-pendant',
      title: 'Iced Cross Pendant',
      subtitle: null,
      sales_channel_id: 'sc_01TEST',
      region_id: 'reg_01USD',
      currency_code: 'usd',
      from_price: '210.00',
      requires_quote: false,
      is_ready_to_ship: true,
      options: [
        {
          id: 'opt_material',
          title: 'Material',
          values: [
            'brassmoissanites',
            'brasscz',
            'brassmoissanitescz',
            's925-silvermoissanitescz',
            's925-silver-moissanites',
          ],
        },
        {
          id: 'opt_color',
          title: 'Color',
          values: ['14k-gold-color'],
        },
      ],
      variants: [
        {
          id: 'var_1',
          title: 'brassmoissanites / full-payment / 14k-gold-color',
          sku: 'SKU-1',
          price: '280.00',
          compare_at_price: null,
          in_stock: true,
          options: [
            { option_id: 'opt_material', value: 'brassmoissanites' },
            { option_id: 'opt_color', value: '14k-gold-color' },
          ],
        },
        {
          id: 'var_2',
          title: 'brasscz / full-payment / 14k-gold-color',
          sku: 'SKU-2',
          price: '210.00',
          compare_at_price: null,
          in_stock: true,
          options: [
            { option_id: 'opt_material', value: 'brasscz' },
            { option_id: 'opt_color', value: '14k-gold-color' },
          ],
        },
        {
          id: 'var_3',
          title: 'brassmoissanitescz / full-payment / 14k-gold-color',
          sku: 'SKU-3',
          price: '250.00',
          compare_at_price: null,
          in_stock: true,
          options: [
            { option_id: 'opt_material', value: 'brassmoissanitescz' },
            { option_id: 'opt_color', value: '14k-gold-color' },
          ],
        },
        {
          id: 'var_4',
          title: 's925-silvermoissanitescz / full-payment / 14k-gold-color',
          sku: 'SKU-4',
          price: '360.00',
          compare_at_price: null,
          in_stock: true,
          options: [
            { option_id: 'opt_material', value: 's925-silvermoissanitescz' },
            { option_id: 'opt_color', value: '14k-gold-color' },
          ],
        },
        {
          id: 'var_5',
          title: 's925-silver-moissanites / full-payment / 14k-gold-color',
          sku: 'SKU-5',
          price: '390.00',
          compare_at_price: null,
          in_stock: true,
          options: [
            { option_id: 'opt_material', value: 's925-silver-moissanites' },
            { option_id: 'opt_color', value: '14k-gold-color' },
          ],
        },
      ],
    }

    const view = projectCanonicalProductDetail(rawDetail, {
      id: 'reg_01USD',
      currency_code: 'usd',
    })
    assert.ok(view)

    const materialGroup = view.optionGroups.find((g) => g.id === 'opt_material')
    assert.ok(materialGroup)
    assert.deepEqual(materialGroup.values, [
      { value: 'brassmoissanites', label: 'Brass moissanites' },
      { value: 'brasscz', label: 'Brass CZ' },
      { value: 'brassmoissanitescz', label: 'Brass moissanites & CZ' },
      { value: 's925-silvermoissanitescz', label: 'S925 Silver moissanites & CZ' },
      { value: 's925-silver-moissanites', label: 'S925 Silver Moissanites' },
    ])

    // Underlying raw slugs remain untouched for exact variant matching
    assert.equal(view.defaultSelection.opt_material, 'brasscz')
    assert.deepEqual(
      view.variants.map((v) => v.options.opt_material),
      [
        'brasscz',
        'brassmoissanitescz',
        'brassmoissanites',
        's925-silvermoissanitescz',
        's925-silver-moissanites',
      ]
    )

    // Schema.org JSON-LD uses canonical display labels for material and variant names
    const jsonLd = buildProductJsonLd({
      id: view.id,
      handle: view.handle,
      title: view.title,
      subtitle: view.subtitle,
      media: view.media,
      isCustomQuote: view.isCustomQuote,
      currencyCode: view.currencyCode,
      minPrice: view.minPrice,
      maxPrice: view.maxPrice,
      optionGroups: view.optionGroups,
      defaultSelection: view.defaultSelection,
      variants: view.variants,
    })
    const hasVariant = jsonLd.hasVariant as Array<Record<string, unknown>>
    assert.ok(Array.isArray(hasVariant) && hasVariant.length === 5)
    assert.equal(hasVariant[0]?.material, 'Brass CZ')
    assert.match(String(hasVariant[0]?.name), /Brass CZ \/ full-payment \/ 14k-gold-color/)
    assert.equal(hasVariant[1]?.material, 'Brass moissanites & CZ')
    assert.equal(hasVariant[2]?.material, 'Brass moissanites')
    assert.equal(hasVariant[3]?.material, 'S925 Silver moissanites & CZ')
    assert.equal(hasVariant[4]?.material, 'S925 Silver Moissanites')
  })

  it('formats glued Material segments in CartDrawer, CartPageClient, and CartOrderSummary without touching normal titles', () => {
    const sampleCart = {
      id: 'cart_990',
      currency_code: 'usd',
      item_count: 3,
      item_subtotal: '850.00',
      pre_discount_subtotal: '850.00',
      discount_total: '0.00',
      shipping_total: '0.00',
      tax_total: '0.00',
      total: '850.00',
      free_intl_shipping_remaining: '0.00',
      promotions: [],
      shipping_methods: [],
      items: [
        {
          id: 'item_1',
          product_id: 'prod_1',
          product_handle: 'iced-cross',
          product_title: 'Iced Cross Pendant',
          variant_id: 'var_1',
          variant_title: 'brassmoissanites / full-payment / 14k-gold-color',
          variant_sku: 'SKU-1',
          thumbnail: 'https://example.com/1.jpg',
          quantity: 1,
          unit_price: '280.00',
          line_total: '280.00',
        },
        {
          id: 'item_2',
          product_id: 'prod_2',
          product_handle: 'iced-ring',
          product_title: 'Iced Ring',
          variant_id: 'var_2',
          variant_title: '10 / full-payment / s925-silvermoissanitescz / 14k-gold-color',
          variant_sku: 'SKU-2',
          thumbnail: 'https://example.com/2.jpg',
          quantity: 1,
          unit_price: '360.00',
          line_total: '360.00',
        },
        {
          id: 'item_3',
          product_id: 'prod_3',
          product_handle: 'tennis-chain',
          product_title: 'Tennis Chain',
          variant_id: 'var_3',
          variant_title: '14K White Gold / 20 in',
          variant_sku: 'SKU-3',
          thumbnail: 'https://example.com/3.jpg',
          quantity: 1,
          unit_price: '210.00',
          line_total: '210.00',
        },
      ],
    }

    const commonMocks = {
      react: React,
      'next/link': {
        default: ({ href, children }: { href: string; children?: React.ReactNode }) =>
          React.createElement('a', { href }, children),
      },
      'lucide-react': {
        ArrowRight: iconStub,
        ChevronDown: iconStub,
        Minus: iconStub,
        Plus: iconStub,
        ShoppingBag: iconStub,
        Tag: iconStub,
        Trash2: iconStub,
        X: iconStub,
      },
      '@/components/ui/Drawer': {
        Drawer: ({ children }: { children?: React.ReactNode }) =>
          React.createElement('div', null, children),
      },
      '@/components/ui/Button': {
        Button: ({ children }: { children?: React.ReactNode }) =>
          React.createElement('button', null, children),
        ButtonLink: ({ href, children }: { href: string; children?: React.ReactNode }) =>
          React.createElement('a', { href }, children),
      },
      '@/components/ui/Alert': {
        Alert: ({ children }: { children?: React.ReactNode }) =>
          React.createElement('div', null, children),
      },
      '@/components/ui/Card': {
        Card: ({ children }: { children?: React.ReactNode }) =>
          React.createElement('div', null, children),
      },
      '@/components/layout/PageContainer': {
        PageContainer: ({ children }: { children?: React.ReactNode }) =>
          React.createElement('div', null, children),
      },
      '@/components/storefront/SafeMediaImage': {
        SafeMediaImage: ({ src, alt }: { src?: string | null; alt: string }) =>
          React.createElement('img', { src: src ?? '', alt }),
      },
      '@/lib/format': {
        formatMajorDecimalCurrency: (val: string) => `$${val}`,
        formatVariantTitleDisplay,
      },
      '@/lib/tracking': { trackViewCart: () => {} },
      './CartProvider': {
        useCart: () => ({
          cart: sampleCart,
          itemCount: 3,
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
          support: { hours_detail: '24 hours', concierge_title: '24/7 Support' },
          email: { address: 'support@365d4u.com' },
        }),
      },
      '../CheckoutLayout': {
        checkoutUI: { summaryAside: '', summary: '', summaryTitle: '', total: '' },
      },
      './CheckoutTrustPillars': {
        CheckoutTrustPillars: () => React.createElement('div'),
      },
    }

    const { CartDrawer } = transpileComponent<{ CartDrawer: React.FC }>(
      'src/components/cart/CartDrawer.tsx',
      commonMocks
    )
    const { CartPageClient } = transpileComponent<{ CartPageClient: React.FC }>(
      'src/components/cart/CartPageClient.tsx',
      commonMocks
    )
    const { CartOrderSummary } = transpileComponent<{
      CartOrderSummary: React.FC<Record<string, unknown>>
    }>('src/components/checkout/unified/CartOrderSummary.tsx', commonMocks)

    const drawerHtml = renderToStaticMarkup(React.createElement(CartDrawer))
    const pageHtml = renderToStaticMarkup(React.createElement(CartPageClient))
    const checkoutHtml = renderToStaticMarkup(
      React.createElement(CartOrderSummary, {
        cart: sampleCart,
        cartMutating: false,
        promoCode: '',
        onPromoCodeChange: () => {},
        promoFeedback: null,
        onPromoSubmit: () => {},
        onRemovePromo: () => {},
      })
    )

    for (const [surface, html] of [
      ['CartDrawer', drawerHtml],
      ['CartPageClient', pageHtml],
      ['CartOrderSummary', checkoutHtml],
    ] as const) {
      assert.match(
        html,
        /Brass moissanites \/ full-payment \/ 14k-gold-color/,
        `${surface} should render canonical Brass moissanites`
      )
      assert.match(
        html,
        /10 \/ full-payment \/ S925 Silver moissanites &amp; CZ \/ 14k-gold-color/,
        `${surface} should render canonical S925 Silver moissanites & CZ`
      )
      assert.match(
        html,
        /14K White Gold \/ 20 in/,
        `${surface} should leave normal variant titles untouched`
      )
      assert.doesNotMatch(html, /brassmoissanites/, `${surface} must not leak raw brassmoissanites`)
      assert.doesNotMatch(
        html,
        /s925-silvermoissanitescz/,
        `${surface} must not leak raw s925-silvermoissanitescz`
      )
    }
  })

  it('formats sticky bar summaries and unified order display line items consistently', () => {
    assert.equal(
      formatStickyVariantSummary({
        Color: '14k Gold Color',
        Material: 'brassmoissanitescz',
      }),
      '14k Gold Color · Brass moissanites & CZ'
    )
    assert.equal(
      formatStickyVariantSummary({
        Material: 's925-silvermoissanitescz',
      }),
      'S925 Silver moissanites & CZ'
    )

    const orderDisplay = projectUnifiedOrderDisplay(
      {
        id: 'ord_990',
        order_no: 'D4U-990',
        legacy_order_no: null,
        title: 'Iced Pendant',
        status: 'processing',
        fulfillment_mode: 'standard',
        payment_status: 'paid_in_full',
        is_generic_custom_product: false,
        product_id: 'prod_1',
        variant_id: 'var_1',
        product_title: 'Iced Pendant',
        product_thumbnail: null,
        product_handle: 'iced-pendant',
        product_public_url: '/product/iced-pendant',
        preview_url: null,
        created_at: '2026-12-29T00:00:00.000Z',
        currency_code: 'usd',
        minor_digits: 2,
        product_total_cents: '28000',
        shipping_fee_cents: '0',
        adjustment_cents: '0',
        grand_total_cents: '28000',
        total_paid_cents: '28000',
        balance_cents: '0',
        paid_ratio_bps: 10000,
        shipping_carrier: null,
        tracking_number: null,
        shipping_at: null,
        delivered_at: null,
        line_items: [],
        items: [
          {
            title: 'brasscz / 14k-gold-color',
            sku: 'SKU-1',
            quantity: '1',
          },
        ],
        payments: [],
        pending_payments: [],
        stage_media: { sketch: [], cad: [], production: [], finished: [] },
      },
      { readOnlyPreview: false }
    )
    assert.equal(orderDisplay.displayItems[0]?.title, 'Brass CZ / 14k-gold-color')
  })
})
