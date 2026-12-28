import assert from 'node:assert/strict'
import test from 'node:test'
import { POST as login } from '../../src/app/api/auth/login/route.ts'
import { GET as session } from '../../src/app/api/auth/session/route.ts'
import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import { hasConsoleAccess, resolveNavPermissions } from '../../src/lib/permissions.ts'
import { STAFF_PAGE_IDS, translateStaffPage } from '../../src/lib/phase3-api.ts'
import {
  buildSaveEmployeeBody,
  buildSaveRoleBody,
  changePermissionSelection,
  getPermissionDescription,
  getPermissionLabel,
  STAFF_PERMISSION_CODES,
} from '../../src/lib/staff-access-api.ts'

const codes = ['pay-cli-read', 'pay-cli-create', 'pay-cli-manage'] as const
const grant = {
  enabled: true,
  super_admin: false,
  pages: [...codes],
  create_invoices: false,
  manage_payment_limit: false,
}

test('pay-cli-* permissions share bilingual labels and independent create/manage prerequisites', () => {
  for (const code of codes) {
    assert.ok(STAFF_PERMISSION_CODES.includes(code))
    assert.ok(STAFF_PAGE_IDS.includes(code))
    for (const locale of ['zh-CN', 'en'] as const) {
      const label = getPermissionLabel(code, locale)
      assert.notEqual(label, code)
      assert.equal(translateStaffPage(code, locale), label)
      assert.ok(getPermissionDescription(code, locale))
    }
  }

  // pay-cli-create implies pay-cli-read (not pay-cli-manage)
  assert.deepEqual(changePermissionSelection([], ['pay-cli-create'], true), ['pay-cli-read', 'pay-cli-create'])
  // pay-cli-manage implies pay-cli-read (not pay-cli-create)
  assert.deepEqual(changePermissionSelection([], ['pay-cli-manage'], true), ['pay-cli-read', 'pay-cli-manage'])
  // pay-cli-read alone grants only pay-cli-read
  assert.deepEqual(changePermissionSelection([], ['pay-cli-read'], true), ['pay-cli-read'])
  // Removing pay-cli-read removes both create and manage
  assert.deepEqual(changePermissionSelection(codes, ['pay-cli-read'], false), [])
  // Removing pay-cli-create keeps pay-cli-read and pay-cli-manage
  assert.deepEqual(changePermissionSelection(codes, ['pay-cli-create'], false), ['pay-cli-read', 'pay-cli-manage'])

  const role = buildSaveRoleBody('1', { name: 'Pay CLI', description: '', permissions: ['pay-cli-read', 'pay-cli-create'], subjects: [] })
  const employee = buildSaveEmployeeBody('1', 'person', {
    roleIds: [],
    directGrant: { isSuperAdmin: false, permissions: ['pay-cli-read', 'pay-cli-manage'] },
  })
  assert.deepEqual(role.role.permissions, ['pay-cli-read', 'pay-cli-create'])
  assert.deepEqual(employee.employee.directGrant.permissions, ['pay-cli-read', 'pay-cli-manage'])
})

test('pay-cli-* alone grants zero console access, zero web navigation, and zero BFF proxy routes', () => {
  for (const pages of [
    ['pay-cli-read'],
    ['pay-cli-create'],
    ['pay-cli-manage'],
    [...codes],
    [...codes, 'catalog-read', 'content-read', 'stories-read'],
  ]) {
    assert.equal(hasConsoleAccess({ ...grant, pages }), false, `Expected no console access for ${pages.join(',')}`)
    assert.deepEqual(resolveNavPermissions({ ...grant, pages }), resolveNavPermissions(null))
  }

  assert.equal(hasConsoleAccess({ ...grant, super_admin: true }), true)
  assert.deepEqual(
    resolveNavPermissions({ ...grant, pages: [...codes, 'orders'] }),
    resolveNavPermissions({ ...grant, pages: ['orders'] }),
  )

  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
    assert.equal(validateAdminProxySegments(['catalog-cli', 'pay', 'invoices'], method).ok, false)
    assert.equal(validateAdminProxySegments(['catalog-cli', 'pay', 'invoices', '123', 'void'], method).ok, false)
  }
})

test('browser login and session reject a pay-cli-only staff grant', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/auth/user/emailpass')) return Response.json({ token: 'tok_pay_cli_123' })
    assert.ok(url.endsWith('/admin/staff-access/me'))
    return Response.json({ grant })
  })
  const origin = 'http://localhost:3002'
  const response = await login(
    new Request(origin + '/api/auth/login', {
      method: 'POST',
      headers: { origin, host: 'localhost:3002', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'paycli@example.com', password: 'test' }),
    }),
  )
  assert.equal(response.status, 403)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal((await response.json()).code, 'ADMIN_ACCESS_PENDING')

  const current = await session(
    new Request(origin + '/api/auth/session', {
      headers: { cookie: 'd4u_admin_token=tok_valid_pay_cli' },
    }),
  )
  assert.equal(current.status, 403)
  const body = await current.json()
  assert.equal(body.authenticated, false)
  assert.equal(body.grant, null)
})
