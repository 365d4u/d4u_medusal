import {test} from 'node:test'
import assert from 'node:assert/strict'
import {activeSale,variantPrice,catalogPresentation,freshDrops,homepageReviews} from '../src/lib/catalog-pricing'
test('sale boundaries, variant overrides and deposits use the source rules',()=>{
 const sale={enabled:true,price:159,total:16,end_ts:2000}
 assert.equal(activeSale(sale,1999999),true)
 assert.equal(activeSale(sale,2000000),false)
 assert.equal(activeSale({...sale,total:0},1000),false)
 assert.equal(variantPrice({title:'brass / deposit',regular_price:100},sale,1000),100)
 assert.equal(variantPrice({regular_price:399},sale,1000),159)
 assert.equal(variantPrice({regular_price:399,sale:{price:189}},sale,1000),189)
 assert.equal(variantPrice({regular_price:399},sale,2000000),399)
})
test('catalog from price excludes deposits and preserves tag display type',()=>{
 const product=catalogPresentation({seckill:{enabled:true,price:159,total:16},tags:[{display_type:'1'}],pricing_variants:[{title:'deposit',regular_price:100},{title:'full-payment',regular_price:399},{title:'full-payment',regular_price:799}]})
 assert.equal(product.price,'159.00');assert.equal(product.regular_price,'799.00');assert.equal(product.tags[0].type,1)
})
test('Fresh Drops filters ancestor categories before its twelve-item limit and sorts by date',()=>{
 const items=Array.from({length:25},(_,i)=>({id:i,created_at:new Date(2026,0,i+1).toISOString(),category_slugs:i>12?['ready-to-ship','pendants']:[]}))
 assert.deepEqual(freshDrops(items).map(p=>p.id),Array.from({length:12},(_,i)=>12-i))
 assert.deepEqual(freshDrops(items.map(p=>({...p,fresh_drops_weight:p.id===0?20:0}))).slice(0,2).map(p=>p.id),[0,12])
})
test('homepage testimonials sample eligible media reviews since 2025, without mutating the review list',()=>{
 const items=Array.from({length:20},(_,id)=>({id,review_date:id<2?'2024-01-01':'2026-01-01',media:id<4?[]:[{type:'video',url:'https://example.com/video.mp4'}]}))
 const before=JSON.stringify(items),result=homepageReviews(items,()=>.5)
 assert.equal(result.length,10);assert.ok(result.every(x=>x.id>=4));assert.equal(new Set(result.map(x=>x.id)).size,10);assert.equal(JSON.stringify(items),before)
})
