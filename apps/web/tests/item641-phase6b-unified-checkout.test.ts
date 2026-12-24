import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import {
  createUseAccountEmailPrefill,
  createUseUnifiedCheckoutFlow,
  mergeCheckoutAddressWithDraft,
  normalizeCheckoutAddressDraft,
  type UnifiedDraftApi,
  type UseUnifiedCheckoutFlowOptions,
} from '../src/components/checkout/unified/useUnifiedCheckoutFlow.ts'
import type { CheckoutDraft } from '../src/lib/checkout-draft.ts'
import {
  buildUnifiedCheckoutHarnessImports,
  expandHarnessElement,
} from './unified-harness-imports.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

function createHookRunner(t: TestContext) {
  let index = 0
  const slots: Array<{ deps?: unknown[]; value?: unknown; cleanup?: (() => void) | void }> = []
  const effects: Array<() => void> = []

  const memo = <T,>(create: () => T, deps: unknown[]): T => {
    const i = index++
    if (!slots[i] || !slots[i].deps || deps.some((v, j) => slots[i].deps![j] !== v)) {
      slots[i] = { deps, value: create(), cleanup: slots[i]?.cleanup }
    }
    return slots[i].value as T
  }

  const hooks = {
    useState<T>(initial: T | (() => T)) {
      const i = index++
      if (!slots[i]) {
        slots[i] = { value: typeof initial === 'function' ? (initial as () => T)() : initial }
      }
      const setState = (next: T | ((prev: T) => T)) => {
        slots[i].value =
          typeof next === 'function' ? (next as (prev: T) => T)(slots[i].value as T) : next
      }
      return [slots[i].value as T, setState] as const
    },
    useRef<T>(current: T) {
      return memo(() => ({ current }), [])
    },
    useCallback<T>(fn: T, deps: unknown[]) {
      return memo(() => fn, deps)
    },
    useEffect(run: () => void | (() => void), deps: unknown[]) {
      const i = index
      const old = slots[i]
      memo(() => {
        effects.push(() => {
          if (typeof old?.cleanup === 'function') old.cleanup()
          slots[i].cleanup = run()
        })
        return true
      }, deps)
    },
  }

  const unmount = () => {
    for (const slot of slots) {
      if (typeof slot?.cleanup === 'function') {
        const fn = slot.cleanup
        slot.cleanup = undefined
        fn()
      }
    }
  }
  t.after(unmount)

  return {
    hooks,
    run<T>(fn: () => T): T {
      index = 0
      const result = fn()
      for (const effect of effects.splice(0)) effect()
      return result
    },
    unmount,
  }
}

function setupMockWindowDocument(t: TestContext) {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const win = Object.assign(new EventTarget(), {
    ApplePaySession: { canMakePayments: () => true },
  })
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
  t.after(() => {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
    else delete (globalThis as Record<string, unknown>).window
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
    else delete (globalThis as Record<string, unknown>).document
  })
  return { win, doc }
}

const SAMPLE_DRAFT: CheckoutDraft = {
  email: 'buyer@example.com',
  shipping: {
    first_name: 'Alex',
    last_name: 'Morgan',
    address_1: '725 Fifth Avenue',
    address_2: '',
    city: 'New York',
    province: 'NY',
    postal_code: '10022',
    country_code: 'US',
    phone: '+12125550194',
  },
  sameAddress: true,
  provider: 'paypal_ppcp',
}

describe('Item 641 Phase 6B: UnifiedCheckoutEngine state machine, draft persistence, and 3-adapter consistency', () => {
  it('supports instant unpaid method switching, double-click protection strictly during active submit, immediate unlock on error/gateway return, and terminal paid lock', (t) => {
    const { win } = setupMockWindowDocument(t)
    const runner = createHookRunner(t)
    const useFlow = createUseUnifiedCheckoutFlow(runner.hooks as any)

    let pageShowCalled = 0
    const renderFlow = () =>
      runner.run(() =>
        useFlow<'paypal_ppcp' | 'ocean_card' | 'ocean_applepay' | 'klarna' | 'afterpay'>({
          initialMethod: 'paypal_ppcp',
          resolveDraftTarget: () => ({ kind: 'card', target: 'tok_test_1' }),
          getDraftSnapshot: () => SAMPLE_DRAFT,
          canPersistDraft: () => true,
          onPageShowPersisted: () => {
            pageShowCalled += 1
          },
          draftApi: {
            save: async () => true,
            saveKeepalive: () => true,
            restore: async () => null,
            clear: () => {},
            subscribeGenChanged: () => () => {},
          },
        })
      )

    let flow = renderFlow()
    flow = renderFlow() // commit mount effect (Apple Pay capability check)
    assert.equal(flow.selectedMethod, 'paypal_ppcp')
    assert.equal(flow.isSubmitting, false)
    assert.equal(flow.isPaidSuccess, false)
    assert.equal(flow.applePaySupported, true)

    // 1. Error appears, then unpaid method switch immediately clears error & switches without blocking
    flow.setErrorMessage('Gateway declined')
    flow = renderFlow()
    assert.equal(flow.errorMessage, 'Gateway declined')

    for (const method of ['ocean_card', 'ocean_applepay', 'klarna', 'afterpay', 'paypal_ppcp'] as const) {
      flow.selectMethod(method)
      flow = renderFlow()
      assert.equal(flow.selectedMethod, method)
      assert.equal(flow.errorMessage, null)
    }

    // 2. Active charge submit prevents concurrent double-click, then releases immediately on failure/cancel
    assert.equal(flow.beginSubmit(), true)
    assert.equal(flow.beginSubmit(), false, 'must block duplicate submit during the exact in-flight second')
    flow = renderFlow()
    assert.equal(flow.isSubmitting, true)

    flow.endSubmit()
    flow = renderFlow()
    assert.equal(flow.isSubmitting, false)
    assert.equal(flow.beginSubmit(), true, 'must immediately allow retry after failure/cancel')

    // 3. BFCache pageshow from third-party gateway (PayPal/Oceanpayment/Klarna) immediately unlocks submit
    const pageshowEvent = Object.assign(new Event('pageshow'), { persisted: true })
    win.dispatchEvent(pageshowEvent)
    flow = renderFlow()
    assert.equal(pageShowCalled, 1)
    assert.equal(flow.isSubmitting, false, 'pageshow persisted must unlock stale submit lock immediately')

    // 4. Confirmed paid state locks further submission & method changes
    flow.setIsPaidSuccess(true)
    flow = renderFlow()
    assert.equal(flow.isPaidSuccess, true)
    assert.equal(flow.beginSubmit(), false, 'confirmed paid state must prevent duplicate payment')
    flow.selectMethod('klarna')
    flow = renderFlow()
    assert.equal(flow.selectedMethod, 'paypal_ppcp', 'confirmed paid state must ignore method switch')
  })

  it('persists drafts via debounced save, deduplicated keepalive flush on visibilitychange+pagehide, restores on BFCache pageshow, and resets on session/gen change', async (t) => {
    const { win, doc } = setupMockWindowDocument(t)
    const runner = createHookRunner(t)
    const useFlow = createUseUnifiedCheckoutFlow(runner.hooks as any)

    const saves: Array<{ kind: string; target: string; draft: CheckoutDraft }> = []
    const keepalives: Array<{ kind: string; target: string }> = []
    const clears: Array<unknown> = []
    let restored: CheckoutDraft | null = null
    let sessionListener: (() => void) | undefined
    let genListener: (() => void) | undefined
    let resetCount = 0
    let untouched = false

    const draftApi: UnifiedDraftApi = {
      save: async (kind, target, draft) => {
        saves.push({ kind, target, draft })
        return true
      },
      saveKeepalive: (kind, target) => {
        keepalives.push({ kind, target })
        return true
      },
      restore: async () => SAMPLE_DRAFT,
      clear: (scope) => {
        clears.push(scope)
      },
      subscribeGenChanged: (fn) => {
        genListener = fn
        return () => {
          genListener = undefined
        }
      },
    }

    let currentDraft = { ...SAMPLE_DRAFT }
    const renderFlow = (deps: unknown[] = [currentDraft.email]) =>
      runner.run(() =>
        useFlow({
          debounceMs: 25,
          resolveDraftTarget: () => ({ kind: 'invoice', target: 'inv_unified_test' }),
          getDraftSnapshot: () => currentDraft,
          canPersistDraft: () => true,
          canRestoreOnPageShow: () => untouched,
          onRestoreDraft: (d) => {
            restored = d
          },
          subscribeSessionChange: (fn) => {
            sessionListener = fn
            return () => {
              sessionListener = undefined
            }
          },
          onSessionReset: () => {
            resetCount += 1
          },
          draftWatchDeps: deps,
          draftApi,
        } satisfies UseUnifiedCheckoutFlowOptions<string>)
      )

    let flow = renderFlow()
    // Real user edit -> deduplicated keepalive on back-to-back visibilitychange(hidden) + pagehide
    flow.draft.markEdited()
    currentDraft = { ...SAMPLE_DRAFT, email: 'edited@example.com' }
    flow = renderFlow([currentDraft.email])

    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    win.dispatchEvent(new Event('pagehide'))
    assert.equal(keepalives.length, 1, 'visibilitychange(hidden) + pagehide must emit strictly 1 keepalive for the same edit version')

    // Returning to visible resets leave-flushed guard; debounce confirms save
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    flow.draft.markEdited()
    currentDraft = { ...SAMPLE_DRAFT, email: 'edited2@example.com' }
    flow = renderFlow([currentDraft.email])
    await new Promise((r) => setTimeout(r, 45))
    assert.equal(saves.length, 1)
    assert.equal(saves[0].draft.email, 'edited2@example.com')
    assert.equal(flow.draft.hasUnconfirmedEdits(), false)

    // BFCache pageshow restores saved draft when untouched
    untouched = true
    win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(restored, SAMPLE_DRAFT)

    // Cross-tab session switch & pure-HTTP gen change both reset state & cancel dirty edits
    flow.draft.markEdited()
    assert.equal(flow.draft.hasUnconfirmedEdits(), true)
    const fireSession = sessionListener as (() => void) | undefined
    assert.ok(fireSession)
    fireSession()
    assert.equal(resetCount, 1)
    assert.equal(flow.draft.hasUnconfirmedEdits(), false)

    flow.draft.markEdited()
    const fireGen = genListener as (() => void) | undefined
    assert.ok(fireGen)
    fireGen()
    assert.equal(resetCount, 2)
    assert.equal(flow.draft.hasUnconfirmedEdits(), false)

    // Explicit clear resets dirty state and clears target draft
    flow.draft.clear({ kind: 'invoice', target: 'inv_unified_test' })
    assert.deepEqual(clears, [{ kind: 'invoice', target: 'inv_unified_test' }])
  })

  it('prefills signed-in email via useAccountEmailPrefill without overriding manual edits or violating restricted card masks', async (t) => {
    const runner = createHookRunner(t)
    const usePrefill = createUseAccountEmailPrefill(runner.hooks as any)

    const applied: string[] = []
    let allowApply = true
    let acceptMask = true
    let scope: string | null = 'card_1:0'

    const render = () =>
      runner.run(() =>
        usePrefill({
          scope,
          fetchSession: async () => ({
            authenticated: true,
            customer: { email: 'vip@365d4u.test' },
          }),
          canApply: () => allowApply,
          acceptEmail: () => acceptMask,
          onPrefill: (email) => applied.push(email),
        })
      )

    render()
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(applied, ['vip@365d4u.test'])

    // Mask mismatch skips prefill
    acceptMask = false
    scope = 'card_2:0'
    render()
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(applied, ['vip@365d4u.test'])

    // Manual user edit skips prefill
    acceptMask = true
    allowApply = false
    scope = 'card_3:0'
    render()
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(applied, ['vip@365d4u.test'])
  })

  it('merges and normalizes checkout address drafts safely without clobbering server fields', () => {
    const server = normalizeCheckoutAddressDraft({
      first_name: 'Jordan',
      last_name: 'Chen',
      address_1: '100 Main St',
      city: 'Boston',
      province: 'MA',
      postal_code: '02110',
      country_code: 'us',
      phone: '+16175550100',
    })
    assert.equal(server.country_code, 'US')

    // Empty draft returns server unchanged
    assert.deepEqual(mergeCheckoutAddressWithDraft(server, normalizeCheckoutAddressDraft({})), server)

    // Partial draft overrides only edited fields
    const merged = mergeCheckoutAddressWithDraft(server, {
      ...normalizeCheckoutAddressDraft({}),
      first_name: 'Alex',
      country_code: 'CA',
    })
    assert.equal(merged.first_name, 'Alex')
    assert.equal(merged.last_name, 'Chen')
    assert.equal(merged.country_code, 'CA')
  })

  it('renders UnifiedPaymentMethodSection with all 5 channels, unified OceanEmbeddedPanel, zero fixed-bottom bars, and zero disabled unpaid radios', (t) => {
    const runner = createHookRunner(t)
    const baseImports: Record<string, unknown> = {
      './CheckoutLayout': { checkoutUI: { methods: 'methods-cls', heading: 'heading-cls' } },
      './InstallmentBadge': { InstallmentBadge: 'InstallmentBadge' },
      './OceanEmbeddedPanel': { OceanEmbeddedPanel: 'OceanEmbeddedPanel' },
      '@/components/ui/Alert': { Alert: 'Alert' },
    }
    const unified = buildUnifiedCheckoutHarnessImports(
      runner.hooks,
      baseImports,
      expandHarnessElement
    )
    const { UnifiedPaymentMethodSection } = unified['./unified/UnifiedPaymentMethodSection'] as {
      UnifiedPaymentMethodSection: (props: Record<string, unknown>) => any
    }

    const methods = [
      { id: 'pp_paypal_paypal', label: 'PayPal', logoProvider: 'pp_paypal_paypal', available: true, radioTestId: 'm-paypal', detailNote: 'Pay via PayPal.' },
      { id: 'pp_oceanpayment_oceanpayment', label: 'Debit or Credit Card Payment', logoProvider: 'pp_oceanpayment_oceanpayment', isCard: true, available: true, radioTestId: 'm-card', detailNote: 'Card' },
      { id: 'pp_oceanpayment-applepay_oceanpayment', label: 'Apple Pay', logoProvider: 'pp_oceanpayment-applepay_oceanpayment', isApplePay: true, available: true, radioTestId: 'm-apple', detailNote: 'Apple Pay' },
      { id: 'pp_oceanpayment-klarna_oceanpayment', label: 'Pay with Klarna', logoProvider: 'pp_oceanpayment-klarna_oceanpayment', available: true, radioTestId: 'm-klarna', detailNote: 'Klarna' },
      { id: 'pp_oceanpayment-afterpay_oceanpayment', label: 'Afterpay', logoProvider: 'pp_oceanpayment-afterpay_oceanpayment', available: true, radioTestId: 'm-afterpay', detailNote: 'Afterpay' },
    ]

    const collectNodes = (node: any, out: any[] = []): any[] => {
      if (!node || typeof node !== 'object') return out
      if (Array.isArray(node)) {
        for (const item of node) collectNodes(item, out)
        return out
      }
      out.push(node)
      collectNodes(node.children, out)
      return out
    }

    for (const variant of ['native-radio', 'button-radio'] as const) {
      let selected = 'pp_oceanpayment_oceanpayment'
      const tree = UnifiedPaymentMethodSection({
        variant,
        methods,
        selectedId: selected,
        disabled: false,
        onSelect: (id: string) => {
          selected = id
        },
        oceanEmbedded: {
          panelId: 'test-ocean-panel',
          card: {
            enabled: true,
            attemptRef: 'att_1',
            sandbox: true,
            fields: {},
            onInlineCardChange: () => {},
            onProcessingChange: () => {},
            onDeclinedOrError: () => {},
            onPaymentComplete: () => {},
          },
        },
      })
      const nodes = collectNodes(tree)
      const radios = nodes.filter(
        (n) =>
          (variant === 'native-radio' && n.type === 'input' && n.props?.type === 'radio') ||
          (variant === 'button-radio' && n.type === 'button' && n.props?.role === 'radio')
      )
      assert.equal(radios.length, 5, `${variant}: must render all 5 payment channels`)
      for (const radio of radios) {
        assert.equal(radio.props.disabled, false, `${variant}: unpaid radio must remain enabled`)
      }
      const oceanPanels = nodes.filter((n) => n.type === 'OceanEmbeddedPanel')
      assert.equal(oceanPanels.length, 1, `${variant}: must mount unified OceanEmbeddedPanel when Card is selected`)
    }
  })

  it('enforces 3-adapter convergence, zero backdrop-blur, zero fixed bottom-0, zero confirm dialogs, and 100% route preservation', () => {
    const adapters = [
      'src/components/checkout/CheckoutPageClient.tsx',
      'src/components/CardCheckoutClient.tsx',
      'src/components/InvoiceCheckoutClient.tsx',
    ]
    const unifiedFiles = [
      'src/components/checkout/unified/useUnifiedCheckoutFlow.ts',
      'src/components/checkout/unified/UnifiedCheckoutLayout.tsx',
      'src/components/checkout/unified/UnifiedContactAddressForm.tsx',
      'src/components/checkout/unified/UnifiedPaymentMethodSection.tsx',
      'src/components/checkout/unified/CartOrderSummary.tsx',
      'src/components/checkout/unified/CardOrderSummary.tsx',
      'src/components/checkout/unified/CardPaidReceiptView.tsx',
      'src/components/checkout/unified/CardStatusBanners.tsx',
      'src/components/checkout/unified/DepositOptionalBrief.tsx',
      'src/components/checkout/unified/card-checkout-helpers.ts',
    ]

    for (const rel of adapters) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.match(src, /useUnifiedCheckoutFlow/, `${rel} must use shared useUnifiedCheckoutFlow`)
      assert.match(src, /UnifiedCheckoutLayout/, `${rel} must use shared UnifiedCheckoutLayout`)
      assert.match(src, /UnifiedContactAddressForm/, `${rel} must use shared UnifiedContactAddressForm`)
      assert.match(src, /UnifiedPaymentMethodSection/, `${rel} must use shared UnifiedPaymentMethodSection`)
      assert.match(src, /UnifiedCheckoutSubmitArea/, `${rel} must use shared UnifiedCheckoutSubmitArea`)
      assert.match(src, /UnifiedCheckoutTermsRow/, `${rel} must use shared UnifiedCheckoutTermsRow`)
      assert.equal(src.includes('<OceanEmbeddedPanel'), false, `${rel} must delegate OceanEmbeddedPanel mounting to UnifiedPaymentMethodSection`)
    }

    for (const rel of [...adapters, ...unifiedFiles]) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.doesNotMatch(src, /backdrop-blur|backdrop-filter/i, `${rel} must never use backdrop-blur/filter`)
      assert.doesNotMatch(src, /fixed\s+[^"']*bottom-0/, `${rel} must never render fixed bottom-0 floating pay bars`)
      assert.doesNotMatch(src, /window\.confirm\(|window\.alert\(/, `${rel} must never trigger redundant browser confirm/alert dialogs`)
      assert.equal(src.includes('localStorage'), false, `${rel} must never persist raw checkout PII in localStorage`)
    }

    // Verify all 5 checkout routes remain present and intact
    const routes = [
      'src/app/checkout/page.tsx',
      'src/app/pay/[token]/page.tsx',
      'src/app/pay/[token]/thank-you/page.tsx',
      'src/app/pay/deposit/[handle]/page.tsx',
      'src/app/payit/[number]/[key]/route.ts',
    ]
    for (const routeFile of routes) {
      const full = path.join(WEB_ROOT, routeFile)
      assert.equal(existsSync(full), true, `Checkout route file missing: ${routeFile}`)
    }
  })
})
