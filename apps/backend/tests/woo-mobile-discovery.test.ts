import { runMobileRoute } from './woo-mobile-fixture'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { XMLParser } from 'fast-xml-parser'
import { GET as systemStatus } from '../src/api/wp-json/wc/v3/system_status/route'
import { GET as generalSettings } from '../src/api/wp-json/wc/v3/settings/general/route'
import { GET as orderTotals } from '../src/api/wp-json/wc/v3/reports/orders/totals/route'
import { mobileGeneralSettings, mobileSiteIndex, mobileSystemStatus, mobileXmlRpc } from '../src/compat/woo-mobile/discovery'
import { wooError } from '../src/lib/woocommerce-contract'

const fixtureOrigin = 'https://mobile.example.invalid'
const parse = new XMLParser({ parseTagValue: false })
const rpc = (name: string, params = '') =>
  '<?xml version="1.0"?><methodCall><methodName>' + name + '</methodName><params>' + params + '</params></methodCall>'
const param = (value: string) => '<param><value><string>' + value + '</string></value></param>'

test('iOS discovery advertises only the hosted API and the order adapter version needed for auto-drafts', t => {
  const origin = process.env.STOREFRONT_URL
  const timezone = process.env.WOO_COMPAT_TIMEZONE
  t.after(() => {
    if (origin === undefined) delete process.env.STOREFRONT_URL
    else process.env.STOREFRONT_URL = origin
    if (timezone === undefined) delete process.env.WOO_COMPAT_TIMEZONE
    else process.env.WOO_COMPAT_TIMEZONE = timezone
  })
  process.env.STOREFRONT_URL = fixtureOrigin
  process.env.WOO_COMPAT_TIMEZONE = 'America/New_York'
  const site = mobileSiteIndex(new Date('2026-07-15T15:05:53.450Z'))
  assert.equal(site.url, fixtureOrigin)
  assert.equal(site.gmt_offset, -4)
  assert.deepEqual(site.namespaces, ['wp/v2', 'wc/v3', 'wc-analytics', 'wc-admin'])
  assert.equal(site.authentication['application-passwords'].endpoints.authorization,
    fixtureOrigin + '/wp-admin/authorize-application.php')
  const status = mobileSystemStatus()
  assert.equal(status.active_plugins[0].plugin, 'woocommerce/woocommerce.php')
  assert.match(status.active_plugins[0].name, /Medusa/)
  assert.equal(status.active_plugins[0].version, '6.4.0')
  const settings = Object.fromEntries(mobileGeneralSettings.map(row => [row.id, row.value]))
  assert.equal(settings.woocommerce_currency, 'USD')
  assert.equal(settings.woocommerce_price_num_decimals, '2')
  assert.equal(settings.woocommerce_calc_taxes, 'no')
})

test('the public XML-RPC methods expose static discovery, and the blog binding requires a local device credential', async t => {
  const priorOrigin = process.env.STOREFRONT_URL
  t.after(() => {
    if (priorOrigin === undefined) delete process.env.STOREFRONT_URL
    else process.env.STOREFRONT_URL = priorOrigin
  })
  process.env.STOREFRONT_URL = fixtureOrigin
  const denied = async () => { throw wooError('rest_not_logged_in', 'Invalid credentials', 401) }
  const hello = parse.parse(await mobileXmlRpc(Buffer.from(rpc('demo.sayHello')), denied))
  assert.equal(hello.methodResponse.params.param.value.string, 'Hello!')
  const methods = parse.parse(await mobileXmlRpc(rpc('system.listMethods'), denied))
  const advertised = methods.methodResponse.params.param.value.array.data.value.map((v: any) => v.string)
  // Woo Android 26.2 DiscoveryUtils.validateListMethodsResponse checks all 18.
  const required = ['wp.getProfile','wp.getUsersBlogs','wp.getPage','wp.getCommentStatusList',
    'wp.newComment','wp.editComment','wp.deleteComment','wp.getComments','wp.getComment',
    'wp.getOptions','wp.uploadFile','wp.newCategory','wp.getTags','wp.getCategories',
    'wp.editPage','wp.deletePage','wp.newPage','wp.getPages']
  assert.deepEqual(new Set(advertised), new Set(['demo.sayHello','system.listMethods',...required]))
  for (const method of required.filter(name => name !== 'wp.getUsersBlogs')) {
    assert.match(await mobileXmlRpc(rpc(method), async () => assert.fail('No content access')), /<int>403<\/int>/)
  }
  assert.match(await mobileXmlRpc(rpc('wc.createRefund'), denied), /<int>-32601<\/int>/)
  assert.match(await mobileXmlRpc(rpc('system.multicall'), denied), /<int>-32601<\/int>/)
  assert.match(await mobileXmlRpc('<!DOCTYPE foo>' + rpc('demo.sayHello'), denied), /<int>-32700<\/int>/)
  assert.match(await mobileXmlRpc(rpc('demo.sayHello', 'x'.repeat(8200)), denied), /<int>-32700<\/int>/)
  const getBlogs = rpc('wp.getUsersBlogs', param('staff@example.invalid') + param('fixture-app-password'))
  assert.match(await mobileXmlRpc(getBlogs, denied), /<int>403<\/int>/)
  const authorize = async (user: string, password: string) => {
    assert.equal(user, 'staff@example.invalid')
    assert.equal(password, 'fixture-app-password')
  }
  const authorized = await mobileXmlRpc(getBlogs, authorize)
  assert.ok(authorized.includes(fixtureOrigin + '/xmlrpc.php'))
  assert.ok(!authorized.includes('fixture-app-password'))
})

test('the app can read configuration only after authorization and only with mobile access enabled', async t => {
  const prior = process.env.WOO_MOBILE_ENABLED
  t.after(() => {
    if (prior === undefined) delete process.env.WOO_MOBILE_ENABLED
    else process.env.WOO_MOBILE_ENABLED = prior
  })
  for (const [enabled, expectedStatus] of [['true', 401], ['false', 404]] as const) {
    process.env.WOO_MOBILE_ENABLED = enabled
    for (const handler of [generalSettings, systemStatus, orderTotals]) {
      const res = await runMobileRoute(handler, { headers: {} })
      assert.equal(res.code, expectedStatus)
      assert.equal((res.body as {data:{status:number}}).data.status, expectedStatus)
    }
  }
})
