import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { listWooMobileProducts, wooProductIdSql } from '../src/compat/woo-mobile/products'

test('the Woo product include request returns the published products with the exact leaderboard IDs, prices and images', async () => {
  const db = new PGlite()
  const native = 'prod_new'
  const newId = 2**48 + parseInt(createHash('md5').update(native).digest('hex').slice(0,12),16)
  const calls:string[][] = []
  const graph = {
    async graph(request:any) {
      assert.equal(request.filters.status,'published')
      assert.equal(request.pagination.take,request.filters.id.length)
      calls.push(request.filters.id)
      return {data: request.filters.id.slice().reverse().map((id:string)=>({
        id, title:id===native?'Sapphire':'Amber', handle:id, description:'Gold', created_at:'2026-01-03T00:00:00Z',
        updated_at:'2026-01-05T00:00:00Z', thumbnail:'https://example.org/thumbnail.jpg',
        images:[{id:'image',url:'https://example.org/second.jpg',rank:0}],
        variants:[{id:id+'variant',sku:'S-1',manage_inventory:false,allow_backorder:false,
          calculated_price:{calculated_amount:19.95, original_amount:25}}],
      }))}
    },
  }
  const list = (query:Record<string,unknown>) => listWooMobileProducts({resolve:()=>graph}, query,'https://example.org',db)
  try {
    await db.exec(`CREATE TABLE product(id text PRIMARY KEY,title text,status text,metadata jsonb,deleted_at timestamptz);
      CREATE TABLE d4u_content_record(key text,payload jsonb,deleted_at timestamptz);
      INSERT INTO d4u_content_record VALUES ('store','{"region_id":"reg","sales_channel_id":"sc"}',NULL);
      INSERT INTO product VALUES ('prod_migrated','Amber','published','{"legacy_id":"invalid","legacy":{"id":"123"}}',NULL),
        ('prod_new','Sapphire','published','{"legacy_id":"123456789012345678901234567890"}',NULL),
        ('prod_draft','Private','draft','{"legacy_id":501}',NULL),
        ('prod_deleted','Removed','published','{"legacy_id":502}',now());`)
    assert.throws(()=>wooProductIdSql('p, sensitive'),/alias/)
    const results=await list({include:[newId,501,123,502].join(',')})
    assert.equal(results.total,2)
    assert.deepEqual(results.products.map(p=>p.id),[newId,123])
    assert.deepEqual(calls[0],[native,'prod_migrated'])
    const product=results.products[0]
    assert.equal(product.name,'Sapphire')
    assert.deepEqual([product.price,product.regular_price,product.sale_price,product.stock_status],['19.95','25.00','19.95','instock'])
    assert.equal(product.images[0].src,'https://example.org/thumbnail.jpg')
    assert.equal(product.images[1].src,'https://example.org/second.jpg')
    assert.ok(Number.isSafeInteger(product.images[0].id))
    assert.equal((product as any).metadata,undefined)
    const page=await list({page:2,per_page:1})
    assert.deepEqual([page.total,page.pages,page.products.map(p=>p.id)],[2,2,[newId]])
    const missing=await list({include:'501,502'})
    assert.deepEqual(missing,{products:[],total:0,pages:0})
    await assert.rejects(list({include:'123,bad-id'}),{code:'rest_invalid_param'})
    await db.exec("INSERT INTO product VALUES ('another','Another','published','{\"legacy_id\":123}',NULL)")
    await assert.rejects(list({include:'123'}),{code:'woocommerce_product_id_conflict'})
  } finally { await db.close() }
})
