import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, clerk, admin, finance, supervisor } from './customization-fixture'
import { getOrder, type Row, type Actor } from '../src/modules/customization/store'
import { orderDetail, progress } from '../src/modules/customization/queries'
import { addCustomArtifact, updateCustomOrderSpec, reviseCustomQuote, advanceCustomStage, cancelCustomOrder } from '../src/workflows/customization/orders'
import { cancelPaymentCard } from '../src/workflows/customization/cards'

const http = (status: number) => (e: any) => e.httpStatus === status

test('PostgreSQL enforces physical anchors, tranche amounts, unique keys and all eleven custom tables', async t => {
  const { pg, draft, pay } = await fixture()
  t.after(() => pg.close())
  const { id } = await draft()
  const tables = await pg.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'd4u_custom_%'")
  assert.equal(tables.rows.length, 11)
  for (const invalid of [{ requires_shipping: false }, { is_billable_digital_good: true }]) {
    const fields = { ...invalid, id: 'invalid-copy', order_no: 'invalid-copy' }
    await assert.rejects(pg.query(`INSERT INTO d4u_custom_order
      SELECT (jsonb_populate_record(NULL::d4u_custom_order, to_jsonb(o) || $2::jsonb)).*
      FROM d4u_custom_order o WHERE id=$1`, [id, JSON.stringify(fields)]), { code: '23514' })
  }
  await pay(id, 1, 'deposit')
  await assert.rejects(pg.query('UPDATE d4u_custom_payment_tranche SET amount_cents=0'), { code: '23514' })
  assert.equal((await getOrder(pg,id)).stage_started, false)
})

test('Policies B, A and order overrides persist across promotion, cross-stage capture, repricing and audited release', async t => {
  const { rt, pg, draft, pay } = await fixture()
  t.after(() => pg.close())
  for (const [policy, thresholds, expected] of [
    ['policy_b_default', undefined, 40000], ['policy_a_cumulative', undefined, 30000],
    ['policy_a_cumulative', { stage_2_cents: 35000 }, 35000],
  ] as const) {
    const o = await draft({ threshold_policy_code: policy, custom_stage_thresholds_cents: thresholds })
    assert.equal(o.sku, 'CUSTOM-JEWELRY-GENERIC')
    assert.equal(o.medusa_order_id, null)
    assert.equal((await progress(pg, o)).thresholds.stages[2], expected)
    const cmd = (body: Row, actor: Actor = clerk) => ({ id: o.id, actor, body })
    const confirm = (stage: number, kind: string) => addCustomArtifact(rt, cmd({ stage, kind, url: 'https://example.test/image',
      review: { decision: 'approved', crm_message_ref: 'crm-msg-42' } }))
    const deposit = await pay(o.id, 1, 'deposit')
    assert.equal(deposit.order.status, 'active')
    assert.equal(deposit.medusa_order_id, 'order_' + o.id)
    assert.deepEqual(deposit.events.map(e => e.event_type), ['custom_order.promoted','custom_order.payment_recorded'])
    await assert.rejects(updateCustomOrderSpec(rt, cmd({ sku: 'DIGITAL' })), http(422))
    const updated = await updateCustomOrderSpec(rt, cmd({ sku: 'RING', bundle_group_no: 'BG', specs: { metal_type: 'Gold' }, note: 'Internal' }))
    assert.equal(updated.spec_json.metal_type, 'Gold')
    assert.equal(updated.sku, 'RING')
    await assert.rejects(addCustomArtifact(rt, cmd({ stage: 1, kind: 'concept_sketch', url: 'https://example.test/a',
      review: { decision: 'approved' } })), http(422))
    await confirm(1, 'concept_sketch')
    const crossed = await pay(o.id, expected - 1, 'installment', { payment_method: 'bnpl' })
    assert.equal(crossed.order.current_stage, 2)
    const revision = await reviseCustomQuote(rt, cmd({ new_product_total_cents: 200000, revision_reason: 'Stone upgrade', customer_acknowledged: true }))
    assert.equal(revision.updated_progress.current_unlocked_stage, 2)
    assert.deepEqual(revision.updated_progress.stages[1].blocking_reasons, [])
    if (policy === 'policy_b_default') {
      assert.equal(revision.updated_progress.stages[1].is_underfunded_after_repricing, true)
      assert.equal(revision.updated_progress.next_stage_shortfall_cents, 70000)
    }
    await assert.rejects(advanceCustomStage(rt, cmd({ target_stage: 3 })), http(409))
    await confirm(2, 'cad_3d')
    await assert.rejects(advanceCustomStage(rt, cmd({ target_stage: 3, override_reason: 'Supervisor' })), http(403))
    const release = await advanceCustomStage(rt, cmd({ target_stage: 3, override_reason: 'Approved' }, supervisor))
    assert.equal(release.release_mode, 'supervisor_override')
    await confirm(3, 'qc_video')
    const override = { target_stage: 4, override_reason: 'Waive outstanding shipping', approval_ref: 'APP-42', is_superadmin: true }
    await assert.rejects(advanceCustomStage(rt, cmd(override, supervisor)), http(403))
    await assert.rejects(advanceCustomStage(rt, cmd({ ...override, approval_ref: ' ' }, admin)), http(422))
    assert.equal((await advanceCustomStage(rt, cmd(override, admin))).release_mode, 'superadmin_final_shipment_override')
    const final = await pay(o.id, 203500 - expected, 'balance')
    assert.equal(final.progress.is_fully_paid, true)
    await addCustomArtifact(rt, cmd({ stage: 4, kind: 'packaging_photo', url: 'https://example.test/package' }))
    const detail = await orderDetail(pg, o.id, admin)
    assert.equal(detail.stage_overrides?.length, 2)
    assert.equal(detail.stage_overrides?.[1].actor_staff_id, admin.id)
    assert.equal(detail.quote_revisions?.length, 1)
    assert.deepEqual(await pay(o.id, 1, 'deposit'), deposit)
  }
})

test('Mixed draft and active card settles once, splits the pool exactly and replays the original receipt', async t => {
  const { pg, draft, pay, card, settle } = await fixture()
  t.after(() => pg.close())
  const a = await draft(), b = await draft(), c = await draft()
  await pay(b.id, 11, 'start')
  await pay(c.id, 22, 'start')
  const items = [a,b,c].map((o,i) => ({ custom_order_id: o.id, amount_cents: [40000,30000,30000][i] }))
  const mixed = await card(items)
  assert.equal(mixed.ocean_over_limit, true)
  assert.equal(mixed.total_amount_cents, 100000)
  assert.match(mixed.access_token, /^[\w-]{43}$/)
  await assert.rejects(settle(mixed.access_token, 'ocean', {payment_provider:'ocean_card'}), http(422))
  const results = await Promise.allSettled([settle(mixed.access_token, 'one'), settle(mixed.access_token, 'two')])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected')?.reason.httpStatus, 409)
  const won = results[0].status === 'fulfilled' ? 'one' : 'two'
  const receipt = await settle(mixed.access_token, won)
  assert.deepEqual(receipt, results.find(r => r.status === 'fulfilled')?.value)
  assert.deepEqual(receipt.receipts.map(r => r.order.paid_total_cents), [40000,30011,30022])
  assert.equal(receipt.receipts[0].medusa_order_id, 'order_' + a.id)
  assert.equal((await pg.query('SELECT id FROM d4u_custom_payment_tranche WHERE payment_card_id=$1',[mixed.id])).rows.length, 3)
  await assert.rejects(settle(mixed.access_token, 'third'), http(409))
  const another = await draft({ customer_id: 'cus_b' })
  await assert.rejects(card([...items,{ custom_order_id: another.id, amount_cents: 50 }]), http(409))
})

test('Stale, expired and cancelled cards conflict and a failure on the last allocation rolls back native and custom writes', async t => {
  const { rt, pg, draft, card, settle, pay, failOn } = await fixture()
  t.after(() => pg.close())
  const a = await draft(), b = await draft()
  const items = [a,b].map(o => ({ custom_order_id: o.id, amount_cents: 50 }))
  const expired = await card(items)
  await pg.query("UPDATE d4u_custom_payment_card SET expires_at=now()-interval '1 minute' WHERE id=$1", [expired.id])
  await assert.rejects(settle(expired.access_token,'old'), http(409))
  const cancelled = await card(items)
  await cancelPaymentCard(rt, { actor: clerk, id: cancelled.id, body: {} })
  await assert.rejects(settle(cancelled.access_token,'cancelled'), http(409))
  const open = await card(items)
  failOn(b.id)
  await assert.rejects(settle(open.access_token, 'retry'), /Native promotion failed/)
  for (const sql of ['SELECT id FROM fixture_native_order','SELECT id FROM d4u_custom_payment_tranche',
    "SELECT id FROM d4u_custom_order WHERE status='active'"]) assert.equal((await pg.query(sql)).rows.length,0)
  failOn('')
  await pay(a.id, 1, 'stale')
  await assert.rejects(settle(open.access_token,'retry'),http(409))
  assert.equal((await getOrder(pg,b.id)).paid_total_cents,0)
})

test('Concurrent partial payments conflict on stale versions and later intentional installments succeed', async t => {
  const { pg, draft, pay } = await fixture()
  t.after(() => pg.close())
  const { id } = await draft()
  const results = await Promise.allSettled([pay(id, 100, 'first'), pay(id, 100, 'second')])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected')?.reason.httpStatus, 409)
  assert.equal((await getOrder(pg,id)).paid_total_cents, 100)
  const [first, replay] = await Promise.all([pay(id, 100, 'intentional'), pay(id, 100, 'intentional')])
  assert.deepEqual(first, replay)
  assert.equal((await getOrder(pg,id)).paid_total_cents, 200)
  await assert.rejects(pay(id, 1, 'stale', { expected_version: 1 }), http(409))
})

test('Cancellation uses highest started stage, requires a finance actor and reason for an override, and closes payment', async t => {
  const { rt, pg, draft, pay } = await fixture()
  t.after(() => pg.close())
  for (const override of [false,true]) {
    const o = await draft()
    await pay(o.id, 50000, 'deposit')
    const cancel = (actor: Actor, extra: Row) => cancelCustomOrder(rt, { actor, id: o.id, body: { reason: 'Customer request', ...extra } })
    await assert.rejects(cancel(supervisor, { approved_refund_cents: 3000 }), http(403))
    await assert.rejects(cancel({ type:'customer',id:'cus_a' },{ approved_refund_cents: 3000 }), http(403))
    await assert.rejects(cancel(finance, { approved_refund_cents: 3000 }), e => (e as any).httpStatus >= 400)
    await assert.rejects(cancel({ ...finance, id:'' }, { approved_refund_cents: 3000, refund_decision_note:'Evidence' }),http(403))
    const cancelled = await cancel(override ? finance : clerk, override ? { approved_refund_cents: 39000, refund_decision_note:'Materials' } : {})
    assert.equal(cancelled.cancellation_summary_json.reference_consumed_cents, 10000)
    assert.equal(cancelled.cancellation_summary_json.reference_refundable_cents, 40000)
    assert.equal(cancelled.cancellation_summary_json.approved_refund_cents, override ? 39000 : 40000)
    const detail = await orderDetail(pg, o.id, admin)
    assert.equal(detail.stage_overrides?.length, override ? 1 : 0)
    await assert.rejects(pay(o.id,10,'another'),http(409))
  }
})
