import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  buildOptionComboboxDropdown,
  buildOptionSyncPayload,
  countOptionValueUsageInVariants,
  initOptionPillsForEdit,
  isPluralSimilarOptionValueKey,
  normalizeOptionValueKey,
  tryAddOptionPill,
  tryBackspaceOptionPills,
  tryRemoveOptionPill,
  tryRenameOptionPill,
  type ProductOptionValueSuggestion,
} from '../../src/lib/product-option-combobox.ts'

test('BFF proxy-guard strictly allowlists GET option-suggestions and POST options/:optionId/sync', () => {
  // Allowed paths & methods
  assert.equal(validateAdminProxySegments(['products', 'option-suggestions'], 'GET').ok, true)
  assert.equal(
    validateAdminProxyMethod('products', '/admin/products/option-suggestions', 'GET').ok,
    true
  )

  assert.equal(
    validateAdminProxySegments(['products', 'prod_ring_01', 'options', 'opt_mat', 'sync'], 'POST')
      .ok,
    true
  )
  assert.equal(
    validateAdminProxyMethod(
      'products',
      '/admin/products/prod_ring_01/options/opt_mat/sync',
      'POST'
    ).ok,
    true
  )

  // Disallowed methods -> 405
  const badSugMethod = validateAdminProxySegments(['products', 'option-suggestions'], 'POST')
  assert.equal(badSugMethod.ok, false)
  if (!badSugMethod.ok) assert.equal(badSugMethod.status, 405)

  const badSyncMethod = validateAdminProxySegments(
    ['products', 'prod_ring_01', 'options', 'opt_mat', 'sync'],
    'DELETE'
  )
  assert.equal(badSyncMethod.ok, false)
  if (!badSyncMethod.ok) assert.equal(badSyncMethod.status, 405)

  // Malformed IDs or extra segments -> 403
  assert.equal(
    validateAdminProxySegments(['products', 'bad_id', 'options', 'opt_mat', 'sync'], 'POST').ok,
    false
  )
  assert.equal(
    validateAdminProxySegments(['products', 'prod_ring_01', 'options', 'bad_opt', 'sync'], 'POST')
      .ok,
    false
  )
  assert.equal(
    validateAdminProxySegments(['products', 'option-suggestions', 'extra'], 'GET').ok,
    false
  )
})

test('Option pill normalization blocks whitespace/symbol/case duplicates and detects plural similarity', () => {
  assert.equal(normalizeOptionValueKey('Brass Moissanite'), 'brassmoissanite')
  assert.equal(normalizeOptionValueKey('brass-moissanite'), 'brassmoissanite')
  assert.equal(normalizeOptionValueKey('brass_moissanite'), 'brassmoissanite')
  assert.equal(normalizeOptionValueKey('14K / Gold'), '14kgold')
  assert.equal(normalizeOptionValueKey('US 6'), 'us6')
  assert.equal(normalizeOptionValueKey('18K 黄金'), '18k黄金')

  assert.equal(isPluralSimilarOptionValueKey('brassmoissanites', 'Brass Moissanite'), true)
  assert.equal(isPluralSimilarOptionValueKey('brass-moissanite', 'Brass Moissanite'), false)

  // Adding pills deduplicates by normalized key and returns existingPill for highlight
  let pills = initOptionPillsForEdit(
    {
      id: 'opt_mat',
      title: 'Material',
      values: [
        { id: 'v1', value: 'Brass Moissanite' },
        { id: 'v2', value: 'Silver' },
      ],
    },
    []
  )

  for (const duplicateCandidate of ['brass-moissanite', 'brass_moissanite', 'BRASS MOISSANITE', 'brass / moissanite']) {
    const res = tryAddOptionPill(pills, duplicateCandidate)
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.reason, 'duplicate')
      if (res.reason === 'duplicate') {
        assert.equal(res.existingPill.value, 'Brass Moissanite')
      }
    }
  }

  const added = tryAddOptionPill(pills, '14K Gold')
  assert.equal(added.ok, true)
  if (added.ok) {
    pills = added.pills
    assert.equal(pills.length, 3)
    assert.equal(added.addedPill.originalValue, null)
    assert.equal(added.addedPill.variantCount, 0)
  }
})

test('Dropdown ranking prioritizes exact store match, marks already-selected, shows gentle plural hint, and offers + Create for genuinely new values', () => {
  const suggestions: ProductOptionValueSuggestion[] = [
    {
      canonical: 'Brass Moissanite',
      count: 12,
      normalizedKey: 'brassmoissanite',
      variants: ['Brass Moissanite', 'brass-moissanite'],
    },
    {
      canonical: '14K Gold',
      count: 25,
      normalizedKey: '14kgold',
      variants: ['14K Gold', '14k-gold'],
    },
    {
      canonical: 'Sterling Silver',
      count: 9,
      normalizedKey: 'sterlingsilver',
      variants: ['Sterling Silver'],
    },
  ]

  const existingPills = [
    { id: 'p1', value: '14K Gold', originalValue: '14K Gold', variantCount: 4 },
  ]

  // 1. Typing normalized variant of a store value -> exact_store_match FIRST, NO create_new
  const exactRes = buildOptionComboboxDropdown({
    query: 'brass-moissanite',
    pills: existingPills,
    suggestions,
  })
  assert.equal(exactRes.exactStoreMatch?.canonical, 'Brass Moissanite')
  assert.equal(exactRes.items[0]?.kind, 'exact_store_match')
  assert.equal(exactRes.items[0]?.value, 'Brass Moissanite')
  assert.equal(exactRes.items.some(i => i.kind === 'create_new'), false)

  // 2. Typing normalized variant of an already-selected pill -> already_selected, NO create_new
  const dupRes = buildOptionComboboxDropdown({
    query: '14k_gold',
    pills: existingPills,
    suggestions,
  })
  assert.equal(dupRes.matchedSelectedPill?.id, 'p1')
  assert.equal(dupRes.items[0]?.kind, 'already_selected')
  assert.equal(dupRes.items.some(i => i.kind === 'create_new'), false)

  // 3. Typing trailing plural variant -> gentle similarSuggestions reminder AND still allows create_new
  const pluralRes = buildOptionComboboxDropdown({
    query: 'brassmoissanites',
    pills: existingPills,
    suggestions,
  })
  assert.equal(pluralRes.similarSuggestions.length, 1)
  assert.equal(pluralRes.similarSuggestions[0]?.canonical, 'Brass Moissanite')
  assert.equal(pluralRes.items[pluralRes.items.length - 1]?.kind, 'create_new')
  assert.equal(pluralRes.items[pluralRes.items.length - 1]?.value, 'brassmoissanites')

  // 4. Typing brand-new value -> shows + Create at bottom
  const brandNew = buildOptionComboboxDropdown({
    query: 'Platinum 950',
    pills: existingPills,
    suggestions,
  })
  assert.equal(brandNew.similarSuggestions.length, 0)
  assert.equal(brandNew.items[brandNew.items.length - 1]?.kind, 'create_new')
  assert.equal(brandNew.items[brandNew.items.length - 1]?.value, 'Platinum 950')
})

test('In-place rename tracks synced variant count, blocks cross-pill duplicates, and protects in-use pills from deletion and Backspace', () => {
  const option = {
    id: 'opt_mat',
    title: 'Material',
    values: [
      { id: 'v_old', value: 'brassmoissanites' },
      { id: 'v_unused', value: 'Silver' },
    ],
  }
  const variants = Array.from({ length: 6 }, (_, i) => ({
    options: [
      { id: 'v_old', value: 'brassmoissanites', option_id: 'opt_mat', option: { id: 'opt_mat', title: 'Material' } },
      { id: `len_${i}`, value: `${16 + i} inch`, option_id: 'opt_len', option: { id: 'opt_len', title: 'Length' } },
    ],
  }))

  const usage = countOptionValueUsageInVariants(option, variants)
  assert.equal(usage.get('brassmoissanites'), 6)
  assert.equal(usage.get('Silver') ?? 0, 0)

  let pills = initOptionPillsForEdit(option, variants)
  assert.equal(pills[0].variantCount, 6)
  assert.equal(pills[1].variantCount, 0)

  // Cannot remove in-use pill (variantCount = 6)
  const blockedRemove = tryRemoveOptionPill(pills, 'v_old')
  assert.equal(blockedRemove.ok, false)
  if (!blockedRemove.ok) assert.equal(blockedRemove.reason, 'in_use')

  // Can remove 0-usage pill via Backspace (last pill is Silver with 0 usage)
  const bsOk = tryBackspaceOptionPills(pills)
  assert.equal(bsOk.ok, true)
  if (bsOk.ok) pills = bsOk.pills
  assert.equal(pills.length, 1)

  // Now last pill is brassmoissanites (usage = 6) -> Backspace MUST be blocked!
  const bsBlocked = tryBackspaceOptionPills(pills)
  assert.equal(bsBlocked.ok, false)
  if (!bsBlocked.ok) assert.equal(bsBlocked.reason, 'in_use')

  // Rename brassmoissanites -> Brass Moissanite preserves originalValue & variantCount
  const renamed = tryRenameOptionPill(pills, 'v_old', 'Brass Moissanite')
  assert.equal(renamed.ok, true)
  if (renamed.ok) {
    pills = renamed.pills
    assert.equal(renamed.updatedPill.originalValue, 'brassmoissanites')
    assert.equal(renamed.updatedPill.value, 'Brass Moissanite')
    assert.equal(renamed.updatedPill.variantCount, 6)
  }

  // Add another pill and ensure renaming into a normalized duplicate of another pill is blocked
  const added = tryAddOptionPill(pills, '14K Gold')
  assert.equal(added.ok, true)
  if (added.ok) pills = added.pills
  const badRename = tryRenameOptionPill(pills, 'v_old', '14k-gold')
  assert.equal(badRename.ok, false)
  if (!badRename.ok) assert.equal(badRename.reason, 'duplicate')

  // Build sync payload -> includes rename + accurate synced variant total
  const syncBuilt = buildOptionSyncPayload({ title: 'Material', pills })
  assert.equal(syncBuilt.ok, true)
  if (syncBuilt.ok) {
    assert.equal(syncBuilt.totalSyncedVariants, 6)
    assert.deepEqual(syncBuilt.payload, {
      title: 'Material',
      values: ['Brass Moissanite', '14K Gold'],
      renames: [{ from: 'brassmoissanites', to: 'Brass Moissanite' }],
    })
  }
})

test('OptionValuesCombobox and VariantInventoryPanel contain zero backdrop-blur classes', () => {
  const comboboxSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../src/components/products/option-values-combobox.tsx'),
    'utf8'
  )
  const panelSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../src/components/products/variant-inventory-panel.tsx'),
    'utf8'
  )
  assert.equal(comboboxSrc.includes('backdrop-blur'), false, 'Combobox MUST NOT use backdrop-blur')
  assert.equal(panelSrc.includes('backdrop-blur'), false, 'VariantInventoryPanel MUST NOT use backdrop-blur')
  assert.equal(
    panelSrc.includes('option-form-values-input'),
    false,
    'Legacy comma-separated option values input MUST be completely removed'
  )
})
