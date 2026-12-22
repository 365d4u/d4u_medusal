import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import * as feedback from '../src/lib/pdp-reviews-qa.ts'
import * as tracking from '../src/lib/tracking/index.ts'
import { browser, component, find } from './cart-component.ts'

const origin = 'https://www.365d4u.com'
const productId = 'prod_01K0C4X8ZN23Y7KDT3S23HCD80'
const media = { type: 'video', url: 'https://img.365d4u.com/private-file.mp4' }
const content = 'Private review text, order_123, 2125550101, buyer@example.test'
const approved = { success: true, status: 'approved', requires_approval: false }
const pending = { success: true, status: 'pending', requires_approval: true }

function observe(t: TestContext) {
  const events: unknown[][] = []
  const other = t.mock.fn()
  const win = {
    location: { origin, href: origin + '/product/ring?utm_source=shop&email=buyer@example.test#reviews' },
    gtag(...args: unknown[]) {
      if (args[0] === 'event') events.push(args.slice(1))
    },
  }
  const doc = { title: 'Ring', referrer: origin + '/account/orders/order_123' } as Document
  tracking.setTrackingAdaptersForTests([
    tracking.createGa4Adapter({ measurementId: 'G-TEST468' }, {
      getWindow: () => win, getDocument: () => doc,
    }),
    ...['meta_pixel', 'first_party_store', 'clarity'].map(name => ({
      name, isEnabled: () => true, track: other,
    })),
  ])
  t.after(tracking.resetTrackingDispatcherForTests)
  return { events, other }
}

// Use the real parent props so missing or swapped PDP contexts break the test.
function modal(
  t: TestContext,
  parent = 'pdp/ProductDiscussionClient',
  kind = 'WriteStoreReviewModal',
  overrides: object = {}
) {
  const renderParent = component(t, parent, {
    'next/navigation': { useRouter: () => ({ refresh() {} }) },
    '@/components/pdp/ProductReviewsQaModals': { [kind]: kind },
    '@/components/pdp/CustomDepositActionContext': { useCustomDepositAction: () => null },
    '@/lib/pdp-reviews-qa': feedback,
    '@/lib/feedback-auth-session': { subscribeSessionChangesWithCache() {} },
    '@/lib/floating-contact-bus': { subscribeContactMenuOpened() {} },
    '@/lib/custom-product-pricing': { isSelfServeDepositEligible: () => false },
  })
  const tree = renderParent({
    productId, productHandle: 'ring', initialPage: { threads: [], total: 0, currentPage: 1 },
    pageData: { reviews: [], total: 0, currentPage: 1 }, activeSort: 'date_desc',
  })
  const props = {
    ...find(tree, node => node.type === kind).props,
    open: true, authState: 'authenticated', accountKey: 'private-account',
    prefill: { name: 'Alice Example', email: 'buyer@example.test' },
    ...overrides,
  }
  const render = component(t, 'pdp/ProductReviewsQaModals', {
    '@/lib/pdp-reviews-qa': feedback,
    '@/lib/tracking': tracking,
    '@/components/reviews/MediaUploadHelper': { uploadReviewMediaFile: async () => media },
  }, kind)
  render(props)
  return {
    fill: () => find(render(props), n => n.type === 'textarea').props.onChange({ target: { value: content } }),
    submit: () => find(render(props), n => n.type === 'form').props.onSubmit({ preventDefault() {} }),
    render: () => render(props),
  }
}

for (const [parent, pageType, pricing, response, hasMedia] of [
  ['pdp/ProductDiscussionClient', 'pdp_standard', 'standard', approved, false],
  ['pdp/CustomProductCommunityClient', 'pdp_custom', 'custom_quote', pending, true],
] as const) {
  test(pageType + ' sends one GA4-only custom_comment after ' + response.status, async t => {
    const { events, other } = observe(t)
    const request = Promise.withResolvers<Response>()
    const post = t.mock.method(globalThis, 'fetch', () => request.promise)
    const form = modal(t, parent)
    form.fill()
    find(form.render(), n => n.props['aria-label'] === 'Rate 4 out of 5 stars').props.onClick()
    if (hasMedia) {
      await find(form.render(), n => n.props.type === 'file').props.onChange({
        target: { files: [{ name: 'private-file.mp4' }] },
      })
    }
    const result = form.submit()
    const [url, options] = post.mock.calls[0].arguments
    assert.equal(url, '/account/api/reviews')
    assert.deepEqual(JSON.parse(String(options?.body)), {
      name: 'Alice Example', rating: 4, content, media: hasMedia ? [media] : [],
    })
    assert.deepEqual(events, [])
    request.resolve(Response.json({ ...response, review_id: 'private-id' }))
    await result
    form.render()
    assert.deepEqual(events, [['custom_comment', {
      page_path: '/product/ring', page_location: origin + '/product/ring?utm_source=shop',
      page_referrer: '', page_title: 'Ring', page_type: pageType,
      item_id: productId, pricing_mode: pricing, rating: 4, has_media: hasMedia,
    }]])
    assert.equal(other.mock.callCount(), 0)
  })
}

test('validation, offline, HTTP errors, unsuccessful or malformed receipts and cancellation emit nothing', async t => {
  const { events } = observe(t)
  const late = Promise.withResolvers<Response>()
  const post = t.mock.method(globalThis, 'fetch', () => late.promise)
  const form = modal(t)
  await form.submit()
  assert.equal(post.mock.callCount(), 0)
  form.fill()
  for (const failure of [
    async () => { throw new Error('offline') },
    async () => Response.json(approved, { status: 503 }),
    async () => Response.json({ success: false }),
    async () => new Response('invalid'),
    async () => Response.json({}, { status: 401 }),
  ]) {
    post.mock.mockImplementationOnce(failure)
    await form.submit()
    assert.deepEqual(events, [])
  }
  const result = form.submit()
  form.render().props.onOpenChange(false)
  assert.equal(post.mock.calls.at(-1)?.arguments[1]?.signal?.aborted, true)
  late.resolve(Response.json(approved))
  await result
  assert.deepEqual(events, [])
})

for (const guest of [false, true]) {
  test('Customer Says store reviews are excluded for ' + (guest ? 'guests' : 'members'), async t => {
    const { events } = observe(t)
    const post = t.mock.method(globalThis, 'fetch', async () => Response.json(pending))
    const form = modal(t, 'reviews/CustomerReviewsClient', 'WriteStoreReviewModal',
      guest ? { authState: 'unauthenticated', accountKey: null, prefill: null } : {})
    if (guest) {
      find(form.render(), n => n.props.id === 'pdp-review-name').props.onChange({ target: { value: 'Alice' } })
      find(form.render(), n => n.props.id === 'pdp-review-email').props.onChange({ target: { value: 'buyer@example.test' } })
    }
    form.fill()
    await form.submit()
    assert.equal(post.mock.calls[0].arguments[0], guest ? '/shop/api/reviews' : '/account/api/reviews')
    assert.deepEqual(events, [])
  })
}

for (const replyTarget of [null, { id: 'question_1', name: 'Private Name' }]) {
  test(replyTarget ? 'Q&A reply emits no event' : 'Q&A question still emits only generate_lead', async t => {
    const { events } = observe(t)
    const post = t.mock.method(globalThis, 'fetch', async () => Response.json(pending))
    const form = modal(t, 'pdp/ProductDiscussionClient', 'AskQuestionModal', { replyTarget })
    form.fill()
    await form.submit()
    assert.equal(post.mock.calls[0].arguments[0], '/account/api/discussion')
    assert.deepEqual(events.map(([name]) => name), replyTarget ? [] : ['generate_lead'])
  })
}

test('preview is blocked before product-scoped dedup and only GA4 can receive reviews', t => {
  const { events, other } = observe(t)
  browser(t)
  const send = (now: number, id = productId) => tracking.trackProductReview({
    productId: id, pageType: 'pdp', rating: 1, hasMedia: false,
  }, { nowMs: () => now, attributionSnapshot: { anonymous_id: 'private' } })
  window.location.pathname = '/account/preview-orders/' + 'v'.repeat(43) + '/products'
  assert.equal(send(0), null)
  window.location.pathname = '/product/ring'
  const first = send(0)!
  assert.deepEqual(first.attribution, {})
  assert.equal(tracking.buildStoreTrackingEventPayload(first), null)
  assert.equal(send(1999), null)
  assert.ok(send(1999, 'prod_other'))
  assert.ok(send(2000))
  assert.equal(events.length, 3)
  assert.equal(other.mock.callCount(), 0)
})

test('GA4 rejects unsafe IDs, invalid field types, free text and non-PDP page types on private URLs', () => {
  for (const rating of [0, 6, 2.5, NaN, '5', true]) {
    for (const id of ['buyer@example.test', '2125550101', 'token_secret', 'Alice Example', media.url]) {
      const mapped = tracking.mapWebEventToGa4({
        event_name: 'custom_comment', event_id: 'test468', source: 'web', event_time: '', attribution: {},
        metadata: { product_id: id, page_type: 'account' },
        properties: { rating, has_media: media.url, title: 'Private', content, pricing_mode: 'Private' },
        items: [{ item_id: 'order_123', quantity: 1 }], currency: 'USD', value_cents: 100,
      }, { href: origin + '/account/orders/order_123?token=secret', title: content, referrer: origin })
      assert.deepEqual(mapped, { name: 'custom_comment', params: {
        page_path: '/account/orders/[redacted]', page_location: origin + '/account/orders/[redacted]',
        page_title: 'Account', page_referrer: '', page_type: 'pdp',
      } })
    }
  }
})
