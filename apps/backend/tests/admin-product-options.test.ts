import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Modules } from '@medusajs/framework/utils'
import {
  findNormalizedDuplicateOptionValues,
  isPluralSimilarOptionValueKey,
  normalizeOptionValueKey,
  pickCanonicalOptionSpelling,
} from '../src/shared/contracts'
import {
  listProductOptionSuggestions,
  ProductOptionAdminError,
  syncProductOptionAndVariants,
} from '../src/lib/admin-product-options'
import { sharedPool } from '../src/db/pool'
import { safeCatalogWrite } from '../src/lib/admin-product-status'
import { allowsStaffRequest, type StaffGrant } from '../src/lib/staff-access'
import { GET as getOptionSuggestionsRoute } from '../src/api/admin/products/option-suggestions/route'
import { POST as postOptionSyncRoute } from '../src/api/admin/products/[id]/options/[optionId]/sync/route'

function makeFakeProduct(overrides: Partial<any> = {}) {
  return {
    id: 'prod_ring_01',
    title: 'Moissanite Signet Ring',
    handle: 'moissanite-signet-ring',
    metadata: {},
    options: [
      {
        id: 'opt_material',
        title: 'Material',
        is_exclusive: true,
        values: [
          { id: 'optval_brass_old', value: 'brassmoissanites' },
          { id: 'optval_silver', value: 'Silver' },
        ],
      },
      {
        id: 'opt_size',
        title: 'Size',
        is_exclusive: true,
        values: [
          { id: 'optval_us6', value: 'US 6' },
          { id: 'optval_us7', value: 'US 7' },
        ],
      },
    ],
    variants: [
      {
        id: 'variant_1',
        title: 'brassmoissanites / US 6',
        sku: 'RING-BM-6',
        options: [
          { id: 'optval_brass_old', value: 'brassmoissanites', option_id: 'opt_material', option: { id: 'opt_material', title: 'Material' } },
          { id: 'optval_us6', value: 'US 6', option_id: 'opt_size', option: { id: 'opt_size', title: 'Size' } },
        ],
      },
      {
        id: 'variant_2',
        title: 'brassmoissanites / US 7',
        sku: 'RING-BM-7',
        options: [
          { id: 'optval_brass_old', value: 'brassmoissanites', option_id: 'opt_material', option: { id: 'opt_material', title: 'Material' } },
          { id: 'optval_us7', value: 'US 7', option_id: 'opt_size', option: { id: 'opt_size', title: 'Size' } },
        ],
      },
    ],
    ...overrides,
  }
}

test('normalizeOptionValueKey strips whitespace and punctuation while preserving letters, digits, and CJK', () => {
  assert.equal(normalizeOptionValueKey('  Brass Moissanite  '), 'brassmoissanite')
  assert.equal(normalizeOptionValueKey('brass-moissanite'), 'brassmoissanite')
  assert.equal(normalizeOptionValueKey('brass_moissanite'), 'brassmoissanite')
  assert.equal(normalizeOptionValueKey('Brass / Moissanite'), 'brassmoissanite')
  assert.equal(normalizeOptionValueKey('Brass & Moissanite'), 'brassmoissanite')
  assert.equal(normalizeOptionValueKey('14K-Gold'), '14kgold')
  assert.equal(normalizeOptionValueKey('14k gold'), '14kgold')
  assert.equal(normalizeOptionValueKey('18"'), '18')
  assert.equal(normalizeOptionValueKey('US-6'), 'us6')
  assert.equal(normalizeOptionValueKey('US 6'), 'us6')
  assert.equal(normalizeOptionValueKey('18K 黄金 (足金)'), '18k黄金足金')
  assert.equal(normalizeOptionValueKey('１４Ｋ　黄金'), '14k黄金')
  assert.equal(normalizeOptionValueKey("Rose's Gold, (V2)."), 'rosesgoldv2')
  assert.equal(normalizeOptionValueKey(' --- / ___ '), '')

  assert.equal(isPluralSimilarOptionValueKey('Brass Moissanite', 'brassmoissanites'), true)
  assert.equal(isPluralSimilarOptionValueKey('14K Gold', '14kgolds'), true)
  assert.equal(isPluralSimilarOptionValueKey('Box', 'boxes'), true)
  assert.equal(isPluralSimilarOptionValueKey('Brass Moissanite', 'brass-moissanite'), false)
  assert.equal(isPluralSimilarOptionValueKey('18', '18s'), false)
  assert.equal(isPluralSimilarOptionValueKey('US', 'U'), false)

  const dupes = findNormalizedDuplicateOptionValues(['Brass Moissanite', 'Silver', 'brass-moissanite'])
  assert.deepEqual(dupes, [
    { first: 'Brass Moissanite', duplicate: 'brass-moissanite', normalizedKey: 'brassmoissanite' },
  ])
})

test('pickCanonicalOptionSpelling prefers clean spaced Title Case without hyphens/underscores, then count', () => {
  assert.equal(
    pickCanonicalOptionSpelling([
      { value: 'brassmoissanite', count: 12 },
      { value: 'brass-moissanite', count: 8 },
      { value: 'brass_moissanite', count: 4 },
      { value: 'Brass Moissanite', count: 2 },
    ]),
    'Brass Moissanite'
  )
  assert.equal(
    pickCanonicalOptionSpelling([
      { value: '14k-gold', count: 9 },
      { value: '14k gold', count: 7 },
      { value: '14K Gold', count: 3 },
    ]),
    '14K Gold'
  )
  assert.equal(
    pickCanonicalOptionSpelling([
      { value: 'us6', count: 10 },
      { value: 'US-6', count: 6 },
      { value: 'US 6', count: 3 },
    ]),
    'US 6'
  )
  assert.equal(
    pickCanonicalOptionSpelling([
      { value: 'gold', count: 15 },
      { value: 'GOLD', count: 4 },
      { value: 'Gold', count: 3 },
    ]),
    'Gold'
  )
})

test('listProductOptionSuggestions aggregates store-wide options case-insensitively, excludes internal products, and picks canonical spellings', async () => {
  const allProducts = [
    {
      id: 'prod_1',
      handle: 'chain-1',
      metadata: {},
      options: [
        { title: 'Material', values: [{ value: 'brass-moissanite' }, { value: '14K Gold' }] },
        { title: 'Length', values: [{ value: '18 inch' }] },
      ],
    },
    {
      id: 'prod_2',
      handle: 'chain-2',
      metadata: {},
      options: [
        { title: ' material ', values: [{ value: 'Brass Moissanite' }, { value: 'brass_moissanite' }] },
      ],
    },
    {
      id: 'prod_3',
      handle: 'chain-3',
      metadata: {},
      options: [
        { title: 'MATERIAL', values: [{ value: 'brassmoissanite' }, { value: '14k-gold' }] },
      ],
    },
    {
      id: 'prod_4',
      handle: 'chain-4',
      metadata: {},
      options: [
        { title: 'Material', values: [{ value: '14K Gold' }] },
      ],
    },
    {
      id: 'prod_internal',
      handle: 'd4u-custom-jewelry-generic',
      metadata: { internal_only: true },
      options: [
        { title: 'Material', values: [{ value: 'Internal Secret Material' }] },
      ],
    },
  ]

  const fakeProductsService = {
    async listAndCountProducts(_filters: any, config: any) {
      const skip = config?.skip ?? 0
      const take = config?.take ?? 500
      return [allProducts.slice(skip, skip + take), allProducts.length] as any
    },
  }

  const res = await listProductOptionSuggestions(fakeProductsService, ' material ')
  assert.equal(res.title, 'material')
  assert.equal(res.suggestions.length, 2)
  assert.deepEqual(res.suggestions[0], {
    canonical: '14K Gold',
    count: 3,
    normalizedKey: '14kgold',
    variants: ['14K Gold', '14k-gold'],
  })
  assert.deepEqual(res.suggestions[1], {
    canonical: 'Brass Moissanite',
    count: 3,
    normalizedKey: 'brassmoissanite',
    variants: ['Brass Moissanite', 'brass-moissanite', 'brass_moissanite', 'brassmoissanite'],
  })

  const emptyRes = await listProductOptionSuggestions(fakeProductsService, '   ')
  assert.deepEqual(emptyRes, { title: '', suggestions: [] })
})

test('syncProductOptionAndVariants atomically adds target value, syncs all affected variants, removes old value, and renames title in strict order', async () => {
  const calls: Array<{ step: string; input: any }> = []
  let retrieveCount = 0
  const initialProduct = makeFakeProduct()
  const updatedProduct = makeFakeProduct({
    options: [
      {
        id: 'opt_material',
        title: 'Base Material',
        is_exclusive: true,
        values: [
          { id: 'optval_brass_new', value: 'Brass Moissanite' },
          { id: 'optval_rose', value: 'Rose Gold' },
        ],
      },
      initialProduct.options[1],
    ],
  })

  const fakeProducts = {
    async retrieveProduct() {
      retrieveCount += 1
      return (retrieveCount === 1 ? initialProduct : updatedProduct) as any
    },
  }

  const fakeFlows = {
    createAndLinkProductOptionsToProductWorkflow: (() => ({
      async run({ input }: any) {
        calls.push({ step: 'option_values', input })
        return { result: [] }
      },
    })) as any,
    updateProductVariantsWorkflow: (() => ({
      async run({ input }: any) {
        calls.push({ step: 'update_variants', input })
        return { result: [] }
      },
    })) as any,
    updateProductOptionsWorkflow: (() => ({
      async run({ input }: any) {
        calls.push({ step: 'update_option_title', input })
        return { result: [] }
      },
    })) as any,
  }

  const res = await syncProductOptionAndVariants(
    { products: fakeProducts as any, scope: {} as any, flows: fakeFlows },
    {
      productId: 'prod_ring_01',
      optionId: 'opt_material',
      body: {
        title: 'Base Material',
        values: ['Brass Moissanite', 'Rose Gold'],
        renames: [{ from: 'brassmoissanites', to: 'Brass Moissanite' }],
      },
    }
  )

  assert.equal(res.updated_variant_count, 2)
  assert.deepEqual(res.applied_renames, [{ from: 'brassmoissanites', to: 'Brass Moissanite' }])
  assert.equal(calls.length, 4)

  // Step 1: Add new values first (target rename value + newly added value)
  assert.equal(calls[0].step, 'option_values')
  assert.deepEqual(calls[0].input, {
    product_id: 'prod_ring_01',
    update: [
      {
        product_option_id: 'opt_material',
        add: [{ value: 'Brass Moissanite' }, { value: 'Rose Gold' }],
      },
    ],
  })

  // Step 2: Update all referencing variants using current option title, preserving other options and touching NO prices
  assert.equal(calls[1].step, 'update_variants')
  assert.deepEqual(calls[1].input, {
    product_variants: [
      { id: 'variant_1', options: { Material: 'Brass Moissanite', Size: 'US 6' } },
      { id: 'variant_2', options: { Material: 'Brass Moissanite', Size: 'US 7' } },
    ],
  })

  // Step 3: Remove old renamed value AND unused deleted value (Silver)
  assert.equal(calls[2].step, 'option_values')
  assert.deepEqual(calls[2].input, {
    product_id: 'prod_ring_01',
    update: [
      {
        product_option_id: 'opt_material',
        remove: ['optval_brass_old', 'optval_silver'],
      },
    ],
  })

  // Step 4: Rename option title last
  assert.equal(calls[3].step, 'update_option_title')
  assert.deepEqual(calls[3].input, {
    selector: { id: 'opt_material' },
    update: { title: 'Base Material' },
  })
})

test('syncProductOptionAndVariants rejects normalized duplicates with clear Chinese 400 before any workflow call', async () => {
  let workflowTouched = false
  const fakeFlows = {
    createAndLinkProductOptionsToProductWorkflow: (() => ({
      async run() {
        workflowTouched = true
      },
    })) as any,
    updateProductVariantsWorkflow: (() => ({
      async run() {
        workflowTouched = true
      },
    })) as any,
    updateProductOptionsWorkflow: (() => ({
      async run() {
        workflowTouched = true
      },
    })) as any,
  }

  await assert.rejects(
    syncProductOptionAndVariants(
      { products: { retrieveProduct: async () => makeFakeProduct() } as any, scope: {} as any, flows: fakeFlows },
      {
        productId: 'prod_ring_01',
        optionId: 'opt_material',
        body: {
          title: 'Material',
          values: ['Brass Moissanite', 'brass-moissanite'],
        },
      }
    ),
    (err: any) => {
      assert.ok(err instanceof ProductOptionAdminError)
      assert.equal(err.status, 400)
      assert.equal(err.code, 'DUPLICATE_NORMALIZED_OPTION_VALUE')
      assert.match(err.message, /Brass Moissanite.*brass-moissanite/)
      return true
    }
  )
  assert.equal(workflowTouched, false)
})

test('syncProductOptionAndVariants blocks variant option combination collision before mutating anything', async () => {
  let workflowTouched = false
  const collidingProduct = makeFakeProduct({
    options: [
      {
        id: 'opt_material',
        title: 'Material',
        is_exclusive: true,
        values: [
          { id: 'optval_brass_old', value: 'brassmoissanites' },
          { id: 'optval_brass_std', value: 'Brass Moissanite' },
        ],
      },
      {
        id: 'opt_size',
        title: 'Size',
        is_exclusive: true,
        values: [{ id: 'optval_us6', value: 'US 6' }],
      },
    ],
    variants: [
      {
        id: 'variant_1',
        title: 'Old Variant US6',
        options: [
          { value: 'brassmoissanites', option_id: 'opt_material', option: { id: 'opt_material', title: 'Material' } },
          { value: 'US 6', option_id: 'opt_size', option: { id: 'opt_size', title: 'Size' } },
        ],
      },
      {
        id: 'variant_2',
        title: 'Std Variant US6',
        options: [
          { value: 'Brass Moissanite', option_id: 'opt_material', option: { id: 'opt_material', title: 'Material' } },
          { value: 'US 6', option_id: 'opt_size', option: { id: 'opt_size', title: 'Size' } },
        ],
      },
    ],
  })

  const fakeFlows = {
    createAndLinkProductOptionsToProductWorkflow: (() => ({
      async run() {
        workflowTouched = true
      },
    })) as any,
    updateProductVariantsWorkflow: (() => ({
      async run() {
        workflowTouched = true
      },
    })) as any,
    updateProductOptionsWorkflow: (() => ({
      async run() {
        workflowTouched = true
      },
    })) as any,
  }

  await assert.rejects(
    syncProductOptionAndVariants(
      { products: { retrieveProduct: async () => collidingProduct } as any, scope: {} as any, flows: fakeFlows },
      {
        productId: 'prod_ring_01',
        optionId: 'opt_material',
        body: {
          title: 'Material',
          values: ['Brass Moissanite'],
          renames: [{ from: 'brassmoissanites', to: 'Brass Moissanite' }],
        },
      }
    ),
    (err: any) => {
      assert.ok(err instanceof ProductOptionAdminError)
      assert.equal(err.status, 400)
      assert.equal(err.code, 'VARIANT_OPTION_COMBINATION_CONFLICT')
      assert.match(err.message, /Old Variant US6/)
      assert.match(err.message, /Std Variant US6/)
      return true
    }
  )
  assert.equal(workflowTouched, false)
})

test('syncProductOptionAndVariants blocks deleting in-use option values with clear Chinese 400 and variant list', async () => {
  let workflowTouched = false
  const fakeFlows = {
    createAndLinkProductOptionsToProductWorkflow: (() => ({
      async run() {
        workflowTouched = true
      },
    })) as any,
    updateProductVariantsWorkflow: (() => ({
      async run() {
        workflowTouched = true
      },
    })) as any,
    updateProductOptionsWorkflow: (() => ({
      async run() {
        workflowTouched = true
      },
    })) as any,
  }

  await assert.rejects(
    syncProductOptionAndVariants(
      { products: { retrieveProduct: async () => makeFakeProduct() } as any, scope: {} as any, flows: fakeFlows },
      {
        productId: 'prod_ring_01',
        optionId: 'opt_material',
        body: {
          title: 'Material',
          values: ['Silver'], // deleted brassmoissanites without renaming!
        },
      }
    ),
    (err: any) => {
      assert.ok(err instanceof ProductOptionAdminError)
      assert.equal(err.status, 400)
      assert.equal(err.code, 'OPTION_VALUE_IN_USE')
      assert.match(err.message, /无法删除仍在使用的选项值「brassmoissanites」/)
      assert.match(err.message, /brassmoissanites \/ US 6/)
      assert.equal((err.details?.in_use_values as any[])?.[0]?.variant_count, 2)
      return true
    }
  )
  assert.equal(workflowTouched, false)
})

test('syncProductOptionAndVariants protects shared option title rename while allowing value sync', async () => {
  const sharedProduct = makeFakeProduct({
    options: [
      {
        id: 'opt_shared_color',
        title: 'Color',
        is_exclusive: false,
        values: [{ id: 'optval_gold', value: 'Gold' }],
      },
    ],
    variants: [],
  })

  await assert.rejects(
    syncProductOptionAndVariants(
      { products: { retrieveProduct: async () => sharedProduct } as any, scope: {} as any },
      {
        productId: 'prod_ring_01',
        optionId: 'opt_shared_color',
        body: { title: 'Metal Color', values: ['Gold'] },
      }
    ),
    (err: any) => err instanceof ProductOptionAdminError && err.code === 'SHARED_OPTION_RENAME_FORBIDDEN'
  )

  let titleUpdated = false
  let valueUpdated = false
  const res = await syncProductOptionAndVariants(
    {
      products: { retrieveProduct: async () => sharedProduct } as any,
      scope: {} as any,
      flows: {
        createAndLinkProductOptionsToProductWorkflow: (() => ({
          async run() {
            valueUpdated = true
            return { result: [] }
          },
        })) as any,
        updateProductVariantsWorkflow: (() => ({
          async run() {
            return { result: [] }
          },
        })) as any,
        updateProductOptionsWorkflow: (() => ({
          async run() {
            titleUpdated = true
            return { result: [] }
          },
        })) as any,
      },
    },
    {
      productId: 'prod_ring_01',
      optionId: 'opt_shared_color',
      body: { title: 'Color', values: ['Gold', 'Silver'] },
    }
  )
  assert.equal(valueUpdated, true)
  assert.equal(titleUpdated, false)
  assert.equal(res.updated_variant_count, 0)
})

test('staff-access RBAC, safeCatalogWrite, and HTTP route handlers enforce products permission and fail closed', async t => {
  const productStaff: StaffGrant = {
    enabled: true,
    super_admin: false,
    pages: ['products'],
    create_invoices: false,
    manage_payment_limit: false,
  }
  const orderStaff: StaffGrant = { ...productStaff, pages: ['orders'] }
  const publishOnlyStaff: StaffGrant = { ...productStaff, pages: ['products-publish'] }

  // Suggestions route: GET allowed for products staff, write/other staff denied
  assert.equal(allowsStaffRequest(productStaff, 'GET', '/admin/products/option-suggestions?title=Material'), true)
  assert.equal(allowsStaffRequest(productStaff, 'POST', '/admin/products/option-suggestions'), false)
  assert.equal(allowsStaffRequest(orderStaff, 'GET', '/admin/products/option-suggestions?title=Material'), false)
  assert.equal(allowsStaffRequest(publishOnlyStaff, 'GET', '/admin/products/option-suggestions?title=Material'), false)

  // Atomic sync route: POST allowed for products staff, GET/DELETE and non-products staff denied
  assert.equal(allowsStaffRequest(productStaff, 'POST', '/admin/products/prod_1/options/opt_1/sync'), true)
  assert.equal(allowsStaffRequest(productStaff, 'DELETE', '/admin/products/prod_1/options/opt_1/sync'), false)
  assert.equal(allowsStaffRequest(orderStaff, 'POST', '/admin/products/prod_1/options/opt_1/sync'), false)
  assert.equal(allowsStaffRequest(publishOnlyStaff, 'POST', '/admin/products/prod_1/options/opt_1/sync'), false)

  // safeCatalogWrite now reads ownership directly from PostgreSQL.
  t.mock.method(sharedPool(), 'query', async () => ({ rows: [{ ...makeFakeProduct(), option_ids: ['opt_material'] }] }))
  const prodSvc = {
    async retrieveProduct() {
      return makeFakeProduct()
    },
  }
  const baseReq = {
    originalUrl: '/admin/products/prod_ring_01/options/opt_material/sync',
    body: { title: 'Material', values: ['Brass Moissanite'] },
    scope: { resolve: (k: any) => (k === Modules.PRODUCT ? prodSvc : null) },
  } as any
  assert.equal(await safeCatalogWrite(baseReq, false), true)
  assert.equal(
    await safeCatalogWrite({ ...baseReq, originalUrl: '/admin/products/prod_ring_01/options/opt_foreign/sync' }, false),
    false
  )

  // Route handler auth check (401 unauthenticated, 403 non-products grant)
  const makeRes = () => {
    const out: any = { statusCode: 200, headers: {}, body: null }
    out.setHeader = (k: string, v: string) => { out.headers[k] = v }
    out.sendStatus = (code: number) => { out.statusCode = code; return out }
    out.status = (code: number) => { out.statusCode = code; return out }
    out.json = (data: any) => { out.body = data; return out }
    return out
  }

  const unauthRes = makeRes()
  await getOptionSuggestionsRoute({ query: { title: 'Material' }, scope: baseReq.scope } as any, unauthRes)
  assert.equal(unauthRes.statusCode, 401)

  const forbiddenRes = makeRes()
  await postOptionSyncRoute(
    {
      auth_context: { actor_type: 'user', actor_id: 'usr_1' },
      staff_grant: orderStaff,
      params: { id: 'prod_ring_01', optionId: 'opt_material' },
      body: { title: 'Material', values: ['Silver'] },
      scope: baseReq.scope,
    } as any,
    forbiddenRes
  )
  assert.equal(forbiddenRes.statusCode, 403)
})
