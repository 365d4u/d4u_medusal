import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import {
  createUseAccountEmailPrefill,
  createUseUnifiedCheckoutFlow,
  detectApplePaySupport,
  mergeCheckoutAddressWithDraft,
  normalizeCheckoutAddressDraft,
} from '../src/components/checkout/unified/useUnifiedCheckoutFlow.ts'
import * as addressBookHelpers from '../src/lib/address-book-helpers.ts'
import * as depositCheckoutPolicy from '../src/lib/deposit-checkout-policy.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

const UNIFIED_UI_FILES = [
  'UnifiedCheckoutLayout',
  'UnifiedContactAddressForm',
  'UnifiedPaymentMethodSection',
  'CheckoutTrustPillars',
  'CartOrderSummary',
] as const

const transpiledCache = new Map<string, string>()

function transpileCheckoutComponent(relPath: string): string {
  const cached = transpiledCache.get(relPath)
  if (cached) return cached
  const source = readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      jsxFactory: 'element',
      jsxFragmentFactory: 'fragment',
    },
  })
  transpiledCache.set(relPath, outputText)
  return outputText
}

function transpileUnifiedUi(name: string): string {
  return transpileCheckoutComponent(path.join('src/components/checkout/unified', `${name}.tsx`))
}

/**
 * Expands stateless unified checkout shell/section components in lightweight
 * TSX unit test harnesses while preserving child mock boundaries.
 */
export function expandHarnessElement(
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): unknown {
  if (
    typeof type === 'function' &&
    (type.name === 'LegacyCardCheckoutClient' ||
      (type as { __expandInTestHarness?: boolean }).__expandInTestHarness)
  ) {
    return (type as (p: Record<string, unknown>) => unknown)({
      ...(props ?? {}),
      children: children.length === 1 ? children[0] : children,
    })
  }
  return { type, props: props ?? {}, children }
}

/**
 * Builds the `unified/*` module map for TSX component harnesses that mount
 * CheckoutPageClient / InvoiceCheckoutClient directly via `ts.transpileModule`.
 */
export function buildUnifiedCheckoutHarnessImports(
  hooks: any,
  baseImports: Record<string, unknown>,
  elementFn: (type: any, props: any, ...children: any[]) => any
): Record<string, unknown> {
  const flowExports = {
    detectApplePaySupport,
    useUnifiedCheckoutFlow: createUseUnifiedCheckoutFlow(hooks),
    useAccountEmailPrefill: createUseAccountEmailPrefill(hooks),
    mergeCheckoutAddressWithDraft,
    normalizeCheckoutAddressDraft,
  }

  const unifiedImports: Record<string, unknown> = {
    './unified/useUnifiedCheckoutFlow': flowExports,
    './checkout/unified/useUnifiedCheckoutFlow': flowExports,
    '@/lib/address-book-helpers': addressBookHelpers,
    '@/lib/deposit-checkout-policy': depositCheckoutPolicy,
  }

  const resolveForUnified = (key: string): unknown => {
    if (key === '../CheckoutLayout') return baseImports['./CheckoutLayout'] ?? {}
    if (key === '../CheckoutForm') return baseImports['./CheckoutForm'] ?? {}
    if (key === '../CheckoutValidationUI') return baseImports['./CheckoutValidationUI'] ?? {}
    if (key === '../InstallmentBadge') return baseImports['./InstallmentBadge'] ?? {}
    if (key === '../OceanEmbeddedPanel') return baseImports['./OceanEmbeddedPanel'] ?? {}
    if (key === '../PaymentContactAddressForm') return baseImports['./PaymentContactAddressForm'] ?? {}
    if (key === './CheckoutTrustPillars') return unifiedImports['./unified/CheckoutTrustPillars'] ?? {}
    if (key === '@/components/invoice/OrderPay.module.css') return { default: {} }
    return baseImports[key] ?? unifiedImports[key] ?? {}
  }

  const pickerCode = transpileCheckoutComponent('src/components/checkout/SavedAddressQuickPicker.tsx')
  const pickerExports: Record<string, unknown> = {}
  new Function('require', 'exports', 'element', 'fragment', pickerCode)(
    resolveForUnified,
    pickerExports,
    elementFn,
    'fragment'
  )
  unifiedImports['./SavedAddressQuickPicker'] = pickerExports
  unifiedImports['./checkout/SavedAddressQuickPicker'] = pickerExports
  unifiedImports['@/components/checkout/SavedAddressQuickPicker'] = pickerExports

  for (const name of UNIFIED_UI_FILES) {
    const code = transpileUnifiedUi(name)
    const exportsObj: Record<string, unknown> = {}
    new Function('require', 'exports', 'element', 'fragment', code)(
      resolveForUnified,
      exportsObj,
      elementFn,
      'fragment'
    )
    unifiedImports[`./unified/${name}`] = exportsObj
    unifiedImports[`./checkout/unified/${name}`] = exportsObj
  }

  return unifiedImports
}
