import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { AdminApiError } from '../../src/lib/api-client.ts'
import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  canPublishProducts,
  resolveNavPermissions,
} from '../../src/lib/permissions.ts'
import {
  formatProductPublishStatusError,
  getProductPublishToggleTarget,
  STAFF_PAGE_IDS,
  translateStaffPage,
  updateProductPublishStatus,
} from '../../src/lib/phase3-api.ts'
import {
  getPermissionDescription,
  getPermissionLabel,
  groupPermissionCodes,
  STAFF_PERMISSION_CODES,
  STAFF_PERMISSION_META,
} from '../../src/lib/staff-access-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

test('Item 621 Admin: products-publish is registered in staff permission catalog alongside category-publish', () => {
  assert.ok(STAFF_PERMISSION_CODES.includes('products-publish'))
  assert.ok(STAFF_PAGE_IDS.includes('products-publish'))

  const meta = STAFF_PERMISSION_META['products-publish']
  assert.equal(meta.code, 'products-publish')
  assert.equal(meta.group, STAFF_PERMISSION_META['category-publish'].group)
  assert.equal(meta.group, 'catalog_customers')

  assert.equal(getPermissionLabel('products-publish', 'zh-CN'), '商品上架/下架')
  assert.equal(getPermissionLabel('products-publish', 'en'), 'Product Publish / Unpublish')
  assert.ok(getPermissionDescription('products-publish', 'zh-CN').length > 0)
  assert.ok(getPermissionDescription('products-publish', 'en').length > 0)

  assert.equal(translateStaffPage('products-publish', 'zh-CN'), '商品上架/下架')
  assert.equal(translateStaffPage('products-publish', 'en'), 'Product Publish / Unpublish')

  const groups = groupPermissionCodes(STAFF_PERMISSION_CODES)
  const catalogGroup = groups.find(g => g.key === 'catalog_customers')
  assert.ok(catalogGroup, 'Expected catalog_customers permission group')
  assert.ok(catalogGroup.items.some(item => item.code === 'products-publish'))
  assert.ok(catalogGroup.items.some(item => item.code === 'category-publish'))
})

test('Item 621 Admin: canPublishProducts is independent and NEVER unlocks canWriteNativeProducts for non-superadmin', () => {
  const baseGrant = {
    enabled: true,
    super_admin: false,
    pages: [] as string[],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff' as const,
  }

  // Only `products` (no `products-publish`) -> can read products page, cannot publish/unpublish, cannot write native
  const readOnlyGrant = { ...baseGrant, pages: ['products'] }
  const readOnlyPerms = resolveNavPermissions(readOnlyGrant)
  assert.equal(readOnlyPerms.canAccessProducts, true)
  assert.equal(readOnlyPerms.canPublishProducts, false)
  assert.equal(readOnlyPerms.canWriteNativeProducts, false)
  assert.equal(canPublishProducts(readOnlyGrant), false)

  // `products` + `products-publish` -> unlocks publish/unpublish ONLY, never native edits
  const publisherGrant = { ...baseGrant, pages: ['products', 'products-publish'] }
  const publisherPerms = resolveNavPermissions(publisherGrant)
  assert.equal(publisherPerms.canAccessProducts, true)
  assert.equal(publisherPerms.canPublishProducts, true)
  assert.equal(publisherPerms.canWriteNativeProducts, false)
  assert.equal(publisherPerms.canWriteCustomers, false)
  assert.equal(publisherPerms.canWriteStoreReviews, false)
  assert.equal(publisherPerms.canWriteProductReviews, false)
  assert.equal(canPublishProducts(publisherGrant), true)

  // Only `products-publish` (without `products`) -> does NOT grant products page entry or native writes
  const publishOnlyGrant = { ...baseGrant, pages: ['products-publish'] }
  const publishOnlyPerms = resolveNavPermissions(publishOnlyGrant)
  assert.equal(publishOnlyPerms.canAccessProducts, false)
  assert.equal(publishOnlyPerms.canPublishProducts, true)
  assert.equal(publishOnlyPerms.canWriteNativeProducts, false)
  assert.equal(canPublishProducts(publishOnlyGrant), true)

  // Disabled grants fail closed even with super_admin or products-publish
  assert.equal(canPublishProducts({ ...publisherGrant, enabled: false }), false)
  assert.equal(canPublishProducts({ ...baseGrant, super_admin: true, enabled: false }), false)
  assert.equal(resolveNavPermissions({ ...publisherGrant, enabled: false }).canPublishProducts, false)

  // Pending/unauthenticated sessions fail closed
  const makeSession = (overrides: { authenticated: boolean; pending_access: boolean }) => ({
    ...overrides,
    auth_provider: 'iam' as const,
    iam_profile: null,
    pages: [],
    grant: publisherGrant,
  })
  assert.equal(
    canPublishProducts(makeSession({ authenticated: false, pending_access: false })),
    false
  )
  assert.equal(
    canPublishProducts(makeSession({ authenticated: true, pending_access: true })),
    false
  )
  assert.equal(
    canPublishProducts(makeSession({ authenticated: true, pending_access: false })),
    true
  )

  // Super admin has both
  const superGrant = { ...baseGrant, super_admin: true }
  const superPerms = resolveNavPermissions(superGrant)
  assert.equal(superPerms.canPublishProducts, true)
  assert.equal(superPerms.canWriteNativeProducts, true)
  assert.equal(canPublishProducts(superGrant), true)
})

test('Item 621 Admin: proxy-guard strictly allowlists POST /products/:id/status while preserving other /products routes', () => {
  // Valid POST /products/:id/status
  const okSeg = validateAdminProxySegments(['products', 'prod_01ABC-def_9', 'status'], 'POST')
  assert.equal(okSeg.ok, true)
  if (okSeg.ok) {
    assert.equal(okSeg.prefix, 'products')
    assert.equal(okSeg.adminPath, '/admin/products/prod_01ABC-def_9/status')
    assert.equal(validateAdminProxyMethod(okSeg.prefix, okSeg.adminPath, 'POST').ok, true)
  }

  // Non-POST methods rejected with 405
  for (const method of ['GET', 'DELETE', 'PATCH', 'PUT', 'HEAD']) {
    const segRes = validateAdminProxySegments(['products', 'prod_01ABC', 'status'], method)
    assert.equal(segRes.ok, false, `Expected ${method} to fail segment method check`)
    if (!segRes.ok) {
      assert.equal(segRes.status, 405)
      assert.equal(segRes.code, 'METHOD_NOT_ALLOWED')
      assert.equal(segRes.allow, 'POST')
    }

    const methodRes = validateAdminProxyMethod(
      'products',
      '/admin/products/prod_01ABC/status',
      method
    )
    assert.equal(methodRes.ok, false, `Expected ${method} to fail method validator`)
    if (!methodRes.ok) {
      assert.equal(methodRes.status, 405)
      assert.equal(methodRes.allow, 'POST')
    }
  }

  // Extra segments, invalid IDs, wrong casing, wrong depth rejected with 403
  for (const bad of [
    ['products', 'prod_01', 'status', 'extra'],
    ['products', 'status'],
    ['products', 'batch', 'status'],
    ['products', 'not_a_product_id', 'status'],
    ['products', 'prod_', 'status'],
    ['products', `prod_${'a'.repeat(81)}`, 'status'],
    ['products', 'prod_01', 'STATUS'],
    ['products', 'prod_01', 'variants', 'status'],
  ]) {
    const res = validateAdminProxySegments(bad, 'POST')
    assert.equal(res.ok, false, `Expected ${JSON.stringify(bad)} to be rejected`)
    if (!res.ok) {
      assert.equal(res.status, 403)
      assert.equal(res.code, 'PROXY_PREFIX_FORBIDDEN')
    }
  }

  // Path traversal rejected with 400
  for (const traversal of [
    ['products', '..', 'status'],
    ['products', 'prod_1%2Fvariants', 'status'],
  ]) {
    const res = validateAdminProxySegments(traversal, 'POST')
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.status, 400)
      assert.equal(res.code, 'PATH_TRAVERSAL_BLOCKED')
    }
  }

  // Existing /products routes remain unaffected
  for (const [segs, method] of [
    [['products'], 'GET'],
    [['products'], 'POST'],
    [['products', 'prod_01'], 'GET'],
    [['products', 'prod_01'], 'POST'],
    [['products', 'prod_01', 'variants'], 'GET'],
    [['products', 'prod_01', 'variants', 'var_01'], 'POST'],
    [['products', 'prod_01', 'options', 'batch'], 'POST'],
  ] as const) {
    const segRes = validateAdminProxySegments(segs, method)
    assert.equal(segRes.ok, true, `Expected ${method} ${segs.join('/')} to remain allowed`)
    if (segRes.ok) {
      assert.equal(validateAdminProxyMethod(segRes.prefix, segRes.adminPath, method).ok, true)
    }
  }
})

test('Item 621 Admin: updateProductPublishStatus sends minimal payload and maps errors cleanly', async () => {
  assert.equal(getProductPublishToggleTarget('draft'), 'published')
  assert.equal(getProductPublishToggleTarget('published'), 'draft')
  assert.equal(getProductPublishToggleTarget('proposed'), null)
  assert.equal(getProductPublishToggleTarget('rejected'), null)
  assert.equal(getProductPublishToggleTarget(undefined), null)

  let seenUrl = ''
  let seenMethod = ''
  let seenBody = ''
  const result = await updateProductPublishStatus('prod_abc123', 'published', {
    fetchImpl: async (input, init) => {
      seenUrl = String(input)
      seenMethod = init?.method || ''
      seenBody = String(init?.body || '')
      return Response.json({ product: { id: 'prod_abc123', status: 'published' } })
    },
  })
  assert.equal(seenUrl, '/api/admin/products/prod_abc123/status')
  assert.equal(seenMethod, 'POST')
  assert.deepEqual(JSON.parse(seenBody), { status: 'published' })
  assert.deepEqual(result, { product: { id: 'prod_abc123', status: 'published' } })

  // Rejects invalid productId before firing fetch
  await assert.rejects(
    () => updateProductPublishStatus('invalid-id', 'published'),
    (err: unknown) =>
      err instanceof AdminApiError &&
      err.status === 400 &&
      err.code === 'INVALID_PRODUCT_STATUS_REQUEST'
  )

  // Error formatting for INTERNAL_PRODUCT / PRODUCT_STATUS_CONFLICT / 403 / 401
  assert.match(
    formatProductPublishStatusError(new AdminApiError(403, 'forbidden', 'INTERNAL_PRODUCT'), 'zh-CN'),
    /内部草稿商品不可上架/
  )
  assert.match(
    formatProductPublishStatusError(
      new AdminApiError(409, 'conflict', 'PRODUCT_STATUS_CONFLICT'),
      'zh-CN'
    ),
    /仅草稿与已上架商品可切换/
  )
  assert.match(
    formatProductPublishStatusError(new AdminApiError(403, 'forbidden', 'FORBIDDEN'), 'zh-CN'),
    /暂无商品上架或下架权限/
  )
  assert.match(
    formatProductPublishStatusError(new AdminApiError(401, 'unauth', 'UNAUTHORIZED'), 'zh-CN'),
    /重新登录/
  )
})

test('Item 621 Admin: UI files keep zero backdrop-blur and keep native product form locked to canWriteNative', () => {
  const sheetSrc = readFileSync(
    path.join(ADMIN_ROOT, 'src/components/products/product-editor-sheet.tsx'),
    'utf8'
  )
  const pageSrc = readFileSync(
    path.join(ADMIN_ROOT, 'src/app/(console)/products/page.tsx'),
    'utf8'
  )
  const matrixSrc = readFileSync(
    path.join(ADMIN_ROOT, 'src/components/settings/staff/permission-matrix.tsx'),
    'utf8'
  )

  for (const [label, src] of [
    ['product-editor-sheet.tsx', sheetSrc],
    ['products/page.tsx', pageSrc],
    ['permission-matrix.tsx', matrixSrc],
  ] as const) {
    assert.equal(/backdrop-(?:blur|filter)/i.test(src), false, `${label} must not use backdrop-blur`)
  }

  assert.match(
    sheetSrc,
    /disabled=\{!canWriteNative \|\| savingBasic \|\| !isProductLoaded\}/,
    'Basic product form fieldset must remain gated strictly by canWriteNative'
  )
  assert.match(
    sheetSrc,
    /const canWriteNative = permissions\.canWriteNativeProducts/,
    'canWriteNative must remain bound to permissions.canWriteNativeProducts'
  )
  assert.match(
    sheetSrc,
    /const canPublishProducts = permissions\.canPublishProducts/,
    'canPublishProducts must be resolved independently'
  )
})
