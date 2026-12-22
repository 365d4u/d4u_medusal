import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import type {
  CatalogFeedItem,
  CatalogFeedResponse,
} from '../../../packages/contracts/src/storefront.ts'
import {
  CATALOG_FEED_CHANNEL_DESCRIPTION,
  CATALOG_FEED_CHANNEL_LINK,
  CATALOG_FEED_CHANNEL_TITLE,
  CATALOG_FEED_SUCCESS_CACHE_CONTROL,
  escapeXmlText,
  handleCatalogFeedRequest,
  hasForbiddenXmlCodePoints,
  isValidCatalogFeedImageUrl,
  serializeCatalogFeedXml,
  validateCatalogFeedResponse,
} from '../src/lib/catalog-feed-xml.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

function makeFeedItem(overrides: Partial<CatalogFeedItem> = {}): CatalogFeedItem {
  return {
    id: 'variant_01A',
    item_group_id: 'prod_01A',
    title: '12mm VVS Cuban Link Chain – 18 inch',
    description: 'Hand-set VVS moissanite Cuban chain crafted by 365D4U.',
    link: 'https://www.365d4u.com/product/12mm-vvs-cuban-link-chain',
    image_link: 'https://img.3654u.top/c365/2026/03/cuban-main.jpg',
    additional_image_links: [
      'https://img.3654u.top/c365/2026/03/cuban-side.jpg',
      'https://img.365d4u.com/c365/2026/03/cuban-clasp.webp',
    ],
    availability: 'in stock',
    price: '299.00 USD',
    brand: '365D4U',
    condition: 'new',
    google_product_category: 'Apparel & Accessories > Jewelry > Necklaces',
    product_type: 'Ready to Ship > Chains',
    color: 'Yellow Gold',
    size: '18 inch',
    material: '14K Gold Vermeil',
    sku: 'D4U-CUBAN-12-18',
    ...overrides,
  }
}

function makeFeedResponse(
  items: CatalogFeedItem[] = [makeFeedItem()],
  overrides: Partial<CatalogFeedResponse> = {}
): CatalogFeedResponse {
  return {
    generated_at: '2026-12-22T03:00:00.000Z',
    currency: 'USD',
    item_count: items.length,
    product_count: new Set(items.map((i) => i.item_group_id)).size,
    id_scheme: {
      id: 'variant_id',
      item_group_id: 'product_id',
      content_type: 'product',
    },
    items,
    ...overrides,
  }
}

interface ParsedXmlNode {
  tag: string
  attrs: string
  children: ParsedXmlNode[]
  text: string
}

/**
 * Strict XML 1.0 well-formedness & structure parser for generated RSS feeds.
 * Rejects unescaped `&`, `<`, `>`, mismatched/unclosed tags, and forbidden chars.
 */
function parseStrictRssXml(xml: string): ParsedXmlNode {
  assert.equal(hasForbiddenXmlCodePoints(xml), false, 'XML must not contain forbidden XML 1.0 chars')
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n'))
  const body = xml.slice('<?xml version="1.0" encoding="UTF-8"?>\n'.length).trim()

  const stack: ParsedXmlNode[] = []
  let root: ParsedXmlNode | null = null
  const tokenRe = /<(\/?)([A-Za-z_][A-Za-z0-9:._-]*)([^<>]*?)(\/?)>|([^<>]+)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tokenRe.exec(body)) !== null) {
    assert.equal(match.index, lastIndex, `Unexpected XML syntax near offset ${lastIndex}`)
    lastIndex = tokenRe.lastIndex

    const [, closing, tag, attrs, selfClosing, rawText] = match
    if (rawText !== undefined) {
      // Every `&` in text must be a valid XML predefined entity
      const badAmp = rawText.replace(/&(?:amp|lt|gt|quot|apos);/g, '')
      assert.equal(badAmp.includes('&'), false, `Unescaped ampersand in XML text: ${rawText}`)
      assert.equal(badAmp.includes('<'), false)
      assert.equal(badAmp.includes('>'), false)
      if (stack.length > 0) {
        stack[stack.length - 1].text += rawText
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/&amp;/g, '&')
      } else {
        assert.equal(rawText.trim(), '', 'Unexpected text outside root XML element')
      }
      continue
    }

    if (closing) {
      const open = stack.pop()
      assert.ok(open, `Unexpected closing tag </${tag}>`)
      assert.equal(open.tag, tag, `Mismatched closing tag </${tag}> for <${open.tag}>`)
      continue
    }

    const node: ParsedXmlNode = { tag, attrs: attrs.trim(), children: [], text: '' }
    if (stack.length === 0) {
      assert.equal(root, null, 'Multiple root XML elements')
      root = node
    } else {
      stack[stack.length - 1].children.push(node)
    }
    if (!selfClosing) {
      stack.push(node)
    }
  }

  assert.equal(lastIndex, body.length, 'Trailing unparsed XML content')
  assert.equal(stack.length, 0, 'Unclosed XML elements remain')
  assert.ok(root, 'Missing root XML element')
  return root
}

describe('Item 427 Wave 2: Catalog XML serializer & validation', () => {
  it('serializes well-formed deterministic Google Shopping RSS 2.0 XML with repeated additional images, sale prices, grouping, and optional attributes', () => {
    const regularItem = makeFeedItem({
      id: 'variant_01A',
      item_group_id: 'prod_01GROUP',
      title: '14K & 18K "Gold" <Star>\'s Chain',
      description: 'Hand-set VVS & <brilliant> "gems" \'tested\'',
      additional_image_links: [
        'https://img.3654u.top/c365/2026/03/extra-1.jpg',
        'https://img.365d4u.com/c365/2026/03/extra-2.png',
        'https://img.3654u.top/c365/2026/03/extra-3.webp',
      ],
      price: '299.00 USD',
      sale_price: undefined,
      color: 'Yellow Gold',
      size: '18"',
      material: '14K Gold',
      sku: 'SKU-NEVER-EMIT-AS-MPN',
    })

    const saleItem = makeFeedItem({
      id: 'variant_01B',
      item_group_id: 'prod_01GROUP',
      title: '14K & 18K "Gold" <Star>\'s Chain – 20"',
      description: 'Sale edition ready to ship.',
      additional_image_links: [],
      availability: 'out of stock',
      price: '349.00 USD',
      sale_price: '279.00 USD',
      color: undefined,
      size: '20"',
      material: undefined,
      sku: 'SKU-SALE-20',
    })

    const feed1 = makeFeedResponse([regularItem, saleItem], {
      generated_at: '2026-12-22T01:00:00.000Z',
    })
    const feed2 = makeFeedResponse([regularItem, saleItem], {
      generated_at: '2026-12-22T09:59:59.000Z',
    })

    const xml1 = serializeCatalogFeedXml(feed1)
    const xml2 = serializeCatalogFeedXml(feed2)

    // Deterministic: wall-clock `generated_at` is omitted
    assert.equal(xml1, xml2)
    assert.equal(xml1.includes('2026-12-22'), false)

    // Strict escaping once (never double-escaped)
    assert.ok(
      xml1.includes(
        '<g:title>14K &amp; 18K &quot;Gold&quot; &lt;Star&gt;&apos;s Chain</g:title>'
      )
    )
    assert.ok(
      xml1.includes(
        '<g:google_product_category>Apparel &amp; Accessories &gt; Jewelry &gt; Necklaces</g:google_product_category>'
      )
    )
    assert.equal(xml1.includes('&amp;amp;'), false)

    // Strictly omit g:mpn, g:gtin, and never leak SKU into IDs
    assert.equal(xml1.includes('<g:mpn>'), false)
    assert.equal(xml1.includes('<g:gtin>'), false)
    assert.equal(xml1.includes('SKU-NEVER-EMIT-AS-MPN'), false)
    assert.equal(xml1.includes('SKU-SALE-20'), false)

    const root = parseStrictRssXml(xml1)
    assert.equal(root.tag, 'rss')
    assert.equal(
      root.attrs,
      'version="2.0" xmlns:g="http://base.google.com/ns/1.0"'
    )
    assert.equal(root.children.length, 1)
    const channel = root.children[0]
    assert.equal(channel.tag, 'channel')

    const channelTitle = channel.children.find((c) => c.tag === 'title')
    const channelLink = channel.children.find((c) => c.tag === 'link')
    const channelDesc = channel.children.find((c) => c.tag === 'description')
    assert.equal(channelTitle?.text, CATALOG_FEED_CHANNEL_TITLE)
    assert.equal(channelLink?.text, CATALOG_FEED_CHANNEL_LINK)
    assert.equal(channelDesc?.text, CATALOG_FEED_CHANNEL_DESCRIPTION)

    const itemNodes = channel.children.filter((c) => c.tag === 'item')
    assert.equal(itemNodes.length, 2)

    // First item: regular price, 3 repeated g:additional_image_link, all optional attrs
    const first = itemNodes[0].children
    assert.equal(first.find((c) => c.tag === 'g:id')?.text, 'variant_01A')
    assert.equal(first.find((c) => c.tag === 'g:item_group_id')?.text, 'prod_01GROUP')
    assert.equal(first.find((c) => c.tag === 'g:title')?.text, '14K & 18K "Gold" <Star>\'s Chain')
    assert.deepEqual(
      first.filter((c) => c.tag === 'g:additional_image_link').map((c) => c.text),
      [
        'https://img.3654u.top/c365/2026/03/extra-1.jpg',
        'https://img.365d4u.com/c365/2026/03/extra-2.png',
        'https://img.3654u.top/c365/2026/03/extra-3.webp',
      ]
    )
    assert.equal(first.find((c) => c.tag === 'g:availability')?.text, 'in stock')
    assert.equal(first.find((c) => c.tag === 'g:price')?.text, '299.00 USD')
    assert.equal(first.find((c) => c.tag === 'g:sale_price'), undefined)
    assert.equal(first.find((c) => c.tag === 'g:brand')?.text, '365D4U')
    assert.equal(first.find((c) => c.tag === 'g:condition')?.text, 'new')
    assert.equal(first.find((c) => c.tag === 'g:color')?.text, 'Yellow Gold')
    assert.equal(first.find((c) => c.tag === 'g:size')?.text, '18"')
    assert.equal(first.find((c) => c.tag === 'g:material')?.text, '14K Gold')

    // Second item: sale price, 0 additional images, out of stock, absent color/material omitted
    const second = itemNodes[1].children
    assert.equal(second.find((c) => c.tag === 'g:id')?.text, 'variant_01B')
    assert.equal(second.find((c) => c.tag === 'g:item_group_id')?.text, 'prod_01GROUP')
    assert.equal(second.filter((c) => c.tag === 'g:additional_image_link').length, 0)
    assert.equal(second.find((c) => c.tag === 'g:availability')?.text, 'out of stock')
    assert.equal(second.find((c) => c.tag === 'g:price')?.text, '349.00 USD')
    assert.equal(second.find((c) => c.tag === 'g:sale_price')?.text, '279.00 USD')
    assert.equal(second.find((c) => c.tag === 'g:color'), undefined)
    assert.equal(second.find((c) => c.tag === 'g:size')?.text, '20"')
    assert.equal(second.find((c) => c.tag === 'g:material'), undefined)
  })

  it('rejects XML 1.0 illegal control characters and lone surrogates while accepting valid tabs/newlines and emoji surrogate pairs', () => {
    const illegalSamples = [
      'bad\x00null',
      'bad\x08bs',
      'bad\x0Bvt',
      'bad\x0Cff',
      'bad\x0Eso',
      'bad\x1Fus',
      'bad\x7Fdel',
      'bad\uFFFEbom',
      'bad\uFFFFnonchar',
      'lone\uD800high',
      'lone\uDC00low',
      'trailing\uDBFF',
    ]
    for (const bad of illegalSamples) {
      assert.equal(hasForbiddenXmlCodePoints(bad), true, `Expected forbidden: ${JSON.stringify(bad)}`)
      assert.throws(() => escapeXmlText(bad))
      assert.equal(
        validateCatalogFeedResponse(makeFeedResponse([makeFeedItem({ title: bad })])),
        null
      )
    }

    // Valid whitespace & emoji surrogate pairs pass cleanly
    const valid = '14K & 18K \t\n\r 💎 Ring'
    assert.equal(hasForbiddenXmlCodePoints(valid), false)
    assert.equal(escapeXmlText(valid), '14K &amp; 18K \t\n\r 💎 Ring')
  })

  it('rejects empty feeds, count/scheme mismatches, duplicate IDs, invalid prices, videos, HLS manifests, and unsafe URLs', () => {
    // Empty feed MUST fail closed (never overwrite live catalog with empty XML)
    assert.equal(validateCatalogFeedResponse(makeFeedResponse([])), null)

    // Scheme & currency & count mismatches
    assert.equal(
      validateCatalogFeedResponse({ ...makeFeedResponse(), currency: 'EUR' }),
      null
    )
    assert.equal(
      validateCatalogFeedResponse({
        ...makeFeedResponse(),
        id_scheme: { id: 'sku', item_group_id: 'product_id', content_type: 'product' },
      }),
      null
    )
    assert.equal(
      validateCatalogFeedResponse({ ...makeFeedResponse(), item_count: 2 }),
      null
    )
    assert.equal(
      validateCatalogFeedResponse({ ...makeFeedResponse(), product_count: 2 }),
      null
    )

    // Duplicate variant IDs
    assert.equal(
      validateCatalogFeedResponse(
        makeFeedResponse([
          makeFeedItem({ id: 'variant_dup' }),
          makeFeedItem({ id: 'variant_dup' }),
        ])
      ),
      null
    )

    // Sale price >= regular price or zero/negative price
    assert.equal(
      validateCatalogFeedResponse(
        makeFeedResponse([makeFeedItem({ price: '200.00 USD', sale_price: '200.00 USD' })])
      ),
      null
    )
    assert.equal(
      validateCatalogFeedResponse(
        makeFeedResponse([makeFeedItem({ price: '0.00 USD' })])
      ),
      null
    )

    assert.equal(isValidCatalogFeedImageUrl('https://img.3654u.top/c365/2025/10/20251022-101954-1.jpg'), true)
    for (const handle of ['ring/../ring', 'ring%3Ftoken%3Dabc', 'bad%40example.com', 'x'.repeat(161)]) {
      const link = 'https://www.365d4u.com/product/' + handle
      assert.equal(validateCatalogFeedResponse(makeFeedResponse([makeFeedItem({ link })])), null)
    }

    // Videos, HLS .m3u8, query strings, private paths, and untrusted hosts rejected
    for (const badImg of [
      'https://img.3654u.top/c365/clip.mp4',
      'https://img.3654u.top/c365/clip.mov',
      'https://img.3654u.top/c365/clip.webm',
      'https://img.3654u.top/c365/stream/master.m3u8',
      'https://img.3654u.top/c365/vector.svg',
      'https://img.3654u.top/c365/vector.pdf',
      'https://img.3654u.top/c365/ring.jpg?sig=secret',
      'https://img.3654u.top/c365/pending-media/ring.jpg',
      'https://img.3654u.top/c365/medusa-private/ring.jpg',
      'https://evil.example/ring.jpg',
      'http://img.3654u.top/c365/ring.jpg',
    ]) {
      assert.equal(isValidCatalogFeedImageUrl(badImg), false, `Should reject image: ${badImg}`)
      assert.equal(
        validateCatalogFeedResponse(makeFeedResponse([makeFeedItem({ image_link: badImg })])),
        null
      )
      assert.equal(
        validateCatalogFeedResponse(
          makeFeedResponse([makeFeedItem({ additional_image_links: [badImg] })])
        ),
        null
      )
    }

    // Over 10 additional images or duplicate additional image rejected
    assert.equal(
      validateCatalogFeedResponse(
        makeFeedResponse([
          makeFeedItem({
            additional_image_links: Array.from(
              { length: 11 },
              (_, i) => `https://img.3654u.top/c365/extra-${i}.jpg`
            ),
          }),
        ])
      ),
      null
    )
    assert.equal(
      validateCatalogFeedResponse(
        makeFeedResponse([
          makeFeedItem({
            image_link: 'https://img.3654u.top/c365/main.jpg',
            additional_image_links: ['https://img.3654u.top/c365/main.jpg'],
          }),
        ])
      ),
      null
    )

    // Non-canonical product link rejected
    assert.equal(
      validateCatalogFeedResponse(
        makeFeedResponse([
          makeFeedItem({ link: 'https://evil.example/product/ring' }),
        ])
      ),
      null
    )
    assert.equal(
      validateCatalogFeedResponse(
        makeFeedResponse([
          makeFeedItem({ link: 'https://www.365d4u.com/product/ring?token=secret' }),
        ])
      ),
      null
    )
  })
})

describe('Item 427 Wave 2: /feeds/catalog.xml GET & HEAD route handler', () => {
  const testEnv = {
    MEDUSA_BACKEND_URL: 'https://internal-medusa.private:9000',
    MEDUSA_PUBLISHABLE_KEY: 'pk_super_secret_test_key_12345',
  }

  it('serves GET and HEAD with publishable-key header only, canonical XML headers, exact Content-Length, and zero credential leaks', async () => {
    const feed = makeFeedResponse([
      makeFeedItem({ id: 'variant_01A', item_group_id: 'prod_01A' }),
      makeFeedItem({
        id: 'variant_01B',
        item_group_id: 'prod_01B',
        price: '199.00 USD',
        sale_price: '159.00 USD',
      }),
    ])
    const seenRequests: Array<{ url: string; init: RequestInit | undefined }> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      seenRequests.push({ url: String(input), init })
      return Response.json(feed, { headers: { 'Set-Cookie': 'private=upstream' } })
    }

    const getRes = await handleCatalogFeedRequest('GET', { env: testEnv, fetchImpl })
    assert.equal(getRes.status, 200)
    assert.equal(getRes.headers.get('set-cookie'), null)
    assert.equal(getRes.headers.get('content-type'), 'application/xml; charset=utf-8')
    assert.equal(getRes.headers.get('cache-control'), CATALOG_FEED_SUCCESS_CACHE_CONTROL)
    assert.equal(getRes.headers.get('x-robots-tag'), 'noindex, nofollow')
    assert.equal(getRes.headers.get('x-content-type-options'), 'nosniff')
    const xml = await getRes.text()
    assert.equal(getRes.headers.get('content-length'), String(Buffer.byteLength(xml, 'utf8')))
    assert.equal(xml.includes('pk_super_secret_test_key_12345'), false)
    assert.equal(xml.includes('internal-medusa.private'), false)
    parseStrictRssXml(xml)

    // HEAD returns identical 200 headers and Content-Length with empty body
    const headRes = await handleCatalogFeedRequest('HEAD', { env: testEnv, fetchImpl })
    assert.equal(headRes.status, 200)
    assert.equal(headRes.headers.get('set-cookie'), null)
    assert.equal(headRes.headers.get('content-type'), 'application/xml; charset=utf-8')
    assert.equal(headRes.headers.get('cache-control'), CATALOG_FEED_SUCCESS_CACHE_CONTROL)
    assert.equal(headRes.headers.get('x-robots-tag'), 'noindex, nofollow')
    assert.equal(headRes.headers.get('content-length'), String(Buffer.byteLength(xml, 'utf8')))
    assert.equal(await headRes.text(), '')

    // Upstream request strictly sends publishable key & Accept JSON only, no cookies or user channels
    assert.equal(seenRequests.length, 2)
    for (const req of seenRequests) {
      assert.equal(req.url, 'https://internal-medusa.private:9000/store/catalog-feed')
      assert.equal(req.init?.method, 'GET')
      assert.equal(req.init?.cache, 'no-store')
      assert.equal(req.init?.redirect, 'error')
      const headers = new Headers(req.init?.headers)
      assert.equal(headers.get('x-publishable-api-key'), 'pk_super_secret_test_key_12345')
      assert.equal(headers.get('accept'), 'application/json')
      assert.equal(headers.get('cookie'), null)
      assert.equal(headers.get('authorization'), null)
    }
  })

  it('fails closed with uncached generic 503 on upstream error, timeout, missing config, malformed JSON, empty catalog, or forbidden XML chars', async () => {
    const failureCases: Array<{
      name: string
      env?: Record<string, string | undefined>
      fetchImpl: typeof fetch
      timeoutMs?: number
    }> = [
      {
        name: 'partial HTTP response containing internally valid JSON',
        env: testEnv,
        fetchImpl: async () => Response.json(makeFeedResponse(), { status: 206 }),
      },
      {
        name: 'upstream 503 error',
        env: testEnv,
        fetchImpl: async () =>
          Response.json({ code: 'CATALOG_FEED_UNAVAILABLE', detail: 'internal stack' }, { status: 503 }),
      },
      {
        name: 'upstream 403 error',
        env: testEnv,
        fetchImpl: async () => Response.json({ code: 'SALES_CHANNEL_REQUIRED' }, { status: 403 }),
      },
      {
        name: 'network error',
        env: testEnv,
        fetchImpl: async () => {
          throw new Error('ECONNREFUSED internal-medusa.private:9000 pk_super_secret_test_key_12345')
        },
      },
      {
        name: 'timeout',
        env: testEnv,
        timeoutMs: 15,
        fetchImpl: async (_url, init) =>
          new Promise<Response>((resolve, reject) => {
            // Real sockets keep the event loop alive until the unref'd timeout fires.
            const lateResponse = setTimeout(() => resolve(Response.json(makeFeedResponse())), 1000)
            init?.signal?.addEventListener('abort', () => {
              clearTimeout(lateResponse)
              reject(new Error('aborted'))
            })
          }),
      },
      {
        name: 'missing config',
        env: {},
        fetchImpl: async () => Response.json(makeFeedResponse()),
      },
      {
        name: 'malformed JSON body',
        env: testEnv,
        fetchImpl: async () => new Response('<html>bad gateway</html>', { status: 200 }),
      },
      {
        name: 'empty items array',
        env: testEnv,
        fetchImpl: async () => Response.json(makeFeedResponse([])),
      },
      {
        name: 'forbidden XML control char',
        env: testEnv,
        fetchImpl: async () =>
          Response.json(makeFeedResponse([makeFeedItem({ description: 'broken\x07bell' })])),
      },
      {
        name: 'video URL leaked in image_link',
        env: testEnv,
        fetchImpl: async () =>
          Response.json(
            makeFeedResponse([
              makeFeedItem({ image_link: 'https://img.3654u.top/c365/video.m3u8' }),
            ])
          ),
      },
    ]

    for (const tc of failureCases) {
      for (const method of ['GET', 'HEAD'] as const) {
        const res = await handleCatalogFeedRequest(method, {
          env: tc.env,
          fetchImpl: tc.fetchImpl,
          timeoutMs: tc.timeoutMs,
        })
        assert.equal(res.status, 503, `${tc.name} (${method}) must fail closed with 503`)
        assert.equal(res.headers.get('set-cookie'), null)
        assert.equal(res.headers.get('cache-control'), 'no-store')
        assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8')
        assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow')
        const body = await res.text()
        if (method === 'HEAD') {
          assert.equal(body, '')
        } else {
          assert.equal(body, 'Catalog feed temporarily unavailable.\n')
        }
        assert.equal(body.includes('pk_super_secret'), false)
        assert.equal(body.includes('internal-medusa'), false)
        assert.equal(body.includes('<rss'), false)
      }
    }
  })

  it('wires /feeds/catalog.xml route cleanly and enforces zero legacy Woo feed aliases or backdrop-blur', () => {
    const routePath = path.join(WEB_ROOT, 'src/app/feeds/catalog.xml/route.ts')
    assert.equal(existsSync(routePath), true)
    const routeSrc = readFileSync(routePath, 'utf8')
    assert.ok(routeSrc.includes('export async function GET'))
    assert.ok(routeSrc.includes('export async function HEAD'))
    assert.ok(routeSrc.includes("handleCatalogFeedRequest('GET')"))
    assert.ok(routeSrc.includes("handleCatalogFeedRequest('HEAD')"))

    // Hard guardrail: NO /wp-content/uploads/woo-feed alias, rewrite, or redirect anywhere
    assert.equal(existsSync(path.join(WEB_ROOT, 'src/app/wp-content')), false)
    for (const rel of [
      'next.config.ts',
      'src/middleware.ts',
      'src/invoice-routes.mjs',
      'src/lib/catalog-feed-xml.ts',
      'src/app/feeds/catalog.xml/route.ts',
    ]) {
      const src = readFileSync(path.join(WEB_ROOT, rel), 'utf8')
      assert.equal(
        /woo-feed|wp-content\/uploads/i.test(src),
        false,
        `${rel} must never restore or alias /wp-content/uploads/woo-feed`
      )
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1')
      assert.equal(
        /backdrop-blur|backdrop-filter|backdropFilter/i.test(stripped),
        false,
        `${rel} must not introduce backdrop-blur`
      )
    }
  })
})
