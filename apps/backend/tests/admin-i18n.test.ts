import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import i18next from 'i18next'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { AdminLanguageSwitch } from '../src/admin/components/AdminLanguageSwitch'
import resources from '../src/admin/i18n'
import {
  ADMIN_BRAND_NAME, adminMessage, formatBrandDocumentTitle, getAdminLocale, getIntlLocale,
  isZh, setAdminLocale, translateAdmin,
} from '../src/admin/lib/admin-i18n'
import { ORDER_FILTER_VALUES, STAFF_ACTION_ORDER } from '../src/admin/lib/order-center-api'
import {
  KNOWN_TRACKING_WARNING_KEYS,
  TRACKING_ADAPTERS,
  TRACKING_BLOCKED_READINESS_REASONS,
  TRACKING_DELIVERY_STATUSES,
  TRACKING_ENTITIES,
  TRACKING_EVENTS,
  TRACKING_EVENT_SOURCES,
  TRACKING_MODES,
  TRACKING_ORDER_TYPES,
  TRACKING_PAYMENT_STAGES,
  TRACKING_STATUSES,
} from '../src/admin/lib/tracking-api'
import { VALID_CUSTOM_ORDER_ROLES } from '../src/admin/lib/staff-iam'
import { EMAIL_DEFAULTS } from '../src/lib/email-management'
import { WEBSITE_CONTENT } from '../src/lib/store-management'
import { STAFF_PAGES } from '../src/lib/staff-access'

const root = resolve(__dirname, '../src/admin')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
const variables = (value: string) =>
  Array.from(value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g), match => match[1]).sort()

function flatten(tree: unknown, prefix = '', result = new Map<string, string>()) {
  assert.ok(tree && typeof tree === 'object' && !Array.isArray(tree), prefix)
  for (const [name, value] of Object.entries(tree)) {
    const key = prefix + name
    if (typeof value === 'string') {
      assert.ok(value.trim(), key)
      assert.ok(!result.has(key), key)
      result.set(key, value)
    } else flatten(value, key + '.', result)
  }
  return result
}

function dictionary(locale: string) {
  const file = 'i18n/json/' + locale + '.json'
  const source = read(file)
  const dict = flatten(JSON.parse(source))
  // JSON.parse keeps the last duplicate silently. Check every object before comparing leaves.
  function visit(node: ts.Node) {
    if (ts.isObjectLiteralExpression(node)) {
      const names = new Set<string>()
      for (const prop of node.properties) {
        assert.ok(prop.name && ts.isStringLiteral(prop.name))
        assert.ok(!names.has(prop.name.text), file + ' duplicate property ' + prop.name.text)
        names.add(prop.name.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.parseJsonText(file, source))
  return dict
}

const en = dictionary('en')
const zh = dictionary('zhCN')

test('Admin dictionaries have matching nonempty leaves and interpolation variables', t => {
  assert.deepEqual(flatten(resources.en.translation), en)
  assert.deepEqual(flatten(resources.zhCN.translation), zh)
  assert.deepEqual([...en.keys()].sort(), [...zh.keys()].sort())
  for (const [key, text] of en) {
    assert.doesNotMatch(text, /\p{Script=Han}/u, key)
    assert.deepEqual(variables(text), variables(zh.get(key)!), key)
    for (const value of [text, zh.get(key)!]) {
      assert.doesNotMatch(value, /Medusa Store|Welcome to Medusa|Medusa 后台|Medusa 员工账号|365D4U Commerce/i, key)
    }
  }
  t.diagnostic(en.size + ' leaves per locale')
})

test('only the intended native brand strings overlap Dashboard resources', () => {
  const overrides = [
    'auth.login.noProviders', 'login.title', 'login.hint', 'invite.title', 'invite.successHint',
    'invite.successAction', 'notifications.accessibility.description',
  ].sort()
  for (const locale of ['en', 'zhCN'] as const) {
    const native = flatten(JSON.parse(read('../../node_modules/@medusajs/dashboard/src/i18n/translations/' + locale + '.json')))
    const dict = flatten(resources[locale].translation)
    assert.deepEqual([...dict.keys()].filter(k => !k.startsWith('d4u.')).sort(), overrides)
    assert.deepEqual([...dict.keys()].filter(k => native.has(k)).sort(), overrides)
    for (const key of overrides) assert.ok(dict.get(key)?.includes(ADMIN_BRAND_NAME), key)
  }
})

const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter(path => /\.tsx?$/.test(path))
  .map(path => ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true))

// Read the actual option arrays and error allowlists so adding a value requires translations.
function options(file: string, name: string): string[] {
  let values: string[] | undefined
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText() === name) {
      let init = node.initializer!
      if (ts.isAsExpression(init)) init = init.expression
      if (ts.isNewExpression(init)) init = init.arguments![0]
      assert.ok(ts.isArrayLiteralExpression(init), name)
      values = init.elements.map(item => {
        assert.ok(ts.isStringLiteral(item))
        return item.text
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(files.find(source => source.fileName === file)!)
  assert.ok(values?.length, name)
  return values!
}

test('all Admin literal and dynamic keys, route labels and supplied parameters resolve in both locales', t => {
  const custom = (name: string) => options('lib/custom-orders-api.ts', name)
  const fields = (name: string) => options('widgets/product-attributes.tsx', name)
  const domains: Record<string, readonly string[]> = {
    'd4u.staffAccess.roles.': VALID_CUSTOM_ORDER_ROLES,
    'd4u.staffAccess.pages.': STAFF_PAGES.map(p => p.id),
    'd4u.reviews.statuses.': options('routes/reviews/page.tsx', 'REVIEW_STATUSES'),
    'd4u.storeSettings.sections.': WEBSITE_CONTENT,
    'd4u.emailLog.templates.': Object.keys(EMAIL_DEFAULTS).flatMap(id =>
      ['name', 'trigger', 'recipient'].map(field => id + '.' + field)
    ),
    'd4u.emailLog.states.': options('routes/settings/email-log/page.tsx', 'EMAIL_STATES'),
    'd4u.widgets.productAttributes.fields.': [...fields('text'), ...fields('flags')],
    'd4u.orderCenter.legacy.statuses.': options('lib/unified-orders.tsx', 'LEGACY_STATUSES'),
    'd4u.orderCenter.kinds.': ORDER_FILTER_VALUES.order_kind,
    'd4u.orderCenter.sources.': ORDER_FILTER_VALUES.source,
    'd4u.orderCenter.orderStatuses.': ORDER_FILTER_VALUES.order_status,
    'd4u.orderCenter.paymentStatuses.': ORDER_FILTER_VALUES.payment_status,
    'd4u.orderCenter.refundStatuses.': ORDER_FILTER_VALUES.refund_status,
    'd4u.orderCenter.fulfillmentStatuses.': ORDER_FILTER_VALUES.fulfillment_status,
    'd4u.orderCenter.riskStatuses.': ORDER_FILTER_VALUES.risk_status,
    'd4u.orderCenter.aliasSources.': ['medusa', 'custom_id', 'custom_number', 'invoice', 'cd_no'],
    'd4u.orderCenter.actions.': STAFF_ACTION_ORDER,
    'd4u.customOrders.stages.s': [1, 2, 3, 4].flatMap(n => [n + 'Full', n + 'Short']),
    'd4u.customOrders.eventTypes.': custom('knownEventTypes').map(code => code.replaceAll('.', '_')),
    'd4u.customOrders.conflicts.': custom('KNOWN_CONFLICT_REASONS'),
    'd4u.customOrders.errors.': custom('KNOWN_ERROR_CODES'),
    'd4u.tracking.modes.': TRACKING_MODES,
    'd4u.tracking.statuses.': TRACKING_STATUSES,
    'd4u.tracking.deliveryStatuses.': TRACKING_DELIVERY_STATUSES,
    'd4u.tracking.eventNames.': TRACKING_EVENTS,
    'd4u.tracking.orderTypes.': TRACKING_ORDER_TYPES,
    'd4u.tracking.paymentStages.': TRACKING_PAYMENT_STAGES,
    'd4u.tracking.entities.': TRACKING_ENTITIES,
    'd4u.tracking.adapters.': TRACKING_ADAPTERS,
    'd4u.tracking.sources.': TRACKING_EVENT_SOURCES,
    'd4u.tracking.warnings.': KNOWN_TRACKING_WARNING_KEYS,
    'd4u.tracking.readiness.': TRACKING_BLOCKED_READINESS_REASONS,
  }
  const seen = new Set(['d4u.brand.name'])
  const labels = new Set<string>()
  function check(key: string, file: string) {
    assert.ok(en.has(key) && zh.has(key), file + ' missing ' + key)
    seen.add(key)
  }
  function visit(node: ts.Node) {
    const file = node.getSourceFile().fileName
    if (ts.isStringLiteralLike(node) && node.text.startsWith('d4u.')) check(node.text, file)
    if (ts.isJsxAttribute(node) && node.name.getText() === 'i18nKey') {
      const value = node.initializer
      const key = value && ts.isJsxExpression(value) ? value.expression : value
      assert.ok(key && ts.isStringLiteralLike(key), file)
      check(key.text, file)
    }
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateExpression(node)) {
      if (node.getText() !== "'中文'") assert.doesNotMatch(node.getText(), /\p{Script=Han}/u, file)
    }
    if (ts.isTemplateExpression(node) && node.head.text.startsWith('d4u.')) {
      const prefix = node.head.text
      assert.ok(domains[prefix], 'Add a dynamic key domain for ' + node.getText())
      const suffix = node.templateSpans.at(-1)!.literal.text
      for (const value of domains[prefix]) check(prefix + value + suffix, file)
    }
    if (ts.isCallExpression(node)) {
      const fn = node.expression.getText()
      const [key, params] = node.arguments
      if (fn === 'defineRouteConfig') {
        assert.ok(ts.isObjectLiteralExpression(key))
        const property = (name: string) => {
          const prop = key.properties.find(p => p.name?.getText() === name)
          assert.ok(prop && ts.isPropertyAssignment(prop) && ts.isStringLiteral(prop.initializer), file)
          return prop.initializer.text
        }
        assert.equal(property('translationNs'), 'translation')
        const label = property('label')
        check(label, file)
        labels.add(label)
      }
      if (['t', 'tr', 'translateAdmin', 'adminMessage'].includes(fn) && ts.isStringLiteralLike(key)) {
        check(key.text, file)
        const supplied = params && ts.isObjectLiteralExpression(params)
          ? params.properties.map(prop => prop.name!.getText()).sort() : []
        assert.deepEqual(supplied, [...new Set(variables(en.get(key.text)!))], key.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  for (const file of files) {
    visit(file)
  }
  assert.deepEqual(labels, new Set(Object.keys(resources.en.translation.d4u.nav).map(name => 'd4u.nav.' + name)))
  assert.deepEqual([...en.keys()].filter(key => key.startsWith('d4u.') && !seen.has(key)), [])
  t.diagnostic(files.length + ' source files, ' + labels.size + ' menu entries, ' + seen.size + ' custom keys')
})

test('offline translations normalize language codes, preserve rich values and brand page titles', () => {
  for (const code of ['zh', 'zh-CN', 'zhCN', 'zh_Hans', ' ZH-cn ']) {
    assert.ok(isZh(code))
    assert.equal(getIntlLocale(code), 'zh-CN')
    assert.equal(translateAdmin('d4u.nav.orderCenter', undefined, code), '统一订单中心')
  }
  assert.equal(translateAdmin('d4u.customOrders.finance.totalRows', { count: 7 }, 'en-US'),
    resources.en.translation.d4u.customOrders.finance.totalRows.replace('{{count}}', '7'))
  assert.equal(adminMessage('d4u.customOrders.finance.totalRows', { count: 0 }).join(''), '共 0 条')
  assert.equal(ADMIN_BRAND_NAME, '365d4u Store')
  assert.equal(resources.zhCN.translation.d4u.brand.name, ADMIN_BRAND_NAME)
  assert.equal(formatBrandDocumentTitle('Orders - Medusa'), 'Orders - 365d4u Store')
  assert.equal(formatBrandDocumentTitle('Medusa Admin'), ADMIN_BRAND_NAME)
  for (const script of ['configure-store', 'import-wordpress']) {
    assert.match(read('../scripts/' + script + '.ts'), /name:\s*"365d4u Store"/)
  }
})

test('switch follows i18next, persists both stores and tolerates blocked storage', async t => {
  const storage = new Map<string, string>()
  const document = { cookie: '', title: 'Medusa' }
  const window = { localStorage: { setItem: (k: string, v: string) => storage.set(k, v) } }
  Object.assign(globalThis, { window, document })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window')
    Reflect.deleteProperty(globalThis, 'document')
  })
  await i18next.init({ lng: 'en', resources, interpolation: { escapeValue: false } })
  for (const locale of ['zhCN', 'en'] as const) {
    await setAdminLocale(locale)
    assert.equal(i18next.language, locale)
    assert.equal(storage.get('lng'), locale)
    assert.equal(document.cookie, 'lng=' + locale + '; path=/; SameSite=Lax')
    const html = renderToStaticMarkup(createElement(AdminLanguageSwitch))
    assert.match(html, new RegExp('aria-pressed="true"[^>]*data-testid="admin-lang-' + locale + '"'))
    assert.ok(html.includes(resources[locale].translation.d4u.language.switcherAria))
  }
  await i18next.changeLanguage('zhCN')
  assert.equal(adminMessage('d4u.customOrders.finance.totalRows', { count: 7 }).join(''), '共 7 条')
  assert.equal(getAdminLocale(), 'zhCN')
  Object.defineProperty(window, 'localStorage', { get() { throw Error('blocked') } })
  Object.defineProperty(document, 'cookie', { set() { throw Error('blocked') } })
  await setAdminLocale('en')
  assert.equal(getAdminLocale(), 'en')
})
