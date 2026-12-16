import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { consolidationOptions, customTaxonomy, quotePricing } from '../src/scripts/consolidate-custom-categories-and-pricing'
import { productSpecSchema } from '../src/modules/customization/schema-product-spec'
import { getProductSpecByProductId, upsertProductSpec } from '../src/modules/customization/product-specs'

test('taxonomy migration defaults to dry run and rejects ambiguous or misspelled options',()=>{
  assert.equal(consolidationOptions([]).apply,false)
  assert.equal(consolidationOptions(['--dry-run']).apply,false)
  assert.deepEqual(consolidationOptions(['--apply','--report-json','report.json']),{apply:true,reportJson:'report.json'})
  assert.throws(()=>consolidationOptions(['--apply','--dry-run']))
  assert.throws(()=>consolidationOptions(['--aply']))
  assert.throws(()=>consolidationOptions(['--report-json']))
})

function category(handle:string,parent_category_id:string|null=null,is_active=true) {
  return {id:handle,handle,parent_category_id,is_active,is_internal:false}
}
const high = category('high-custom')
const semi = category('semi-custom')
const stock = category('ready-to-ship')
const product = (...category_ids:string[])=>({id:'p',handle:'p',category_ids,ready:false})

test('all old roots, nested and new personalized handles map once and keep unrelated memberships',()=>{
  const mapping = {
    'pendant-personalized':'pendant','ring-personalized':'ring','chain-personalized':'chain',
    'bracelet-personalized':'bracelet','earrings-personalized':'earrings','logo-pendant-personalized':'logo',
    'photo-pendant-personalized':'photo','others-pendant':'others','charm-personalized':'charm',
  }
  const {plan,source} = customTaxonomy([high,semi,category('fullsemi'),category('ring',high.id),
    category('child','ring-personalized'),category('woman'),category('hidden',semi.id,false),
    ...Object.keys(mapping).map(name=>category(name,semi.id))])
  for (const [handle,destination] of Object.entries(mapping)) {
    assert.deepEqual(plan(product(handle,semi.id,'woman')),{
      keep:['woman'],stock:false,remove:[handle,semi.id],add:[high.id,destination],
    })
  }
  assert.deepEqual(plan(product('fullsemi','child')).add,[high.id,'ring'])
  assert.deepEqual(plan(product('fullsemi',high.id,'ring')).add,[])
  assert.deepEqual(plan(product(semi.id)).add,[high.id,'others'])
  assert.equal(source.has('hidden'),false)
})

test('stock descendants and legacy stock flags always take precedence, conflicts fail closed',()=>{
  const {plan} = customTaxonomy([high,semi,stock,category('inventory',stock.id,false)])
  assert.deepEqual(plan(product(semi.id,'inventory')),{
    keep:['inventory'],stock:true,remove:[semi.id],add:[],
  })
  assert.equal(plan({...product(semi.id),ready:true}).stock,true)
  assert.equal(plan(product(high.id,stock.id)).stock,true)
  const conflict = customTaxonomy([high,category('fullsemi'),stock,category('ring',stock.id)])
  assert.throws(()=>conflict.plan(product('fullsemi')),/not a public Custom/)
  assert.throws(()=>customTaxonomy([high,category('cycle','cycle')]),/cycle/)
  assert.throws(()=>customTaxonomy([semi]),/high-custom/)
})

function price(amount:number|string,title='Default',sku:string|null=null,options:string[]=[]) {
  return {id:'price',variant_id:'v',amount,title,sku,options,shared:false,conditional:false}
}
const base = {pricing_mode:'custom_quote',currency_code:'usd',self_serve_deposit_enabled:false,
  estimated_price_note:null,deposit_cents:null,estimated_total_min_cents:null,estimated_total_max_cents:null}
test('USD major amounts preserve the explicit deposit and both limits for mixed variants',()=>{
  for (const deposit of [price(125,'First Deposit'),price(125,'A','SKU-DEPOSIT'),price(125,'A',null,['first-deposit'])]) {
    assert.deepEqual(quotePricing([price('875.99','Full Payment'),deposit,price(1125.50,'full-payment')]).spec,
      {...base,deposit_cents:12500,estimated_total_min_cents:87599,estimated_total_max_cents:112550})
  }
  assert.deepEqual(quotePricing([price(50,'Deposit'),price(640),price(640)]).spec,
    {...base,deposit_cents:5000,estimated_total_min_cents:64000,estimated_total_max_cents:64000})
})
test('no price, only deposits, repeated low amount, single full amount and undecidable cases',()=>{
  assert.deepEqual(quotePricing([]).spec,base)
  assert.deepEqual(quotePricing([price(100),price(100)]).spec,{...base,deposit_cents:10000})
  assert.deepEqual(quotePricing([price(49.99)]).spec,{...base,deposit_cents:4999})
  assert.deepEqual(quotePricing([price(150,'Deposit')]).spec,{...base,deposit_cents:15000})
  assert.deepEqual(quotePricing([price(100.01)]).spec,{...base,estimated_total_min_cents:10001,estimated_total_max_cents:10001})
  assert.deepEqual(quotePricing([price(30),price(750)]).spec,{...base,estimated_total_min_cents:3000,estimated_total_max_cents:75000})
  for (const prices of [[price(0)],[price(0.001)],[price('NaN')],[price(1000001)],
    [price(100,'deposit'),price(50,'deposit')],[price(100,'deposit'),price(50)],
    [{...price(50),conditional:true}],[{...price(50),shared:true}]]) {
    assert.ok(quotePricing(prices).review)
  }
})

test('guarded custom module upsert can migrate standard but cannot overwrite a concurrent staff quote',async t=>{
  const db = new PGlite()
  t.after(()=>db.close())
  await db.exec(productSpecSchema.join(';'))
  const input = {product_id:'product',updated_by:'staff'}
  await upsertProductSpec(db,{...input,pricing_mode:'standard'})
  const quote = {...input,pricing_mode:'custom_quote' as const,deposit_cents:5000}
  assert.equal((await upsertProductSpec(db,quote,'standard-only'))?.deposit_cents,5000)
  const saved = await upsertProductSpec(db,{...quote,estimated_total_min_cents:99999})
  assert.equal(await upsertProductSpec(db,quote,'standard-only'),null)
  assert.deepEqual(await getProductSpecByProductId(db,input.product_id),saved)
})
