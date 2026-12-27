import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fetchStudioOrder, fetchStudioOrdersPage } from '../src/lib/account-api.ts'
import { formatMinorMoney } from '../src/lib/order-center-api.ts'
import { createPreviewScopedFetch } from '../src/lib/preview-orders-client.ts'
import { STUDIO_PRODUCTS_TIMEOUT_MS } from '../src/lib/bff-auth.ts'

const key = 'FS_' + 'A'.repeat(32)
const piece = { order_no: 'CD 1/2', detail_key: key, title: 'Pendant', status: 'Cancelled',
  preview_url: null, total_cents: 15000, paid_cents: 1200 }
const local = { order_id: 'order_1', order_no: '#12', title: 'Ring', order_kind: 'standard',
  order_status: 'active', fulfillment_status: 'shipped', currency_code: 'jpy', minor_digits: 0, net_minor: 123 }

test('Products and preview accept per-piece keys and exact legacy numbers without mixing account credentials', async () => {
  const view = 'V'.repeat(43)
  const requests: string[] = []
  const second = { ...piece, detail_key: 'FS_' + 'B'.repeat(32) }
  const scoped = createPreviewScopedFetch(view, async (url, init) => {
    requests.push(String(url))
    assert.equal(init?.method, 'GET')
    return Response.json(String(url).includes('/detail?') ? { order: piece }
      : { orders: [piece, second], native_orders: [local] })
  })
  const page = await fetchStudioOrdersPage(undefined, scoped)
  assert.deepEqual(page.native_orders,[local])
  assert.equal(new Set(page.orders.map(order => order.detail_key)).size,2)
  assert.equal((await fetchStudioOrder(key,undefined,scoped)).order_no, piece.order_no)
  assert.equal((await fetchStudioOrder(piece.order_no,undefined,scoped)).detail_key, key)
  await assert.rejects(fetchStudioOrder(second.detail_key,undefined,scoped), /Invalid studio/)
  assert.ok(requests.every(url => url.startsWith('/account/preview-orders/'+view+'/api/studio-orders')))
  assert.ok(requests[1].endsWith('order_no='+key))
  assert.equal((await fetchStudioOrder(piece.order_no,undefined,async () =>
    Response.json({order:{ ...piece,detail_key:undefined }}))).order_no, piece.order_no)
  await assert.rejects(fetchStudioOrdersPage(undefined,async () =>
    Response.json({orders:[{...piece,detail_key:'../bad'}]})),/Invalid studio/)
  await assert.rejects(fetchStudioOrdersPage(undefined,async () =>
    Response.json({orders:[],native_orders:[{...local,net_minor:null}]})),/Invalid studio/)
  assert.match(formatMinorMoney(123,'jpy',0),/123$/)
  assert.match(formatMinorMoney(123,'usd',2),/1\.23/)
  assert.match(formatMinorMoney(123,'kwd',3),/0\.123/)
})

test('Read-only native cards have no detail navigation, account fetch or private widget identifier', () => {
  const component = (name: string) => readFileSync(new URL('../src/components/account/'+name+'.tsx',import.meta.url),'utf8')
  const products = component('AccountProductsClient')
  const card = products.slice(products.indexOf('function PaidOrderCard'),products.indexOf('function StudioOrderList'))
  assert.match(card,/<details/)
  assert.doesNotMatch(card,/href=|<Link|fetch|router\.|custom-orders/)
  assert.match(products,/key=\{order.detail_key \?\? order.order_no\}/)
  assert.match(products,/buildDetailHref\(order.detail_key \?\? order.order_no\)/)
  assert.match(products,/<h1[^>]*>\s*Product Orders\s*<\/h1>/)
  assert.match(component('StudioOrderDetailClient'),/Product Orders/)
  const forbidden = new RegExp(['backdrop'+'-(blur|filter)','[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'].join('|'),'i')
  for (const source of [products,component('StudioOrderDetailClient'),component('PreviewOrdersViewClient')])
    assert.doesNotMatch(source,forbidden)
  assert.ok(STUDIO_PRODUCTS_TIMEOUT_MS >= 12000)
})

test('Account and preview keep direct stage media in the shared zoom and playback dialog', async () => {
  const galleries = [
    { kind: 'cad', media: [{ type: 'image', url: 'https://img.3654u.top/model.webp' }] },
    { kind: 'casting', media: [{ type: 'video', url: 'https://img.3654u.top/casting.mp4' }] },
  ]
  const read = async () => Response.json({ order: { ...piece, galleries } })
  for (const fetchImpl of [read, createPreviewScopedFetch('V'.repeat(43),read)]) {
    assert.deepEqual((await fetchStudioOrder(key,undefined,fetchImpl)).galleries,galleries)
  }
  const media = readFileSync(new URL('../src/components/account/StudioOrderMedia.tsx',import.meta.url),'utf8')
  for (const label of ['Sketch','3D Design','Wax Mold','Silver Mold & Casting']) assert.ok(media.includes(label))
  assert.equal(media.includes('2D Design'), false)
  assert.match(media,/<Dialog\.Content[\s\S]*<video[\s\S]*?src=\{(?:currentItem|item)\.url\}[\s\S]*?controls[\s\S]*?playsInline[\s\S]*?preload="(?:metadata|none)"/)
  assert.match(media,/<Dialog\.Content[\s\S]*<img[\s\S]*?src=\{(?:currentItem|item)\.url\}[\s\S]*?object-contain/)
})
