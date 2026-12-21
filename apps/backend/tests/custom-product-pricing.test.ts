import { fixture } from './customization-fixture'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { formatCustomProductPricingDisplay as display, normalizeCustomProductPricingInput as normalize } from '../src/shared/contracts'
import { getProductSpecByProductId, listProductSpecsByProductIds, upsertProductSpec } from '../src/modules/customization/product-specs'
import { productSpecSchema } from '../src/modules/customization/schema-product-spec'
import { migrationOptions, runCustomProductPricingMigration, unchangedNativePrices } from '../src/scripts/migrate-custom-product-pricing'
import { projectStoreProduct } from '../src/lib/store-product-pricing'
import { allowsStaffRequest } from '../src/lib/staff-access'

const quote = {pricing_mode:'custom_quote'} as const
const deposit = {...quote,deposit_cents:10000}
const range = {...deposit,estimated_total_min_cents:95000,estimated_total_max_cents:150000}

test('quote display, normalization, integer cents, currency and note bounds',()=>{
  assert.deepEqual(display(normalize(range)),{
    kind:'range',primary_label:'Est. $950 – $1,500',range_label:'$950 – $1,500',deposit_label:'Start with $100 Deposit',
    deposit_amount_label:'$100',deposit_credit_note:'100% credited toward your final piece',card_secondary_label:'$100 deposit to start',
  })
  assert.equal(display(normalize({...range,estimated_total_min_cents:95050})).primary_label,'Est. $950.50 – $1,500')
  for (const value of [{estimated_total_min_cents:120000},{estimated_total_max_cents:120000},
    {estimated_total_min_cents:120000,estimated_total_max_cents:120000}]) {
    const result = normalize({...quote,...value,currency_code:' USD ',estimated_price_note:'  note  '})
    assert.equal(result.estimated_total_min_cents,120000)
    assert.equal(result.estimated_total_max_cents,120000)
    assert.equal(result.estimated_price_note,'note')
    assert.equal(display(result).kind,'single')
    assert.equal(display(result).primary_label,'Est. $1,200')
    assert.equal(display(result).card_secondary_label,'Made to order · Request a quote')
  }
  assert.equal(display(normalize(deposit)).kind,'deposit_only')
  assert.equal(display(normalize(deposit)).card_secondary_label,'Start with $100 deposit')
  assert.deepEqual(display(normalize(quote)),{kind:'quote_only',primary_label:'Custom Quote',range_label:null,
    deposit_label:null,deposit_amount_label:null,deposit_credit_note:null,card_secondary_label:'Made to order · Request a quote'})
  assert.equal(normalize({...quote,estimated_price_note:'  '}).estimated_price_note,null)
  assert.equal(normalize({...quote,deposit_cents:100_000_000}).deposit_cents,100_000_000)
  assert.deepEqual(normalize({...range,pricing_mode:'standard',estimated_price_note:'note',self_serve_deposit_enabled:true}),
    {...normalize(quote),pricing_mode:'standard'})
  for (const field of ['deposit_cents','estimated_total_min_cents','estimated_total_max_cents'])
    for (const value of [-1,0,0.5,NaN,'100',true,100_000_001])
      assert.throws(()=>normalize({...quote,[field]:value}),{httpStatus:400})
  for (const input of [null,{},[],{...quote,currency_code:'US1'},{...quote,estimated_price_note:'x'.repeat(241)},
    {...quote,estimated_price_note:5},{...range,estimated_total_max_cents:90000},{...deposit,estimated_total_max_cents:9999},
    {...quote,self_serve_deposit_enabled:'false'}]) assert.throws(()=>normalize(input),{httpStatus:400})
})

test('product managers and custom admins can maintain specs, custom staff can read only',()=>{
  const grant = {enabled:true,super_admin:false,pages:['custom-orders'],create_invoices:false,manage_payment_limit:false}
  const path = '/admin/custom-orders/product-specs/p'
  assert.equal(allowsStaffRequest(grant,'GET',path),true)
  assert.equal(allowsStaffRequest(grant,'PUT',path),false)
  assert.equal(allowsStaffRequest({...grant,custom_order_role:'admin'},'PUT',path),true)
  assert.equal(allowsStaffRequest({...grant,pages:['products']},'PUT',path),true)
  assert.equal(allowsStaffRequest({...grant,pages:['products']},'GET',path),true)
  assert.equal(allowsStaffRequest({...grant,pages:['products']},'GET','/admin/custom-orders'),false)
})

test('native and legacy projections strip embedded Woo and variant amounts, without mutating cached records',()=>{
  const row = {id:'p',price:50,metadata:{legacy:{pricing_variants:[{price:50}],variants:[{price:50}]}},
    seckill:{price:50},variants:[{id:'v',calculated_price:{calculated_amount:50},price_set:{prices:[{amount:50}]},
      metadata:{catalog_pricing:{regular_price:50},source_regular_price:50}}]}
  const result = projectStoreProduct(row,{requires_quote:true,custom_pricing:normalize(quote)})
  assert.doesNotMatch(JSON.stringify(result),/50/)
  assert.equal(result.variants[0].id,'v')
  assert.equal(projectStoreProduct(row,{requires_quote:false,custom_pricing:null}).price,50)
})

test('live product spec upsert, soft deletion and deduplicated single SQL batches',async t=>{
  const pg = new PGlite()
  t.after(()=>pg.close())
  await pg.exec(productSpecSchema.join(';'))
  const input = {...range,updated_by:'editor',product_id:'p'}
  await Promise.all([upsertProductSpec(pg,input),upsertProductSpec(pg,input)])
  assert.equal((await pg.query('SELECT * FROM d4u_custom_product_spec')).rows.length,1)
  const spec = await upsertProductSpec(pg,{...input,pricing_mode:'standard'})
  assert.equal(spec.deposit_cents,null)
  assert.deepEqual(await getProductSpecByProductId(pg,'p'),spec)
  const calls = t.mock.method(pg,'query')
  assert.equal((await listProductSpecsByProductIds(pg,[])).size,0)
  assert.equal(calls.mock.callCount(),0)
  assert.deepEqual(await listProductSpecsByProductIds(pg,['p','p','z']),new Map([['p',spec]]))
  assert.equal(calls.mock.callCount(),1)
  assert.deepEqual(calls.mock.calls[0].arguments[1],[['p','z']])
  await pg.query('UPDATE d4u_custom_product_spec SET deleted_at=now()')
  assert.equal(await getProductSpecByProductId(pg,'p'),null)
  assert.equal((await upsertProductSpec(pg,input)).deposit_cents,10000)
})

test('migration rechecks live price rules even if the cached rule count is zero',async t=>{
  const db = new PGlite()
  t.after(()=>db.close())
  await db.exec(`CREATE TEMP VIEW product_variant AS
      SELECT id, id AS product_id, null AS deleted_at FROM (VALUES ('live'),('removed')) AS v(id);
    CREATE TEMP VIEW product_variant_price_set AS
      SELECT id AS variant_id, id AS price_set_id, deleted_at FROM product_variant;
    CREATE TEMP VIEW price AS
      SELECT id, id AS price_set_id, 50 AS amount, 'usd' AS currency_code, null AS price_list_id,
        0 AS rules_count, null AS min_quantity, null AS max_quantity, deleted_at FROM product_variant;
    CREATE TEMP VIEW price_rule AS
      SELECT id AS price_id, CASE WHEN id='removed' THEN now() END AS deleted_at FROM product_variant`)
  assert.equal(await unchangedNativePrices(db,'live',['live'],5000),false)
  assert.equal(await unchangedNativePrices(db,'removed',['removed'],5000),true)
})

test('dry run, apply, interrupted removal, manual overrides and safe reruns',async t=>{
  const db = new PGlite()
  t.after(()=>db.close())
  await db.exec(productSpecSchema.join(';'))
  assert.equal(migrationOptions([]).apply,false)
  assert.throws(()=>migrationOptions(['--dry-run','--apply']))
  assert.throws(()=>migrationOptions(['--aply']))
  const make = (id:string,...amounts:number[])=>({id,handle:id,title:id,category_handles:['high-custom'],
    metadata:{legacy:{private_field:'omit'}},prices:amounts.map((amount,i)=>({id:id+i,currency_code:'usd',amount}))})
  const products = [make('a',50,50),make('b',100),make('c'),make('d',900),make('mixed',50,100),make('manual',50),
    make('edited',100),make('saved'),{...make('ready',50),metadata:{is_ready_to_ship:true}},
    {...make('semi',50),metadata:{legacy:{is_semi:true}}},{...make('normal',100),category_handles:['store']},
    ...['ready-to-ship','semi-custom','Signature Designs'].map(id=>({...make(id,50),category_handles:['high-custom',id]}))]
  const actor = 'migration:legacy-high-custom-v1'
  await upsertProductSpec(db,{...deposit,product_id:'manual',updated_by:'editor'})
  await upsertProductSpec(db,{...range,product_id:'edited',updated_by:actor})
  await upsertProductSpec(db,{...deposit,product_id:'saved',updated_by:actor})
  const snapshot = async()=>(await db.query('SELECT * FROM d4u_custom_product_spec ORDER BY product_id')).rows
  const before = await snapshot()
  const removed: string[] = []
  const pricing = {async removePrices(ids:string[]) {
    removed.push(...ids)
    for (const p of products) p.prices=p.prices.filter(price=>!ids.includes(price.id))
  }}
  const options = {products,pricing,db,verifyPrices:async()=>true}
  const preview = await runCustomProductPricingMigration(options)
  assert.deepEqual(preview.counts,{deposit:4,unpriced:2,unexpected:2,inserted:0,removed_prices:0,skipped:5})
  assert.doesNotMatch(JSON.stringify(preview),/private_field|editor/)
  assert.equal(preview.items.find(p=>p.product_id==='d')?.prices[0].amount,900)
  assert.deepEqual(await snapshot(),before)
  assert.deepEqual(removed,[])
  const result = await runCustomProductPricingMigration({...options,apply:true})
  assert.equal(result.counts.inserted,3)
  assert.deepEqual(removed,['a0','a1','b0'])
  const specs = await listProductSpecsByProductIds(db,products.map(p=>p.id))
  assert.equal(specs.get('a')?.deposit_cents,5000)
  assert.equal(specs.get('b')?.deposit_cents,10000)
  assert.equal(specs.get('c')?.deposit_cents,null)
  assert.equal(specs.get('a')?.self_serve_deposit_enabled,true)
  assert.equal(specs.get('b')?.self_serve_deposit_enabled,true)
  assert.equal(specs.get('c')?.self_serve_deposit_enabled,false)
  assert.equal(specs.get('saved')?.deposit_cents,10000)
  assert.equal(specs.get('manual')?.updated_by,'editor')
  assert.equal(specs.get('edited')?.estimated_total_min_cents,95000)
  assert.equal(specs.size,6)
  const after = await snapshot()
  const again = await runCustomProductPricingMigration({...options,apply:true})
  assert.equal(again.counts.inserted+again.counts.removed_prices,0)
  assert.deepEqual(await snapshot(),after)
  // An opt-out must prevent resumed removal even if the migration actor and price still match.
  products.push(make('disabled',100))
  const disabled = await upsertProductSpec(db,{...deposit,product_id:'disabled',updated_by:actor,self_serve_deposit_enabled:false})
  const preserved = await runCustomProductPricingMigration({...options,apply:true})
  assert.equal(preserved.items.at(-1)?.action,'preserve_spec')
  assert.equal(preserved.counts.inserted+preserved.counts.removed_prices,0)
  assert.deepEqual(await getProductSpecByProductId(db,'disabled'),disabled)
  assert.equal(disabled.self_serve_deposit_enabled,false)
  products.push(make('retry',100))
  await assert.rejects(runCustomProductPricingMigration({...options,apply:true,
    pricing:{async removePrices(){throw Error('interrupted')}}}),/interrupted/)
  const resumed = await runCustomProductPricingMigration({...options,apply:true})
  assert.equal(resumed.counts.inserted,0)
  assert.equal(resumed.counts.removed_prices,1)
  assert.equal(removed.at(-1),'retry0')
  products.push(make('changed',50))
  const changed = await runCustomProductPricingMigration({...options,apply:true,verifyPrices:async()=>false})
  assert.equal(changed.items.at(-1)?.action,'prices_changed')
  assert.equal(changed.counts.inserted+changed.counts.removed_prices,0)
  const override = await runCustomProductPricingMigration({...options,allowUnexpectedPrices:true})
  assert.equal(override.items.find(i=>i.product_id==='mixed')?.action,'review')
  assert.equal(override.items.find(i=>i.product_id==='d')?.action,'insert')
})

test('staff drafts suggest the product deposit, use only a single estimate and preserve staff totals',async t=>{
  const {pg,draft} = await fixture()
  t.after(()=>pg.close())
  const input = {...range,product_id:'prod_jewel',updated_by:'manager'}
  await upsertProductSpec(pg,input)
  const selected = {sku:'RING',product_total_cents:undefined}
  await assert.rejects(draft(selected),{httpStatus:400})
  const manual = await draft({...selected,product_total_cents:140000})
  assert.equal(manual.product_total_cents,140000)
  assert.equal(manual.custom_pricing.estimated_total_max_cents,150000)
  assert.equal(manual.intended_deposit_cents,10000)
  await upsertProductSpec(pg,{...input,estimated_total_max_cents:null})
  assert.equal((await draft(selected)).product_total_cents,95000)
  await assert.rejects(draft({...selected,currency_code:'eur'}),{httpStatus:400})
})
