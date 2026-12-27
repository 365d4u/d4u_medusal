import test from 'node:test'
import assert from 'node:assert/strict'
import type { Pool } from 'pg'
import { graphilePaid, paidPriority, PAID_TASK } from '../src/lib/paid-notifications-queue'
import { websiteTasks } from '../src/worker/registry'
import { deliverNotification, drainPaidNotifications } from '../src/lib/paid-notifications'

test('paid delivery is opt-in, independently gated, and accepts only ledger IDs',async t=>{
  const env=process.env
  t.after(()=>{process.env=env})
  process.env={PAID_NOTIFICATIONS_ENABLED:'true'}
  const db={} as Pool
  for (const value of [undefined,'','legacy','GRAPHILE_WORKER','graphile_worker ']) {
    if (value!==undefined) process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE=value
    assert.equal(graphilePaid(),false)
    assert.equal(websiteTasks(db)[PAID_TASK],undefined)
  }
  process.env.PAID_NOTIFICATIONS_DELIVERY_ENGINE='graphile_worker'
  assert.deepEqual(Object.keys(websiteTasks(db)),[PAID_TASK])
  const task=websiteTasks(db)[PAID_TASK]!
  for (const payload of [null,{}, {record_id:'buyer@example.test'},{record_id:'paid_'+'-'.repeat(36)}])
    await assert.rejects(async()=>task(payload,{} as never),/^Error: Invalid paid notification job$/)
  await drainPaidNotifications({resolve:assert.fail})
  await assert.rejects(deliverNotification({}),/Direct paid delivery disabled/)
  process.env.PAID_NOTIFICATIONS_ENABLED='false'
  assert.deepEqual(websiteTasks(db),{})
})

test('only the paid receipt and the relay get critical priority',()=>{
  for (const channel of ['queue','customer_email']) assert.equal(paidPriority(channel),10)
  for (const channel of ['email','on_hold_email','customer_installment_failed',
    'klarna_approved_email','klarna_failed_email','afterpay_approved_email','afterpay_failed_email'])
    assert.equal(paidPriority(channel),20)
})
