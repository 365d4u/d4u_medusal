import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_COUNTRIES,
  COUNTRY_OPTIONS,
  OTHER_COUNTRIES,
  PRIMARY_COUNTRIES,
  PRIMARY_MARKET_CODES,
  findCountryByCode,
} from '../src/lib/countries.ts'
import { validateBillingAddressFields } from '../src/lib/store-api.ts'

describe('ISO-3166-1 alpha-2 international country list', () => {
  it('contains >= 200 unique valid 2-letter uppercase ISO codes with non-empty names', () => {
    assert.ok(
      ALL_COUNTRIES.length >= 200,
      `Expected at least 200 countries, got ${ALL_COUNTRIES.length}`
    )
    assert.equal(COUNTRY_OPTIONS.length, ALL_COUNTRIES.length)
    assert.equal(
      PRIMARY_COUNTRIES.length + OTHER_COUNTRIES.length,
      ALL_COUNTRIES.length
    )

    const seen = new Set<string>()
    for (const country of COUNTRY_OPTIONS) {
      assert.match(
        country.code,
        /^[A-Z]{2}$/,
        `Invalid ISO-3166-1 alpha-2 code: ${country.code}`
      )
      assert.ok(
        country.name.trim().length > 0,
        `Empty country name for ${country.code}`
      )
      assert.equal(
        seen.has(country.code),
        false,
        `Duplicate country code detected: ${country.code}`
      )
      seen.add(country.code)
    }
  })

  it('places priority core markets first in order and sorts remaining countries alphabetically', () => {
    const requiredCore = [
      'US',
      'CA',
      'GB',
      'AU',
      'NZ',
      'SG',
      'HK',
      'TW',
      'JP',
      'DE',
      'FR',
      'AE',
      'SA',
    ]
    assert.deepEqual(
      PRIMARY_COUNTRIES.map((c) => c.code),
      requiredCore
    )
    assert.deepEqual([...PRIMARY_MARKET_CODES], requiredCore)
    assert.deepEqual(
      COUNTRY_OPTIONS.slice(0, requiredCore.length).map((c) => c.code),
      requiredCore
    )

    // Verify remaining countries are sorted alphabetically by English name
    for (let i = 1; i < OTHER_COUNTRIES.length; i += 1) {
      const prev = OTHER_COUNTRIES[i - 1]
      const curr = OTHER_COUNTRIES[i]
      assert.ok(
        prev.name.localeCompare(curr.name, 'en') <= 0,
        `Expected "${prev.name}" (${prev.code}) to come before "${curr.name}" (${curr.code})`
      )
    }

    assert.equal(findCountryByCode('de')?.name, 'Germany')
    assert.equal(findCountryByCode('AE')?.name, 'United Arab Emirates')
    assert.equal(findCountryByCode('hk')?.name, 'Hong Kong')
    assert.equal(findCountryByCode('tw')?.name, 'Taiwan')
    assert.equal(findCountryByCode('ZZ'), undefined)
  })

  it('keeps state/province required only for US and CA while allowing international countries without province', () => {
    const base = {
      first_name: 'Clara',
      last_name: 'Vance',
      address_1: '10 Rue de la Paix',
      phone: '+33142685555',
    }

    for (const requiredCode of ['US', 'CA']) {
      const errors = validateBillingAddressFields({
        ...base,
        country_code: requiredCode,
        province: '',
      })
      assert.ok(
        errors.province,
        `Expected province error for ${requiredCode} when omitted`
      )
    }

    for (const intlCode of ['GB', 'DE', 'FR', 'AE', 'SA', 'HK', 'TW', 'SG', 'AU', 'NZ', 'JP']) {
      const errors = validateBillingAddressFields({
        ...base,
        country_code: intlCode,
        province: '',
      })
      assert.deepEqual(
        errors,
        {},
        `Expected no validation errors for international country ${intlCode}`
      )
    }
  })
})
