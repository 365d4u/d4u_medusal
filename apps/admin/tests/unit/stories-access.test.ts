import assert from 'node:assert/strict'
import test from 'node:test'
import { POST as login } from '../../src/app/api/auth/login/route.ts'
import { GET as session } from '../../src/app/api/auth/session/route.ts'
import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import { hasConsoleAccess, resolveNavPermissions } from '../../src/lib/permissions.ts'
import { STAFF_PAGE_IDS, translateStaffPage } from '../../src/lib/phase3-api.ts'
import {
  buildSaveEmployeeBody, buildSaveRoleBody, changePermissionSelection,
  getPermissionDescription, getPermissionLabel,
} from '../../src/lib/staff-access-api.ts'

const codes = ['stories-read', 'stories-edit', 'stories-publish'] as const
const grant = {
  enabled: true, super_admin: false, pages: [...codes], create_invoices: false, manage_payment_limit: false,
}

test('Role and direct grants share bilingual Stories labels and independent edit and publish permissions', () => {
  for (const code of codes) {
    assert.ok(STAFF_PAGE_IDS.includes(code))
    for (const locale of ['zh-CN', 'en'] as const) {
      const label = getPermissionLabel(code, locale)
      assert.match(label, locale === 'en' ? /Story Videos/ : /故事短视频/)
      assert.equal(translateStaffPage(code, locale), label)
      const description = getPermissionDescription(code, locale)
      assert.ok(description)
      assert.doesNotMatch(label + description, /CLI|R2|BFF|stories-/)
    }
    const permissions = changePermissionSelection([], [code], true)
    assert.deepEqual(permissions, code === 'stories-read' ? [code] : ['stories-read', code])
    const role = buildSaveRoleBody('1', { name: '短视频', description: '', permissions, subjects: [] })
    const employee = buildSaveEmployeeBody('1', 'person', { roleIds: [], directGrant: { isSuperAdmin: false, permissions } })
    assert.deepEqual(role.role.permissions, permissions)
    assert.deepEqual(employee.employee.directGrant.permissions, permissions)
  }
  assert.deepEqual(changePermissionSelection(codes, ['stories-read'], false), [])
})

test('Stories alone grant no console navigation, business writes or browser proxy routes', () => {
  for (const pages of [...codes.map(code => [code]), [...codes], [...codes, 'catalog-read', 'content-read']]) {
    assert.deepEqual(resolveNavPermissions({ ...grant, pages }), resolveNavPermissions(null))
  }
  assert.equal(hasConsoleAccess({ ...grant, super_admin: true }), true)
  assert.deepEqual(resolveNavPermissions({ ...grant, pages: [...codes, 'orders'] }),
    resolveNavPermissions({ ...grant, pages: ['orders'] }))
  for (const method of ['GET', 'PUT', 'DELETE', 'POST']) {
    assert.equal(validateAdminProxySegments(['catalog-cli', 'stories', 'homepage', 'draft'], method).ok, false)
  }
})

test('Browser login and current sessions reject an enabled Stories-only grant', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/auth/user/emailpass')) return Response.json({ token: 'tok_login_456' })
    assert.ok(url.endsWith('/admin/staff-access/me'))
    return Response.json({ grant })
  })
  const origin = 'http://localhost:3002'
  const response = await login(new Request(origin + '/api/auth/login', {
    method: 'POST', headers: { origin, host: 'localhost:3002', 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'staff@example.com', password: 'test' }),
  }))
  assert.equal(response.status, 403)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal((await response.json()).code, 'ADMIN_ACCESS_PENDING')
  const current = await session(new Request(origin + '/api/auth/session', {
    headers: { cookie: 'd4u_admin_token=tok_valid_123' },
  }))
  assert.equal(current.status, 403)
  const body = await current.json()
  assert.equal(body.authenticated, false)
  assert.equal(body.grant, null)
})
