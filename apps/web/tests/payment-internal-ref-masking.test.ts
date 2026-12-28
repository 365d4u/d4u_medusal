import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as storeApi from '../src/lib/store-api.ts'
import type { PublicPaymentCard, PublicPaymentCardItem } from '../src/lib/store-api.ts'

const { isInternalPaymentRef } = storeApi

async function loadTsxModule<T>(
  relPath: string,
  mocks: Record<string, unknown>
): Promise<T> {
  const { default: ts } = await import('typescript')
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  })
  const mod: { exports: T } = { exports: {} as T }
  new Function('require', 'module', 'exports', 'React', outputText)(
    (specifier: string) => {
      if (specifier in mocks) return mocks[specifier]
      throw new Error(`Unmocked import "${specifier}" in ${relPath}`)
    },
    mod,
    mod.exports,
    React
  )
  return mod.exports
}

const uiStubs = {
  '@/components/ui/Badge': {
    Badge: ({ children }: { children?: React.ReactNode }) =>
      React.createElement('span', { 'data-ui': 'badge' }, children),
  },
  '@/components/ui/Button': {
    Button: ({ children }: { children?: React.ReactNode }) =>
      React.createElement('button', { type: 'button' }, children),
    ButtonLink: ({
      href,
      children,
    }: {
      href: string
      children?: React.ReactNode
    }) => React.createElement('a', { href }, children),
  },
  '@/components/ui/Card': {
    Card: ({ children }: { children?: React.ReactNode }) =>
      React.createElement('div', { 'data-ui': 'card' }, children),
  },
  '@/components/ui/Alert': {
    Alert: ({
      title,
      children,
    }: {
      title?: string
      children?: React.ReactNode
    }) =>
      React.createElement(
        'div',
        { role: 'alert' },
        title ? React.createElement('strong', null, title) : null,
        children
      ),
  },
  '@/components/ui/MoneyText': {
    MoneyText: ({ cents }: { cents?: number | null }) =>
      React.createElement(
        'span',
        null,
        typeof cents === 'number' ? `$${(cents / 100).toFixed(2)}` : '—'
      ),
  },
  '@/components/ComplianceAssurance': {
    ComplianceAssurance: () => React.createElement('div', null),
  },
  '@/lib/media-url': {
    toSafeImageUrl: (url?: string | null) => url ?? null,
  },
  '@/lib/format': {
    formatDateTime: (value?: string | null) => value ?? '—',
  },
  '@/content/pages/contact-config': {
    SITE_CONTACT_CONFIG: {
      email: {
        href: 'mailto:support@365d4u.com',
        displayValue: 'support@365d4u.com',
      },
    },
  },
  'lucide-react': {
    Truck: () => React.createElement('span', { 'aria-hidden': 'true' }),
    Lock: () => React.createElement('span', { 'aria-hidden': 'true' }),
  },
}

test('isInternalPaymentRef filters internal CC_/CO_/cc_/co_/upi_/d4u_pi_/d4u_ci_/shp_/opi_ and bare UUID/hex while allowing formal refs', () => {
  const internalRefs = [
    null,
    undefined,
    '',
    '   ',
    'CC_02386586-53bb-49a7-908a-e9fedfc99dd5',
    'cc_02386586-53bb-49a7-908a-e9fedfc99dd5',
    'CC-02386586-53bb-49a7-908a-e9fedfc99dd5',
    'CC_0195a1b2c3d47e8f9a0b1c2d3e4f5a6b',
    'CO_550e8400-e29b-41d4-a716-446655440000',
    'co_550e8400-e29b-41d4-a716-446655440000',
    'cc_ss_0123456789abcdef0123456789abcdef',
    'cc_gd_0123456789abcdef0123456789abcdef',
    'co_item347_deposit_01',
    'upi_AbCdEf0123456789-_xyz',
    'd4u_pi_0123456789abcdef0123456789ab',
    'd4u_ci_550e8400-e29b-41d4-a716-446655440000',
    'shp_550e8400-e29b-41d4-a716-446655440000',
    'opi_550e8400-e29b-41d4-a716-446655440000',
    '550e8400-e29b-41d4-a716-446655440000',
    '0195a1b2c3d47e8f9a0b1c2d3e4f5a6b',
  ]
  for (const ref of internalRefs) {
    assert.equal(isInternalPaymentRef(ref), true, `expected internal: ${String(ref)}`)
  }

  const publicRefs = [
    '204825',
    '#204825',
    'CD2026120001',
    'CD26DEC0709',
    'SHP-20261228-A1B2C3D4E5F6',
    'D4U-2026-297',
    'PC-2026-001',
    'CO_2026_0101',
  ]
  for (const ref of publicRefs) {
    assert.equal(isInternalPaymentRef(ref), false, `expected public: ${ref}`)
  }
})

test('resolveUnifiedCheckoutHeading covers deposit, CD-bound cards, unbound/shipping cards, and invoices without ever leaking CC_/CO_/UUID', async () => {
  const noop = () => null
  const invoiceMod = await loadTsxModule<{
    resolveUnifiedCheckoutHeading: (params: {
      invoice?: { display_id: number }
      card?: Pick<PublicPaymentCard, 'items' | 'masked_customer_email'>
      isSelfServeDepositTarget?: boolean
    }) => { title: string; titleDetail?: string }
  }>('../src/components/checkout/InvoiceCheckoutClient.tsx', {
    react: React,
    '@/lib/account-api': {},
    '@/lib/checkout-draft': {},
    '@/lib/deposit-checkout-policy': {},
    '@/lib/address-book-helpers': {},
    './SavedAddressQuickPicker': {},
    './unified/UnifiedCardSummary': {},
    './unified/CardPaidReceiptView': {},
    './unified/DepositOptionalBrief': {},
    '@/lib/self-serve-deposit': {},
    '@/lib/unified-payment': {},
    './unified/UnifiedPaymentReturnClient': {},
    './unified/useUnifiedPaymentFlow': {},
    '@/components/checkout/OceanEmbeddedPanel': {},
    './CheckoutLayout': { checkoutUI: {} },
    './PaymentContactAddressForm': {},
    './CheckoutValidationUI': {},
    './useCheckoutValidation': {},
    './unified/useUnifiedCheckoutFlow': {},
    './unified/UnifiedCheckoutLayout': {},
    './unified/UnifiedContactAddressForm': {},
    './unified/UnifiedPaymentMethodSection': {},
    '@/components/invoice/InvoiceOrder': {},
    '@/components/invoice/InvoiceReceipt': {},
    '@/lib/checkout-validation': {},
    '@/lib/store-api': storeApi,
    '@/lib/installments': {},
    '@/components/layout/PageContainer': { PageContainer: noop },
    ...uiStubs,
    '@/lib/invoice-api': {},
    '@/lib/tracking': {},
  })

  const { CheckoutTitle } = await loadTsxModule<{
    CheckoutTitle: React.FC<{ children?: React.ReactNode; detail?: React.ReactNode }>
  }>('../src/components/checkout/CheckoutLayout.tsx', { react: React })

  const renderHeading = (heading: { title: string; titleDetail?: string }) =>
    renderToStaticMarkup(
      React.createElement(
        CheckoutTitle,
        { detail: heading.titleDetail },
        heading.title
      )
    )

  const ccUuid = 'CC_02386586-53bb-49a7-908a-e9fedfc99dd5'
  const coUuid = 'CO_550e8400-e29b-41d4-a716-446655440001'

  const depositItem: PublicPaymentCardItem = {
    item_type: 'custom_order',
    custom_order_id: 'co_deposit_1',
    custom_order_no: coUuid,
    label: 'B Letter Snake Wrap Pendant',
    item_kind: 'new_draft_deposit',
    target_type: 'custom_draft',
    amount_cents: 10000,
    suggested_amount_cents: 10000,
    allow_amount_edit: false,
    allow_customer_deselect: false,
  }

  // A1: /pay/deposit/[handle] unissued
  const a1 = invoiceMod.resolveUnifiedCheckoutHeading({
    isSelfServeDepositTarget: true,
    card: {
      items: [{ ...depositItem, custom_order_id: 'pending', custom_order_no: '' }],
    },
  })
  assert.deepEqual(a1, { title: 'Custom Design Deposit' })

  // A2: /pay/deposit/[handle] after card issued (CC_<uuid> present on backend card)
  const a2 = invoiceMod.resolveUnifiedCheckoutHeading({
    isSelfServeDepositTarget: true,
    card: {
      masked_customer_email: 'b***@example.com',
      items: [depositItem],
    },
  })
  assert.deepEqual(a2, { title: 'Custom Design Deposit' })
  assert.doesNotMatch(renderHeading(a2), /CC_|CO_|Secure Payment|b\*\*\*@example\.com/)

  // A3: /pay/[token] single new_draft_deposit (e.g. post-return redirect from /pay/deposit/[handle])
  const a3 = invoiceMod.resolveUnifiedCheckoutHeading({
    isSelfServeDepositTarget: false,
    card: {
      masked_customer_email: 'b***@example.com',
      items: [depositItem],
    },
  })
  assert.deepEqual(a3, { title: 'Custom Design Deposit' })
  const a3Html = renderHeading(a3)
  assert.match(a3Html, /Custom Design Deposit/)
  assert.equal(a3Html.includes(ccUuid), false)
  assert.equal(a3Html.includes(coUuid), false)
  assert.doesNotMatch(a3Html, /Secure Payment/)

  // B1: /pay/[token] single CD-bound flow milestone card -> Secure Payment + Order CD...
  const makeFlowItem = (orderNo: string, id: string): PublicPaymentCardItem => ({
    item_type: 'flow_order_milestone',
    kind: 'flow_order_milestone',
    item_kind: 'flow_order_milestone',
    target_type: 'flow_order_milestone',
    progress_link_item_id: id,
    order_id: 'ord_' + id,
    order_no: orderNo,
    focus_stage: 'cad',
    milestone_label: '3D Design Fee',
    label: 'Custom Ring',
    thumbnail_url: null,
    amount_cents: 50000,
    suggested_amount_cents: 50000,
    allow_amount_edit: false,
    allow_customer_deselect: false,
  })
  const b1 = invoiceMod.resolveUnifiedCheckoutHeading({
    card: {
      masked_customer_email: 'c***@example.com',
      items: [makeFlowItem('CD2026120001', 'opi_1')],
    },
  })
  assert.deepEqual(b1, { title: 'Secure Payment', titleDetail: 'Order CD2026120001' })
  const b1Html = renderHeading(b1)
  assert.match(b1Html, /Secure Payment/)
  assert.match(b1Html, /Order CD2026120001/)
  assert.doesNotMatch(b1Html, /CC_|CO_/)

  // B2: 2 distinct CD orders -> Order CD... · Order CD...
  const b2 = invoiceMod.resolveUnifiedCheckoutHeading({
    card: {
      items: [
        makeFlowItem('CD2026120001', 'opi_1'),
        makeFlowItem('CD2026120002', 'opi_2'),
      ],
    },
  })
  assert.deepEqual(b2, {
    title: 'Secure Payment',
    titleDetail: 'Order CD2026120001 · Order CD2026120002',
  })

  // B3: >2 distinct CD orders -> N Custom Orders
  const b3 = invoiceMod.resolveUnifiedCheckoutHeading({
    card: {
      items: [
        makeFlowItem('CD2026120001', 'opi_1'),
        makeFlowItem('CD2026120002', 'opi_2'),
        makeFlowItem('CD2026120003', 'opi_3'),
      ],
    },
  })
  assert.deepEqual(b3, {
    title: 'Secure Payment',
    titleDetail: '3 Custom Orders',
  })

  // B4: duplicate CD order numbers deduplicated to single Order CD...
  const b4 = invoiceMod.resolveUnifiedCheckoutHeading({
    card: {
      items: [
        makeFlowItem('CD2026120001', 'opi_1'),
        makeFlowItem('CD2026120001', 'opi_2'),
      ],
    },
  })
  assert.deepEqual(b4, { title: 'Secure Payment', titleDetail: 'Order CD2026120001' })

  // C1: Unbound custom installment card (only CO_<uuid>) -> masked email, never CC_/CO_
  const unboundItem: PublicPaymentCardItem = {
    item_type: 'custom_order',
    custom_order_id: 'co_2',
    custom_order_no: coUuid,
    label: 'Custom Cuban Chain',
    item_kind: 'active_order_installment',
    target_type: 'custom_order',
    amount_cents: 80000,
    suggested_amount_cents: 80000,
    allow_amount_edit: false,
    allow_customer_deselect: true,
  }
  const c1 = invoiceMod.resolveUnifiedCheckoutHeading({
    card: {
      masked_customer_email: 'a***@example.com',
      items: [unboundItem],
    },
  })
  assert.deepEqual(c1, {
    title: 'Secure Payment',
    titleDetail: 'Order for a***@example.com',
  })

  // C2: Unbound custom card without masked email -> titleDetail undefined
  const c2 = invoiceMod.resolveUnifiedCheckoutHeading({
    card: { items: [unboundItem] },
  })
  assert.deepEqual(c2, { title: 'Secure Payment', titleDetail: undefined })

  // C3: Single shipping fee card with formal numeric source_order_no -> Order #204825
  const shippingItem = (
    sourceOrderNo: string,
    original: string | null = null
  ): PublicPaymentCardItem => ({
    item_type: 'shipping_fee_bill',
    shipping_fee_bill_id: 'shp_1',
    bill_no: 'SHP-20261228-AABBCCDDEEFF',
    source_order_type: 'native_order',
    source_order_id: 'order_01',
    source_order_no: sourceOrderNo,
    original_shipping_method: original,
    requested_shipping_method: 'FedEx Priority',
    label: 'Shipping · FedEx Priority',
    item_kind: 'shipping_fee_bill',
    target_type: 'shipping_fee_bill',
    amount_cents: 4500,
    suggested_amount_cents: 4500,
    allow_amount_edit: false,
    allow_customer_deselect: false,
  })
  assert.deepEqual(
    invoiceMod.resolveUnifiedCheckoutHeading({
      card: {
        masked_customer_email: 'a***@example.com',
        items: [shippingItem('204825')],
      },
    }),
    { title: 'Review Your Shipping Fee', titleDetail: 'Order #204825' }
  )

  // C4: Single shipping upgrade card with internal CO_<uuid> -> falls back to masked email
  assert.deepEqual(
    invoiceMod.resolveUnifiedCheckoutHeading({
      card: {
        masked_customer_email: 'a***@example.com',
        items: [shippingItem(coUuid, 'Standard Insured')],
      },
    }),
    {
      title: 'Review Your Logistics Upgrade',
      titleDetail: 'Order for a***@example.com',
    }
  )

  // C5: Mixed card with internal CO_<uuid>
  assert.deepEqual(
    invoiceMod.resolveUnifiedCheckoutHeading({
      card: {
        masked_customer_email: 'a***@example.com',
        items: [unboundItem, shippingItem(coUuid)],
      },
    }),
    {
      title: 'Review Your Order & Shipping',
      titleDetail: 'Order for a***@example.com',
    }
  )

  // D: Invoice /payit / /pay/inv_... -> Invoice payment + Order #<number>
  assert.deepEqual(
    invoiceMod.resolveUnifiedCheckoutHeading({
      invoice: { display_id: 204825 },
    }),
    { title: 'Invoice payment', titleDetail: 'Order #204825' }
  )
})

test('CardPaidReceiptView, CardOrderSummary, PaymentRequests, and CardStatusBanners never leak CC_/CO_/raw IDs while preserving formal CD/SHP/numeric refs', async () => {
  const ccUuid = 'CC_02386586-53bb-49a7-908a-e9fedfc99dd5'
  const coUuid = 'CO_550e8400-e29b-41d4-a716-446655440001'
  const rawCoId = 'co_550e8400-e29b-41d4-a716-446655440099'
  const orphanId = 'co_orphan_99999999'

  const { CardPaidReceiptView } = await loadTsxModule<{
    CardPaidReceiptView: React.FC<{
      card: PublicPaymentCard
      itemById: Map<string, PublicPaymentCardItem>
      hasShipping: boolean
    }>
  }>('../src/components/checkout/unified/CardPaidReceiptView.tsx', {
    react: React,
    '@/lib/store-api': storeApi,
    '../SelfServeOrderConfirmedCard': {
      SelfServeOrderConfirmedCard: () => React.createElement('div', null),
    },
    ...uiStubs,
  })

  const customPaidItem: PublicPaymentCardItem = {
    item_type: 'custom_order',
    custom_order_id: rawCoId,
    custom_order_no: coUuid,
    label: 'Bespoke Pendant',
    item_kind: 'active_order_installment',
    target_type: 'custom_order',
    amount_cents: 50000,
    suggested_amount_cents: 50000,
    allow_amount_edit: false,
    allow_customer_deselect: true,
  }
  const flowPaidItem: PublicPaymentCardItem = {
    item_type: 'flow_order_milestone',
    kind: 'flow_order_milestone',
    item_kind: 'flow_order_milestone',
    target_type: 'flow_order_milestone',
    progress_link_item_id: 'opi_1',
    order_id: 'ord_1',
    order_no: 'CD2026120001',
    focus_stage: 'casting',
    milestone_label: 'Production Payment',
    label: 'Diamond Bracelet',
    thumbnail_url: null,
    amount_cents: 70000,
    suggested_amount_cents: 70000,
    allow_amount_edit: false,
    allow_customer_deselect: false,
  }
  const shippingInternalSource: PublicPaymentCardItem = {
    item_type: 'shipping_fee_bill',
    shipping_fee_bill_id: 'shp_1',
    bill_no: 'SHP-20261228-AABBCCDDEEFF',
    source_order_type: 'custom_order',
    source_order_id: rawCoId,
    source_order_no: coUuid,
    original_shipping_method: 'Standard',
    requested_shipping_method: 'DHL Express',
    label: 'Shipping · DHL Express',
    item_kind: 'shipping_fee_bill',
    target_type: 'shipping_fee_bill',
    amount_cents: 3500,
    suggested_amount_cents: 3500,
    allow_amount_edit: false,
    allow_customer_deselect: true,
  }
  const paidCard: PublicPaymentCard = {
    card_no: ccUuid,
    status: 'paid',
    effective_status: 'paid',
    masked_customer_email: 'a***@example.com',
    currency_code: 'usd',
    total_amount_cents: 123500,
    suggested_total_cents: 123500,
    expires_at: null,
    ocean_over_limit: false,
    ocean_exempt: false,
    items: [customPaidItem, flowPaidItem, shippingInternalSource],
    deselected_order_ids: [rawCoId, orphanId],
    receipt: {
      amount_cents: 123500,
      currency_code: 'usd',
      payment_method: 'paypal',
      masked_customer_email: 'a***@example.com',
      paid_at: '2026-12-28T09:00:00.000Z',
      items: [
        { order_no: coUuid, title: 'Bespoke Pendant', amount_cents: 50000 },
        {
          item_type: 'flow_order_milestone',
          progress_link_item_id: 'opi_1',
          order_id: 'ord_1',
          order_no: 'CD2026120001',
          focus_stage: 'casting',
          milestone_label: 'Production Payment',
          title: 'Diamond Bracelet',
          amount_cents: 70000,
        },
        {
          item_type: 'shipping_fee_bill',
          shipping_fee_bill_id: 'shp_1',
          bill_no: 'SHP-20261228-AABBCCDDEEFF',
          source_order_type: 'custom_order',
          source_order_id: rawCoId,
          source_order_no: coUuid,
          original_shipping_method: 'Standard',
          requested_shipping_method: 'DHL Express',
          order_no: 'SHP-20261228-AABBCCDDEEFF',
          title: 'Shipping · DHL Express',
          amount_cents: 3500,
        },
      ],
    },
  }
  const itemById = new Map<string, PublicPaymentCardItem>(
    paidCard.items.map((item) => [storeApi.paymentTargetId(item), item])
  )
  const receiptHtml = renderToStaticMarkup(
    React.createElement(CardPaidReceiptView, {
      card: paidCard,
      itemById,
      hasShipping: true,
    })
  )
  assert.equal(receiptHtml.includes(ccUuid), false)
  assert.equal(receiptHtml.includes(coUuid), false)
  assert.equal(receiptHtml.includes(rawCoId), false)
  assert.equal(receiptHtml.includes(orphanId), false)
  assert.match(receiptHtml, /Order CD2026120001/)
  assert.match(receiptHtml, /Bill SHP-20261228-AABBCCDDEEFF/)
  assert.match(receiptHtml, /Bespoke Pendant/)

  // CardOrderSummary
  const { CardOrderSummary } = await loadTsxModule<{
    CardOrderSummary: React.FC<{
      card: PublicPaymentCard
      selectedIds: string[]
      formBusy: boolean
      cardComposition: {
        hasShipping: boolean
        hasCustom: boolean
        isShippingOnly: boolean
        isMixed: boolean
        allShippingUpgrades: boolean
        isSingleCustomDeposit: boolean
      }
      computedSelection: {
        totalCents: number
        customTotalCents: number
        shippingTotalCents: number
        selectedCustomCount: number
        selectedShippingCount: number
      }
      conflictByOrderId: Map<string, storeApi.CombinedPaymentConflictItem>
      conflictedShippingIds: string[]
      isShippingConflictBlockingCurrentSelection: boolean
      visibleItemsError: string | null
      onToggleItem: () => void
    }>
  }>('../src/components/checkout/unified/CardOrderSummary.tsx', {
    react: React,
    '@/lib/store-api': storeApi,
    '../CheckoutLayout': {
      checkoutUI: { summaryAside: '', summary: '', summaryTitle: '', total: '' },
    },
    '../CheckoutValidationUI': {
      CheckoutFieldErrorText: () => null,
    },
    './CheckoutTrustPillars': {
      CheckoutTrustPillars: () => null,
    },
    ...uiStubs,
  })
  const summaryHtml = renderToStaticMarkup(
    React.createElement(CardOrderSummary, {
      card: { ...paidCard, status: 'open', effective_status: 'open', receipt: null },
      selectedIds: [rawCoId, 'opi_1', 'shp_1'],
      formBusy: false,
      cardComposition: {
        hasShipping: true,
        hasCustom: true,
        isShippingOnly: false,
        isMixed: true,
        allShippingUpgrades: true,
        isSingleCustomDeposit: false,
      },
      computedSelection: {
        totalCents: 123500,
        customTotalCents: 120000,
        shippingTotalCents: 3500,
        selectedCustomCount: 2,
        selectedShippingCount: 1,
      },
      conflictByOrderId: new Map<string, storeApi.CombinedPaymentConflictItem>(),
      conflictedShippingIds: [],
      isShippingConflictBlockingCurrentSelection: false,
      visibleItemsError: null,
      onToggleItem: () => {},
    })
  )
  assert.equal(summaryHtml.includes(ccUuid), false)
  assert.equal(summaryHtml.includes(coUuid), false)
  assert.match(summaryHtml, /aria-label="Select Bespoke Pendant"/)
  assert.match(summaryHtml, /Order CD2026120001/)
  assert.match(summaryHtml, /Bill SHP-20261228-AABBCCDDEEFF/)

  // PaymentRequests (with mocked state populated)
  let stateIndex = 0
  const presetStates: unknown[] = [
    { offset: 0, refresh: 0 },
    {
      count: 1,
      limit: 20,
      offset: 0,
      requests: [
        {
          card_no: ccUuid,
          status: 'open',
          currency_code: 'usd',
          created_at: '2026-12-28T09:00:00.000Z',
          amount_cents: 50000,
          references: [
            coUuid,
            ccUuid,
            '550e8400-e29b-41d4-a716-446655440000',
            'CD2026120001',
            'SHP-20261228-AABBCCDDEEFF',
          ],
          payment_path: '/pay/' + 'a'.repeat(43),
        },
      ],
    },
    false,
  ]
  const fakeReact = {
    ...React,
    useState: () => [presetStates[stateIndex++], () => {}],
    useEffect: () => {},
  }
  const { PaymentRequests } = await loadTsxModule<{
    PaymentRequests: React.FC<{ ctx: { redirectToLogin: () => void } }>
  }>('../src/components/account/PaymentRequests.tsx', {
    react: fakeReact,
    '@/lib/account-api': { fetchPaymentRequests: async () => ({}) },
    '@/lib/store-api': storeApi,
    ...uiStubs,
  })
  const requestsHtml = renderToStaticMarkup(
    React.createElement(PaymentRequests, { ctx: { redirectToLogin: () => {} } })
  )
  assert.equal(requestsHtml.includes(ccUuid), false)
  assert.equal(requestsHtml.includes(coUuid), false)
  assert.equal(requestsHtml.includes('550e8400-e29b-41d4-a716-446655440000'), false)
  assert.match(requestsHtml, /Payment Request/)
  assert.match(requestsHtml, /CD2026120001 · SHP-20261228-AABBCCDDEEFF/)

  // CardStatusBanners
  const { CardStatusBanners } = await loadTsxModule<{
    CardStatusBanners: React.FC<{
      isShippingConflictBlockingCurrentSelection: boolean
      allConflictedShippingMandatory: boolean
      submitting: boolean
      onCheckCardStatus: () => void
      conflicts: Array<{ custom_order_id?: string; reason: string }>
      conflictSummary: { hasRecoverable: boolean; hasNonRecoverable: boolean }
      itemById: Map<string, PublicPaymentCardItem>
      pendingVerification: null
      verifyingEmbedded: boolean
      rateLimited: boolean
      onVerifyPending: () => void
    }>
  }>('../src/components/checkout/unified/CardStatusBanners.tsx', {
    react: React,
    '@/lib/store-api': storeApi,
    './card-checkout-helpers': {
      formatCardProviderName: () => 'PayPal',
      isConfirmedCapturedCardAttempt: () => false,
    },
    ...uiStubs,
  })
  const bannerHtml = renderToStaticMarkup(
    React.createElement(CardStatusBanners, {
      isShippingConflictBlockingCurrentSelection: false,
      allConflictedShippingMandatory: false,
      submitting: false,
      onCheckCardStatus: () => {},
      conflicts: [
        { custom_order_id: rawCoId, reason: 'ORDER_VERSION_CHANGED' },
        { custom_order_id: orphanId, reason: 'ORDER_NOT_PAYABLE' },
      ],
      conflictSummary: { hasRecoverable: true, hasNonRecoverable: true },
      itemById,
      pendingVerification: null,
      verifyingEmbedded: false,
      rateLimited: false,
      onVerifyPending: () => {},
    })
  )
  assert.equal(bannerHtml.includes(coUuid), false)
  assert.equal(bannerHtml.includes(rawCoId), false)
  assert.equal(bannerHtml.includes(orphanId), false)
  assert.match(bannerHtml, /Bespoke Pendant:/)
})

test('visual redlines: modified payment components contain zero backdrop-blur or fixed bottom-0', () => {
  const files = [
    '../src/components/checkout/InvoiceCheckoutClient.tsx',
    '../src/components/checkout/unified/CardPaidReceiptView.tsx',
    '../src/components/checkout/unified/CardOrderSummary.tsx',
    '../src/components/checkout/unified/CardStatusBanners.tsx',
    '../src/components/account/PaymentRequests.tsx',
  ]
  for (const file of files) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /backdrop-blur|fixed bottom-0/i, file)
  }
})
