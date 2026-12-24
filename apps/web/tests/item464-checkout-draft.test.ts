import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compatibleInvoiceDraft, type PublicInvoiceView } from '../src/lib/invoice-api.ts'
import { handleCheckoutDraft } from '../src/lib/checkout-draft-bff.ts'
import { clearDraftOnAuthChange, DRAFT_COOKIE } from '../src/lib/checkout-draft-cookie.ts'

const origin = 'https://shop.example.test'
const env = {
  NODE_ENV: 'production', APP_ORIGIN: origin, STOREFRONT_COOKIE_SECRET: 'a'.repeat(40),
  MEDUSA_BACKEND_URL: 'https://medusa.example.test', MEDUSA_PUBLISHABLE_KEY: 'pk_local_test',
}
const card = { kind: 'card', target: 'tok_private_464' }
const invoice = { kind: 'invoice', target: 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-' }
const shipping = {
  first_name: 'Alice', last_name: 'Example', address_1: '52 Maple St', address_2: '',
  city: 'Seattle', province: 'WA', country_code: 'US', postal_code: '98101', phone: '2065550172',
}
const contact = { email: 'payer@example.test', shipping, sameAddress: false, billing: { ...shipping, first_name: 'Bob' } }
const open = { status: 'open', effective_status: 'open', expires_at: null }

function request(body: object, cookie = '', source = origin) {
  return new Request(origin + '/pay/api/checkout-draft', {
    method: 'POST', headers: { ...(source && { origin: source }), cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function issue(binding = card, previous = '') {
  const res = await handleCheckoutDraft(request({ ...binding, action: 'save', contact }, previous), { env })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'private, no-store')
  const set = res.headers.get('set-cookie')!
  assert.ok(set.startsWith(DRAFT_COOKIE + '='))
  assert.match(set, /; Path=\/pay\/api\/checkout-draft; Max-Age=900; HttpOnly; Secure; SameSite=Lax$/)
  const index = await res.json()
  assert.deepEqual(Object.keys(index).sort(), ['exp', 'nonce'])
  assert.match(index.nonce, /^[A-Za-z0-9_-]{43}$/)
  assert.ok(Math.abs(index.exp - Date.now() - 900000) < 5000)
  const cookie = set.split(';')[0]
  assert.doesNotMatch(cookie, /Alice|Seattle|payer|Maple|2065550172/)
  assert.ok(!cookie.includes(index.nonce) && !cookie.includes(binding.target))
  return { cookie, exp: index.exp, body: { ...binding, action: 'restore', nonce: index.nonce } }
}

async function deny(response: Response) {
  assert.equal(response.status, 204)
  assert.equal(await response.text(), '')
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
}

describe('Item 464 private return drafts', () => {
  it('fills a partial invoice only when all populated fields belong to the submitted contact', () => {
    const current = { email: 'PAYER@example.test', shipping_address: { country_code: 'us' } } as PublicInvoiceView
    assert.equal(compatibleInvoiceDraft(current, contact), contact)
    assert.equal(compatibleInvoiceDraft({ ...current, email: 'another@example.test' }, contact), null)
    assert.equal(compatibleInvoiceDraft({ ...current, billing_address: { first_name: 'Other' } }, contact), null)
    assert.equal(compatibleInvoiceDraft({ ...current, shipping_address: { phone: '5550123' } }, contact), null)
  })

  it('requires an exact same-site origin, JSON, the configured production secret and a bounded allowlist', async () => {
    const payload = { action: 'save', ...card, contact }
    for (const source of ['', 'https://another.example.test', origin + '/other']) {
      assert.equal((await handleCheckoutDraft(request(payload, '', source), { env })).status, 403)
    }
    const badType = request(payload)
    badType.headers.set('content-type', 'text/plain')
    assert.equal((await handleCheckoutDraft(badType, { env })).status, 403)
    const cross = request(payload)
    cross.headers.set('sec-fetch-site', 'cross-site')
    assert.equal((await handleCheckoutDraft(cross, { env })).status, 403)
    await deny(await handleCheckoutDraft(request(payload), { env: { ...env, STOREFRONT_COOKIE_SECRET: '' } }))
    for (const extra of ['card_number', 'cvv', 'expiry', 'password', 'payment_token', 'fields', 'session']) {
      for (const body of [{ ...payload, [extra]: 'secret' },
        { ...payload, contact: { ...contact, [extra]: 'secret' } },
        { ...payload, contact: { ...contact, shipping: { ...shipping, [extra]: 'secret' } } },
        { ...payload, contact: { ...contact, billing: { ...shipping, [extra]: 'secret' } } }]) {
        const rejected = await handleCheckoutDraft(request(body), { env })
        assert.equal(rejected.status, 400)
        assert.equal(rejected.headers.get('set-cookie'), null)
        assert.equal(await rejected.text(), 'null')
      }
    }
    for (const malformed of [{ ...contact, sameAddress: true }, { ...contact, email: [] },
      { ...contact, shipping: null }, { ...contact, shipping: { ...shipping, phone: 'x'.repeat(35000) } }]) {
      assert.equal((await handleCheckoutDraft(request({ ...payload, contact: malformed }), { env })).status, 400)
    }
  })

  for (const binding of [card, invoice]) {
    it('performs exactly one anonymous GET and one consume across concurrent requests for ' + binding.kind, async () => {
      const { body, cookie } = await issue(binding)
      const calls: string[] = []
      const fetchImpl: typeof fetch = async (url, init) => {
        calls.push(String(url))
        assert.equal(init?.method, 'GET')
        assert.equal(init?.credentials, 'omit')
        assert.equal(init?.redirect, 'error')
        assert.deepEqual(Object.keys(init?.headers || {}).sort(), ['Accept', 'x-publishable-api-key'])
        return Response.json(binding === card ? open : { invoice: { status: 'failed' } })
      }
      const consume = () => handleCheckoutDraft(request(body, cookie), { env, fetchImpl })
      // Either concurrent reader can win the single-use grant.
      const [one, two] = (await Promise.all([consume(), consume()])).sort((a, b) => a.status - b.status)
      assert.equal(one.status, 200)
      assert.deepEqual(await one.json(), contact)
      assert.match(one.headers.get('set-cookie')!, /Max-Age=0/)
      assert.equal(one.headers.get('cache-control'), 'private, no-store')
      await deny(two)
      await deny(await consume())
      assert.deepEqual(calls, [env.MEDUSA_BACKEND_URL +
        (binding === card ? '/store/payment-cards/' : '/store/invoices/by-token/') + binding.target])
    })
  }

  it('rejects missing, copied, modified, replaced or expired credentials, cross-link bindings and explicit discard', async () => {
    let reads = 0
    const opts = { env, fetchImpl: async () => { reads++; return Response.json(open) } }
    const a = await issue()
    const b = await issue()
    await deny(await handleCheckoutDraft(request(a.body), opts))
    await deny(await handleCheckoutDraft(request(a.body, b.cookie), opts))
    await deny(await handleCheckoutDraft(request(a.body, a.cookie + 'x'), opts))
    await deny(await handleCheckoutDraft(request({ ...a.body, nonce: 'A'.repeat(43) }, a.cookie), opts))
    await deny(await handleCheckoutDraft(request({ ...a.body, target: 'tok_private_465' }, a.cookie), opts))
    await deny(await handleCheckoutDraft(request(a.body, a.cookie), opts))
    await deny(await handleCheckoutDraft(request({ ...b.body, ...invoice }, b.cookie), opts))
    const expired = await issue()
    await deny(await handleCheckoutDraft(request(expired.body, expired.cookie), { ...opts, nowMs: () => expired.exp }))
    const old = await issue()
    const fresh = await issue(invoice, old.cookie)
    await deny(await handleCheckoutDraft(request(old.body, old.cookie), opts))
    const discard = await handleCheckoutDraft(request({ action: 'discard', nonce: fresh.body.nonce }, fresh.cookie), opts)
    await deny(discard)
    assert.match(discard.headers.get('set-cookie')!, /Max-Age=0/)
    await deny(await handleCheckoutDraft(request(fresh.body, fresh.cookie), opts))
    assert.equal(reads, 0)
  })

  it('refuses paid, held, approved, processing, expired, invalid or unavailable order states without returning any fields', async () => {
    for (const status of ['paid', 'on_hold', 'approved', 'canceled', 'pending', 'processing', 'refunded', 'unknown']) {
      for (const binding of [card, invoice]) {
        const { cookie, body } = await issue(binding)
        await deny(await handleCheckoutDraft(request(body, cookie), {
          env, fetchImpl: async () => Response.json({ ...open, effective_status: status, invoice: { status } }),
        }))
      }
    }
    for (const data of [{ ...open, receipt: {} }, { ...open, expires_at: '2020-01-01' }, {}, null]) {
      const { cookie, body } = await issue()
      await deny(await handleCheckoutDraft(request(body, cookie), {
        env, fetchImpl: async () => { if (!data) throw Error('offline'); return Response.json(data) },
      }))
    }
  })

  it('clears the private cookie on both auth issuance and logout even while the checkout tab is away', () => {
    for (const value of ['new-session', '; Max-Age=0']) {
      const res = new Response(null, { headers: { 'Set-Cookie': 'd4u_cust_at=' + value } })
      const set = clearDraftOnAuthChange(res).headers.getSetCookie()
      assert.equal(set.length, 2)
      assert.match(set[1], /checkout_draft_v1=; Path=\/pay\/api\/checkout-draft; Max-Age=0/)
    }
    assert.equal(clearDraftOnAuthChange(new Response()).headers.get('set-cookie'), null)
  })
})
