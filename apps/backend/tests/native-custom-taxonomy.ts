import assert from 'node:assert/strict'
import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules, ProductStatus } from '@medusajs/framework/utils'
import { createProductsWorkflow } from '@medusajs/medusa/core-flows'
import type { Pool } from 'pg'
import { GET as legacy } from '../src/api/store/legacy/route'
import { LEGACY_CONTENT } from '../src/modules/legacy-content'
import CustomizationService from '../src/modules/customization/service'
import type { Connection } from '../src/modules/customization/store'
import { consolidateCustomCategories } from '../src/scripts/consolidate-custom-categories-and-pricing'
import { productHeaders } from '../src/lib/storefront-catalog-reads'

export async function nativeCustomTaxonomy(container:MedusaContainer,db:Pool,channel:string,profile:string) {
  const productService = container.resolve(Modules.PRODUCT)
  const pricing = container.resolve(Modules.PRICING)
  const customization = new CustomizationService({})
  const services = {productService,pricing,customization,db}
  const makeCategory = (handle:string,parent_category_id?:string,legacy_id?:number)=>
    productService.createProductCategories({name:handle,handle,is_active:true,parent_category_id,metadata:{legacy_id}})
  const root = await makeCategory('high-custom',undefined,23)
  const ring = await makeCategory('ring',root.id)
  const semi = await makeCategory('semi-custom',undefined,24)
  const pendant = await makeCategory('pendant-personalized',semi.id,25)
  const full = await makeCategory('fullsemi')
  const families = {
    pendant:await makeCategory('pendant',root.id),chain:await makeCategory('chain',root.id),
    bracelet:await makeCategory('bracelet',root.id),ring,
  }
  const legacyFamilies = {
    pendant,chain:await makeCategory('chain-personalized',semi.id),
    bracelet:await makeCategory('bracelet-personalized',semi.id),ring:await makeCategory('ring-personalized',semi.id),
  }
  const retired = [semi,full,...Object.values(legacyFamilies)]
  const mirrors = [{source:semi.id,expected:['high-custom']}]
  for (const [family,old,leaf] of [
    ['pendant','others-pendant-personalized','others-pendant'],
    ['chain','others-chain-personalized','others'],
    ['ring','big-pointer','big-pointer-ring'],
    ['bracelet','bangle-bracelet-personalized','bangle'],
    ['chain','cuban-chain-personalized','cuban'],
    ['ring','band-ring-personalized','band'],
    ['pendant','logo-pendant-personalized','logo'],
    ['pendant','photo-pendant-personalized','photo'],
  ] as const) {
    const source = await makeCategory(old,legacyFamilies[family].id)
    retired.push(source)
    await makeCategory(leaf,families[family].id)
    mirrors.push({source:source.id,expected:['high-custom',family,leaf]})
  }
  const [originalOthers] = await productService.listProductCategories({handle:'others-pendant'})
  const ready = await makeCategory('ready-to-ship')
  const shelf = await makeCategory('ready-child',ready.id)
  const keep = await makeCategory('unrelated')
  const woman = await productService.createProductTags({value:'woman'})

  const item = (id:number,category_ids:string[],amounts:number[])=>({
    title:'Taxonomy '+id,status:ProductStatus.PUBLISHED,shipping_profile_id:profile,sales_channels:[{id:channel}],
    category_ids,metadata:{legacy:{id,is_semi:true,price:'99.00',category_slugs:['semi-custom','pendant-personalized'],
      category_ids:['24','25'],categories:[{name:'Old',slug:'pendant-personalized'}]}},
    options:[{title:'Payment',values:amounts.map((_,i)=>i ? 'full-payment-'+i : 'deposit')}],
    variants:amounts.map((amount,i)=>({title:'Choice '+i,options:{Payment:i ? 'full-payment-'+i : 'deposit'},
      manage_inventory:false,prices:amount ? [{currency_code:'usd',amount}] : []})),
  })
  const mixed = item(1,[semi.id,pendant.id,keep.id],[50,625.55,895])
  mixed.variants[0].prices.push({currency_code:'eur',amount:45})
  const {result:[custom,stock,onlyDeposit,noPrice,manual,existing,...mapped]} = await createProductsWorkflow(container).run({input:{
    products:[mixed,item(2,[shelf.id,pendant.id],[99]),item(3,[full.id],[100]),item(4,[ring.id],[0]),item(5,[root.id],[250]),
      item(10,[root.id,families.pendant.id,originalOthers.id],[0]),
      ...mirrors.map((m,i)=>item(11+i,[m.source],[0]))],
  }})
  await productService.updateProducts(custom.id,{tag_ids:[woman.id]})
  await customization.upsertProductSpec({product_id:custom.id,pricing_mode:'standard',updated_by:'staff'})
  const saved = await customization.upsertProductSpec({product_id:manual.id,pricing_mode:'custom_quote',updated_by:'staff',deposit_cents:7000})
  const prices = async(id:string)=>(await db.query(`SELECT p.currency_code, p.amount::float8 AS amount FROM product_variant v
    JOIN product_variant_price_set l ON l.variant_id=v.id AND l.deleted_at IS NULL
    JOIN price p ON p.price_set_id=l.price_set_id AND p.deleted_at IS NULL WHERE v.product_id=$1 ORDER BY p.amount`,[id])).rows
  const categories = async(id:string)=>(await productService.retrieveProduct(id,{relations:['categories']}))
    .categories!.map(c=>c.handle).sort()
  const content = {listContentRecords:async()=>[{payload:[
    {slug:'high-custom',image:'preserved.jpg',count:999},
    {slug:'semi-custom',children:[{slug:'pendant-personalized'}]},{slug:'fullsemi'},
  ]}]}
  const scope = {resolve:(key:string)=>key === LEGACY_CONTENT ? content : container.resolve(key)}
  async function request(action:string,filters:Record<string,string>={}) {
    const res:any = {json(data){this.body=data}}
    await legacy({scope,query:{action,...filters}} as any,res)
    return res.body
  }
  const zero = {created_categories:0,updated_products:0,deactivated_categories:0,written_specs:0,removed_prices:0}
  const preview = await consolidateCustomCategories(services)
  assert.deepEqual(preview.counts,zero)
  assert.deepEqual(preview.create,[])
  assert.deepEqual(preview.deactivate.sort(),retired.map(c=>c.handle).sort())
  assert.deepEqual(preview.summary,{candidates:15,protected:1,review:0,planned_specs:13,planned_price_removals:4})
  const unchanged = preview.items.find(p=>p.product_id===existing.id)!
  assert.deepEqual([unchanged.remove,unchanged.add],[[],[]])
  for (const [i,p] of mapped.entries()) {
    assert.deepEqual(preview.items.find(entry=>entry.product_id===p.id)?.add,mirrors[i].expected)
  }
  assert.equal(preview.items.find(i=>i.product_id===stock.id)?.action,'protect_ready_to_ship')
  assert.equal((await request('products',{category:'semi-custom'})).total,11) // Warm the compatibility cache.
  assert.equal((await prices(custom.id)).length,4)
  assert.equal((await customization.getProductSpecByProductId(custom.id))?.pricing_mode,'standard')
  const result = await consolidateCustomCategories({...services,apply:true})
  assert.deepEqual(result.counts,{created_categories:0,updated_products:12,deactivated_categories:14,written_specs:13,removed_prices:4})
  for (const [i,p] of mapped.entries()) {
    assert.deepEqual(await categories(p.id),[...mirrors[i].expected].sort())
  }
  assert.deepEqual(await categories(existing.id),['high-custom','others-pendant','pendant'])
  const others = await productService.retrieveProductCategory(originalOthers.id)
  assert.deepEqual([others.is_active,others.parent_category_id],[true,families.pendant.id])
  assert.deepEqual(await categories(custom.id),['high-custom','pendant','unrelated'])
  assert.deepEqual(await categories(onlyDeposit.id),['high-custom','ring'])
  assert.deepEqual(await categories(stock.id),['ready-child'])
  const updated = await productService.retrieveProduct(custom.id,{relations:['tags','variants']})
  assert.deepEqual(updated.tags!.map(t=>t.value),['woman'])
  assert.equal(updated.variants!.length,3)
  const inactive = await productService.listProductCategories({id:retired.map(c=>c.id)})
  assert.equal(inactive.length,retired.length)
  assert.ok(inactive.every(c=>!c.is_active))
  assert.deepEqual(await prices(custom.id),[{currency_code:'eur',amount:45}])
  assert.deepEqual(await prices(stock.id),[{currency_code:'usd',amount:99}])
  assert.deepEqual(await prices(manual.id),[{currency_code:'usd',amount:250}])
  const spec = await customization.getProductSpecByProductId(custom.id)
  assert.deepEqual([spec?.pricing_mode,spec?.self_serve_deposit_enabled,spec?.deposit_cents,spec?.estimated_total_min_cents,
    spec?.estimated_total_max_cents],['custom_quote',false,5000,62555,89500])
  assert.equal((await customization.getProductSpecByProductId(onlyDeposit.id))?.deposit_cents,10000)
  assert.equal((await customization.getProductSpecByProductId(noPrice.id))?.deposit_cents,null)
  assert.equal(await customization.getProductSpecByProductId(stock.id),null)
  assert.deepEqual(await customization.getProductSpecByProductId(manual.id),saved)

  const tree = await request('category_tree_all')
  assert.doesNotMatch(JSON.stringify(tree),/semi-custom|personalized|fullsemi/)
  const customTree = tree.find(c=>c.slug==='high-custom')
  assert.deepEqual([customTree.id,customTree.count,customTree.image],[23,14,'preserved.jpg'])
  assert.ok((await request('category_tree',{slug:'high-custom'})).some(c=>c.slug==='pendant'))
  for (const slug of ['semi-custom','pendant-personalized','fullsemi','unknown']) {
    assert.deepEqual(await request('category_tree',{slug}),[])
    assert.equal((await request('products',{category:slug})).total,0)
  }
  assert.equal((await request('products',{category_ids:'24,25'})).total,0)
  assert.equal((await request('products',{category_ids:'23'})).total,14)
  const pendantOthers = await request('products',{category:'others-pendant'})
  const chainOthers = await request('products',{category:'others'})
  assert.deepEqual(pendantOthers.products.map(p=>p.medusa_id).sort(),[existing.id,mapped[1].id].sort())
  assert.deepEqual(chainOthers.products.map(p=>p.medusa_id),[mapped[2].id])
  const feed = await request('products',{category:'pendant'})
  assert.equal(feed.total,5)
  assert.ok(feed.products.every(p=>!p.is_semi))
  assert.equal(feed.products.find(p=>p.medusa_id===custom.id).custom_pricing.estimated_total_min_cents,62555)
  assert.doesNotMatch(JSON.stringify(feed),/semi-custom|personalized|fullsemi/)
  assert.equal((await request('products_by_high_custom_name',{name:'Pendant'})).data.total,5)
  assert.deepEqual(await productHeaders(db,[channel],{category_id:semi.id,limit:20,offset:0}),[])

  // A second apply cannot touch even updated_at or re-run the category services.
  const again = await consolidateCustomCategories({...services,apply:true})
  assert.deepEqual(again.counts,zero)
  assert.deepEqual([again.create,again.deactivate],[[],[]])
  assert.deepEqual(await customization.getProductSpecByProductId(custom.id),spec)

  // Synthetic incomplete tree: an explicitly mapped missing leaf must be
  // created under its own family and included in live verification queries.
  const circle = await makeCategory('circle-pendant-personalized')
  const {result:[missing]} = await createProductsWorkflow(container).run({input:{products:[item(20,[circle.id],[50])]}})
  const membershipChecks:string[][] = []
  const observed:Connection = {query(sql,params) {
    if (params?.[1] === missing.id && Array.isArray(params[0])) membershipChecks.push(params[0])
    return db.query(sql,params)
  }}
  const added = await consolidateCustomCategories({...services,db:observed,apply:true})
  assert.deepEqual(added.create,['circle'])
  const [created] = await productService.listProductCategories({handle:'circle'})
  assert.equal(created.parent_category_id,families.pendant.id)
  assert.ok(membershipChecks.some(ids=>ids.includes(created.id)))
  assert.deepEqual(await categories(missing.id),['circle','high-custom','pendant'])

  const {result:equalPrice} = await createProductsWorkflow(container).run({input:{products:[
    item(8,[root.id],[100,100]),item(9,[root.id],[100,100,250]),
  ]}})
  const migrated = await consolidateCustomCategories({...services,apply:true})
  assert.deepEqual(migrated.counts,{...zero,written_specs:2,removed_prices:5})
  for (const [i,p] of equalPrice.entries()) {
    const quote = await customization.getProductSpecByProductId(p.id)
    assert.deepEqual([quote?.deposit_cents,quote?.estimated_total_min_cents,quote?.estimated_total_max_cents],
      [10000,10000,i === 0 ? 10000 : 25000])
    assert.deepEqual(await prices(p.id),[])
  }

  const {result:[retry]} = await createProductsWorkflow(container).run({input:{products:[item(6,[root.id],[75])]}})
  await assert.rejects(consolidateCustomCategories({...services,apply:true,
    pricing:{async removePrices(){throw Error('interrupted')}}}),/interrupted/)
  const committed = await customization.getProductSpecByProductId(retry.id)
  assert.equal(committed?.deposit_cents,7500)
  const resumed = await consolidateCustomCategories({...services,apply:true})
  assert.deepEqual(resumed.counts,{...zero,removed_prices:1})
  assert.deepEqual(await customization.getProductSpecByProductId(retry.id),committed)
  assert.deepEqual(await prices(retry.id),[])

  // A merchandiser moves a whole branch to stock after the initial scan. The
  // product's direct category IDs do not change, so recheck live ancestry too.
  const branch = await makeCategory('moved',root.id)
  const {result:[moved]} = await createProductsWorkflow(container).run({input:{products:[item(7,[branch.id],[80])]}})
  const concurrent = new CustomizationService({})
  concurrent.listProductSpecsByProductIds = async ids=>{
    const specs = await customization.listProductSpecsByProductIds(ids)
    await productService.updateProductCategories(branch.id,{parent_category_id:ready.id})
    return specs
  }
  await assert.rejects(consolidateCustomCategories({...services,apply:true,customization:concurrent}),/Membership changed/)
  assert.deepEqual(await prices(moved.id),[{currency_code:'usd',amount:80}])
  assert.equal(await customization.getProductSpecByProductId(moved.id),null)
}
