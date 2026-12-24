import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  fetchGlobalPoliciesDetailed,
  fetchProductDetailByHandle,
  fetchProductDiscussionDetailed,
  normalizeCartSalesChannelKey,
  normalizeProductHandleKey,
} from '../src/lib/catalog-api.ts'
import {
  createIntentPrefetchController,
  INTENT_PREFETCH_HOVER_DELAY_MS,
  INTENT_PREFETCH_MAX_CONCURRENT,
  shouldAllowIntentPrefetch,
} from '../src/lib/intent-prefetch.ts'
import { createCachedProductDetailLoader } from '../src/lib/pdp-server-loader.ts'

const TEST_ENV = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://www.365d4u.com',
  MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
  MEDUSA_PUBLISHABLE_KEY: 'pk_test_item162',
}

function createFakeRequestCacheWrapper() {
  const store = new Map<string, unknown>()
  const observedKeys: Array<[unknown, unknown]> = []

  const wrapper = <TArgs extends unknown[], TResult>(
    fn: (...args: TArgs) => TResult
  ) => {
    return (...args: TArgs): TResult => {
      assert.equal(args.length, 2, 'React.cache PDP loader must take exactly 2 primitive args')
      assert.equal(typeof args[0], 'string', 'handle cache key must be a primitive string')
      assert.ok(
        args[1] === null || typeof args[1] === 'string',
        'cartSalesChannelId cache key must be primitive string | null (never an object)'
      )
      observedKeys.push([args[0], args[1]])
      const key = JSON.stringify(args)
      if (store.has(key)) {
        return store.get(key) as TResult
      }
      const value = fn(...args)
      store.set(key, value)
      return value
    }
  }

  return { wrapper, observedKeys }
}

function buildCanonicalProductPayload(handle: string, title: string, channelId = 'sc_default') {
  return {
    region: { id: 'reg_usd', name: 'US', currency_code: 'usd' },
    product: {
      id: `prod_${handle}`,
      handle,
      title,
      subtitle: 'Hand-set VVS Moissanite',
      description: '<p>Crafted in 925 sterling silver.</p>',
      thumbnail: 'https://img.365d4u.com/sample-main.jpg',
      media: [{ type: 'image', url: 'https://img.365d4u.com/sample-main.jpg' }],
      from_price: '290.00',
      requires_quote: false,
      is_ready_to_ship: true,
      sales_channel_id: channelId,
      region_id: 'reg_usd',
      currency_code: 'usd',
      options: [],
      variants: [
        {
          id: `var_${handle}_1`,
          title: 'Default',
          sku: 'SKU-162',
          price: '290.00',
          compare_at_price: '390.00',
          in_stock: true,
          options: [],
        },
      ],
      categories: [{ id: 'pcat_chain', name: 'Chains', handle: 'chains' }],
      tags: [],
    },
  }
}

describe('Item 162 P1: React.cache() PDP loader deduplication & strict channel isolation', () => {
  it('normalizes primitive cache keys and deduplicates anonymous metadata + page reads while isolating cart channels', async () => {
    const calls: Array<{ url: string; cache?: RequestCache; revalidate?: number }> = []
    const { wrapper, observedKeys } = createFakeRequestCacheWrapper()

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const nextInit = init as RequestInit & { next?: { revalidate?: number } }
      calls.push({
        url,
        cache: nextInit?.cache,
        revalidate: nextInit?.next?.revalidate,
      })

      const parsedUrl = new URL(url)
      const channel = parsedUrl.searchParams.get('cart_sales_channel_id')
      const title = channel ? `Channel ${channel} Chain` : 'Anonymous Public Chain'
      return new Response(
        JSON.stringify(
          buildCanonicalProductPayload('cuban-chain', title, channel ?? 'sc_default')
        ),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }

    const loadProduct = createCachedProductDetailLoader(
      (handle, cartSalesChannelId) =>
        fetchProductDetailByHandle(handle, {
          cartSalesChannelId,
          env: TEST_ENV,
          fetchImpl: mockFetch,
        }),
      wrapper
    )

    // 1. Anonymous generateMetadata + Page + whitespace/invalid channel all coalesce to (handle, null)
    const [metaRes, pageRes, invalidChannelRes] = await Promise.all([
      loadProduct('cuban-chain', null),
      loadProduct('  cuban-chain  ', undefined),
      loadProduct('cuban-chain', 'not-a-valid-channel!'),
    ])

    assert.equal(calls.length, 1, 'Anonymous metadata + page must execute only 1 upstream fetch')
    assert.equal(calls[0].revalidate, 60)
    assert.equal(calls[0].cache, undefined)
    assert.equal(calls[0].url.includes('cart_sales_channel_id'), false)
    assert.equal(metaRes.kind, 'match')
    assert.equal(pageRes.kind, 'match')
    assert.equal(invalidChannelRes.kind, 'match')
    assert.strictEqual(metaRes, pageRes)

    // 2. Signed cart channel uses isolated key and strictly `no-store`
    const channelARes = await loadProduct('cuban-chain', 'sc_live_drop_1')
    const channelARes2 = await loadProduct('cuban-chain', '  sc_live_drop_1  ')
    assert.equal(calls.length, 2, 'Active cart channel must NOT reuse anonymous cached entry')
    assert.equal(calls[1].cache, 'no-store')
    assert.equal(calls[1].revalidate, undefined)
    assert.ok(calls[1].url.includes('cart_sales_channel_id=sc_live_drop_1'))
    assert.equal(channelARes.kind, 'match')
    if (channelARes.kind === 'match') {
      assert.equal(channelARes.product.title, 'Channel sc_live_drop_1 Chain')
    }
    assert.strictEqual(channelARes, channelARes2, 'Same cart channel deduplicates within request')

    // 3. Different cart channel is strictly isolated from Channel A
    const channelBRes = await loadProduct('cuban-chain', 'sc_vip_drop_2')
    assert.equal(calls.length, 3, 'Different cart channel must get its own isolated fetch')
    assert.equal(calls[2].cache, 'no-store')
    assert.ok(calls[2].url.includes('cart_sales_channel_id=sc_vip_drop_2'))
    assert.equal(channelBRes.kind, 'match')
    if (channelBRes.kind === 'match') {
      assert.equal(channelBRes.product.title, 'Channel sc_vip_drop_2 Chain')
    }

    assert.deepEqual(observedKeys, [
      ['cuban-chain', null],
      ['cuban-chain', null],
      ['cuban-chain', null],
      ['cuban-chain', 'sc_live_drop_1'],
      ['cuban-chain', 'sc_live_drop_1'],
      ['cuban-chain', 'sc_vip_drop_2'],
    ])
  })

  it('normalizes handle and channel keys safely and keeps policies revalidate=300 and discussion no-store', async () => {
    assert.equal(normalizeProductHandleKey('  my-chain  '), 'my-chain')
    assert.equal(normalizeCartSalesChannelKey(undefined), null)
    assert.equal(normalizeCartSalesChannelKey('   '), null)
    assert.equal(normalizeCartSalesChannelKey('bad;channel'), null)
    assert.equal(normalizeCartSalesChannelKey(' sc_valid_123 '), 'sc_valid_123')

    const seenInits: Array<{ url: string; cache?: RequestCache; revalidate?: number }> = []
    const failingFetch: typeof fetch = async (input, init) => {
      const nextInit = init as RequestInit & { next?: { revalidate?: number } }
      seenInits.push({
        url: String(input),
        cache: nextInit?.cache,
        revalidate: nextInit?.next?.revalidate,
      })
      return new Response(JSON.stringify({ message: 'Upstream busy' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      })
    }

    const policiesRes = await fetchGlobalPoliciesDetailed({
      env: TEST_ENV,
      fetchImpl: failingFetch,
    })
    assert.equal(policiesRes.ok, false)
    assert.deepEqual(policiesRes.policies.shipping, [])
    assert.equal(seenInits[0].revalidate, 300)
    assert.equal(seenInits[0].cache, undefined)

    const discussionRes = await fetchProductDiscussionDetailed(
      { productIds: ['prod_123'], page: 2, perPage: 10 },
      { env: TEST_ENV, fetchImpl: failingFetch }
    )
    assert.equal(discussionRes.ok, false)
    assert.equal(discussionRes.page.total, 0)
    assert.equal(discussionRes.page.currentPage, 2)
    assert.equal(seenInits[1].cache, 'no-store')
    assert.equal(seenInits[1].revalidate, undefined)
  })
})

describe('Item 162 P0: Streaming Suspense structure, loading.tsx Proposal C alignment & solid surfaces', () => {
  const webRoot = path.resolve(import.meta.dirname, '..')

  it('ensures PDP page.tsx does not top-level await policies or discussion and preserves 308/404 before streaming', () => {
    const pageSrc = readFileSync(
      path.join(webRoot, 'src/app/product/[handle]/page.tsx'),
      'utf8'
    )
    const layoutSrc = readFileSync(
      path.join(webRoot, 'src/app/product/[handle]/layout.tsx'),
      'utf8'
    )
    const deferredSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDeferredSections.tsx'),
      'utf8'
    )
    const detailSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )
    const loaderSrc = readFileSync(
      path.join(webRoot, 'src/lib/pdp-server-loader.ts'),
      'utf8'
    )
    const prefetchHookSrc = readFileSync(
      path.join(webRoot, 'src/components/storefront/useIntentPrefetch.ts'),
      'utf8'
    )

    // Module-level React.cache() used in loader, SSR status layout, generateMetadata, and Page
    assert.ok(loaderSrc.includes("import { cache } from 'react'"))
    assert.ok(layoutSrc.includes('loadCachedProductDetail(handle, cartSalesChannelId)'))
    assert.ok(layoutSrc.includes("permanentRedirect(withCampaign(resolution.destination, new URLSearchParams(reqHeaders.get(PDP_CAMPAIGN_HEADER) ?? '')))"))
    assert.ok(layoutSrc.includes('notFound()'))
    assert.ok(layoutSrc.includes("reqHeaders.get('next-router-prefetch')"))
    assert.ok(pageSrc.includes('loadCachedProductDetail(handle, null)'))
    assert.ok(pageSrc.includes('loadCachedProductDetail(handle, cartSalesChannelId)'))
    assert.ok(
      prefetchHookSrc.includes("kind: 'auto'"),
      'useIntentPrefetch must pass kind: auto (PrefetchKind.AUTO) so prefetch stops at loading.tsx'
    )

    // Policies & discussion must NOT be awaited at top level in page.tsx
    assert.equal(pageSrc.includes('await fetchGlobalPolicies'), false)
    assert.equal(pageSrc.includes('await fetchProductDiscussion'), false)
    assert.equal(
      /await\s+Promise\.all\(\[\s*fetchGlobalPolicies/.test(pageSrc),
      false,
      'page.tsx must not block initial render on Promise.all(policies, discussion)'
    )

    // Policies start early; 308 permanentRedirect & 404 notFound happen before returning JSX
    const policiesStartIdx = pageSrc.indexOf('const policiesPromise = fetchGlobalPoliciesDetailed(')
    const detailAwaitIdx = pageSrc.indexOf('const resolution = await loadCachedProductDetail(handle, cartSalesChannelId)')
    const redirectIdx = pageSrc.indexOf('permanentRedirect(withCampaign(resolution.destination, rawSearch))')
    const notFoundIdx = pageSrc.indexOf('notFound()')
    const discussionStartIdx = pageSrc.indexOf('const discussionPromise = fetchProductDiscussionDetailed(')
    assert.ok(policiesStartIdx > 0 && policiesStartIdx < detailAwaitIdx)
    assert.ok(redirectIdx > detailAwaitIdx)
    assert.ok(notFoundIdx > detailAwaitIdx)
    assert.ok(discussionStartIdx > notFoundIdx)

    // Deferred Suspense sections remain streamed below the fold (Item 253 P1 removed top-right Q&A count anchor)
    assert.ok(pageSrc.includes('<ProductPoliciesSection'))
    assert.ok(pageSrc.includes('<ProductDiscussionSection'))
    assert.equal(pageSrc.includes('<ProductDiscussionCountAnchor'), false)
    assert.equal(pageSrc.includes('data-pdp-qa-anchor'), false)

    // Strictly NEVER substitute review_count / reviewCount for discussion.total
    assert.equal(deferredSrc.includes('review_count'), false)
    assert.equal(deferredSrc.includes('reviewCount'), false)
    assert.equal(pageSrc.includes('Ask Atelier'), false)
    assert.equal(deferredSrc.includes('Ask Atelier'), false)
    assert.equal(detailSrc.includes('discussionAnchorSlot'), false)
    assert.equal(detailSrc.includes('formatPdpQuestionAnchorLabel'), false)
    assert.equal(detailSrc.includes('Direct Concierge Channels'), false)
    assert.ok(detailSrc.includes('HOW CUSTOM ORDERS WORK'))
  })

  it('verifies loading.tsx is pure static Proposal C skeleton and enforces zero backdrop-blur & zero auth session probes', () => {
    const loadingSrc = readFileSync(
      path.join(webRoot, 'src/app/product/[handle]/loading.tsx'),
      'utf8'
    )
    const deferredSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDeferredSections.tsx'),
      'utf8'
    )
    const detailSrc = readFileSync(
      path.join(webRoot, 'src/components/pdp/ProductDetailClient.tsx'),
      'utf8'
    )
    const feedbackSrc = readFileSync(
      path.join(webRoot, 'src/components/storefront/CardNavigationFeedback.tsx'),
      'utf8'
    )
    const waterfallSrc = readFileSync(
      path.join(webRoot, 'src/components/catalog/WaterfallProductCard.tsx'),
      'utf8'
    )
    const productCardSrc = readFileSync(
      path.join(webRoot, 'src/components/storefront/ProductCard.tsx'),
      'utf8'
    )
    const editorialCardSrc = readFileSync(
      path.join(webRoot, 'src/components/storefront/EditorialShowcaseCard.tsx'),
      'utf8'
    )
    const floatingFilterSrc = readFileSync(
      path.join(webRoot, 'src/components/catalog/WaterfallFloatingFilterClient.tsx'),
      'utf8'
    )

    // loading.tsx must have zero data fetching / dynamic header access
    assert.equal(loadingSrc.includes('fetch('), false)
    assert.equal(loadingSrc.includes('next/headers'), false)
    assert.equal(loadingSrc.includes('catalog-api'), false)
    assert.ok(loadingSrc.includes('max-w-[1280px]'))
    assert.ok(loadingSrc.includes('ProductHeroSkeleton'))
    assert.ok(loadingSrc.includes('motion-reduce:animate-none'))

    // Proposal C geometry tokens inside ProductHeroSkeleton
    for (const token of [
      'lg:grid-cols-12',
      'lg:col-span-7',
      'lg:pl-[96px]',
      'lg:col-span-5',
      'aspect-square',
      'rounded-2xl',
      'bg-[#f7f6f3]',
      'border-[#ece9e2]',
      'motion-reduce:animate-none',
    ]) {
      assert.ok(
        deferredSrc.includes(token),
        `ProductDeferredSections.tsx must include Proposal C skeleton token: ${token}`
      )
    }

    // Strict style & privacy redlines: ZERO backdrop-blur in code, ZERO /account/api/auth/session
    for (const [label, src] of [
      ['loading.tsx', loadingSrc],
      ['ProductDeferredSections.tsx', deferredSrc],
      ['ProductDetailClient.tsx', detailSrc],
      ['CardNavigationFeedback.tsx', feedbackSrc],
      ['WaterfallProductCard.tsx', waterfallSrc],
      ['ProductCard.tsx', productCardSrc],
      ['EditorialShowcaseCard.tsx', editorialCardSrc],
      ['WaterfallFloatingFilterClient.tsx', floatingFilterSrc],
    ] as const) {
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(codeOnly),
        false,
        `${label} must use solid surfaces only — ZERO backdrop-blur`
      )
      assert.equal(
        src.includes('/account/api/auth/session'),
        false,
        `${label} must NEVER probe /account/api/auth/session`
      )
    }

    // All three product cards retain prefetch={false}, wire useIntentPrefetch & CardNavigationFeedback
    for (const [label, src] of [
      ['WaterfallProductCard.tsx', waterfallSrc],
      ['ProductCard.tsx', productCardSrc],
      ['EditorialShowcaseCard.tsx', editorialCardSrc],
    ] as const) {
      assert.ok(src.includes('prefetch={false}'), `${label} must retain prefetch={false}`)
      assert.ok(src.includes('useIntentPrefetch'), `${label} must wire useIntentPrefetch`)
      assert.ok(
        src.includes('<CardNavigationFeedback />'),
        `${label} must render CardNavigationFeedback`
      )
    }
  })
})

describe('Item 162 P1: Bounded intent prefetch controller (120ms dwell, cancel, dedupe, concurrency<=2, saveData/2g)', () => {
  it('honors 120ms hover dwell, cancels on early mouse leave, and deduplicates identical hrefs', async () => {
    assert.equal(INTENT_PREFETCH_HOVER_DELAY_MS, 120)
    assert.equal(INTENT_PREFETCH_MAX_CONCURRENT, 2)

    const prefetched: string[] = []
    const controller = createIntentPrefetchController({
      hoverDelayMs: 40,
      slotReleaseMs: 0,
      getNavigator: () => ({ connection: { effectiveType: '4g', saveData: false } }),
    })

    // Early leave before dwell elapses -> cancelled, 0 calls
    const cancelEarly = controller.scheduleHover('/product/early-leave', (href) => {
      prefetched.push(href)
    })
    await new Promise((r) => setTimeout(r, 15))
    cancelEarly()
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(prefetched.length, 0)
    assert.equal(controller.hasPrefetched('/product/early-leave'), false)

    // Full dwell -> triggers once
    controller.scheduleHover('/product/dwelled-item', (href) => {
      prefetched.push(href)
    })
    await new Promise((r) => setTimeout(r, 65))
    assert.deepEqual(prefetched, ['/product/dwelled-item'])
    assert.equal(controller.hasPrefetched('/product/dwelled-item'), true)

    // Duplicate hover / focus on same href -> deduplicated
    controller.scheduleHover('/product/dwelled-item', (href) => {
      prefetched.push(href)
    })
    const dupFocus = controller.triggerFocus('/product/dwelled-item', (href) => {
      prefetched.push(href)
    })
    assert.equal(dupFocus, false)
    await new Promise((r) => setTimeout(r, 65))
    assert.deepEqual(prefetched, ['/product/dwelled-item'])

    controller.reset()
  })

  it('enforces max concurrency of 2 and drains queued items cleanly (with cancel support)', async () => {
    let active = 0
    let peakActive = 0
    const started: string[] = []
    const resolvers = new Map<string, () => void>()

    const deferredPrefetch = (href: string) =>
      new Promise<void>((resolve) => {
        started.push(href)
        active += 1
        peakActive = Math.max(peakActive, active)
        resolvers.set(href, () => {
          active -= 1
          resolve()
        })
      })

    const controller = createIntentPrefetchController({
      maxConcurrent: 2,
      getNavigator: () => ({ connection: { effectiveType: '4g' } }),
    })

    assert.equal(controller.triggerFocus('/product/p1', deferredPrefetch), true)
    assert.equal(controller.triggerFocus('/product/p2', deferredPrefetch), true)
    // 3rd and 4th exceed concurrency=2 so they wait in the bounded queue
    assert.equal(controller.triggerFocus('/product/p3', deferredPrefetch), false)
    assert.equal(controller.triggerFocus('/product/p4', deferredPrefetch), false)

    assert.deepEqual(started, ['/product/p1', '/product/p2'])
    assert.equal(peakActive, 2)
    assert.equal(controller.getStats().inFlightCount, 2)
    assert.equal(controller.getStats().queuedCount, 2)

    // Cancel p3 before it starts -> should never execute
    controller.cancelHover('/product/p3')
    assert.equal(controller.getStats().queuedCount, 1)

    // Settle p1 -> p4 drains next, peak concurrency stays 2
    resolvers.get('/product/p1')?.()
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(started, ['/product/p1', '/product/p2', '/product/p4'])
    assert.equal(peakActive, 2)

    resolvers.get('/product/p2')?.()
    resolvers.get('/product/p4')?.()
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(controller.getStats().inFlightCount, 0)
    assert.equal(controller.getStats().queuedCount, 0)
    controller.reset()
  })

  it('disables prefetching under saveData or slow-2g / 2g connections', () => {
    assert.equal(shouldAllowIntentPrefetch(undefined), true)
    assert.equal(shouldAllowIntentPrefetch({ connection: { effectiveType: '4g' } }), true)
    assert.equal(shouldAllowIntentPrefetch({ connection: { effectiveType: '3g' } }), true)
    assert.equal(
      shouldAllowIntentPrefetch({ connection: { saveData: true, effectiveType: '4g' } }),
      false
    )
    assert.equal(
      shouldAllowIntentPrefetch({ connection: { effectiveType: 'slow-2g' } }),
      false
    )
    assert.equal(
      shouldAllowIntentPrefetch({ connection: { effectiveType: '2g' } }),
      false
    )

    const called: string[] = []
    const saveDataController = createIntentPrefetchController({
      hoverDelayMs: 0,
      getNavigator: () => ({ connection: { saveData: true } }),
    })
    assert.equal(
      saveDataController.triggerFocus('/product/blocked-by-savedata', (h) => {
        called.push(h)
      }),
      false
    )
    assert.deepEqual(called, [])
    saveDataController.reset()
  })
})
