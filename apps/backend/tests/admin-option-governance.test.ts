import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyCrossProductOptionMerge,
  buildOptionGovernanceOverview,
  previewCrossProductOptionMerge,
  PRODUCT_OPTION_LIBRARY_KEY,
  readOptionLibrary,
  saveOptionLibrary,
  type StoreOptionUsageSnapshot,
} from '../src/lib/admin-option-governance'
import {
  listProductOptionSuggestions,
  ProductOptionAdminError,
} from '../src/lib/admin-product-options'
import { safeCatalogWrite } from '../src/lib/admin-product-status'
import { allowsDelegatedWrite, allowsStaffRequest, type StaffGrant } from '../src/lib/staff-access'

function createInMemoryContentDb() {
  const store = new Map<string, { payload: unknown; updated_at: Date }>()
  const audits: Array<{ actor: string; subject: string; before: unknown; after: unknown }> = []

  const client = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('FROM d4u_content_record WHERE key = $1')) {
        const key = String(params[0])
        const rec = store.get(key)
        return { rows: rec ? [rec] : [] }
      }
      return { rows: [] }
    },
  }

  const withLock = async <T>(_keys: readonly string[], work: (c: any) => Promise<T>) => work(client)

  const upsert = async (_client: any, key: string, payload: unknown) => {
    const updated_at = new Date(Date.now() + store.size * 1000 + 1)
    store.set(key, { payload, updated_at })
    return { key, payload, updated_at }
  }

  const audit = async (_client: any, actor: string, subject: string, before: unknown, after: unknown) => {
    audits.push({ actor, subject, before, after })
  }

  return { client, store, audits, withLock, upsert, audit }
}

test('standard option library persists to d4u_content_record with SHA-256 optimistic lock 409 and audit', async () => {
  const mem = createInMemoryContentDb()

  const initial = await readOptionLibrary(mem.client as any)
  assert.equal(initial.updated_at, null)
  assert.deepEqual(initial.library, { schema_version: 1, groups: [] })
  assert.ok(initial.revision.length === 64)

  const saved = await saveOptionLibrary(
    {
      expected_revision: initial.revision,
      library: {
        schema_version: 1,
        groups: [
          {
            title: 'Material',
            sort_order: 0,
            values: [
              { value: 'Brass Moissanite', sort_order: 0, status: 'active', aliases: ['brassmoissanites'] },
              { value: '18K Solid Gold', sort_order: 1, status: 'active', aliases: [] },
            ],
          },
        ],
      },
    },
    'user_ops_1',
    { withLock: mem.withLock, upsert: mem.upsert, audit: mem.audit }
  )

  assert.notEqual(saved.revision, initial.revision)
  assert.equal(saved.library.groups.length, 1)
  assert.equal(saved.library.groups[0].values[0].normalized_key, 'brassmoissanite')
  assert.equal(mem.audits.length, 1)
  assert.equal(mem.audits[0].subject, PRODUCT_OPTION_LIBRARY_KEY)
  assert.equal(mem.audits[0].actor, 'user_ops_1')

  // Stale revision must fail with 409 OPTION_LIBRARY_CONFLICT
  await assert.rejects(
    () =>
      saveOptionLibrary(
        {
          expected_revision: initial.revision,
          library: { schema_version: 1, groups: [] },
        },
        'user_ops_2',
        { withLock: mem.withLock, upsert: mem.upsert, audit: mem.audit }
      ),
    (err: unknown) =>
      err instanceof ProductOptionAdminError &&
      err.status === 409 &&
      err.code === 'OPTION_LIBRARY_CONFLICT'
  )
})

test('listProductOptionSuggestions surfaces active standard values first including count=0 presets and excludes archived values', async () => {
  const products = [
    {
      id: 'prod_1',
      handle: 'ring-1',
      metadata: {},
      options: [{ title: 'Material', values: [{ value: 'brass-moissanite' }, { value: 'Titanium' }] }],
    },
    {
      id: 'prod_2',
      handle: 'ring-2',
      metadata: {},
      options: [{ title: 'Material', values: [{ value: 'Titanium' }] }],
    },
    {
      id: 'prod_3',
      handle: 'ring-3',
      metadata: {},
      options: [{ title: 'Material', values: [{ value: 'Titanium' }] }],
    },
  ]

  const fakeProductsService = {
    async listAndCountProducts() {
      return [products, products.length] as any
    },
  }

  const res = await listProductOptionSuggestions(fakeProductsService, 'Material', {
    library: {
      schema_version: 1,
      groups: [
        {
          title: 'Material',
          normalized_title: 'material',
          sort_order: 0,
          values: [
            {
              value: '18K Solid Gold',
              normalized_key: '18ksolidgold',
              sort_order: 0,
              status: 'active',
              aliases: [],
            },
            {
              value: 'Brass Moissanite',
              normalized_key: 'brassmoissanite',
              sort_order: 1,
              status: 'active',
              aliases: ['brassmoissanites'],
            },
            {
              value: 'Old Copper',
              normalized_key: 'oldcopper',
              sort_order: 2,
              status: 'archived',
              aliases: [],
            },
          ],
        },
      ],
    },
  })

  // Active standards come first in sort_order (even with count=0), followed by non-standard in-use values
  assert.deepEqual(
    res.suggestions.map(s => ({
      canonical: s.canonical,
      count: s.count,
      is_standard: s.is_standard ?? false,
    })),
    [
      { canonical: '18K Solid Gold', count: 0, is_standard: true },
      { canonical: 'Brass Moissanite', count: 1, is_standard: true },
      { canonical: 'Titanium', count: 3, is_standard: false },
    ]
  )
})

test('buildOptionGovernanceOverview clusters normalized and plural spellings, flags dirty candidates, and marks system-sensitive groups', () => {
  const usage: StoreOptionUsageSnapshot = {
    values: [
      { option_title: 'Material', option_value: 'Brass Moissanite', product_count: 5, variant_count: 15, has_shared_option_usage: false },
      { option_title: 'Material', option_value: 'brassmoissanites', product_count: 3, variant_count: 9, has_shared_option_usage: false },
      { option_title: 'Material', option_value: 'brass-moissanite', product_count: 2, variant_count: 4, has_shared_option_usage: false },
      { option_title: 'Payment Type', option_value: 'Full Payment', product_count: 8, variant_count: 20, has_shared_option_usage: false },
    ],
    groupTotals: [
      { normalized_title: 'material', product_count: 9, variant_count: 28 },
      { normalized_title: 'payment type', product_count: 8, variant_count: 20 },
    ],
  }

  const overview = buildOptionGovernanceOverview(usage, {
    revision: 'rev_abc',
    updated_at: '2026-12-28T00:00:00.000Z',
    library: {
      schema_version: 1,
      groups: [
        {
          title: 'Material',
          normalized_title: 'material',
          sort_order: 0,
          values: [
            {
              value: 'Brass Moissanite',
              normalized_key: 'brassmoissanite',
              sort_order: 0,
              status: 'active',
              aliases: [],
            },
            {
              value: '18K Solid Gold',
              normalized_key: '18ksolidgold',
              sort_order: 1,
              status: 'active',
              aliases: [],
            },
          ],
        },
      ],
    },
  })

  assert.equal(overview.groups.length, 2)
  const mat = overview.groups.find(g => g.title === 'Material')!
  assert.equal(mat.product_count, 9)
  assert.equal(mat.variant_count, 28)
  assert.equal(mat.system_sensitive, true)
  assert.equal(mat.system_sensitivity_kind, 'material_feed')
  assert.equal(mat.dirty_value_count, 2)

  const bmStd = mat.values.find(v => v.value === 'Brass Moissanite')!
  assert.equal(bmStd.is_standard, true)
  assert.equal(bmStd.is_dirty_candidate, false)
  assert.equal(bmStd.cluster_size, 3)

  const bmPlural = mat.values.find(v => v.value === 'brassmoissanites')!
  assert.equal(bmPlural.is_dirty_candidate, true)
  assert.equal(bmPlural.is_plural_similar, true)
  assert.equal(bmPlural.cluster_canonical, 'Brass Moissanite')
  assert.equal(bmPlural.cluster_key, bmStd.cluster_key)

  const bmHyphen = mat.values.find(v => v.value === 'brass-moissanite')!
  assert.equal(bmHyphen.is_dirty_candidate, true)
  assert.equal(bmHyphen.cluster_canonical, 'Brass Moissanite')
  assert.equal(bmHyphen.cluster_key, bmStd.cluster_key)

  const unusedStd = mat.values.find(v => v.value === '18K Solid Gold')!
  assert.equal(unusedStd.product_count, 0)
  assert.equal(unusedStd.is_standard, true)

  const pay = overview.groups.find(g => g.title === 'Payment Type')!
  assert.equal(pay.system_sensitive, true)
  assert.equal(pay.system_sensitivity_kind, 'payment_type')
})

test('cross-product many-to-one merge preview & apply syncs variant titles by slash segment, skips combination collisions & shared options, and updates library', async () => {
  const mem = createInMemoryContentDb()
  const updatedVariantPayloads: any[] = []

  const productStore = new Map<string, any>([
    [
      'prod_ok_1',
      {
        id: 'prod_ok_1',
        title: 'Cuban Link Chain',
        handle: 'cuban-link-chain',
        metadata: {},
        options: [
          {
            id: 'opt_mat_1',
            title: 'Material',
            is_exclusive: true,
            values: [
              { id: 'ov_1a', value: 'brassmoissanites' },
              { id: 'ov_1b', value: 'brass-moissanite' },
            ],
          },
          {
            id: 'opt_len_1',
            title: 'Length',
            is_exclusive: true,
            values: [
              { id: 'ov_len_18', value: '18 inch' },
              { id: 'ov_len_20', value: '20 inch' },
            ],
          },
        ],
        variants: [
          {
            id: 'var_18',
            title: 'brassmoissanites / 18 inch',
            options: [
              { value: 'brassmoissanites', option_id: 'opt_mat_1', option: { id: 'opt_mat_1', title: 'Material' } },
              { value: '18 inch', option_id: 'opt_len_1', option: { id: 'opt_len_1', title: 'Length' } },
            ],
          },
          {
            id: 'var_20',
            title: 'brass-moissanite / 20 inch',
            options: [
              { value: 'brass-moissanite', option_id: 'opt_mat_1', option: { id: 'opt_mat_1', title: 'Material' } },
              { value: '20 inch', option_id: 'opt_len_1', option: { id: 'opt_len_1', title: 'Length' } },
            ],
          },
        ],
      },
    ],
    [
      'prod_conflict_2',
      {
        id: 'prod_conflict_2',
        title: 'Signet Ring Conflict',
        handle: 'signet-ring-conflict',
        metadata: {},
        options: [
          {
            id: 'opt_mat_2',
            title: 'Material',
            is_exclusive: true,
            values: [
              { id: 'ov_2a', value: 'brassmoissanites' },
              { id: 'ov_2b', value: 'Brass Moissanite' },
            ],
          },
          {
            id: 'opt_sz_2',
            title: 'Size',
            is_exclusive: true,
            values: [{ id: 'ov_sz_8', value: 'US 8' }],
          },
        ],
        variants: [
          {
            id: 'var_c1',
            title: 'brassmoissanites / US 8',
            options: [
              { value: 'brassmoissanites', option_id: 'opt_mat_2', option: { id: 'opt_mat_2', title: 'Material' } },
              { value: 'US 8', option_id: 'opt_sz_2', option: { id: 'opt_sz_2', title: 'Size' } },
            ],
          },
          {
            id: 'var_c2',
            title: 'Brass Moissanite / US 8',
            options: [
              { value: 'Brass Moissanite', option_id: 'opt_mat_2', option: { id: 'opt_mat_2', title: 'Material' } },
              { value: 'US 8', option_id: 'opt_sz_2', option: { id: 'opt_sz_2', title: 'Size' } },
            ],
          },
        ],
      },
    ],
    [
      'prod_shared_3',
      {
        id: 'prod_shared_3',
        title: 'Shared Option Bracelet',
        handle: 'shared-bracelet',
        metadata: {},
        options: [
          {
            id: 'opt_mat_shared',
            title: 'Material',
            is_exclusive: false,
            values: [{ id: 'ov_3a', value: 'brassmoissanites' }],
          },
        ],
        variants: [
          {
            id: 'var_s1',
            title: 'brassmoissanites',
            options: [
              { value: 'brassmoissanites', option_id: 'opt_mat_shared', option: { id: 'opt_mat_shared', title: 'Material' } },
            ],
          },
        ],
      },
    ],
  ])

  const deps = {
    products: {
      async retrieveProduct(id: string) {
        return productStore.get(id)
      },
    },
    scope: {} as any,
    findCandidateProductIds: async () => ['prod_ok_1', 'prod_conflict_2', 'prod_shared_3'],
    readLibrary: () => readOptionLibrary(mem.client as any),
    libraryPersistence: { withLock: mem.withLock, upsert: mem.upsert, audit: mem.audit },
    withMergeLock: async <T>(work: () => Promise<T>) => work(),
    auditMerge: async () => {},
    flows: {
      createAndLinkProductOptionsToProductWorkflow: (() => ({
        async run() {
          return { result: [] }
        },
      })) as any,
      updateProductVariantsWorkflow: (() => ({
        async run({ input }: any) {
          updatedVariantPayloads.push(input)
          return { result: [] }
        },
      })) as any,
      updateProductOptionsWorkflow: (() => ({
        async run() {
          return { result: [] }
        },
      })) as any,
    },
  }

  const preview = await previewCrossProductOptionMerge(deps, {
    title: 'Material',
    from_values: ['brassmoissanites', 'brass-moissanite'],
    to_value: 'Brass Moissanite',
    sync_variant_titles: true,
    add_to_library: true,
  })

  assert.equal(preview.affected_product_count, 1)
  assert.equal(preview.affected_variant_count, 2)
  assert.equal(preview.variant_title_change_count, 2)
  assert.equal(preview.skipped_product_count, 2)
  assert.equal(preview.will_add_to_library, true)
  assert.equal(preview.sample_changes[0].before_variant_title, 'brassmoissanites / 18 inch')
  assert.equal(preview.sample_changes[0].after_variant_title, 'Brass Moissanite / 18 inch')
  assert.equal(preview.sample_changes[1].before_variant_title, 'brass-moissanite / 20 inch')
  assert.equal(preview.sample_changes[1].after_variant_title, 'Brass Moissanite / 20 inch')

  const skippedCodes = preview.skipped_products.map(s => `${s.product_id}:${s.reason_code}`).sort()
  assert.deepEqual(skippedCodes, [
    'prod_conflict_2:VARIANT_OPTION_COMBINATION_CONFLICT',
    'prod_shared_3:SHARED_OPTION_UNSUPPORTED',
  ])

  // Stale preview token must be rejected with 409
  await assert.rejects(
    () =>
      applyCrossProductOptionMerge(
        deps,
        {
          title: 'Material',
          from_values: ['brassmoissanites', 'brass-moissanite'],
          to_value: 'Brass Moissanite',
          sync_variant_titles: true,
          add_to_library: true,
          preview_token: '00000000000000000000000000000000',
        },
        'user_ops_1'
      ),
    (err: unknown) =>
      err instanceof ProductOptionAdminError && err.status === 409 && err.code === 'MERGE_PREVIEW_STALE'
  )

  // Valid apply executes sequentially for eligible product and updates variant titles + standard library
  const applied = await applyCrossProductOptionMerge(
    deps,
    {
      title: 'Material',
      from_values: ['brassmoissanites', 'brass-moissanite'],
      to_value: 'Brass Moissanite',
      sync_variant_titles: true,
      add_to_library: true,
      preview_token: preview.preview_token,
    },
    'user_ops_1'
  )

  assert.equal(applied.updated_product_count, 1)
  assert.equal(applied.updated_variant_count, 2)
  assert.equal(applied.updated_variant_title_count, 2)
  assert.equal(applied.skipped_product_count, 2)
  assert.equal(applied.failed_product_count, 0)
  assert.equal(applied.library_updated, true)
  assert.ok(applied.library_revision)

  assert.equal(updatedVariantPayloads.length, 1)
  assert.deepEqual(updatedVariantPayloads[0].product_variants, [
    {
      id: 'var_18',
      options: { Material: 'Brass Moissanite', Length: '18 inch' },
      title: 'Brass Moissanite / 18 inch',
    },
    {
      id: 'var_20',
      options: { Material: 'Brass Moissanite', Length: '20 inch' },
      title: 'Brass Moissanite / 20 inch',
    },
  ])

  const storedLib = await readOptionLibrary(mem.client as any)
  assert.equal(storedLib.library.groups[0].title, 'Material')
  assert.equal(storedLib.library.groups[0].values[0].value, 'Brass Moissanite')
  assert.deepEqual(storedLib.library.groups[0].values[0].aliases.sort(), [
    'brass-moissanite',
    'brassmoissanites',
  ])
})

test('non-superadmin products staff passes staff-access RBAC, allowsDelegatedWrite, and safeCatalogWrite while non-products staff is blocked', async () => {
  const productsOnlyGrant: StaffGrant = {
    enabled: true,
    super_admin: false,
    pages: ['products'],
    create_invoices: false,
    manage_payment_limit: false,
  }
  const ordersOnlyGrant: StaffGrant = {
    enabled: true,
    super_admin: false,
    pages: ['orders'],
    create_invoices: false,
    manage_payment_limit: false,
  }

  const allowedEndpoints: Array<[string, string]> = [
    ['GET', '/admin/products/option-governance'],
    ['GET', '/admin/products/option-governance/products?title=Material&value=Gold'],
    ['PUT', '/admin/products/option-governance/library'],
    ['POST', '/admin/products/option-governance/merge/preview'],
    ['POST', '/admin/products/option-governance/merge/apply'],
  ]

  for (const [method, url] of allowedEndpoints) {
    assert.equal(
      allowsStaffRequest(productsOnlyGrant, method, url),
      true,
      `products grant should allow ${method} ${url}`
    )
    assert.equal(
      allowsStaffRequest(ordersOnlyGrant, method, url),
      false,
      `orders-only grant must deny ${method} ${url}`
    )
    if (method === 'POST') {
      assert.equal(allowsDelegatedWrite(url, { title: 'Material' }), true)
    }
  }

  // Wrong methods fail closed
  assert.equal(allowsStaffRequest(productsOnlyGrant, 'DELETE', '/admin/products/option-governance/library'), false)
  assert.equal(allowsStaffRequest(productsOnlyGrant, 'POST', '/admin/products/option-governance/library'), false)
  assert.equal(allowsStaffRequest(productsOnlyGrant, 'GET', '/admin/products/option-governance/merge/apply'), false)

  // safeCatalogWrite must allow governance write paths without calling retrieveProduct('option-governance')
  const failScope = {
    resolve() {
      throw new Error('should not call Modules.PRODUCT.retrieveProduct for option-governance')
    },
  }
  for (const url of [
    '/admin/products/option-governance/library',
    '/admin/products/option-governance/merge/preview',
    '/admin/products/option-governance/merge/apply',
  ]) {
    const ok = await safeCatalogWrite(
      { originalUrl: url, body: { title: 'Material' }, scope: failScope } as any,
      false
    )
    assert.equal(ok, true, `safeCatalogWrite must allow ${url}`)
  }
})
