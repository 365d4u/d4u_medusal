import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { checkoutFixture } from './storefront-fixture'
import { invoicePayPath } from '../src/lib/invoices'
import PayPal from '../src/modules/paypal/service'
import Ocean, { OceanApplePayProvider } from '../src/modules/oceanpayment/service'
import { database,seal,sha256,storefrontReturnToken } from '../src/modules/payment-shared/security'
import { open } from '../src/modules/customer-account/cipher'
import { completeAttempt,readAttempt } from '../src/modules/storefront-checkout/attempts'
import expire from '../src/jobs/storefront-checkout-expiry'

test('the three native providers bind the new return profile to a saved session, preserve default URLs and seal actions',async t=>{
  const {pg}=await checkoutFixture();t.after(()=>pg.close())
  const url='postgres://profile-fixture',secret='fixture-secret'
  process.env.CUSTOM_STOREFRONT_URL='http://localhost:3001'
  t.mock.method(database(url),'query',async(q:string,args?:any[])=>q.includes('SELECT i.quantity')?{rows:[]}:pg.query(q,args))
  const options:any={storefront_url:'https://old.test',backend_url:'https://backend.test',database_url:url,session_secret:secret,
    environment:'sandbox',account:'fixture',terminal:'fixture',secure_code:'fixture',client_id:'fixture',client_secret:'fixture',webhook_id:'fixture'}
  for(const [i,Provider] of [PayPal,Ocean,OceanApplePayProvider].entries()){
    const provider_id=['pp_paypal_paypal','pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment'][i]
    const provider=new Provider({},options)
    const id='payses_'+i,ref='chk_'+randomBytes(32).toString('base64url')
    await pg.query(`INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,cart_id,cart_revision,
      provider_id,return_profile,payment_collection_id,amount_major,currency_code,state,expires_at)
      VALUES($1,$2,'hash',$1,'fp','cart','rev',$3,'next_storefront','pc','10.00','usd','initiating',now()+interval '15 minutes')`,[id,ref,provider_id])
    await pg.query("INSERT INTO payment_session VALUES($1,'pc',$2,'pending','{}',null)",[id,provider_id])
    const binding={attempt_ref:ref,payment_collection_id:'pc',provider_id}
    const profile={...binding,return_profile:'next_storefront',profile_proof:seal(binding,secret)}
    const input:any={amount:'10',currency_code:'usd',data:{session_id:id,billing_address:{first_name:'Test',last_name:'Buyer',phone:'+12065552345',address_1:'Street',city:'Seattle',province:'WA',postal_code:'98101',country_code:'us'},ip_address:'127.0.0.1',email:'local@example.test'}}
    const rt=storefrontReturnToken(ref,secret)
    await pg.query('UPDATE d4u_storefront_checkout_attempt SET return_token_hash=$1 WHERE id=$2',[sha256(rt),id])
    const callback='http://localhost:3001/checkout/callback?target=storefront&ref='+ref+'&rt='+rt
    let paths:any,approvalUrl='https://www.sandbox.paypal.com/confirm'
    if(Provider===PayPal)t.mock.method(provider as any,'request',async(_route,_method,body)=>{
      paths=body.payment_source.paypal.experience_context
      return {id:'paypal',links:[{rel:'approve',href:approvalUrl}]}
    })
    const old=await provider.initiatePayment(input)
    if(Provider===PayPal) assert.deepEqual([paths.return_url,paths.cancel_url],['https://old.test/payment/return/','https://old.test/checkout/'])
    else assert.equal((old.data?.fields as any).backUrl,'https://old.test/checkout/')
    const invoicePath = invoicePayPath({display_id:200005,token:'a'.repeat(64)})
    const invoice = await provider.initiatePayment({...input,data:{...input.data,
      return_path:invoicePath+'?payment_return=1',cancel_path:invoicePath,back_path:invoicePath}})
    const invoiceUrl = options.storefront_url + invoicePath
    if (Provider === PayPal) assert.deepEqual([paths.return_url,paths.cancel_url],[invoiceUrl+'?payment_return=1',invoiceUrl])
    else assert.equal((invoice.data?.fields as any).backUrl,invoiceUrl)
    const initiated=await provider.initiatePayment({...input,data:{...input.data,...profile,origin:'https://foreign.test'}})
    assert.equal(JSON.stringify(initiated).includes(rt),false)
    const saved=(await pg.query<any>('SELECT * FROM d4u_storefront_checkout_attempt WHERE id=$1',[id])).rows[0]
    const action=open<any>(secret,'storefront-action:'+ref,saved.action_ciphertext)
    if(Provider===PayPal) {
      assert.equal(action.kind,'paypal_redirect')
      assert.deepEqual([paths.return_url,paths.cancel_url],[callback,'http://localhost:3001/checkout?cancelled=1'])
      approvalUrl='https://www.sandbox.paypal.com:8443/confirm'
      await assert.rejects(provider.initiatePayment({...input,data:{...input.data,...profile}}),/Invalid PayPal approval URL/)
    }else{
      assert.equal(action.method,i===1?'Credit Card':'ApplePay');assert.equal(action.sandbox,true)
      assert.equal(action.fields.backUrl,callback);assert.equal(action.fields.noticeUrl,'https://backend.test/webhooks/oceanpayment')
      assert.equal(action.fields.order_number,id)
      assert.equal(saved.gateway_binding.binding.order_number,action.fields.order_number)
    }
  }
})
test('only authoritative declines or voids release holds; expired Ocean payment can still be reported as captured',async t=>{
  const {pg,work}=await checkoutFixture();t.after(()=>pg.close())
  await pg.exec('ALTER TABLE d4u_content_record ADD updated_at timestamptz DEFAULT now(), ADD created_at timestamptz DEFAULT now()')
  const url='postgres://terminal-fixture'
  process.env.DATABASE_URL=url
  t.mock.method(database(url),'query',pg.query.bind(pg))
  const capability=randomBytes(32).toString('base64url'),caller={capability,channels:['channel'],ip:'127.0.0.1'}
  const native:any={order:async()=>undefined,paypalEvidence:async()=>'cancelled',finish:()=>assert.fail()}
  for(const [i,state] of ['declined','cancelled','expired'].entries()) {
    const id='session'+i,ref='ref'+i,provider=i===1?'pp_paypal_paypal':'pp_oceanpayment_oceanpayment'
    await pg.query(`INSERT INTO d4u_storefront_checkout_attempt(id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,cart_id,cart_revision,
      provider_id,return_profile,payment_collection_id,payment_session_id,amount_major,currency_code,state,expires_at)
      VALUES($1,$2,$3,$1,'fp','cart','rev',$4,'next_storefront','pc',$1,'10.00','usd','awaiting_provider',now()-interval '1 second')`,[id,ref,sha256(capability),provider])
    const binding={session_id:id,attempt_ref:ref,order_id:'ORDER',amount:'10.00',currency:'USD'}
    const data=i===1 ? {binding,seal:seal(binding,'secret')} : {binding:{session_id:id}}
    await pg.query("INSERT INTO payment_session VALUES($1,'pc',$2,'pending',$3,null)",[id,provider,JSON.stringify(data)])
    await pg.query("INSERT INTO d4u_catalog_sale_hold(id,product_id,variant_id,sale_version,cart_id,attempt_id,quantity,status,expires_at) VALUES($1,'prod','var','v','cart',$1,1,'held',now()-interval '1 second')",[id])
    if(i===0) await pg.query("INSERT INTO d4u_content_record VALUES($1,$2,$3,null)",[id,'ocean-receipt:'+id,JSON.stringify({payment_status:'0'})])
    if(i===2) await expire({} as any)
    assert.equal((await completeAttempt(work,native,ref,caller,'secret')).state,state)
    assert.equal((await pg.query<any>('SELECT status FROM d4u_catalog_sale_hold WHERE id=$1',[id])).rows[0].status,i===2?'expired':'released')
    if(i===2) {
      await pg.query("INSERT INTO d4u_content_record VALUES($1,$2,$3,null)",[id,'ocean-receipt:'+id,JSON.stringify({payment_status:'1',payment_authType:'0'})])
      assert.equal((await readAttempt(work,native,ref,caller,'secret')).state,'captured_order_pending')
    }
  }
})
