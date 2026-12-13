import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  extractPaymentCardToken,
  formatCentsToInput,
  formatCountdown,
  formatMajorDecimalCurrency,
  formatMilestoneFundingLabel,
  formatMoney,
  getCurrencySymbol,
  isCardExpired,
  isImageMediaUrl,
  isVideoMediaUrl,
  parseMajorToCents,
  roundUnsignedDecimalHalfUp,
  supportsExactIntlDecimalString,
  toSafeHttpUrl,
} from '../src/lib/format.ts'

describe('parseMajorToCents', () => {
  it('parses ungrouped and strictly 3-digit grouped amounts without float drift', () => {
    assert.equal(parseMajorToCents('19.99'), 1999)
    assert.equal(parseMajorToCents('0.10'), 10)
    assert.equal(parseMajorToCents('0.29'), 29)
    assert.equal(parseMajorToCents('1500'), 150000)
    assert.equal(parseMajorToCents('1500.5'), 150050)
    assert.equal(parseMajorToCents('$ 1,250.75'), 125075)
    assert.equal(parseMajorToCents('€ 500.00'), 50000)
    assert.equal(parseMajorToCents('£1,000.50'), 100050)
    assert.equal(parseMajorToCents('12,345.67'), 1234567)
    assert.equal(parseMajorToCents('1,000,000.00'), 100_000_000)
    assert.equal(parseMajorToCents('0', { allowZero: true }), 0)
  })

  it('rejects malformed comma grouping, float traps, negatives, and out-of-range values', () => {
    const invalidInputs = [
      '',
      '   ',
      '0',
      '0.00',
      '-50.00',
      '1,25',
      '1,,2',
      '0,500',
      ',500',
      '1,2345',
      '12.345',
      '1e3',
      'NaN',
      'Infinity',
      '1,000,000.01',
      '$1,25.00',
    ]
    for (const raw of invalidInputs) {
      assert.equal(
        parseMajorToCents(raw),
        null,
        `Expected "${raw}" to be rejected`
      )
    }
    assert.equal(parseMajorToCents('500.01', { maxCents: 50000 }), null)
  })

  it('formats cents back to editable input without floating point inaccuracy', () => {
    assert.equal(formatCentsToInput(1999), '19.99')
    assert.equal(formatCentsToInput(150000), '1500.00')
    assert.equal(formatCentsToInput(5), '0.05')
    assert.equal(formatCentsToInput(-1), '')
  })
})

describe('toSafeHttpUrl & media classification', () => {
  it('allows valid http and https URLs', () => {
    assert.equal(
      toSafeHttpUrl('https://cdn.example.com/render.png?v=1'),
      'https://cdn.example.com/render.png?v=1'
    )
    assert.equal(
      toSafeHttpUrl('  http://localhost:9000/media/sketch.jpg  '),
      'http://localhost:9000/media/sketch.jpg'
    )
  })

  it('blocks XSS and non-HTTP URL schemes', () => {
    const blocked: unknown[] = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(document.cookie)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://example.com/123',
      '//evil.example.com/image.png',
      'not-a-url',
      '',
      null,
      undefined,
      42,
    ]
    for (const raw of blocked) {
      assert.equal(
        toSafeHttpUrl(raw),
        null,
        `Expected "${String(raw)}" to be blocked`
      )
    }
  })

  it('classifies safe image and video URLs accurately', () => {
    assert.equal(isImageMediaUrl('https://cdn.example.com/cad.webp'), true)
    assert.equal(isVideoMediaUrl('https://cdn.example.com/qc.mp4'), true)
    assert.equal(isImageMediaUrl('javascript:alert(1)//.png'), false)
    assert.equal(isVideoMediaUrl('data:video/mp4;base64,AAAA'), false)
  })
})

describe('card expiration, countdown, money formatting, stage labels, and token extraction', () => {
  it('evaluates card expiration and countdown accurately', () => {
    const now = Date.parse('2026-12-09T12:00:00.000Z')
    assert.equal(isCardExpired(null, now), false)
    assert.equal(isCardExpired('2026-12-09T11:59:59.000Z', now), true)
    assert.equal(isCardExpired('2026-12-09T12:00:00.000Z', now), true)
    assert.equal(isCardExpired('2026-12-09T14:30:00.000Z', now), false)

    assert.equal(formatCountdown('2026-12-09T11:59:00.000Z', now), 'Expired')
    assert.equal(
      formatCountdown('2026-12-09T14:30:00.000Z', now),
      '2h 30m remaining'
    )
    assert.equal(
      formatCountdown('2026-12-11T15:00:00.000Z', now),
      '2d 3h remaining'
    )
  })

  it('formats USD and non-USD cents and currency symbols cleanly', () => {
    assert.equal(formatMoney(153500, 'usd'), '$1,535.00')
    assert.equal(formatMoney(0, 'usd'), '$0.00')
    assert.equal(formatMoney(null, 'usd'), '—')
    assert.equal(getCurrencySymbol('usd'), '$')
    assert.equal(getCurrencySymbol('eur'), '€')
    assert.equal(getCurrencySymbol('gbp'), '£')
  })

  it('formats standard-order major decimal strings with native ISO-4217 precision and lossless big decimals', () => {
    assert.equal(formatMajorDecimalCurrency('19.95', 'USD'), '$19.95')
    const kwd = formatMajorDecimalCurrency('1.234', 'KWD')
    assert.match(kwd, /KWD/)
    assert.match(kwd, /1\.234/)
    assert.equal(formatMajorDecimalCurrency('835', 'JPY'), '¥835')
    assert.equal(
      formatMajorDecimalCurrency('9999999999999999.99', 'USD'),
      '$9,999,999,999,999,999.99'
    )
    assert.equal(formatMajorDecimalCurrency(null, 'USD'), '—')
    assert.equal(formatMajorDecimalCurrency('', 'USD'), '—')

    // Runtime exact-decimal capability probe and pure-string half-up fallback rounding
    assert.equal(supportsExactIntlDecimalString(), true)
    assert.equal(
      formatMajorDecimalCurrency('9007199254740993.25', 'USD'),
      '$9,007,199,254,740,993.25'
    )
    assert.equal(
      formatMajorDecimalCurrency('9007199254740993.255', 'USD', {
        forceStringFallback: true,
      }),
      '$9,007,199,254,740,993.26'
    )
    assert.equal(
      formatMajorDecimalCurrency('999.995', 'USD', { forceStringFallback: true }),
      '$1,000.00'
    )
    assert.equal(
      formatMajorDecimalCurrency('19.994', 'USD', { forceStringFallback: true }),
      '$19.99'
    )
    assert.equal(
      formatMajorDecimalCurrency('835.5', 'JPY', { forceStringFallback: true }),
      '¥836'
    )
    assert.equal(
      formatMajorDecimalCurrency('835.4', 'JPY', { forceStringFallback: true }),
      '¥835'
    )
    const kwdFallback = formatMajorDecimalCurrency('1.2345', 'KWD', {
      forceStringFallback: true,
    })
    assert.match(kwdFallback, /KWD/)
    assert.match(kwdFallback, /1\.235/)
    assert.equal(
      formatMajorDecimalCurrency('-0.001', 'USD', { forceStringFallback: true }),
      '$0.00'
    )
    assert.deepEqual(roundUnsignedDecimalHalfUp('999', '5', 0, 0), {
      intPart: '1000',
      fracPart: '',
      isZero: false,
    })
  })

  it('truthfully displays stage 0 partial deposits without misreporting Stage 1 Funded', () => {
    assert.equal(
      formatMilestoneFundingLabel(false, 0, 'card'),
      'Deposit Recorded · Applied Toward Stage 1'
    )
    assert.equal(
      formatMilestoneFundingLabel(false, 0, 'order'),
      'Deposit Recorded · Applied Toward Stage 1'
    )
    assert.equal(formatMilestoneFundingLabel(false, 1, 'card'), 'Stage 1 Funded')
    assert.equal(
      formatMilestoneFundingLabel(false, 2, 'order'),
      'Milestone Stage 2 Reached'
    )
    assert.equal(formatMilestoneFundingLabel(true, 4, 'card'), 'Paid in Full')
  })

  it('extracts valid payment card and unified invoice tokens from /pay/<token> links, relative paths, or raw tokens', () => {
    const token = 'AbCdEf123456_xyz-7890'
    const invoiceToken = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
    assert.equal(
      extractPaymentCardToken(
        `https://studio.365d4u.com/pay/${token}?utm=instagram`
      ),
      token
    )
    assert.equal(extractPaymentCardToken(`/pay/${token}`), token)
    assert.equal(extractPaymentCardToken(token), token)
    assert.equal(
      extractPaymentCardToken(
        `https://www.365d4u.com/pay/${invoiceToken}?payment_return=1`
      ),
      invoiceToken
    )
    assert.equal(extractPaymentCardToken(`/pay/${invoiceToken}`), invoiceToken)
    assert.equal(extractPaymentCardToken(invoiceToken), invoiceToken)
    assert.equal(extractPaymentCardToken('/pay/callback'), null)
    assert.equal(extractPaymentCardToken('/pay/return'), null)
    assert.equal(extractPaymentCardToken('/pay/api'), null)
    assert.equal(extractPaymentCardToken('inv_04abp.dlltXvAz9fcGwy6rU7fxZTE-'), null)
    assert.equal(extractPaymentCardToken('bad.token.with.dots'), null)
    assert.equal(
      extractPaymentCardToken(`https://studio.365d4u.com/other/${token}`),
      null
    )
    assert.equal(extractPaymentCardToken('short'), null)
    assert.equal(extractPaymentCardToken('javascript:alert(1)'), null)
  })
})
