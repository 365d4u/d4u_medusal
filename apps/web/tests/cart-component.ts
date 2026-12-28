import { readFileSync } from 'node:fs'
import type { TestContext } from 'node:test'
import ts from 'typescript'
import * as contactConfig from '../src/content/pages/contact-config.ts'
import * as checkoutValidation from '../src/lib/checkout-validation.ts'
import { createUseCheckoutValidation } from '../src/components/checkout/useCheckoutValidation.ts'
import {
  buildUnifiedCheckoutHarnessImports,
  expandHarnessElement,
} from './unified-harness-imports.ts'
import * as store from '../src/lib/store-api.ts'
import * as format from '../src/lib/format.ts'
import * as installments from '../src/lib/installments.ts'

// Run the actual TSX callbacks with deterministic hooks. The node test runner
// has no DOM. Preserve refs and dependency changes across explicit renders.
export function component(
  t: { after: (cleanup: () => void) => void },
  name: string,
  modules: Record<string, unknown>,
  exportName = name.split('/').at(-1)!
) {
  const source = readFileSync(new URL('../src/components/' + name + '.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'element',
    jsxFragmentFactory: 'fragment',
  } })
  let index = 0
  const slots: any[] = []
  const effects: (() => void)[] = []
  const memo = (create: () => unknown, deps: unknown[]) => {
    const i = index++
    if (!slots[i] || deps.some((value, j) => slots[i].deps[j] !== value)) {
      slots[i] = { deps, value: create() }
    }
    return slots[i].value
  }
  const hooks = {
    createContext: () => ({ Provider: 'Provider' }),
    useId: () => memo(() => 'test-id-' + index, []),
    useState(initial: unknown) {
      const i = index++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
    },
    useRef: (current: unknown) => memo(() => ({ current }), []),
    useMemo: memo,
    useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
    useEffect(run: () => void | (() => void), deps: unknown[]) {
      const i = index
      const old = slots[i]
      memo(() => effects.push(() => { old?.cleanup?.(); slots[i].cleanup = run() }), deps)
    },
  }
  t.after(() => { for (const slot of slots) slot?.cleanup?.() })
  const imports: Record<string, unknown> = {
    '@/content/pages/contact-config': contactConfig,
    '@/lib/installments': installments,
    '@/lib/checkout-validation': checkoutValidation,
    './useCheckoutValidation': { useCheckoutValidation: createUseCheckoutValidation(hooks as any) },
    './checkout/useCheckoutValidation': { useCheckoutValidation: createUseCheckoutValidation(hooks as any) },
    './CheckoutValidationUI': {
      CheckoutFieldErrorText: 'CheckoutFieldErrorText',
      CheckoutMobileStickyBar: 'CheckoutMobileStickyBar',
      CheckoutValidationSummaryBanner: 'CheckoutValidationSummaryBanner',
    },
    '@/lib/checkout-draft': {
      restoreCheckoutDraft: async () => null,
      saveCheckoutDraft: async () => true,
      saveCheckoutDraftKeepalive: () => true,
      clearCheckoutDraft: () => {},
      clearCheckoutDraftsByKind: () => {},
    },
    './CheckoutLayout': { checkoutUI: {} },
    react: hooks, '@/lib/store-api': store, '@/lib/format': format, '@/lib/countries': { COUNTRY_OPTIONS: [] },
    '@/lib/attribution': { isPrivateAttributionPath: () => true, readBrowserAttribution: () => null }, ...modules,
  }
  const exports: Record<string, Function> = {}
  const element = (type: any, props: any, ...children: any[]) =>
    expandHarnessElement(type, props, ...children)
  Object.assign(imports, buildUnifiedCheckoutHarnessImports(hooks, imports, element))
  new Function('require', 'exports', 'element', 'fragment', 'document', outputText)(
    (key: string) => imports[key] ?? {}, exports, element, 'fragment', Object.assign(new EventTarget(), { getElementById: () => null, querySelector: () => null })
  )
  return (props: object = {}) => {
    index = 0
    const tree = exports[exportName](props)
    for (const run of effects.splice(0)) run()
    return tree
  }
}

export function find(tree: any, matches: (node: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return
  if (!Array.isArray(tree) && matches(tree)) return tree
  for (const child of Array.isArray(tree) ? tree : tree.children ?? []) {
    const result = find(child, matches)
    if (result) return result
  }
}

export function browser(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const stored = new Map<string, string>()
  const tab = Object.assign(new EventTarget(), {
    location: { pathname: '/checkout' },
    localStorage: { setItem: (key: string, value: string) => stored.set(key, value) },
  })
  const activate = () => Object.defineProperty(globalThis, 'window', { configurable: true, value: tab })
  const replay = (key: string, value: string) => tab.dispatchEvent(Object.assign(new Event('storage'), { key, newValue: value }))
  activate()
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  return { activate, replay, stored }
}
