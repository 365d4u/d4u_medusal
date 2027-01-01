import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { S3Client } from '@aws-sdk/client-s3'
import { sign } from 'jsonwebtoken'
import middlewares from '../src/api/middlewares'
import { POST as feedback } from '../src/api/store/feedback/route'
import { POST as upload } from '../src/api/store/review-media/route'
import { POST as video } from '../src/api/store/review-video-upload/route'
import { GET as legacy } from '../src/api/store/legacy/route'
import { GET as adminGet, POST as adminSave } from '../src/api/admin/store-management/[section]/route'
import { database } from '../src/modules/payment-shared/security'
import { Migration20261215150000 } from '../src/modules/legacy-content/migrations/Migration20261215150000'
import { contentRecord } from '../src/lib/store-management'
import { reviewBuckets } from '../src/lib/storefront-catalog-reads'
import { accountLimiter, sharedAccountLimiter } from '../src/lib/account-rate-limit'

const customer = (actor_id:string) => ({actor_type:'customer',actor_id})
const review = {type:'review',content:'Very nice',rating:5}
const question = {type:'product_review',content:'What size?',product_id:'prod'}
const image = Buffer.from([255,216,255,0,0,0,0,0,0,0,0,0])

function response() {
  return {
    code:200, data:undefined as any, headers:{} as Record<string,string>,
    status(code:number) { this.code=code; return this },
    json(data:unknown) { this.data=data; return this },
    setHeader(key:string,value:string) { this.headers[key]=value },
  }
}

async function call(handler: (req:any,res:any)=>unknown, req:object) {
  const res = response()
  await handler(req,res)
  return res
}

test('optional feedback auth keeps product discussions, default videos and the binary relay customer-only',async t=>{
  const {reads,connects} = await fixture(t)
  const jwtSecret = 'feedback-test-only'
  const scope = {resolve:()=>({projectConfig:{http:{jwtSecret}},debug(){}})}
  const actor = customer('c1')
  for (const path of ['/store/feedback','/store/review-media','/store/review-video-upload']) {
    const route = middlewares.routes?.find(r=>r.matcher===path)
    assert.deepEqual(route?.methods,['POST'])
    const authenticate = route?.middlewares?.[0] as Function
    for (const authorization of [undefined,'Bearer invalid','Bearer '+sign({...actor,exp:1},jwtSecret),
      'Bearer '+sign({actor_type:'user',actor_id:'staff'},jwtSecret)]) {
      const res = response()
      const req = {headers:{authorization},scope,body:review}
      let passed = false
      await authenticate(req,res,()=>{ passed=true })
      if (path==='/store/feedback' && authorization === undefined) {
        assert.ok(passed)
        assert.equal((await call(feedback,{...req,body:review})).code,400)
        for (const body of [question,{...question,scope:'store_review',company:'bot'},{type:'invalid'},{}]) {
          assert.equal((await call(feedback,{...req,body})).code,401)
        }
      } else {
        assert.equal(passed,false)
        assert.equal(res.code,401)
      }
    }
    for (const input of [{headers:{authorization:'Bearer '+sign(actor,jwtSecret)}},{session:{auth_context:actor}}]) {
      const req:any = {...input,scope}
      let passed = false
      await authenticate(req,response(),()=>{ passed=true })
      assert.ok(passed)
      assert.equal(req.auth_context.actor_id,'c1')
    }
    const mfa = response()
    await authenticate({headers:{authorization:'Bearer '+sign({...actor,mfa_enabled:true},jwtSecret)},scope},
      mfa,()=>assert.fail('incomplete MFA'))
    assert.equal(mfa.code,401)
  }
  assert.equal(reads.mock.callCount(),0)
  assert.equal(connects.mock.callCount(),0)
})

async function fixture(t: TestContext) {
  const before = process.env
  const url = 'postgres://feedback-fixture'
  process.env = {...before,DATABASE_URL:url,BUSINESS_ENVIRONMENT:'test',MEDUSA_MEDIA_PROVIDER:'r2'}
  t.after(()=>{ process.env=before })
  const pg = new PGlite()
  t.after(()=>pg.close())
  await pg.exec(`
    CREATE TABLE customer(id text,email text,first_name text,last_name text,deleted_at timestamptz);
    INSERT INTO customer VALUES ('c1','owner@example.com',' Ann ',' Lee ',null),
      ('c2','other@example.com',null,null,null),('gone','gone@example.com','Gone',null,now()),
      ('bad','invalid','Bad',null,null),('limited','limited@example.com','Tester',null,null);
    CREATE TABLE product(id text,metadata jsonb,status text,deleted_at timestamptz,title text,handle text,thumbnail text);
    INSERT INTO product VALUES ('prod','{"legacy":{"id":42}}','published',null);
    CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,
      created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
    CREATE UNIQUE INDEX active_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1';`)
  const db = database(url)
  const query = (sql,params)=>pg.query(sql,params)
  const reads = t.mock.method(db,'query',query)
  const connects = t.mock.method(db,'connect',async()=>({query,release(){}}))
  return {pg,db,reads,connects}
}

const submit = (body:object,id='c1')=>call(feedback,{body,auth_context:customer(id)})
const admin = async (section:string,body?:object,query:object={})=>
  (await call(body ? adminSave : adminGet,{params:{section},query,body,staff_grant:{enabled:true,super_admin:true},auth_context:{actor_id:'staff'}})).data
const list = async (section:string)=>(await call(legacy,{
  query:section==='reviews' ? {action:'reviews'} : {action:'product_reviews',product_id:'prod'},
  scope:{resolve:()=>({})},
})).data

test('handlers reject unauthorized discussions, invalid actors and unscoped media before accessing DB or files',async t=>{
  const {reads,connects} = await fixture(t)
  const send = t.mock.method(S3Client.prototype,'send',async()=>assert.fail('R2 access'))
  const resolve = t.mock.fn(()=>assert.fail('file module access'))
  for (const auth_context of [undefined,customer(''),{actor_type:'user',actor_id:'staff'}]) {
    const req = {auth_context,scope:{resolve}}
    assert.equal((await call(feedback,{...req,body:review})).code,auth_context ? 401 : 400)
    for (const body of [question,{...question,scope:'store_review',parent_id:'123'},{type:'invalid'},{},{type:['newsletter']},undefined]) {
      assert.equal((await call(feedback,{...req,body})).code,401)
    }
    assert.equal((await call(upload,{...req,body:image})).code,401)
    for (const action of ['prepare','complete']) {
      assert.equal((await call(video,{...req,body:{action,bytes:100}})).code,401)
    }
  }
  for (const fn of [reads,connects,resolve,send]) assert.equal(fn.mock.callCount(),0)
})

const guestReview = {...review,email:'  Guest+One@Example.com ',name:'  Ada  '}
const guest = (body:object,ip='192.0.2.120')=>call(feedback,{body,headers:{},socket:{remoteAddress:ip}})

test('guest reviews stay private until approval, with the same moderation queue even when auto-approval is on',async t=>{
  const {pg} = await fixture(t)
  await admin('reviews',{action:'settings',settings:{revision:0,require_approval:false,blocked_words:['banned']}})
  const ip = '192.0.2.121'
  const url = 'https://img.3654u.top/test_c365/medusa/review-11111111-1111-4111-8111-111111111111-01K5HAXGE5E8RXRDA0E07DW96K.'
  const media = [{type:'image',url:url+'png'},{type:'video',url:url+'mp4'}]
  const sent = await guest({...guestReview,company:'',status:'approved',requires_approval:false,customer_id:'c1',
    ip_address:ip,media:media.map(m=>({...m,email:guestReview.email,ip}))},ip)
  assert.equal(sent.code,200)
  const id = sent.data.review_id
  assert.ok(id)
  assert.deepEqual(sent.data,{success:true,review_id:id,status:'pending',requires_approval:true})
  const audit = 'review-private:reviews:'+id
  const expected = {review_id:id,email:'guest+one@example.com',customer_id:null,submission_mode:'guest'}
  assert.deepEqual(await contentRecord(audit),expected)
  const stored = await contentRecord('reviews')
  assert.equal(stored.reviews[0].reviewer_name,'Ada')
  assert.equal(stored.reviews[0].review_kind,'store-reviews')
  assert.equal(stored.reviews[0].status,'pending')
  assert.deepEqual(stored.reviews[0].media,media)
  assert.doesNotMatch(JSON.stringify(stored),/example\.com|email|customer_id|submission_mode|ip_address|192\.0\.2\./i)
  assert.equal((await list('reviews')).total,0)
  for (const status of ['approved','spam','trash']) {
    const queue = await admin('reviews',undefined,{q:id})
    assert.equal(queue.count,1)
    assert.equal(queue.reviews[0].email,expected.email)
    const result = await admin('reviews',{revision:queue.revision,review:{...queue.reviews[0],status,email:'changed@example.com'}})
    assert.equal(result.success,true)
    assert.deepEqual(await contentRecord(audit),expected)
    const published = await list('reviews')
    assert.equal(published.total,status==='approved' ? 1 : 0)
    assert.doesNotMatch(JSON.stringify(published),/email|example\.com|customer_id|submission_mode|192\.0\.2\./i)
  }
  // A logged-in customer cannot switch identity or bypass their own quota via guest fields.
  await pg.query("INSERT INTO customer VALUES ('member','known@example.com','Member',null,null)")
  const member = await submit({...guestReview,company:'bot',submission_mode:'guest'},'member')
  assert.equal(member.data.status,'approved')
  assert.equal(member.data.requires_approval,false)
  assert.deepEqual(await contentRecord('review-private:reviews:'+member.data.review_id),
    {review_id:member.data.review_id,email:'known@example.com',customer_id:'member'})
})

test('admin replies stay in product threads and need no customer ID on a historic comment',async t=>{
  const {pg} = await fixture(t)
  const section = 'product-reviews'
  const root = {id:'previous',reviewer_name:'Visitor',content:'Any other sizes?',product_id:'prod',status:'approved'}
  await admin(section,{revision:0,review:root})
  const identity = {review_id:root.id,customer_id:null,email:'historic@example.com'}
  await pg.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$1,$2)',
    ['review-private:product-reviews:'+root.id,identity])
  const queue = await admin(section)
  assert.equal(queue.reviews[0].email,identity.email)
  const result = await admin(section,{revision:queue.revision,review:{
    reviewer_name:'Store',content:'Yes',product_id:'prod',parent_id:root.id,status:'approved',rating:null,
  }})
  assert.equal(result.success,true)
  const published = await list(section)
  assert.equal(published.reviews[0].children[0].content,'Yes')
  assert.doesNotMatch(JSON.stringify(published),/email|customer_id|example\.com/)
  assert.equal((await list('reviews')).total,0)
})

test('guest honeypot silently succeeds and invalid input is rejected before any database access',async t=>{
  const {reads,connects} = await fixture(t)
  for (const company of ['bot','a'.repeat(200)]) {
    const result = await guest({type:'review',company})
    assert.equal(result.code,200)
    assert.deepEqual(result.data,{success:true,review_id:null,status:'pending',requires_approval:true})
  }
  const invalid = {
    company:[null,123,'x'.repeat(201)],
    name:[undefined,'  ','x'.repeat(101),'<Ada>','A\u0085da','Ada\n',{}],
    email:[undefined,'','test','test@example','x@@example.com','a..b@example.org','x@-example.org','x@example.c',
      'name <user@example.com>','bad\n@example.com','a'.repeat(65)+'@x.com','a@'+'b'.repeat(64)+'.com',[]],
    rating:[undefined,null,'5',true,0,1.5,6,[1]],
    content:[undefined,' a ','x'.repeat(5001),'a\u0000bc',[]],
    media:[null,{},[null],[{type:'image',url:'https://example.com/x.png'}],Array(6).fill({})],
  }
  for (const [field,values] of Object.entries(invalid)) {
    for (const value of values) assert.equal((await guest({...guestReview,[field]:value})).code,400,field)
  }
  assert.equal(reads.mock.callCount(),0)
  assert.equal(connects.mock.callCount(),0)
  const boundary = 'a'.repeat(64)+'@'+'b'.repeat(63)+'.'+'c'.repeat(63)+'.'+'d'.repeat(61)
  assert.equal(boundary.length,254)
  assert.equal((await guest({...guestReview,email:boundary+'a'})).code,400)
  assert.equal((await guest({...guestReview,email:' '+boundary+' ',name:'T'.repeat(100),content:'A'.repeat(5000)})).code,200)
})

test('guest reviews enforce configured blocked words in the name, message and normalized email',async t=>{
  await fixture(t)
  await admin('reviews',{action:'settings',settings:{revision:0,require_approval:false,blocked_words:['forbidden']}})
  for (const fields of [{name:'FORBIDDEN'},{content:'Forbidden'},{email:'Forbidden@example.com'}]) {
    const result = await guest({...guestReview,email:'policy@example.com',...fields},'192.0.2.123')
    assert.equal(result.code,400)
    assert.match(result.data.message,/revise/)
  }
  assert.equal((await admin('reviews')).count,0)
})

test('guest IP and normalized email quotas are independent of each other and of customer and newsletter traffic',async t=>{
  const {connects,pg} = await fixture(t)
  const ip = '192.0.2.124'
  const email = 'limited@example.com'
  for (let i=0;i<3;i++) assert.equal((await guest({...guestReview,email:i+'@example.com'},ip)).code,200)
  const ipBlocked = await guest({...guestReview,email},ip)
  for (let i=0;i<2;i++) assert.equal((await guest({...guestReview,email},'192.0.2.'+(125+i))).code,200)
  const emailBlocked = await guest({...guestReview,email:' LIMITED@EXAMPLE.COM '},'192.0.2.127')
  for (const result of [ipBlocked,emailBlocked]) {
    assert.equal(result.code,429)
    assert.deepEqual(result.data,{code:'RATE_LIMITED',message:'Too many submissions. Please wait and try again.'})
    const seconds = Number(result.headers['Retry-After'])
    assert.ok(seconds>0 && seconds<=(result===ipBlocked ? 600 : 3600))
  }
  assert.equal(connects.mock.callCount(),5)
  assert.equal((await guest({type:'newsletter',email},ip)).code,200)
  await pg.query("INSERT INTO customer VALUES ('quota-member',$1,'Tester',null,null)",[email])
  assert.equal((await call(feedback,{body:review,auth_context:customer('quota-member'),headers:{},socket:{remoteAddress:ip}})).code,200)
})

test('customer must be active with a usable email and either a supplied or account name',async t=>{
  const {connects} = await fixture(t)
  for (const id of ['gone','missing']) assert.equal((await submit(review,id)).code,401)
  assert.equal((await submit({type:'invalid'},'gone')).code,401)
  assert.equal((await submit({},'missing')).code,401)
  assert.equal((await submit({...review,email:'victim@example.com'},'bad')).code,400)
  assert.equal((await submit(review,'c2')).code,400)
  assert.equal(connects.mock.callCount(),0)
  assert.equal((await submit({...review,name:'  Visitor  '},'c2')).code,200)
  assert.equal((await contentRecord('reviews')).reviews[0].reviewer_name,'Visitor')
})

test('private identity survives admin approval, only approved rows and ratings reach guests',async t=>{
  const {db} = await fixture(t)
  for (const [section,body,name] of [
    ['reviews',{...review,email:'victim@example.com',name:'  Ada  '},'Ada'],
    ['product-reviews',{...question,rating:4,name:' '},'Ann Lee'],
  ] as const) {
    const result = await submit({...body,customer_id:'c2',status:'approved',requires_approval:false})
    assert.equal(result.code,200)
    const id = result.data.review_id
    assert.ok(id)
    assert.deepEqual(result.data,{success:true,review_id:id,status:'pending',requires_approval:true})
    const audit = 'review-private:'+section+':'+id
    const expected = {email:'owner@example.com',customer_id:'c1',review_id:id}
    assert.deepEqual(await contentRecord(audit),expected)
    const [stored] = (await contentRecord(section)).reviews
    assert.equal(stored.reviewer_name,name)
    assert.equal(stored.status,'pending')
    assert.ok(!('email' in stored || 'customer_id' in stored))
    assert.equal((await list(section)).total,0)
    assert.deepEqual(await reviewBuckets(db,['42']),[])
    const queue = await admin(section,undefined,{status:'pending'})
    assert.equal(queue.count,1)
    assert.equal(queue.reviews[0].email,expected.email)
    await admin(section,{revision:queue.revision,review:{...queue.reviews[0],status:'approved',email:'changed@example.com'}})
    assert.deepEqual(await contentRecord(audit),expected)
    const published = await list(section)
    assert.equal(published.total,1)
    assert.equal(published.reviews[0].id,id)
    assert.equal(published.reviews[0].status,'approved')
    assert.doesNotMatch(JSON.stringify(published),/email|customer_id|example\.com/)
    assert.equal((await admin(section,undefined,{status:'pending'})).count,0)
  }
  assert.deepEqual(await reviewBuckets(db,['42']),[{product_id:'42',rating:4,n:1}])
  const pending = await submit(question)
  assert.equal(pending.data.status,'pending')
  await assert.rejects(submit({...question,parent_id:pending.data.review_id}),/Reply target is unavailable/)
  const [approved] = (await list('product-reviews')).reviews
  const reply = await submit({...question,parent_id:approved.id,rating:5})
  assert.equal(reply.data.status,'pending')
  assert.equal((await contentRecord('product-reviews')).reviews[0].rating,null)
  assert.equal((await list('product-reviews')).total,1)
  assert.deepEqual(await reviewBuckets(db,['42']),[{product_id:'42',rating:4,n:1}])
})

test('guest newsletter subscriptions use normalized form email and a separate 10 per IP quota',async t=>{
  const {pg,reads,connects} = await fixture(t)
  const subscribe = (email:unknown,ip='192.0.2.20',auth_context?:ReturnType<typeof customer>)=>
    call(feedback,{body:{type:'newsletter',email},headers:{},socket:{remoteAddress:ip},auth_context})
  const first = await subscribe('  Guest@Example.com ')
  assert.equal(first.code,200)
  assert.deepEqual(first.data,{success:true})
  for (let i=1;i<10;i++) assert.equal((await subscribe('guest@example.com')).code,200)
  const blocked = await subscribe('blocked@example.com')
  assert.equal(blocked.code,429)
  const retry = Number(blocked.headers['Retry-After'])
  assert.ok(retry>0 && retry<=600)
  assert.equal(reads.mock.callCount(),10)
  for (const email of [undefined,'invalid','a@@example.com',['guest@example.com']]) {
    assert.equal((await subscribe(email,'192.0.2.21')).code,400)
  }
  assert.equal((await subscribe('another@example.com','192.0.2.21')).code,200)
  assert.equal(connects.mock.callCount(),0)
  const {rows} = await pg.query("SELECT payload->>'email' AS email FROM d4u_content_record ORDER BY email")
  assert.deepEqual(rows,[{email:'another@example.com'},{email:'guest@example.com'}])

  // Even a signed-in subscription must neither use the account email nor charge feedback quota.
  await pg.exec("INSERT INTO customer VALUES ('subscriber','owner@example.com','Tester',null,null)")
  for (let i=0;i<10;i++) {
    assert.equal((await subscribe('selected@example.com','192.0.2.22',customer('subscriber'))).code,200)
  }
  assert.equal((await pg.query("SELECT key FROM d4u_content_record WHERE payload->>'email'='selected@example.com'")).rows.length,1)
  for (let i=0;i<5;i++) assert.equal((await submit(review,'subscriber')).code,200)
  assert.equal((await submit(review,'subscriber')).code,429)
})

test('settings are independent and both sections enforce defaults and custom blocked words',async t=>{
  const {pg} = await fixture(t)
  for (const [section,body,id] of [['reviews',review,'store'],['product-reviews',question,'product']] as const) {
    await pg.query('INSERT INTO customer VALUES ($1,$2,$3,null,null)',[id,id+'@example.com','Tester'])
    const {settings} = await admin(section,undefined,{settings:'true'})
    assert.equal(settings.require_approval,true)
    assert.ok(settings.blocked_words.includes('spam'))
    assert.equal((await submit({...body,content:'SPAM'},id)).code,400)
    const custom = {...settings,require_approval:false,blocked_words:['  Banned ','banned','']}
    await admin(section,{action:'settings',settings:custom})
    const saved = await admin(section,undefined,{settings:'true'})
    assert.deepEqual(saved.settings,{revision:1,require_approval:false,blocked_words:['banned']})
    assert.equal((await submit({...body,content:'BANNED'},id)).code,400)
    const result = await submit({...body,email:'invalid'},id)
    assert.equal(result.data.status,'approved')
    assert.equal(result.data.requires_approval,false)
    const publicList = await list(section)
    assert.equal(publicList.total,1)
    if (section==='product-reviews') assert.equal(publicList.reviews[0].rating,null)
  }
})

test('public reads require approved, migration preserves only formerly published legacy rows',async t=>{
  const {pg,db} = await fixture(t)
  const statuses = [undefined,null,false,0,'','approved','pending','spam','trash','rejected']
  const reviews = statuses.map((status,id)=>({status,id,product_id:'42',rating:5,customer_id:'private'}))
  for (const section of ['reviews','product-reviews']) {
    await pg.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$1,$2)',[section,{reviews,revision:7}])
    assert.equal((await list(section)).total,1)
  }
  assert.deepEqual(await reviewBuckets(db,['42']),[{product_id:'42',rating:5,n:1}])
  const migration = new Migration20261215150000(null!,null!)
  await migration.up()
  for (const sql of migration.getQueries()) await pg.query(String(sql))
  for (const section of ['reviews','product-reviews']) {
    const result = await list(section)
    assert.deepEqual(result.reviews.map(r=>r.id),[0,1,2,3,4,5])
    assert.ok(result.reviews.every(r=>r.status==='approved' && !('customer_id' in r)))
    const stored = await contentRecord(section)
    assert.equal(stored.revision,7)
    assert.deepEqual(stored.reviews.slice(6),reviews.slice(6))
  }
  assert.deepEqual(await reviewBuckets(db,['42']),[{product_id:'42',rating:5,n:6}])
})

test('customer limits reject before writes and share binary/video preparation quota',async t=>{
  const {connects} = await fixture(t)
  for (let i=0;i<5;i++) assert.equal((await submit(review,'limited')).code,200)
  const blocked = await submit(question,'limited')
  assert.equal(blocked.code,429)
  assert.ok(Number(blocked.headers['Retry-After'])>0)
  assert.equal(connects.mock.callCount(),5)
  assert.equal((await submit({...review,name:'Someone'},'c2')).code,200)
  const createFiles = t.mock.fn(async()=>({url:'image.jpg'}))
  process.env.MEDUSA_MEDIA_PROVIDER = 'local'
  process.env.NODE_ENV = 'test'
  const req = {scope:{resolve:()=>({createFiles})},headers:{},body:image,auth_context:customer('limited')}
  for (let i=0;i<25;i++) assert.equal((await call(upload,req)).code,200)
  for (const result of [await call(upload,req),await call(video,{...req,body:{action:'prepare',bytes:100}})]) {
    assert.equal(result.code,429)
    assert.ok(Number(result.headers['Retry-After'])>0)
  }
  assert.equal(createFiles.mock.callCount(),25)
  const complete = {...req,body:{action:'complete',receipt:'invalid'}}
  for (let i=0;i<25;i++) assert.equal((await call(video,complete)).code,400)
  assert.equal((await call(video,complete)).code,429)
})

test('fixed windows charge atomically, expire independently and pass per-key TTLs to Redis',async()=>{
  let time = 0
  const limit = accountLimiter(2,()=>time)
  const submit = ()=>limit([['short',5,600000],['hour',15,3600000]])
  for (let window=0;window<3;window++) {
    for (let i=0;i<5;i++) submit()
    assert.throws(submit,{status:429,retryAfter:window===2 ? 2400 : 600})
    time+=600000
  }
  assert.throws(submit,{status:429,retryAfter:1800})
  time=3600000
  submit()
  let args:string[]=[]
  const remote = sharedAccountLimiter(async (_script,n,...values)=>{
    args=values.slice(n)
    return 120001
  })
  await assert.rejects(remote([['short',5,600000],['hour',15,3600000]]),{status:429,retryAfter:121})
  assert.deepEqual(args,['5','15','600000','3600000'])
})

test('delegated moderators can edit and reply only within their section, including policy and imports',async t=>{
  await fixture(t)
  const write = (section:string,page:string,body:object) => call(adminSave,{
    params:{section},auth_context:{actor_id:'employee'},staff_grant:{enabled:true,super_admin:false,pages:[page]},body,
  })
  for (const section of ['reviews','product-reviews']) {
    const other=section==='reviews'?'product-reviews':'reviews'
    const root={id:'root',product_id:'prod',content:'Question',reviewer_name:'Customer',rating:5,status:'pending'}
    await admin(section,{revision:0,review:root})
    const settings={action:'settings',settings:{revision:0,require_approval:true,blocked_words:['spam']}}
    assert.equal((await write(section,other,settings)).code,403)
    assert.equal((await write(section,section,settings)).data.settings.revision,1)
    const imported={action:'import',revision:1,reviews:[{...root,id:'removed',status:'trash'}]}
    assert.equal((await write(section,other,imported)).code,403)
    assert.equal((await write(section,section,imported)).data.revision,2)
    const moderate={revision:2,review:{...root,status:'approved',content:'Edited',store_reply:'Thank you'}}
    assert.equal((await write(section,other,moderate)).code,403)
    assert.equal((await write(section,section,moderate)).data.success,true)
    const published=(await list(section)).reviews[0]
    assert.equal(published.rating,5)
    if(section==='reviews'){
      assert.equal(published.store_reply,'Thank you')
      assert.equal(published.content,'Edited')
      assert.equal((await write(section,section,{revision:3,review:{...root,status:'spam'}})).code,200)
      assert.equal((await list(section)).total,0)
      assert.equal((await write(section,section,{revision:4,review:{...root,status:'approved'}})).code,200)
      assert.equal((await list(section)).reviews[0].store_reply,'Thank you')
    }else{
      assert.equal(published.content,'Edited')
      const reply={reviewer_name:'Store',parent_id:'root',product_id:'prod',content:'Answer'}
      assert.equal((await write(section,section,{revision:3,review:reply})).data.success,true)
      assert.equal((await list(section)).reviews[0].children[0].content,'Answer')
    }
  }
})
