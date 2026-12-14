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
  ]) {
    assert.equal(existsSync(resolve(backend, file)), false, file)
  }
  for (const [widget, zone] of [
    ['product-attributes', 'product.details.after'],
    ['invoice-payment-link', 'order.details.side.after'],
    ['feishu-login', 'login.before'],
  ]) {
    const code = source('src/admin/widgets/' + widget + '.tsx')
    assert.match(code, /defineWidgetConfig\(/)
    assert.ok(code.includes(zone))
  }
  assert.doesNotMatch(source('src/admin/lib/staff-boundary.tsx'), /\bStaffNav\b/)
  assert.doesNotMatch(source('src/admin/lib/unified-orders.tsx'), /\/app\/billing|\/invoices\/new\//)
  assert.ok(page('email-log').includes('/app/order-center?id='))
})

test('business routes guard child components and only Order Center has a menu entry among its aliases', () => {
  for (const route of [
    'order-center', 'custom-orders', 'staff-access', 'store-settings', 'reviews',
    'product-reviews', 'email-log', 'staff-home', 'legacy-orders',
  ]) {
    assert.match(page(route), /<StaffBoundary>\s*(?:<\w+[^>]*\/>|\{null\})\s*<\/StaffBoundary>/, route)
  }
  assert.match(page('order-center'), /defineRouteConfig\(\{\s*label:\s*'d4u\.nav\.orderCenter',\s*translationNs:\s*'translation'/)
  for (const route of ['order-management', 'legacy-orders', 'invoices', 'staff-home']) {
    assert.doesNotMatch(page(route), /defineRouteConfig|export const config/, route)
  }
})
