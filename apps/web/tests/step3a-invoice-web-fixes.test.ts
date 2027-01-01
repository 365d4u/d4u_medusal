import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, dirname } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))

test('Step 3A P1-08: invoice-routes.mjs trailing-slash guard allows uppercase A-Z in base64url signatures', () => {
  const src = readFileSync(resolve(here, '../src/invoice-routes.mjs'), 'utf8')
  assert.match(src, /\/pay\/irt_\[a-z0-9\]\{1,11\}\[\.\]\[0-9\]\{10\}\[\.\]\[a-zA-Z0-9_-\]\{24\}\/\$/, 'irt_ pattern must allow uppercase A-Z')
  assert.match(src, /\/pay\/inv_\[a-z0-9\]\{1,11\}\[\.\]\[a-zA-Z0-9_-\]\{24\}\/\$/, 'inv_ pattern must allow uppercase A-Z')

  const invPattern = /^\/pay\/inv_[a-z0-9]{1,11}[.][a-zA-Z0-9_-]{24}\/$/
  const irtPattern = /^\/pay\/irt_[a-z0-9]{1,11}[.][0-9]{10}[.][a-zA-Z0-9_-]{24}\/$/
  assert.equal(invPattern.test('/pay/inv_4ag1.AbCdEfGhIjKlMnOpQrStUv-_/' ), true)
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
