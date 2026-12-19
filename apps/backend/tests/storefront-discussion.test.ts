import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { GET } from '../src/api/store/legacy/route'
import { database } from '../src/modules/payment-shared/security'

async function discussionFixture(t: TestContext) {
  const pg = new PGlite()
  t.after(()=>pg.close())
  const url = 'postgres://discussion-fixture'
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = url
  t.after(()=>{
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previous
  })
  await pg.exec(`CREATE TABLE product(id text,metadata jsonb,deleted_at timestamptz);
    INSERT INTO product VALUES ('prod_a','{"legacy":{"id":42}}',null),
      ('prod_b','{"legacy":{"id":"43"}}',null),('gone','{"legacy":{"id":"42"}}',now());
    CREATE TABLE d4u_content_record(key text,payload jsonb,deleted_at timestamptz);
    INSERT INTO d4u_content_record VALUES ('product-reviews','{"reviews":[{"id":"gone","product_id":42}]}',now())`)
  const calls = t.mock.method(database(url),'query',(sql,params)=>pg.query(sql,params))
  const listContentRecords = t.mock.fn(async ()=>assert.fail('unnecessary legacy content query'))
  const scope = {resolve:()=>({listContentRecords})}
  async function request(query: Record<string,unknown>) {
    const res:any = {headers:{},setHeader(key,value){this.headers[key]=value},json(data){this.data=data}}
    calls.mock.resetCalls()
    await GET({query,scope} as any,res)
    assert.equal(listContentRecords.mock.callCount(),0)
    assert.equal(calls.mock.callCount(),1)
    const [call] = calls.mock.calls
    if (query.action==='product_reviews') {
      assert.match(String(call.arguments[0]),/key='product-reviews'/)
      assert.doesNotMatch(String(call.arguments[0]),/key='reviews'/)
    }
    return {...res,rows:(await call.result as any).rows}
  }
  async function insert(key:string,reviews:unknown[]) {
    await pg.query('INSERT INTO d4u_content_record VALUES ($1,$2,null)',[key,{reviews}])
  }
  return {pg,request,insert}
}

const privateFields = {reviewer_email:'private@example.test',email:'secret',ip_address:'127.0.0.1'}
const discussion = {action:'product_reviews',product_id:'prod_a'}

test('product discussions fetch only matching public rows in one live SQL read, by either ID',async t=>{
  const {pg,request,insert} = await discussionFixture(t)
  await insert('reviews',[{id:'store',product_id:42}])
  await insert('product-reviews',[
    ...Array.from({length:100},(_,id)=>({id,product_id:43,content:'x'.repeat(4000)})),
    {id:'gone',product_id:'gone'}, {id:'orphan',product_id:'import-only',status:'approved'},
    ...['pending','spam','trash','rejected'].map(status=>({id:status,status,product_id:42})),
  ])
  const empty = await request(discussion)
  assert.deepEqual(empty.rows,[])
  assert.deepEqual(empty.data,{reviews:[],total:0,current_page:1,max_pages:0})
  assert.ok(Buffer.byteLength(JSON.stringify(empty.data)) < 2048)
  const root = {id:1,product_id:42,review_date:'2026-01-01',status:'approved'}
  const child = {id:2,status:'approved',product_id:'prod_a',parent_id:'1',review_date:'2026-01-02'}
  await pg.query(`UPDATE d4u_content_record SET payload=jsonb_build_object('reviews',(payload->'reviews') || $1::jsonb)
    WHERE key='product-reviews' AND deleted_at IS NULL`,[JSON.stringify([{...root,...privateFields},{...child,...privateFields}])])
  for (const product_id of ['prod_a','42','42,prod_a,42']) {
    const {data,rows} = await request({...discussion,product_id})
    assert.deepEqual(rows.map(row=>row.review.id),[1,2])
    assert.deepEqual(data,{reviews:[{...root,children:[{...child,children:[]}]}],total:2,current_page:1,max_pages:1})
  }
  assert.equal((await request({...discussion,product_id:'import-only'})).data.total,1)
  assert.equal((await request({...discussion,product_id:"42' OR true --"})).data.total,0)
  assert.equal((await request({...discussion,product_id:'missing,'.repeat(20)+'42'})).data.total,0)
})

test('root paging preserves replies through depth ten, rating filters and stable date/rating sorts',async t=>{
  const {request,insert} = await discussionFixture(t)
  await insert('product-reviews',[
    {id:'old',status:'approved',product_id:42,rating:5,review_date:'2025'},
    {id:'root',product_id:'42',rating:2,review_date:'2026',status:'approved'},
    {id:'tie',product_id:42,rating:2,review_date:'2026',status:'approved'},
    ...Array.from({length:12},(_,i)=>({id:i+1,status:'approved',parent_id:i || 'root',product_id:'prod_a',rating:3,review_date:'2027'})),
  ])
  const page = async (query={})=>(await request({...discussion,per_page:1,...query})).data
  const first = await page()
  assert.deepEqual([first.total,first.current_page,first.max_pages,first.reviews.length],[15,1,3,1])
  let [node] = first.reviews
  assert.equal(node.id,'root')
  for (let depth=1;depth<=10;depth++) {
    assert.equal(node.children.length,1)
    node=node.children[0]
    assert.equal(node.id,depth)
  }
  assert.deepEqual(node.children,[])
  assert.equal((await page({page:'2'})).reviews[0].id,'tie')
  assert.deepEqual(await page({page:4}),{reviews:[],total:15,current_page:4,max_pages:3})
  assert.equal((await page({sort_by:'rating_desc'})).reviews[0].id,'old')
  assert.deepEqual((await page({sort_by:'rating_asc',per_page:3})).reviews.map(r=>r.id),['root','tie','old'])
  const filtered = await page({rating_filter:'2',per_page:'2'})
  assert.deepEqual([filtered.total,filtered.max_pages,filtered.reviews[0].children],[2,1,[]])
})

test('homepage reviews still select recent public store media with no-store and redact private fields',async t=>{
  const {request,insert} = await discussionFixture(t)
  const recent = {id:'store',media:[{type:'image',url:'photo'}],review_date:'2026',status:'approved'}
  await insert('reviews',[{...recent,...privateFields},{...recent,id:'old',review_date:'2024'},
    {...recent,id:'hidden',status:'pending'},{...recent,id:'text',media:[]}])
  await insert('product-reviews',[{...recent,id:'product',product_id:42}])
  const {data,headers} = await request({action:'reviews',context:'home',per_page:1,page:2})
  assert.deepEqual(headers,{'Cache-Control':'no-store'})
  assert.deepEqual(data,{reviews:[recent],total:1,current_page:1,max_pages:1,per_page:10})
  const regular = await request({action:'reviews',per_page:1})
  assert.deepEqual(regular.data,{reviews:[recent],total:3,current_page:1,max_pages:3})
})
