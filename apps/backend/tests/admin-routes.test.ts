import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'

const backend = resolve(__dirname, '..')
const source = (file: string) => readFileSync(resolve(backend, file), 'utf8')
const page = (route: string) => source('src/admin/routes/' + route + '/page.tsx')

test('Admin uses native Dashboard routes and widgets without Vite overrides', () => {
  assert.doesNotMatch(source('medusa-config.ts'), /\bvite\b|staffAdminPlugin|adminWorkspacePlugin/i)
  for (const file of [
    'src/lib/staff-admin-vite.ts',
    'src/lib/admin-workspace-vite.ts',
    'src/admin/lib/product-workspace.tsx',
    'src/admin/lib/product-general-editor.tsx',
    'src/admin/routes/billing/page.tsx',
    'src/admin/components/staff-iam/StaffSessionBar.tsx',
  ]) {
    assert.equal(existsSync(resolve(backend, file)), false, file)
  }
  for (const [widget, zone] of [
    ['product-attributes', 'product.details.after'],
    ['invoice-payment-link', 'order.details.side.after'],
    ['feishu-login', 'login.before'],
    ['profile-language', 'profile.details.after'],
    ['profile-iam-apps', 'profile.details.after'],
  ]) {
    const code = source('src/admin/widgets/' + widget + '.tsx')
    assert.match(code, /defineWidgetConfig\(/)
    assert.ok(code.includes(zone))
  }
  assert.doesNotMatch(source('src/admin/lib/staff-boundary.tsx'), /\bStaffNav\b/)
  assert.doesNotMatch(source('src/admin/lib/unified-orders.tsx'), /\/app\/billing|\/invoices\/new\/|\/app\/email-log/)
  assert.ok(source('src/admin/lib/unified-orders.tsx').includes('/app/settings/email-log'))
  assert.ok(page('settings/email-log').includes('/app/order-center?id='))
  assert.doesNotMatch(source('src/admin/widgets/profile-iam-apps.tsx'), /AdminLanguageSwitch|backdrop-blur/)
  assert.doesNotMatch(source('src/admin/lib/management-ui.tsx'), /AdminLanguageSwitch/)
  assert.doesNotMatch(source('src/admin/lib/staff-boundary.tsx'), /AdminLanguageSwitch/)
  for (const file of [
    'src/admin/lib/management-ui.tsx',
    'src/admin/lib/unified-orders.tsx',
    'src/admin/routes/custom-orders/page.tsx',
    'src/admin/routes/reviews/page.tsx',
    'src/admin/routes/product-reviews/page.tsx',
    'src/admin/routes/settings/store-settings/page.tsx',
    'src/admin/routes/settings/email-log/page.tsx',
    'src/admin/routes/settings/staff-access/page.tsx',
    'src/admin/routes/tracking/page.tsx',
    'src/admin/components/tracking/TrackingWorkbench.tsx',
    'src/admin/components/tracking/TrackingOverviewSection.tsx',
  ]) {
    assert.doesNotMatch(source(file), /StaffSessionBar|staff-session-bar|AdminLanguageSwitch/, file)
  }
})

test('business routes guard child components, move config pages to settings, and give main entries dedicated icons', () => {
  for (const route of [
    'order-center', 'custom-orders', 'tracking', 'settings/staff-access', 'settings/store-settings',
    'reviews', 'product-reviews', 'settings/email-log', 'staff-home', 'legacy-orders',
  ]) {
    assert.match(page(route), /<StaffBoundary>\s*(?:<\w+[^>]*\/>|\{null\})\s*<\/StaffBoundary>/, route)
  }
  for (const [route, labelKey, iconName] of [
    ['order-center', 'd4u.nav.orderCenter', 'ShoppingBag'],
    ['custom-orders', 'd4u.nav.customOrders', 'Sparkles'],
    ['tracking', 'd4u.nav.tracking', 'ChartActivity'],
    ['reviews', 'd4u.nav.reviews', 'Star'],
    ['product-reviews', 'd4u.nav.productReviews', 'ChatBubbleLeftRight'],
  ]) {
    const code = page(route)
    assert.match(code, new RegExp(`defineRouteConfig\\(\\{[\\s\\S]*label:\\s*'${labelKey.replaceAll('.', '\\.')}'[\\s\\S]*translationNs:\\s*'translation'[\\s\\S]*icon:\\s*${iconName}`), route)
  }
  for (const [route, labelKey] of [
    ['settings/store-settings', 'd4u.nav.storeSettings'],
    ['settings/staff-access', 'd4u.nav.staffAccess'],
    ['settings/email-log', 'd4u.nav.emailLog'],
  ]) {
    const code = page(route)
    assert.match(code, new RegExp(`defineRouteConfig\\(\\{\\s*label:\\s*'${labelKey.replaceAll('.', '\\.')}',\\s*translationNs:\\s*'translation'`), route)
  }
  for (const route of [
    'order-management', 'legacy-orders', 'invoices', 'staff-home',
    'store-settings', 'staff-access', 'email-log',
  ]) {
    assert.doesNotMatch(page(route), /defineRouteConfig|export const config/, route)
  }
  for (const legacy of ['store-settings', 'staff-access', 'email-log']) {
    const code = page(legacy)
    assert.ok(code.includes(`/settings/${legacy}`), legacy)
    assert.match(code, /search/, legacy)
    assert.match(code, /hash/, legacy)
  }
})
