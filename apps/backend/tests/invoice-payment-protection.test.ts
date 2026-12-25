import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import type { Connection } from '../src/modules/customization/store'
import { businessEnvironment } from '../src/modules/payment-shared/environment'
import { invoiceProtection } from '../src/lib/invoice-payment-protection'
import { invoicePaymentState } from '../src/lib/invoice-payment-status'

test('invoice protection tolerates an absent intent table, never a missing ledger or an unrelated error',async()=>{
  for (const missing of ['probe','read','uninstalled']) {
    const db={query:async(sql:string)=>{
      if (sql.includes('d4u_payment_gateway_evidence')) return {rows:[{allocation_status:'manual_resolution_required'}]}
      if (sql.includes('to_regclass') && missing!=='probe') return {rows:[{installed:missing==='read'}]}
      assert.notEqual(missing,'uninstalled')
      throw Object.assign(new Error('undefined_table'),{code:'42P01'})
    }} as Connection
    assert.deepEqual(await invoiceProtection(db,'bill'),{attempt:undefined,status:'on_hold'})
  }
  const offline={query:async(sql:string)=>{
    if (sql.includes('to_regclass')) return {rows:[{installed:true}]}
    throw Object.assign(new Error('denied'),{code:'42501'})
  }} as Connection
  await assert.rejects(invoiceProtection(offline,'bill'),/denied/)
})

test('invoice reads scope by environment and target, protect verified plans only and preserve final native outcomes',async t=>{
  const db=new PGlite()
  t.after(()=>db.close())
  await db.exec(`CREATE TABLE d4u_payment_gateway_evidence(business_env text,target_type text,target_ref text,allocation_status text);
    CREATE TABLE d4u_payment_intent(id text,provider_id text,amount_cents int,currency_code text,created_at timestamptz,
      authorized_at timestamptz,captured_at timestamptz,posting_session_id text,capture_lease_until timestamptz,
      business_env text,target_type text,target_id text,status text,channel text,clearing_kind text);`)
  const read=async()=>invoiceProtection(db,'bill')
  const status=async()=>invoicePaymentState({amount:20},{status:'pending',invoice_protection:await read()}).status
  const env=businessEnvironment()
  await db.query(`INSERT INTO d4u_payment_intent(business_env,target_type,target_id,id,status,channel,clearing_kind,created_at)
    VALUES ('other-'||$1,'invoice','bill','other-env','manual_review_required',null,null,now()),
      ($1,'cart','bill','other-target','manual_review_required',null,null,now()),
      ($1,'invoice','else','other-order','settled',null,null,now()),
      ($1,'invoice','bill','new','cancelled','klarna','ocean_80000',now())`,[env])
  assert.equal(await status(),'unpaid')
  assert.equal((await read()).attempt?.id,'new')
  await db.query(`INSERT INTO d4u_payment_intent(business_env,target_type,target_id,id,status,channel,created_at)
    VALUES ($1,'invoice','bill','old','awaiting_clearing','afterpay',now()-interval '1 hour')`,[env])
  assert.equal(await status(),'on_hold')
  await db.query("UPDATE d4u_payment_intent SET clearing_kind='ocean_80000' WHERE id='old'")
  assert.equal(await status(),'approved')
  await db.query("UPDATE d4u_payment_intent SET channel='paypal',clearing_kind='paypal_pending' WHERE id='old'")
  assert.equal(await status(),'on_hold')
  await db.query("UPDATE d4u_payment_intent SET status='capturing',capture_lease_until=now()-interval '1 second' WHERE id='old'")
  assert.equal(await status(),'unpaid')
  await db.query("INSERT INTO d4u_payment_gateway_evidence VALUES ($1,'invoice','bill','manual_resolution_required')",[env])
  assert.equal(await status(),'on_hold')
  const protectedOrder={status:'pending',invoice_protection:await read()}
  assert.equal(invoicePaymentState({amount:20},{...protectedOrder,status:'canceled'}).status,'canceled')
  for (const refunded_amount of [0,20]) {
    assert.equal(invoicePaymentState({amount:20},{...protectedOrder,
      payment_collections:[{captured_amount:20,refunded_amount}]}).status,refunded_amount?'refunded':'paid')
  }
})
