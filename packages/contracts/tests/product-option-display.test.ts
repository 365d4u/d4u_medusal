import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  LEGACY_MATERIAL_DISPLAY_LABELS,
  formatOptionValueDisplayLabel,
  formatVariantTitleDisplay,
  resolveLegacyMaterialDisplayLabel,
} from '../src/product-option-display'

describe('Item 990: legacy glued Material display labels', () => {
  it('maps all 4 legacy glued Material slugs to exact canonical copy', () => {
    assert.deepEqual(LEGACY_MATERIAL_DISPLAY_LABELS, {
      brassmoissanites: 'Brass moissanites',
      brasscz: 'Brass CZ',
      brassmoissanitescz: 'Brass moissanites & CZ',
      's925-silvermoissanitescz': 'S925 Silver moissanites & CZ',
    })

    assert.equal(formatOptionValueDisplayLabel('brassmoissanites'), 'Brass moissanites')
    assert.equal(formatOptionValueDisplayLabel('brasscz'), 'Brass CZ')
    assert.equal(formatOptionValueDisplayLabel('brassmoissanitescz'), 'Brass moissanites & CZ')
    assert.equal(
      formatOptionValueDisplayLabel('s925-silvermoissanitescz'),
      'S925 Silver moissanites & CZ'
    )
  })

  it('handles case, outer whitespace, underscore, and space variations safely', () => {
    assert.equal(formatOptionValueDisplayLabel('  BrassMoissanites  '), 'Brass moissanites')
    assert.equal(formatOptionValueDisplayLabel('BRASSMOISSANITES'), 'Brass moissanites')
    assert.equal(formatOptionValueDisplayLabel('\tBrassCZ\n'), 'Brass CZ')
    assert.equal(formatOptionValueDisplayLabel('  brassMoissanitesCZ  '), 'Brass moissanites & CZ')
    assert.equal(
      formatOptionValueDisplayLabel('  S925-SilverMoissanitesCZ  '),
      'S925 Silver moissanites & CZ'
    )
    assert.equal(
      formatOptionValueDisplayLabel('s925_silvermoissanitescz'),
      'S925 Silver moissanites & CZ'
    )
    assert.equal(
      formatOptionValueDisplayLabel('S925 Silvermoissanitescz'),
      'S925 Silver moissanites & CZ'
    )
  })

  it('is idempotent when given already-canonical legacy material labels', () => {
    for (const label of Object.values(LEGACY_MATERIAL_DISPLAY_LABELS)) {
      assert.equal(formatOptionValueDisplayLabel(label), label)
      assert.equal(formatVariantTitleDisplay(label), label)
    }
  })

  it('preserves existing behavior for non-glued normal slugs and numeric values', () => {
    assert.equal(resolveLegacyMaterialDisplayLabel('s925-silver-moissanites'), null)
    assert.equal(resolveLegacyMaterialDisplayLabel('silver-material'), null)
    assert.equal(resolveLegacyMaterialDisplayLabel('brass-material'), null)
    assert.equal(resolveLegacyMaterialDisplayLabel('14k-gold-color'), null)
    assert.equal(resolveLegacyMaterialDisplayLabel(null), null)
    assert.equal(resolveLegacyMaterialDisplayLabel(undefined), null)
    assert.equal(resolveLegacyMaterialDisplayLabel('   '), null)

    assert.equal(formatOptionValueDisplayLabel('s925-silver-moissanites'), 'S925 Silver Moissanites')
    assert.equal(formatOptionValueDisplayLabel('silver-material'), 'Silver Material')
    assert.equal(formatOptionValueDisplayLabel('brass-material'), 'Brass Material')
    assert.equal(formatOptionValueDisplayLabel('14k-gold-color'), '14k Gold Color')
    assert.equal(formatOptionValueDisplayLabel('18'), '18')
    assert.equal(formatOptionValueDisplayLabel('7.5'), '7.5')
    assert.equal(formatOptionValueDisplayLabel(''), '')
    assert.equal(formatOptionValueDisplayLabel(null), '')
  })

  it('formats composite variant_title segments while leaving non-matching segments untouched', () => {
    assert.equal(
      formatVariantTitleDisplay('brassmoissanites / full-payment / 14k-gold-color'),
      'Brass moissanites / full-payment / 14k-gold-color'
    )
    assert.equal(
      formatVariantTitleDisplay('no chain / 14k-gold-color / full-payment / brassmoissanites'),
      'no chain / 14k-gold-color / full-payment / Brass moissanites'
    )
    assert.equal(
      formatVariantTitleDisplay('10 / full-payment / brassmoissanitescz / 14k-gold-color'),
      '10 / full-payment / Brass moissanites & CZ / 14k-gold-color'
    )
    assert.equal(
      formatVariantTitleDisplay('  BRASSCZ / white-gold-color  '),
      'Brass CZ / white-gold-color'
    )
    assert.equal(
      formatVariantTitleDisplay('s925-silvermoissanitescz / 18 inch'),
      'S925 Silver moissanites & CZ / 18 inch'
    )
    assert.equal(
      formatVariantTitleDisplay('14k Gold Color · Brassmoissanites'),
      '14k Gold Color · Brass moissanites'
    )
    assert.equal(formatVariantTitleDisplay('brassmoissanites'), 'Brass moissanites')

    // Non-glued normal titles remain completely unchanged
    assert.equal(
      formatVariantTitleDisplay('s925-silver-moissanites / full-payment / 14k-gold-color'),
      's925-silver-moissanites / full-payment / 14k-gold-color'
    )
    assert.equal(formatVariantTitleDisplay('US 8 / 925 Silver'), 'US 8 / 925 Silver')
    assert.equal(formatVariantTitleDisplay('14K White Gold / 20 in'), '14K White Gold / 20 in')
    assert.equal(formatVariantTitleDisplay('20 in · 10mm'), '20 in · 10mm')
    assert.equal(
      formatVariantTitleDisplay('Limited brassmoissanites Edition / 18 inch'),
      'Limited brassmoissanites Edition / 18 inch'
    )
    assert.equal(formatVariantTitleDisplay(''), '')
    assert.equal(formatVariantTitleDisplay(null), '')
  })
})
