import assert from 'node:assert/strict'
import test from 'node:test'
import {
  inspectOptionTitleSensitivity,
  isPluralSimilarOptionValueKey,
  normalizeOptionTitleKey,
  normalizeOptionValueKey,
  OptionLibraryValidationError,
  pickCanonicalOptionSpelling,
  ProductOptionMergeApplyRequestSchema,
  ProductOptionMergePreviewRequestSchema,
  replaceVariantTitleOptionSegments,
  validateAndNormalizeOptionLibrary,
} from '../src/product-options'

test('normalizeOptionTitleKey and inspectOptionTitleSensitivity classify system-sensitive option titles', () => {
  assert.equal(normalizeOptionTitleKey('  Payment   Type  '), 'payment type')
  assert.equal(normalizeOptionTitleKey('Material'), 'material')

  const pay = inspectOptionTitleSensitivity('Payment Type')
  assert.equal(pay.system_sensitive, true)
  assert.equal(pay.kind, 'payment_type')
  assert.ok(pay.note && pay.note.includes('自动隐藏'))

  const color = inspectOptionTitleSensitivity('Metal Color')
  assert.equal(color.system_sensitive, true)
  assert.equal(color.kind, 'color_swatch')

  const mat = inspectOptionTitleSensitivity('Base Material')
  assert.equal(mat.system_sensitive, true)
  assert.equal(mat.kind, 'material_feed')

  const size = inspectOptionTitleSensitivity('Chain Length')
  assert.equal(size.system_sensitive, true)
  assert.equal(size.kind, 'size_numeric')

  const custom = inspectOptionTitleSensitivity('Clasp Style')
  assert.equal(custom.system_sensitive, false)
  assert.equal(custom.kind, null)
})

test('replaceVariantTitleOptionSegments replaces only exact slash-delimited segments', () => {
  assert.deepEqual(
    replaceVariantTitleOptionSegments('brassmoissanites / 18 inch', ['brassmoissanites'], 'Brass Moissanite'),
    { title: 'Brass Moissanite / 18 inch', changed: true }
  )

  assert.deepEqual(
    replaceVariantTitleOptionSegments('14K Gold / brass-moissanite / 20 inch', ['brass-moissanite', 'brassmoissanites'], 'Brass Moissanite'),
    { title: '14K Gold / Brass Moissanite / 20 inch', changed: true }
  )

  // Single-segment variant title
  assert.deepEqual(
    replaceVariantTitleOptionSegments('brassmoissanites', ['brassmoissanites'], 'Brass Moissanite'),
    { title: 'Brass Moissanite', changed: true }
  )

  // Already canonical -> no change
  assert.deepEqual(
    replaceVariantTitleOptionSegments('Brass Moissanite / 18 inch', ['brassmoissanites'], 'Brass Moissanite'),
    { title: 'Brass Moissanite / 18 inch', changed: false }
  )

  // Custom freeform title that contains substring inside a word -> must NOT corrupt
  assert.deepEqual(
    replaceVariantTitleOptionSegments('Limited brassmoissanites Edition / 18 inch', ['brassmoissanites'], 'Brass Moissanite'),
    { title: 'Limited brassmoissanites Edition / 18 inch', changed: false }
  )
})

test('validateAndNormalizeOptionLibrary canonicalizes groups/values and rejects duplicates', () => {
  const doc = validateAndNormalizeOptionLibrary({
    schema_version: 1,
    groups: [
      {
        title: '  Material  ',
        sort_order: 2,
        values: [
          {
            value: '  Brass Moissanite ',
            sort_order: 1,
            status: 'active',
            aliases: ['brassmoissanites', 'brass-moissanite', 'Brass Moissanite', 'brassmoissanites'],
          },
          {
            value: '14K Gold',
            sort_order: 0,
            status: 'active',
            aliases: [],
          },
        ],
      },
      {
        title: 'Color',
        sort_order: 0,
        values: [{ value: 'White Gold', sort_order: 0, status: 'archived', aliases: [] }],
      },
    ],
  })

  assert.equal(doc.groups.length, 2)
  assert.equal(doc.groups[0].title, 'Color')
  assert.equal(doc.groups[0].normalized_title, 'color')
  assert.equal(doc.groups[1].title, 'Material')
  assert.equal(doc.groups[1].values[0].value, '14K Gold')
  assert.equal(doc.groups[1].values[1].value, 'Brass Moissanite')
  assert.equal(doc.groups[1].values[1].normalized_key, 'brassmoissanite')
  assert.deepEqual(doc.groups[1].values[1].aliases, ['brassmoissanites', 'brass-moissanite'])

  // Duplicate normalized group title
  assert.throws(
    () =>
      validateAndNormalizeOptionLibrary({
        schema_version: 1,
        groups: [
          { title: 'Material', sort_order: 0, values: [] },
          { title: ' material ', sort_order: 1, values: [] },
        ],
      }),
    (err: unknown) => err instanceof OptionLibraryValidationError && err.code === 'DUPLICATE_OPTION_GROUP_TITLE'
  )

  // Duplicate normalized option value in same group
  assert.throws(
    () =>
      validateAndNormalizeOptionLibrary({
        schema_version: 1,
        groups: [
          {
            title: 'Material',
            sort_order: 0,
            values: [
              { value: 'Brass Moissanite', sort_order: 0, status: 'active', aliases: [] },
              { value: 'brass-moissanite', sort_order: 1, status: 'active', aliases: [] },
            ],
          },
        ],
      }),
    (err: unknown) => err instanceof OptionLibraryValidationError && err.code === 'DUPLICATE_NORMALIZED_OPTION_VALUE'
  )
})

test('merge preview and apply schemas apply defaults and validate required fields', () => {
  const preview = ProductOptionMergePreviewRequestSchema.parse({
    title: 'Material',
    from_values: ['brassmoissanites'],
    to_value: 'Brass Moissanite',
  })
  assert.equal(preview.sync_variant_titles, true)
  assert.equal(preview.add_to_library, true)

  const apply = ProductOptionMergeApplyRequestSchema.parse({
    title: 'Material',
    from_values: ['brassmoissanites'],
    to_value: 'Brass Moissanite',
    preview_token: '0123456789abcdef0123456789abcdef',
  })
  assert.equal(apply.sync_variant_titles, true)
  assert.equal(apply.add_to_library, true)

  assert.equal(
    ProductOptionMergeApplyRequestSchema.safeParse({
      title: 'Material',
      from_values: ['brassmoissanites'],
      to_value: 'Brass Moissanite',
      preview_token: 'short',
    }).success,
    false
  )
})

test('existing normalization and spelling helpers remain consistent', () => {
  assert.equal(normalizeOptionValueKey('14K-Gold'), '14kgold')
  assert.equal(isPluralSimilarOptionValueKey('Brass Moissanite', 'brassmoissanites'), true)
  assert.equal(
    pickCanonicalOptionSpelling([
      { value: 'brassmoissanite', count: 10 },
      { value: 'Brass Moissanite', count: 2 },
    ]),
    'Brass Moissanite'
  )
})
