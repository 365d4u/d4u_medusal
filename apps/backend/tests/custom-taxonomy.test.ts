import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { consolidationOptions, customTaxonomy, quotePricing, usdPrices } from '../src/scripts/consolidate-custom-categories-and-pricing'
import { GET as legacy } from '../src/api/store/legacy/route'
import { LEGACY_CONTENT } from '../src/modules/legacy-content'
import { database } from '../src/modules/payment-shared/security'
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

test('all 41 source handles resolve to their complete existing Custom paths without creating categories',()=>{
  const families:Record<string,Record<string,string>> = {
    bracelet:{
      'bangle-bracelet':'bangle','cuban-bracelet':'cuban-bracelet','dragon-scale-bracelet':'dragon-scale-bracelet',
      'infinity-bracelet':'infinity-bracelet','letters-bracelet':'letters','others-bracelet':'others-bracelet',
      'rope-bracelet':'rope-bracelet','tennis-bracelet':'tennis-bracelet',
    },
    chain:{
      'bead-chain':'bead','box-chain':'box','cuban-chain':'cuban','dragon-scale-chain':'dragon-scale',
      'infinity-chain':'infinity','others-chain':'others','rope-chain':'rope','tennis-chain':'tennis',
    },
    pendant:{
      'circle-pendant':'circle','dogtag-pendant':'dogtag','logo-pendant':'logo',
      'multiple-letters-pendant':'multiple-letters','others-pendant':'others-pendant','photo-pendant':'photo',
      'single-letters-pendant':'single-letters','vertical-pendant':'vertical',
    },
    ring:{
      'band-ring':'band','big-pointer':'big-pointer-ring','champion-ring':'champion','cocktail-ring':'cocktail',
      'letters-ring':'letters-ring','others-ring':'others-ring',
    },
    earrings:{},glasses:{},grillz:{},'group-product':{},watch:{},
  }
  const categories = [high,semi,category('fullsemi'),category('woman')]
  const expected = new Map<string,string[]>([[semi.id,[high.id]],['fullsemi',[high.id,'ring']]])
  for (const [family,children] of Object.entries(families)) {
    const parent = family+'-personalized'
    categories.push(category(parent,semi.id),category(family,high.id))
    expected.set(parent,[high.id,family])
    for (const [name,leaf] of Object.entries(children)) {
      const old = name === 'big-pointer' ? name : name+'-personalized'
      categories.push(category(old,parent),category(leaf,family))
      expected.set(old,[high.id,family,leaf])
    }
  }
  const {plan,source,custom,byHandle} = customTaxonomy(categories.reverse())
  assert.equal(expected.size,41)
  assert.deepEqual(new Set(source.keys()),new Set(expected.keys()))
  for (const [old,add] of expected) {
    assert.deepEqual(plan(product(old,'woman')),{stock:false,keep:['woman'],remove:[old],add},old)
    assert.ok(add.every(handle=>custom.has(byHandle.get(handle)!.id)))
  }
  assert.deepEqual(plan(product('others-pendant')),{
    stock:false,keep:['others-pendant'],remove:[],add:[],
  })
  assert.deepEqual(plan(product('others-pendant-personalized','pendant-personalized',semi.id)).add,
    [high.id,'pendant','others-pendant'])
  assert.deepEqual(plan(product('fullsemi','big-pointer','ring',high.id)).add,['big-pointer-ring'])
  assert.deepEqual(plan(product('logo-pendant-personalized','photo-pendant-personalized','pendant')).add,
    [high.id,'logo','photo'])
})

test('protected trees win over source-like handles, even below a hidden ancestor',()=>{
  for (const parent of [high,stock]) {
    const {source,plan} = customTaxonomy([high,stock,semi,category('big-pointer',parent.id),
      category('ring-personalized',parent.id),category('hidden',parent.id,false),
      category('logo-pendant-personalized','hidden'),category('child','ring-personalized')])
    assert.deepEqual([...source.keys()],[semi.id])
    assert.deepEqual(plan(product('big-pointer','ring-personalized')).remove,[])
  }
})

test('unknown leaves use a visible matching branch or stop at the closest matched parent',()=>{
  const {plan,source} = customTaxonomy([high,semi,category('pendant',high.id),category('pendant-personalized',semi.id),
    category('chain',high.id),category('others','chain'),category('enamel','pendant'),category('charm','enamel'),
    category('hidden','pendant',false),{...category('staff','pendant'),is_internal:true},
    category('child','pendant-personalized'),category('new-personalized',semi.id),category('inactive',semi.id,false),
    ...['charm','missing','others','hidden','staff'].map(h=>category(h+'-personalized','pendant-personalized'))])
  assert.deepEqual(plan(product('charm-personalized')).add,[high.id,'pendant','enamel','charm'])
  for (const handle of ['child','missing-personalized','others-personalized','hidden-personalized','staff-personalized']) {
    assert.deepEqual(plan(product(handle)).add,[high.id,'pendant'])
  }
  assert.deepEqual(plan(product('new-personalized')).add,[high.id])
  assert.equal(source.has('inactive'),false)
})

test('a known leaf in a conflicting family cannot silently redirect products',()=>{
  const {plan} = customTaxonomy([high,semi,category('chain',high.id),category('pendant',high.id),
    category('others-pendant','chain'),category('others-pendant-personalized',semi.id)])
  assert.throws(()=>plan(product('others-pendant-personalized')),/others-pendant/)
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

test('a public target beneath an internal ancestor is not a valid destination',()=>{
  const group = {...category('internal-group',high.id),is_internal:true}
  const {plan,custom} = customTaxonomy([high,group,category('ring',group.id),category('fullsemi')])
  assert.ok(custom.has('ring')) // Existing members still need quote protection.
  assert.throws(()=>plan(product('fullsemi')),/not a public Custom category: ring/)
})

function price(amount:number|string,title='Default',sku:string|null=null,options:string[]=[]) {
  return {id:'price',variant_id:'v',amount,title,sku,options,shared:false,conditional:false}
}
const base = {pricing_mode:'custom_quote',currency_code:'usd',self_serve_deposit_enabled:false,
  estimated_price_note:null,deposit_cents:null,estimated_total_min_cents:null,estimated_total_max_cents:null}
test('USD major amounts preserve the explicit deposit and both limits for mixed variants',()=>{
  for (const deposit of [price(125,'First Deposit'),price(125,'A','SKU-DEPOSIT'),price(125,'A',null,['first-deposit'])]) {
    assert.deepEqual(quotePricing([price('875.99','Full Payment'),deposit,price(1125.50,'full-payment')]).spec,
      {...base,self_serve_deposit_enabled:true,deposit_cents:12500,estimated_total_min_cents:87599,estimated_total_max_cents:112550})
  }
  assert.deepEqual(quotePricing([price(50,'Deposit'),price(640),price(640)]).spec,
    {...base,self_serve_deposit_enabled:true,deposit_cents:5000,estimated_total_min_cents:64000,estimated_total_max_cents:64000})
})
test('an explicit deposit does not erase a full payment at the same amount',()=>{
  const prices = [price(100,'Deposit'),price(100,'Full Payment')]
  assert.deepEqual(quotePricing(prices).spec,
    {...base,self_serve_deposit_enabled:true,deposit_cents:10000,estimated_total_min_cents:10000,estimated_total_max_cents:10000})
})
test('a full payment matching the deposit remains the lower end of the estimate',()=>{
  const prices = [price(100,'First Deposit'),price(100,'Small / Full Payment'),price(250,'Large / Full Payment')]
  assert.deepEqual(quotePricing(prices).spec,
    {...base,self_serve_deposit_enabled:true,deposit_cents:10000,estimated_total_min_cents:10000,estimated_total_max_cents:25000})
})
test('negated deposit labels in titles, SKUs and options denote full payments',()=>{
  for (const full of [price(800,'Full Payment (No Deposit)'),price(800,'Full','SKU_WITHOUT_DEPOSIT_XL'),
    price(800,'Full',null,['non-deposit'])]) {
    assert.deepEqual(quotePricing([full]).spec,
      {...base,estimated_total_min_cents:80000,estimated_total_max_cents:80000})
  }
  assert.deepEqual(quotePricing([price(80,'No Deposit')]).spec,
    {...base,estimated_total_min_cents:8000,estimated_total_max_cents:8000})
})

test('USD reads ignore still-live prices linked to deleted or missing price sets',async t=>{
  const db = new PGlite()
  t.after(()=>db.close())
  await db.exec(`CREATE TEMP VIEW product_variant AS
      SELECT id,'p' AS product_id,'Full' AS title,null AS sku,null AS deleted_at
      FROM (VALUES ('live'),('deleted'),('missing')) v(id);
    CREATE TEMP VIEW product_variant_price_set AS
      SELECT id AS variant_id,id AS price_set_id,deleted_at FROM product_variant;
    CREATE TEMP VIEW price_set AS
      SELECT id,CASE WHEN id='deleted' THEN now() END AS deleted_at FROM product_variant WHERE id<>'missing';
    CREATE TEMP VIEW price AS
      SELECT id,id AS price_set_id,'usd' AS currency_code,800 AS amount,null AS price_list_id,
        0 AS rules_count,null AS min_quantity,null AS max_quantity,deleted_at FROM product_variant;
    CREATE TEMP VIEW price_rule AS SELECT null AS price_id,null AS deleted_at WHERE false;
    CREATE TEMP VIEW product_variant_option AS SELECT null AS variant_id,null AS option_value_id WHERE false;
    CREATE TEMP VIEW product_option_value AS SELECT null AS id,null AS value,null AS deleted_at WHERE false`)
  assert.deepEqual((await usdPrices(db,['p'])).get('p')?.map(p=>p.id),['live'])
})

test('legacy product filters and both trees share snapshot IDs and nested URLs when native legacy_id is absent',async t=>{
  const db = new PGlite()
  t.after(()=>db.close())
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'postgres://127.0.0.1/legacy-category-fixture'
  t.after(()=>{if (previous === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL=previous})
  t.mock.method(database(process.env.DATABASE_URL),'query',(sql,params)=>db.query(sql,params))
  await db.exec(productSpecSchema.join(';'))
  await db.exec(`CREATE TEMP VIEW product AS SELECT 'p' AS id,'ring' AS handle,'published' AS status,null AS deleted_at,null::jsonb AS metadata;
    CREATE TEMP VIEW product_category AS
      SELECT id,handle,handle AS name,parent_category_id,1 AS rank,null::jsonb AS metadata,
        true AS is_active,false AS is_internal,null AS deleted_at
      FROM (VALUES ('hc','high-custom',null),('pcat_ring','ring','hc')) c(id,handle,parent_category_id);
    CREATE TEMP VIEW product_category_product AS SELECT 'p' AS product_id,'pcat_ring' AS product_category_id;
    CREATE TEMP VIEW d4u_product_favorite_stat AS SELECT 'p' AS product_id,0 AS historical_offset,0 AS wishlist_count,0 AS guest_count`)
  const ring = {slug:'ring',id:37,url:'/product-category/high-custom/ring/'}
  const content = {listContentRecords:async({key})=>{
    assert.equal(key,'category_tree_all')
    return [{payload:[{slug:'high-custom',id:23,children:[ring]}]}]
  }}
  const products = {listProducts:async()=>[{id:'p',variants:[],metadata:{legacy:{id:7}}}]}
  const scope = {resolve:key=>key===LEGACY_CONTENT ? content : products}
  async function request(action:string,filters:Record<string,string>={}) {
    const res:any = {json(data){this.body=data}}
    await legacy({scope,query:{action,...filters}} as any,res)
    return res.body
  }
  const [root] = await request('category_tree_all')
  assert.deepEqual(await request('category_tree',{slug:'high-custom'}),root.children)
  assert.deepEqual([root.children[0].id,root.children[0].url],[ring.id,ring.url])
  for (const category_ids of ['37','23','pcat_ring']) {
    const feed = await request('products',{category_ids})
    assert.equal(feed.total,1)
    const [child] = feed.products[0].categories
    assert.deepEqual([child.id,child.url,child.parent],[ring.id,ring.url,root.id])
  }
})

test('no price, only deposits, repeated low amount, single full amount and undecidable cases',()=>{
  assert.deepEqual(quotePricing([]).spec,base)
  assert.deepEqual(quotePricing([price(100),price(100)]).spec,{...base,self_serve_deposit_enabled:true,deposit_cents:10000})
  assert.deepEqual(quotePricing([price(49.99)]).spec,{...base,self_serve_deposit_enabled:true,deposit_cents:4999})
  assert.deepEqual(quotePricing([price(150,'Deposit')]).spec,{...base,self_serve_deposit_enabled:true,deposit_cents:15000})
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
