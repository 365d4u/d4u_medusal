import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { GET as legacyCustomerOrders } from '../src/api/store/customers/me/legacy-orders/route'
import { legacyOrderDisplay } from '../src/api/admin/legacy-orders/route'
import { requireLegacyImport } from '../src/lib/legacy-import'
import { catalogOffer, quoteOnlyProduct, standardVariant } from '../src/lib/storefront-pricing'
import { checkStandardItem } from '../src/modules/storefront-checkout/holds'
import { saleCart } from './storefront-fixture'

test('restocked managed lines and backorders ignore stale stock, unmanaged stock still blocks',()=>{
  const item:any=saleCart().items[0]
  item.variant.metadata.source_stock_status='outofstock'
  for (const manage_inventory of [false,true]) for (const allow_backorder of [false,true]) {
    Object.assign(item.variant,{manage_inventory,allow_backorder})
    if (manage_inventory || allow_backorder) assert.ok(checkStandardItem(item,'usd')?.active)
    else assert.throws(()=>checkStandardItem(item,'usd'),{code:'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'})
  }
})

test('expired, disabled and exhausted sale prices can become native regular prices',()=>{
  for (const stale of [{enabled:false},{end_ts:1},{total:0}]) {
    const item:any=saleCart().items[0]
    Object.assign(item.product.metadata.legacy.seckill,stale)
    item.variant.calculated_price.original_amount=10
    assert.equal(catalogOffer(item.product,item.variant,10,'usd'),null)
    assert.equal(checkStandardItem(item,'usd'),null)
    item.variant.calculated_price={calculated_amount:15,original_amount:15}
    assert.throws(()=>checkStandardItem(item,'usd'),{code:'CART_CHANGED'})
    item.variant.calculated_price={calculated_amount:10,original_amount:20}
    assert.throws(()=>checkStandardItem(item,'usd'),{code:stale.total===0?'SALE_QUOTA_EXHAUSTED':'SALE_EXPIRED'})
  }
})

test('archive-only deposits stay blocked until explicitly reclassified, native markers always win',()=>{
  for (const catalog_pricing of [{title:'Ring / Deposit'},{options:{Payment:'first-deposit'}}]) {
    const variant={title:'Ring',metadata:{catalog_pricing}}
    assert.equal(standardVariant(variant,{}),false)
    const retail={...variant,metadata:{catalog_pricing,is_deposit:false}}
    assert.equal(standardVariant(retail,{}),true)
    for (const native of [{sku:'WP-first-deposit'},{title:'First Deposit'},{options:[{value:'deposit'}]}])
      assert.equal(standardVariant({...retail,...native},{}),false)
  }
})

test('legacy quote slugs apply only without native classification or a spec',()=>{
  const metadata={legacy:{category_slugs:['high-custom']}}
  assert.equal(quoteOnlyProduct({metadata}),true)
  assert.equal(quoteOnlyProduct({metadata,categories:[{handle:'rings'}]}),false)
  assert.equal(quoteOnlyProduct({metadata,has_native_categories:true,is_high_custom:true}),true)
  assert.equal(quoteOnlyProduct({metadata,product_spec:{pricing_mode:'standard'}}),false)
})

test('each archive import requires its own test-only confirmation and history conflicts preserve existing orders',()=>{
  const env={NODE_ENV:'test',BUSINESS_ENVIRONMENT:'test',CONFIRM_LEGACY_IMPORT:'import-history'}
  requireLegacyImport('import-history',env)
  for (const change of [{NODE_ENV:'production'},{BUSINESS_ENVIRONMENT:'production'},{CONFIRM_LEGACY_IMPORT:''}])
    assert.throws(()=>requireLegacyImport('import-history',{...env,...change}))
  for (const name of ['history','wordpress','wishlists','woocommerce-contract','storefront-parity']) {
    const script='import-'+name
    const source=readFileSync('src/scripts/'+script+'.ts','utf8')
    assert.ok(source.includes("requireLegacyImport('"+script+"')"))
    if (name==='history') assert.doesNotMatch(source,/ON CONFLICT[^;]*DO UPDATE/i)
    else assert.throws(()=>requireLegacyImport(script,env))
  }
  assert.doesNotMatch(readFileSync('src/scripts/seed.ts','utf8'),/import-wordpress/)
  assert.doesNotMatch(readFileSync('../../scripts/export-history.py','utf8'),/password_hash|user_pass/)
})

test('retired customer history never reads orders and admin whitelists nested display fields',async()=>{
  const headers={}
  const res:any={setHeader(k,v){headers[k]=v},status(n){this.code=n;return this},json(v){this.payload=v}}
  await legacyCustomerOrders({} as any,res)
  assert.equal(res.code,410)
  assert.deepEqual(headers,{'Cache-Control':'private, no-store'})
  const sensitive={order_key:'private',woo_rest:{order_key:'private'},token:'private'}
  const display=legacyOrderDisplay({...sensitive,id:123,customer_note:sensitive,
    billing:{email:'a@example.test',...sensitive},addresses:[{city:'Town',...sensitive}],
    items:[{id:7,name:'Ring',...sensitive,metadata:{_qty:2,_line_total:'29',...sensitive}}],
    line_items:[{title:'fee',...sensitive}]})
  assert.doesNotMatch(JSON.stringify(display),/private|order_key|woo_rest/)
  assert.deepEqual(display.items,[{id:7,name:'Ring',metadata:{_qty:2,_line_total:'29'}}])
  assert.deepEqual(display.billing,{email:'a@example.test'})
})
