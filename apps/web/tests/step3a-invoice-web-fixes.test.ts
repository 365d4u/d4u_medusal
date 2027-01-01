import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'
import { proxyUnifiedPayment, unifiedInvoiceEnabled } from '../src/lib/unified-payment-bff.ts'
import { resolveLegacyInvoicePath } from '../src/lib/invoice-bff.ts'

const here = dirname(fileURLToPath(import.meta.url))

test('Step 3A P1-08: invoice-routes.mjs trailing-slash guard allows uppercase A-Z in base64url signatures', () => {
  const src = readFileSync(resolve(here, '../src/invoice-routes.mjs'), 'utf8')
  assert.match(src, /\/pay\/irt_\[a-z0-9\]\{1,11\}\[\.\]\[0-9\]\{10\}\[\.\]\[a-zA-Z0-9_-\]\{24\}\/\$/, 'irt_ pattern must allow uppercase A-Z')
  assert.match(src, /\/pay\/inv_\[a-z0-9\]\{1,11\}\[\.\]\[a-zA-Z0-9_-\]\{24\}\/\$/, 'inv_ pattern must allow uppercase A-Z')

  const invPattern = /^\/pay\/inv_[a-z0-9]{1,11}[.][a-zA-Z0-9_-]{24}\/$/
  const irtPattern = /^\/pay\/irt_[a-z0-9]{1,11}[.][0-9]{10}[.][a-zA-Z0-9_-]{24}\/$/
  assert.equal(invPattern.test('/pay/inv_4ag1.AbCdEfGhIjKlMnOpQrStUv-_/'), true)
  assert.equal(irtPattern.test('/pay/irt_4ag1.1798765432.ZYXWVUTSRQPONMLKJIHGFED_/'), true)
  assert.equal(invPattern.test('/pay/inv_4ag1.short/'), false)
})

test('Step 3A P1-05: InvoiceCheckoutClient invoiceView preserves time_basis and held_at when current.receipt is present', () => {
  const src = readFileSync(resolve(here, '../src/components/checkout/InvoiceCheckoutClient.tsx'), 'utf8')
  // Verify receipt_payment spreads invoice.receipt_payment rather than discarding time_basis & held_at
  assert.match(
    src,
    /receipt_payment:\s*current\?\.receipt\s*\?\s*\{\s*\.\.\.invoice\.receipt_payment,\s*paid_at:\s*current\.receipt\.paid_at,\s*provider_id:\s*invoice\.receipt_payment\?\.provider_id\s*\?\?\s*provider,?\s*\}\s*:\s*invoice\.receipt_payment/s,
    'invoiceView must merge invoice.receipt_payment to preserve time_basis and held_at',
  )
})

test('Step 3A P0-2: per-invoice capabilities?number=... prevents split-brain when UNIFIED_PAYMENT_INVOICE_ENABLED=false on backend and/or web', async () => {
  const baseEnv = {
    NODE_ENV: 'production',
    MEDUSA_BACKEND_URL: 'https://api.test',
    APP_ORIGIN: 'https://shop.test',
    MEDUSA_PUBLISHABLE_KEY: 'pk_fixture',
  }
  const legacyNumber = '200101'
  const d4uUnpaidNumber = '200201'
  const d4uPaidNumber = '200202'
  const legacyToken = `inv_${Number(legacyNumber).toString(36)}.${'A'.repeat(24)}`
  const d4uUnpaidToken = `inv_${Number(d4uUnpaidNumber).toString(36)}.${'B'.repeat(24)}`
  const d4uPaidIrtToken = `irt_${Number(d4uPaidNumber).toString(36)}.1798765432.${'C'.repeat(24)}`
  const validLegacyKey = 'wc_order_1234567890123'
  const validD4uKey = 'wc_order_abcdefghijklm'

  const d4uNumbers = new Set([d4uUnpaidNumber, d4uPaidNumber])
  const seenUrls: string[] = []

  const fetchImpl: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url))
    seenUrls.push(parsed.pathname + parsed.search)
    if (parsed.pathname === '/store/payments/capabilities') {
      const num = parsed.searchParams.get('number')
      if (num && d4uNumbers.has(num)) {
        return Response.json({ version: 1, invoice: true, force_invoice: true, card: false, cart: false })
      }
      // Backend flag is OFF for global & legacy Medusa invoices
      return Response.json({ version: 1, invoice: false, card: false, cart: false })
    }
    if (parsed.pathname === `/store/invoices/${legacyNumber}`) {
      const reqHeaders = new Headers(init?.headers)
      if (reqHeaders.get('x-invoice-key') === validLegacyKey) {
        return Response.json({ invoice: { payment_path: `/pay/${legacyToken}` } })
      }
      return Response.json({ code: 'NOT_FOUND' }, { status: 404 })
    }
    if (parsed.pathname === '/store/payments/resolve') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      const t = body.target
      if (t?.kind === 'legacy_invoice' && t.number === d4uUnpaidNumber && t.key === validD4uKey) {
        return Response.json({
          version: 1, target_type: 'invoice', display_ref: d4uUnpaidNumber,
          target_revision: 'a'.repeat(64), amount_cents: 55000, currency_code: 'usd',
          channels: ['paypal'], current: null,
          invoice: {
            id: 'inv_step3a_200201_fixture', display_id: Number(d4uUnpaidNumber), status: 'unpaid',
            amount: 550, currency_code: 'usd', created_at: '2027-01-01T00:00:00.000Z',
            items: [{ title: 'Ring', quantity: 1, unit_price: 550 }],
            payment_path: `/pay/${d4uUnpaidToken}`, ocean_sandbox: true,
          },
        })
      }
      if (t?.kind === 'legacy_invoice' && t.number === d4uPaidNumber && t.key === d4uPaidIrtToken) {
        return Response.json({
          version: 1, target_type: 'invoice', display_ref: d4uPaidNumber,
          target_revision: 'b'.repeat(64), amount_cents: 30000, currency_code: 'usd',
          channels: ['paypal'], current: null,
          invoice: {
            id: 'inv_step3a_200202_fixture', display_id: Number(d4uPaidNumber), status: 'paid',
            amount: 300, currency_code: 'usd', created_at: '2027-01-01T00:00:00.000Z',
            items: [{ title: 'Band', quantity: 1, unit_price: 300 }],
            payment_path: `/pay/${d4uPaidIrtToken}`, ocean_sandbox: true,
          },
        })
      }
      if (t?.kind === 'invoice' && t.token === d4uUnpaidToken) {
        return Response.json({
          version: 1, target_type: 'invoice', display_ref: d4uUnpaidNumber,
          target_revision: 'a'.repeat(64), amount_cents: 55000, currency_code: 'usd',
          channels: ['paypal'], current: null,
        })
      }
      return Response.json({ code: 'PAYMENT_NOT_FOUND' }, { status: 404 })
    }
    return Response.json({ code: 'UNEXPECTED' }, { status: 500 })
  }

  // Test under BOTH web=undefined (only backend=false) AND web='false' (both backend & web false)
  for (const webFlag of [undefined, 'false'] as const) {
    const env = { ...baseEnv, ...(webFlag ? { UNIFIED_PAYMENT_INVOICE_ENABLED: webFlag } : {}) }

    // 1. Legacy Medusa invoice #200101 stays on legacy path (NEVER forced to unified 404!)
    assert.equal(await unifiedInvoiceEnabled({ env, number: legacyNumber, fetchImpl }), false)
    assert.equal(await unifiedInvoiceEnabled({ env, token: legacyToken, fetchImpl }), false)
    const legacyResolved = await resolveLegacyInvoicePath(
      { number: legacyNumber, key: validLegacyKey },
      { unified: false, env, fetchImpl },
    )
    assert.equal(legacyResolved, `/pay/${legacyToken}`)
    // Wrong key on legacy invoice still rejected with 404
    const legacyBadKey = await resolveLegacyInvoicePath(
      { number: legacyNumber, key: 'wc_order_wrong00000000' },
      { unified: false, env, fetchImpl },
    )
    assert.ok(legacyBadKey instanceof Response && legacyBadKey.status === 404)

    // 2. Native d4u_invoice #200201 (unpaid) and #200202 (paid irt_) ALWAYS stay unified even when web=false & backend=false!
    assert.equal(await unifiedInvoiceEnabled({ env, number: d4uUnpaidNumber, fetchImpl }), true)
    assert.equal(await unifiedInvoiceEnabled({ env, token: d4uUnpaidToken, fetchImpl }), true)
    assert.equal(await unifiedInvoiceEnabled({ env, number: d4uPaidNumber, fetchImpl }), true)
    assert.equal(await unifiedInvoiceEnabled({ env, token: d4uPaidIrtToken, fetchImpl }), true)

    const d4uUnpaidResolved = await resolveLegacyInvoicePath(
      { number: d4uUnpaidNumber, key: validD4uKey },
      { unified: true, env, fetchImpl },
    )
    assert.equal(d4uUnpaidResolved, `/pay/${d4uUnpaidToken}`)
    const d4uPaidResolved = await resolveLegacyInvoicePath(
      { number: d4uPaidNumber, key: d4uPaidIrtToken },
      { unified: true, env, fetchImpl },
    )
    assert.equal(d4uPaidResolved, `/pay/${d4uPaidIrtToken}`)
    // Wrong key on d4u_invoice is still strictly rejected
    const d4uBadKey = await resolveLegacyInvoicePath(
      { number: d4uUnpaidNumber, key: 'wc_order_wrong00000000' },
      { unified: true, env, fetchImpl },
    )
    assert.ok(d4uBadKey instanceof Response && d4uBadKey.status === 404)

    // 3. proxyUnifiedPayment: allows d4u_invoice resolve (200) while returning 409 PAYMENT_DISABLED for legacy invoice
    const mkReq = (body: unknown) =>
      new Request(baseEnv.APP_ORIGIN + '/pay/api/unified', {
        method: 'POST',
        headers: { origin: baseEnv.APP_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const proxyD4u = await proxyUnifiedPayment(
      mkReq({ version: 1, target: { kind: 'invoice', token: d4uUnpaidToken } }),
      ['resolve'],
      { env, fetchImpl },
    )
    assert.equal(proxyD4u.status, 200)
    const proxyLegacy = await proxyUnifiedPayment(
      mkReq({ version: 1, target: { kind: 'invoice', token: legacyToken } }),
      ['resolve'],
      { env, fetchImpl },
    )
    assert.equal(proxyLegacy.status, 409)
  }

  assert.ok(seenUrls.includes(`/store/payments/capabilities?number=${d4uUnpaidNumber}`))
  assert.ok(seenUrls.includes(`/store/payments/capabilities?number=${legacyNumber}`))
})
