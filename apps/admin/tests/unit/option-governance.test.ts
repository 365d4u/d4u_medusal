import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  addStandardOptionGroup,
  filterGovernanceValues,
  moveStandardOptionValueOrder,
  parseProductsPageTabParam,
  setStandardOptionValueStatus,
  suggestMergeTargetForValues,
  upsertStandardOptionValue,
  type ProductOptionGovernanceGroup,
  type ProductOptionLibraryDocument,
} from '../../src/lib/option-governance.ts'
import {
  buildOptionComboboxDropdown,
  type ProductOptionValueSuggestion,
} from '../../src/lib/product-option-combobox.ts'

test('BFF proxy-guard strictly allowlists Item 927 option-governance routes and methods', () => {
  const validCases: Array<[string[], string, string]> = [
    [['products', 'option-governance'], '/admin/products/option-governance', 'GET'],
    [['products', 'option-governance', 'products'], '/admin/products/option-governance/products', 'GET'],
    [['products', 'option-governance', 'library'], '/admin/products/option-governance/library', 'PUT'],
    [['products', 'option-governance', 'merge', 'preview'], '/admin/products/option-governance/merge/preview', 'POST'],
    [['products', 'option-governance', 'merge', 'apply'], '/admin/products/option-governance/merge/apply', 'POST'],
  ]

  for (const [segments, adminPath, method] of validCases) {
    assert.equal(validateAdminProxySegments(segments, method).ok, true, `${method} ${adminPath}`)
    assert.equal(validateAdminProxyMethod('products', adminPath, method).ok, true, `${method} ${adminPath}`)
  }

  // Wrong methods -> 405
  const badMethods: Array<[string[], string, string]> = [
    [['products', 'option-governance'], '/admin/products/option-governance', 'POST'],
    [['products', 'option-governance', 'products'], '/admin/products/option-governance/products', 'DELETE'],
    [['products', 'option-governance', 'library'], '/admin/products/option-governance/library', 'POST'],
    [['products', 'option-governance', 'merge', 'preview'], '/admin/products/option-governance/merge/preview', 'GET'],
    [['products', 'option-governance', 'merge', 'apply'], '/admin/products/option-governance/merge/apply', 'PUT'],
  ]
  for (const [segments, adminPath, method] of badMethods) {
    const segRes = validateAdminProxySegments(segments, method)
    assert.equal(segRes.ok, false)
    if (!segRes.ok) assert.equal(segRes.status, 405)

    const methodRes = validateAdminProxyMethod('products', adminPath, method)
    assert.equal(methodRes.ok, false)
    if (!methodRes.ok) assert.equal(methodRes.status, 405)
  }

  // Unknown subpaths -> 403
  for (const badSegs of [
    ['products', 'option-governance', 'unknown'],
    ['products', 'option-governance', 'merge'],
    ['products', 'option-governance', 'merge', 'delete'],
    ['products', 'option-governance', 'library', 'extra'],
  ]) {
    const res = validateAdminProxySegments(badSegs, 'POST')
    assert.equal(res.ok, false)
    if (!res.ok) assert.equal(res.status, 403)
  }
})

test('Option governance client helpers mutate standard library cleanly and parse tab URL param', () => {
  assert.equal(parseProductsPageTabParam(null), 'products')
  assert.equal(parseProductsPageTabParam('categories'), 'categories')
  assert.equal(parseProductsPageTabParam('options'), 'options')
  assert.equal(parseProductsPageTabParam('OPTIONS'), 'options')
  assert.equal(parseProductsPageTabParam('invalid'), 'products')

  let lib: ProductOptionLibraryDocument = { schema_version: 1, groups: [] }

  const addedGroup = addStandardOptionGroup(lib, 'Material', ['Brass Moissanite', '14K Gold'])
  assert.equal(addedGroup.ok, true)
  if (!addedGroup.ok) return
  lib = addedGroup.library
  assert.equal(lib.groups.length, 1)
  assert.equal(lib.groups[0].values.length, 2)

  // Normalized duplicate value rejected
  const dupVal = upsertStandardOptionValue(lib, 'Material', 'brass-moissanite')
  assert.equal(dupVal.ok, false)
  if (!dupVal.ok) assert.equal(dupVal.reason, 'duplicate_value')

  // Add new standard value & reorder up
  const addedVal = upsertStandardOptionValue(lib, 'Material', '18K Solid Gold')
  assert.equal(addedVal.ok, true)
  if (!addedVal.ok) return
  lib = addedVal.library
  assert.deepEqual(
    lib.groups[0].values.map(v => v.value),
    ['Brass Moissanite', '14K Gold', '18K Solid Gold']
  )

  const moved = moveStandardOptionValueOrder(lib, 'Material', '18K Solid Gold', 'up')
  assert.equal(moved.ok, true)
  if (!moved.ok) return
  lib = moved.library
  assert.deepEqual(
    lib.groups[0].values.map(v => v.value),
    ['Brass Moissanite', '18K Solid Gold', '14K Gold']
  )

  // Archive & restore
  const archived = setStandardOptionValueStatus(lib, 'Material', '14K Gold', 'archived')
  assert.equal(archived.ok, true)
  if (!archived.ok) return
  assert.equal(archived.library.groups[0].values.find(v => v.value === '14K Gold')?.status, 'archived')

  const restored = setStandardOptionValueStatus(archived.library, 'Material', '14K Gold', 'active')
  assert.equal(restored.ok, true)
  if (!restored.ok) return
  assert.equal(restored.library.groups[0].values.find(v => v.value === '14K Gold')?.status, 'active')
})

test('filterGovernanceValues and suggestMergeTargetForValues handle dirty filter and canonical recommendation', () => {
  const group: ProductOptionGovernanceGroup = {
    title: 'Material',
    normalized_title: 'material',
    sort_order: 0,
    in_library: true,
    system_sensitive: true,
    system_sensitivity_kind: 'material_feed',
    system_sensitivity_note: 'test',
    product_count: 10,
    variant_count: 20,
    value_count: 3,
    standard_value_count: 1,
    dirty_cluster_count: 1,
    dirty_value_count: 2,
    values: [
      {
        value: 'Brass Moissanite',
        normalized_key: 'brassmoissanite',
        product_count: 6,
        variant_count: 12,
        is_standard: true,
        library_status: 'active',
        sort_order: 0,
        aliases: [],
        cluster_key: 'brassmoissanite',
        cluster_size: 3,
        cluster_canonical: 'Brass Moissanite',
        is_dirty_candidate: false,
        is_plural_similar: true,
        has_shared_option_usage: false,
      },
      {
        value: 'brassmoissanites',
        normalized_key: 'brassmoissanites',
        product_count: 3,
        variant_count: 6,
        is_standard: false,
        library_status: null,
        sort_order: null,
        aliases: [],
        cluster_key: 'brassmoissanite',
        cluster_size: 3,
        cluster_canonical: 'Brass Moissanite',
        is_dirty_candidate: true,
        is_plural_similar: true,
        has_shared_option_usage: false,
      },
      {
        value: 'brass-moissanite',
        normalized_key: 'brassmoissanite',
        product_count: 1,
        variant_count: 2,
        is_standard: false,
        library_status: null,
        sort_order: null,
        aliases: [],
        cluster_key: 'brassmoissanite',
        cluster_size: 3,
        cluster_canonical: 'Brass Moissanite',
        is_dirty_candidate: true,
        is_plural_similar: false,
        has_shared_option_usage: false,
      },
    ],
  }

  const dirtyOnly = filterGovernanceValues(group.values, { query: '', onlyDirty: true })
  assert.deepEqual(
    dirtyOnly.map(v => v.value),
    ['brassmoissanites', 'brass-moissanite']
  )

  assert.equal(
    suggestMergeTargetForValues(group, ['brassmoissanites', 'brass-moissanite']),
    'Brass Moissanite'
  )
})

test('OptionCombobox dropdown prioritizes standard library values (including count=0 presets) and exposes isStandard flag', () => {
  const suggestions: ProductOptionValueSuggestion[] = [
    { canonical: 'Titanium', count: 25, normalizedKey: 'titanium', variants: ['Titanium'] },
    {
      canonical: '18K Solid Gold',
      count: 0,
      normalizedKey: '18ksolidgold',
      variants: ['18K Solid Gold'],
      is_standard: true,
      library_status: 'active',
    },
    {
      canonical: 'Brass Moissanite',
      count: 5,
      normalizedKey: 'brassmoissanite',
      variants: ['Brass Moissanite'],
      is_standard: true,
      library_status: 'active',
    },
  ]

  const model = buildOptionComboboxDropdown({
    query: '',
    pills: [],
    suggestions,
  })

  assert.equal(model.items[0].value, 'Brass Moissanite')
  assert.equal(model.items[0].isStandard, true)
  assert.equal(model.items[1].value, '18K Solid Gold')
  assert.equal(model.items[1].isStandard, true)
  assert.equal(model.items[2].value, 'Titanium')
  assert.equal(model.items[2].isStandard, false)
})

test('UI design & copy guard: zero backdrop-blur and zero engineering jargon across option governance UI files', () => {
  const adminSrc = path.resolve(import.meta.dirname, '../../src')
  const uiFiles = [
    path.join(adminSrc, 'components/products/option-governance-tab.tsx'),
    path.join(adminSrc, 'components/products/option-merge-dialog.tsx'),
    path.join(adminSrc, 'components/products/option-products-dialog.tsx'),
    path.join(adminSrc, 'components/products/option-values-combobox.tsx'),
    path.join(adminSrc, 'app/(console)/products/page.tsx'),
  ]

  for (const filePath of uiFiles) {
    const content = fs.readFileSync(filePath, 'utf8')
    assert.equal(
      /backdrop-blur/i.test(content),
      false,
      `${path.basename(filePath)} must not use backdrop-blur`
    )
  }

  // Strictly forbid engineering jargon in user-facing copy of Item 927 UI files
  const governanceUiFiles = [
    path.join(adminSrc, 'components/products/option-governance-tab.tsx'),
    path.join(adminSrc, 'components/products/option-merge-dialog.tsx'),
    path.join(adminSrc, 'components/products/option-products-dialog.tsx'),
  ]
  const forbiddenJargon = /\b(?:JSONB|SHA-256|BFF|SQL|Medusa|advisory|dry-run)\b/i

  for (const filePath of governanceUiFiles) {
    const content = fs.readFileSync(filePath, 'utf8')
    assert.equal(
      forbiddenJargon.test(content),
      false,
      `${path.basename(filePath)} must not contain technical jargon`
    )
    // Ensure 'token' never appears in visible Chinese/English UI copy inside t(...)
    const tCallMatches = content.match(/t\([\s\S]*?\)/g) ?? []
    for (const tCall of tCallMatches) {
      assert.equal(
        /\btoken\b/i.test(tCall),
        false,
        `${path.basename(filePath)} must not expose "token" in UI copy: ${tCall}`
      )
    }
  }
})
