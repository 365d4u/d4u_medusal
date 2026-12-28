import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseInvoiceNote,validInvoiceEmail} from '../src/lib/invoice-note'
import {validateInvoiceContact,invoiceView,invoicePayPath} from '../src/lib/invoices'
import {invoiceMailKey,invoiceEmailSettings,renderInvoiceEmail,deliverInvoiceEmail} from '../src/lib/invoice-email'
test('Only Email is a recipient; Note preserves email-looking lines, line breaks and literal text',()=>{
 const note='  note@example.com\r\nCustom <piece>\rSecond line  '
 assert.equal(parseInvoiceNote(note),'note@example.com\nCustom <piece>\nSecond line')
 assert.deepEqual(validateInvoiceContact({email:' BUYER@EXAMPLE.COM ',note}),{email:'buyer@example.com',note:'note@example.com\nCustom <piece>\nSecond line'})
 assert.equal(validateInvoiceContact({note:'note@example.com'}).email,'')
 for(const email of ['a@b.com\r\nBcc:evil@b.com','a@b.com,b@b.com','<a@b.com>','a@b','a b@c.com'])assert.equal(validInvoiceEmail(email),false)
 assert.throws(()=>validateInvoiceContact({email:'not-an-email'}));assert.throws(()=>validateInvoiceContact({note:'a'.repeat(2001)}))
})
test('Invoice mail escapes customer text and requires a matching direct or unified payment URL',()=>{
 const origin='https://testmedusa.365d4u.com',path=invoicePayPath({display_id:200001,token:'d'.repeat(64)})
 const invoice={display_id:200001,payment_url:origin+path,amount:1,items:[{title:'<img src=x>',quantity:2}],customer_note:'first@example.com\n<script>alert(1)</script>'}
 const share=origin+'/payit/200001/wc_order_Aa123456789Zz'
 assert.ok(renderInvoiceEmail({...invoice,payment_url:share},origin).text.includes(share))
 for (const url of [share.replace('200001','200002'),share+'?junk',share.slice(0,-1),share+'a'])
   assert.throws(()=>renderInvoiceEmail({...invoice,payment_url:url},origin))
 const mail=renderInvoiceEmail(invoice,origin)
 assert.equal(mail.subject,'Invoice #200001');assert.match(mail.html,/Complete your payment/);assert.ok(mail.html.includes(invoice.payment_url));assert.match(mail.html,/first@example.com<br>&lt;script&gt;/);assert.doesNotMatch(mail.html,/<script>|<img src=x>|\{\{/)
 assert.ok(mail.text.includes(invoice.payment_url))
 for(const payment_url of ['https://other.invalid'+path,origin+'/payit/200001/mo_abc1234',origin+path+'?redirect=/','https://user@testmedusa.365d4u.com'+path])
   assert.throws(()=>renderInvoiceEmail({...invoice,payment_url},origin))
 assert.throws(()=>renderInvoiceEmail({...invoice,display_id:200002},origin))
 assert.equal(invoiceMailKey('test',200001,'a@b.com'),invoiceMailKey('test',200001,'A@B.COM'))
 assert.notEqual(invoiceMailKey('test',200001,'a@b.com'),invoiceMailKey('test',200001,'c@d.com'))
 assert.notEqual(invoiceMailKey('test',200001,'a@b.com'),invoiceMailKey('production',200001,'a@b.com'))
})
test('Invoice copy recipients are isolated from production and old internal notes stay private',()=>{
 assert.equal(invoiceEmailSettings({BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com'}).copy_to,'zsc@365d4u.top')
 assert.equal(invoiceEmailSettings({BUSINESS_ENVIRONMENT:'production',STOREFRONT_URL:'https://medusa.365d4u.com'}).copy_to,'salted_fish@foxmail.com')
 assert.throws(()=>invoiceEmailSettings({BUSINESS_ENVIRONMENT:'production',STOREFRONT_URL:'https://testmedusa.365d4u.com'}))
 const record={token:'a'.repeat(64),display_id:200001,amount:1,currency_code:'usd',note:'Old internal note'},order={items:[],payment_collections:[],metadata:{}}
 assert.equal(invoiceView(record,order).customer_note,'');assert.equal(invoiceView({...record,customer_note:'New visible note'},order).customer_note,'New visible note')
})
test('Invoice delivery requires SMTP acceptance and uses a stable Message-ID without contacting a real mailbox',async t=>{
 const previous={...process.env};Object.assign(process.env,{BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com',PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_USER:'fixture',PAID_SMTP_PASSWORD:'fixture',PAID_SMTP_FROM:'sender@example.com'})
 const nodemailer=require('nodemailer');let accepted=false,closed=0
 t.mock.method(nodemailer,'createTransport',()=>({sendMail:async(options:any)=>{assert.equal(options.to,'buyer@example.com');assert.equal(options.messageId,'<fixture-message@testmedusa.365d4u.com>');return {accepted:accepted?['buyer@example.com']:[]}},close:()=>closed++}))
 const envelope={environment:'test',channel:'customer',recipient:'buyer@example.com',message_id:'fixture-message',mail:{subject:'Invoice fixture',html:'<p>Fixture</p>'}}
 try{await assert.rejects(deliverInvoiceEmail(envelope),/did not accept/);accepted=true;await deliverInvoiceEmail(envelope);assert.equal(closed,2);await assert.rejects(deliverInvoiceEmail({...envelope,channel:'admin_copy'}),/target mismatch/)}finally{for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous)}
})

test('invoice task requires explicit engine and mail opt-in and sanitizes failures',async t=>{
 const {websiteTasks}=require('../src/worker/registry')
 const previous={...process.env}
 t.after(()=>{process.env=previous})
 const db={query:async()=>{throw Error('private@example.test')}}
 const task=()=>websiteTasks(db)['invoice.send_email']
 process.env.INVOICE_EMAIL_ENABLED='true'
 for(const engine of ['legacy','GRAPHILE_WORKER','']){
  process.env.INVOICE_EMAIL_DELIVERY_ENGINE=engine
  assert.equal(task(),undefined)
 }
 process.env.INVOICE_EMAIL_DELIVERY_ENGINE='graphile_worker'
 process.env.INVOICE_EMAIL_ENABLED='false'
 assert.equal(task(),undefined)
 Object.assign(process.env,{INVOICE_EMAIL_ENABLED:'true',BUSINESS_ENVIRONMENT:'test',STOREFRONT_URL:'https://testmedusa.365d4u.com'})
 await assert.rejects(task()({record_id:'private@example.test'}),{message:'Invalid invoice job'})
 await assert.rejects(task()({record_id:'invmail_'+ 'a'.repeat(36)}),{message:'Invoice delivery failed'})
})
