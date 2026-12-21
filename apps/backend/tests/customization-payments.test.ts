import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, clerk, admin, finance, supervisor } from './customization-fixture'
import { cardDetail, detail, list } from '../src/lib/customization-http'
import { getOrder, type Actor, type Row } from '../src/modules/customization/store'
import { progressInput } from '../src/modules/customization/queries'
import { addCustomArtifact, advanceCustomStage, cancelCustomOrder } from '../src/workflows/customization/orders'
import { recordCustomPayment } from '../src/workflows/customization/payments'
import { createCombinedPaymentCard, settleCombinedPaymentCard } from '../src/workflows/customization/cards'

const customer: Actor = { type: 'customer', id: 'cus_a' }
const holder: Actor = { type: 'card', id: 'token-holder' }
const invalid = (error: any) => [400, 422].includes(error.httpStatus)

test('Single capture validates the channel, actor, evidence and complete payment intent before replay', async t => {
  const { pg, rt, draft } = await fixture()
  t.after(() => pg.close())
  const { id } = await draft()
  const body = { amount_cents: 500, idempotency_key: 'one', payment_mode: 'partial', payment_provider: 'paypal_ppcp', receipt_reference: 'receipt-1' }
  const pay = (actor: Actor, fields: Row = {}) => recordCustomPayment(rt, { id, actor, body: { ...body, ...fields } })
  const verify = t.mock.method(rt.gateway!, 'verifyCapture')
  const receipt = await pay(customer)
  assert.deepEqual(await pay(customer, { receipt_reference: '  receipt-1  ', currency_code: 'USD' }), receipt)
  for (const fields of [{ amount_cents: 501 }, { currency_code: 'eur' }, { payment_mode: 'full' }, { payment_method: 'wire' },
    { payment_provider: 'klarna' }, { receipt_reference: 'receipt-2' }]) {
    await assert.rejects(pay(customer, fields), { httpStatus: 409, code: 'PAYMENT_CONFLICT' })
  }
  for (const provider of [undefined, null, 'manual_recorded', 'bank_wire', 'unknown']) await assert.rejects(pay(customer, { payment_provider: provider }), invalid)
  for (const reference of [undefined, {}, [], 123, '  ']) await assert.rejects(pay(customer, { receipt_reference: reference }), invalid)
  await assert.rejects(pay(finance, { provider_transaction_id: 'receipt-1' }), { httpStatus: 409 })
  for (const actor of [clerk, supervisor]) {
    await assert.rejects(pay(actor, { provider_transaction_id: 'receipt-1' }), { httpStatus: 403 })
    await assert.rejects(pay(actor, { payment_provider: 'manual_recorded', note: 'cash' }), { httpStatus: 403 })
  }
  assert.equal(verify.mock.callCount(), 1)
  await assert.rejects(pay(finance, { idempotency_key: 'staff', note: 'PSP note only' }), { httpStatus: 422 })
  await pay(finance, { idempotency_key: 'staff', provider_transaction_id: ' tx-staff ', receipt_reference: undefined })
  assert.equal(verify.mock.calls[1].arguments[0].receipt_reference, 'tx-staff')
  rt.gateway = undefined
  await assert.rejects(pay(customer, { idempotency_key: 'staff' }), { httpStatus: 503, code: 'GATEWAY_UNAVAILABLE' })
  await assert.rejects(pay(customer), { httpStatus: 503, code: 'GATEWAY_UNAVAILABLE' })
  await pay(finance, { idempotency_key: 'bank-import', provider_transaction_id: 'verified-by-finance' })
  const manual = { payment_provider: 'manual_recorded', receipt_reference: undefined }
  await assert.rejects(pay(finance, { ...manual, note: ' ', idempotency_key: 'empty' }), { httpStatus: 422 })
  for (const provider_transaction_id of [3, null, [], {}]) {
    await assert.rejects(pay(finance, { ...manual, idempotency_key: 'type', provider_transaction_id, note: 'cash' }), { httpStatus: 422 })
  }
  for (const key of ['empty-string', 'blank-string']) {
    await pay(finance, { ...manual, idempotency_key: key, provider_transaction_id: key === 'empty-string' ? '' : '  ', note: 'cash' })
  }
  await pg.query("UPDATE d4u_custom_payment_tranche SET metadata_json=metadata_json-'request_fingerprint' WHERE idempotency_key='empty-string'")
  await assert.rejects(pay(finance, { ...manual, idempotency_key: 'empty-string', note: 'different evidence' }), { httpStatus: 409 })
  await pay(finance, { ...manual, idempotency_key: 'empty-string', note: 'cash' })
  const references = await pg.query('SELECT provider_payment_id FROM d4u_custom_payment_tranche WHERE provider=$1', ['manual_recorded'])
  assert.deepEqual(references.rows, [{ provider_payment_id: null }, { provider_payment_id: null }])
})

test('Card replay checks selection, amounts, channel, mode, method and actor; normalized permutations replay once', async t => {
  const { pg, rt, draft, card } = await fixture()
  t.after(() => pg.close())
  const a = await draft(), b = await draft(), c = await draft()
  const issued = await card([a,b,c].map(o => ({ custom_order_id: o.id, amount_cents: 200, allow_amount_edit: false })))
  const body = { idempotency_key: 'bundle', payment_provider: 'ocean_card', receipt_reference: 'receipt-card',
    selected_order_ids: [a.id,b.id] }
  const settle = (fields: Row = {}, actor: Actor = holder) => settleCombinedPaymentCard(rt, { actor,
    id: actor.type === 'staff' ? issued.id : issued.access_token, body: { ...body, ...fields } })
  const verify = t.mock.method(rt.gateway!, 'verifyCapture')
  const tampered = { amount_overrides_cents: { [a.id]: 10, [b.id]: 20 } }
  for (const actor of [holder, finance]) await assert.rejects(settle(tampered, actor),
    { httpStatus: 400, code: 'COMBINED_CARD_ITEM_INVALID' })
  assert.equal(verify.mock.callCount(), 0)
  const receipt = await settle()
  assert.deepEqual(await settle({ selected_order_ids: [b.id,a.id], amount_overrides_cents: {} }), receipt)
  await assert.rejects(settle(tampered), { httpStatus: 400, code: 'COMBINED_CARD_ITEM_INVALID' })
  for (const fields of [{ selected_order_ids: [b.id] },
    { payment_provider: 'afterpay' }, { payment_mode: 'full' }, { payment_method: 'other' }, { receipt_reference: 'different' }]) {
    await assert.rejects(settle(fields), { httpStatus: 409, code: 'COMBINED_PAYMENT_CONFLICT' })
  }
  for (const fields of [{ payment_provider: 'unknown' }, { payment_provider: undefined }, { payment_provider: 'bank_wire' },
    { payment_provider: 'manual_recorded' }, { selected_order_ids: [] }, { receipt_reference: {} }, { payment_mode: 'unknown' },
    { payment_method: [] }, { amount_overrides_cents: { [a.id]: -1 } }]) await assert.rejects(settle(fields), invalid)
  await assert.rejects(settle({ idempotency_key: undefined }), { code: 'IDEMPOTENCY_KEY_REQUIRED' })
  await assert.rejects(settle({ provider_transaction_id: 'receipt-card' }, finance), { httpStatus: 409 })
  await assert.rejects(settle({ note: 'cash', payment_provider: 'manual_recorded' }, clerk), { httpStatus: 403 })
  assert.equal(verify.mock.callCount(), 1)
  const view = await cardDetail(rt, { actor: holder, id: issued.access_token, body: {} }) as Row
  assert.deepEqual(view, { ...receipt.card, receipt: { ...receipt.card.receipt,
    tracking_purchases: receipt.receipts.map((r: Row) => ({
      event_id: 'cst_pay_' + r.tranche_id, value_cents: 200, currency: 'USD', content_ids: [r.order.sku],
    })),
  } })
  assert.equal(view.suggested_total_cents, 600)
  assert.equal(view.status, 'paid')
  assert.equal(view.settled_total_cents, 400)
  assert.deepEqual(view.settled_items, [{ custom_order_id: a.id, custom_order_no: a.order_no, allocated_amount_cents: 200 },
    { custom_order_id: b.id, custom_order_no: b.order_no, allocated_amount_cents: 200 }])
  assert.deepEqual(view.deselected_order_ids, [c.id])
  assert.ok(Date.parse(view.executed_at))
  assert.equal(view.settled_ocean_over_limit, false)
  assert.doesNotMatch(JSON.stringify(receipt), /request_fingerprint/)
  const stored = (await pg.query<Row>('SELECT receipt_json FROM d4u_custom_payment_card WHERE id=$1', [issued.id])).rows[0].receipt_json
  assert.match(stored.request_fingerprint, /^[0-9a-f]{64}$/)
  // Older records retain the exact allocations in the captured events, but did not save an Ocean decision or request fingerprint.
  delete stored.request_fingerprint
  delete stored.card.settled_items
  await pg.query('UPDATE d4u_custom_payment_card SET receipt_json=$2 WHERE id=$1', [issued.id, JSON.stringify(stored)])
  const legacy = await cardDetail(rt, { actor: holder, id: issued.access_token, body: {} }) as Row
  assert.deepEqual(legacy.settled_items, view.settled_items)
  assert.equal(legacy.settled_ocean_over_limit, null)
  await assert.rejects(settle(), { httpStatus: 409 })
  rt.gateway = undefined
  await assert.rejects(settle(), { httpStatus: 503, code: 'GATEWAY_UNAVAILABLE' })
  const staffCard = await card([{ custom_order_id: c.id, amount_cents: 50 }])
  const staffBody = { idempotency_key: 'finance-key', payment_provider: 'paypal_ppcp', provider_transaction_id: 'staff-receipt' }
  await settleCombinedPaymentCard(rt, { id: staffCard.id, actor: finance, body: staffBody })
  await assert.rejects(settleCombinedPaymentCard(rt, { id: staffCard.access_token, actor: holder,
    body: { idempotency_key: 'finance-key', payment_provider: 'paypal_ppcp', receipt_reference: 'staff-receipt' } }), { httpStatus: 503 })
})

test('Canonical provider references are reserved across cards and single captures, including soft-deleted records', async t => {
  const { pg, rt, draft, card, settle } = await fixture()
  t.after(() => pg.close())
  const a = await draft(), b = await draft()
  const issue = () => card([{ custom_order_id: b.id, amount_cents: 50 }])
  const single = (key: string, tx: string) => recordCustomPayment(rt, { actor: finance, id: a.id, body: {
    amount_cents: 20, payment_provider: 'paypal_ppcp', idempotency_key: key, provider_transaction_id: tx } })
  rt.gateway = { async verifyCapture({ receipt_reference }) { return { provider_payment_id: receipt_reference.replace(/^token-/, '') } } }
  const p = await single('single', 'external-1')
  await pg.query('UPDATE d4u_custom_payment_tranche SET deleted_at=now() WHERE id=$1', [p.tranche_id])
  const first = await issue()
  await assert.rejects(settle(first.access_token, 'card-conflict', { receipt_reference: 'token-external-1' }), { httpStatus: 409 })
  await settle(first.access_token, 'card-ok', { receipt_reference: 'token-external-2' })
  await pg.query('UPDATE d4u_custom_payment_card SET deleted_at=now() WHERE id=$1', [first.id])
  await assert.rejects(single('single-conflict', 'external-2'), { httpStatus: 409 })
  assert.equal((await getOrder(pg, a.id)).paid_total_cents, 20)
  assert.equal((await getOrder(pg, b.id)).paid_total_cents, 50)
})

test('Issued and settled Ocean decisions use the current policy and an approval covers only the issued total', async t => {
  const { pg, rt, draft, card, settle } = await fixture()
  t.after(() => pg.close())
  const { id } = await draft()
  let enabled = true, threshold = 500
  rt.oceanPolicy = async () => ({ enabled, threshold, currency: 'usd' })
  const items = [{ custom_order_id: id, amount_cents: 60000 }]
  const open = await card(items)
  assert.equal(open.ocean_over_limit, true)
  const ocean = { payment_provider: 'ocean_card' }
  await assert.rejects(settle(open.access_token, 'denied', ocean), { code: 'OCEAN_LIMIT_EXCEEDED' })
  const waived = await createCombinedPaymentCard(rt, { actor: admin, body: { items, request_ocean_limit_exemption: true } })
  await assert.rejects(settle(waived.access_token, 'increased', { ...ocean, amount_overrides_cents: { [id]: 60001 } }),
    { httpStatus: 400, code: 'COMBINED_CARD_ITEM_INVALID' })
  assert.equal((await settle(waived.access_token, 'approved', ocean)).card.settled_ocean_over_limit, true)
  enabled = false
  const disabled = await card(items)
  assert.equal(disabled.ocean_over_limit, false)
  enabled = true
  threshold = 600
  await assert.rejects(settle(disabled.access_token, 'changed', ocean), { code: 'OCEAN_LIMIT_EXCEEDED' })
  enabled = false
  const final = await settle(disabled.access_token, 'no-limit', ocean)
  assert.equal(final.card.settled_ocean_over_limit, false)
})

test('Ready-to-ship cancellation under automatic and exceptional release requires finance approval and a reason', async t => {
  const { rt, pg, draft, pay } = await fixture()
  t.after(() => pg.close())
  for (const automatic of [true, false]) {
    const { id } = await draft()
    for (const [stage, kind] of [[1, 'concept_sketch'], [2, 'cad_3d'], [3, 'qc_video']] as const) {
      await addCustomArtifact(rt, { id, actor: clerk, body: { stage, kind, url: 'https://example.test/proof',
        review: { decision: 'approved', evidence_note: 'Test approval' } } })
    }
    await pay(id, automatic ? 153500 : 150000, 'deposit')
    if (!automatic) await advanceCustomStage(rt, { id, actor: admin, body: { target_stage: 4, override_reason: 'Approved', approval_ref: 'REF-4' } })
    const order = await getOrder(pg, id)
    assert.equal(order.current_stage, 4)
    assert.equal(order.stage_started, true)
    if (!automatic) {
      await pg.query('UPDATE d4u_custom_stage_override SET deleted_at=now() WHERE custom_order_id=$1', [id])
      assert.deepEqual((await progressInput(pg, order)).stage_overrides, [])
    }
    const cancel = (actor: Actor, reason: string) => cancelCustomOrder(rt, { actor, id, body: { reason, expected_version: order.version } })
    for (const actor of [clerk, supervisor]) await assert.rejects(cancel(actor, 'approved'), { httpStatus: 403 })
    const approver = automatic ? finance : admin
    await assert.rejects(cancel(approver, ' '), invalid)
    await cancel(approver, 'Customer approved cancellation')
    await cancel(approver, 'Customer approved cancellation')
    const audits = (await pg.query<Row>("SELECT * FROM d4u_custom_stage_override WHERE custom_order_id=$1 AND override_type='ready_to_ship_cancellation'", [id])).rows
    assert.equal(audits.length, 1)
    assert.equal(audits[0].actor_staff_id, approver.id)
    assert.equal(audits[0].reason, 'Customer approved cancellation')
  }
})

test('Order detail and pagination both use reader snapshots and never open a ledger write transaction', async t => {
  const { pg, rt, draft } = await fixture()
  t.after(() => pg.close())
  const { id } = await draft()
  const snapshot = t.mock.method(rt.reader, 'snapshot')
  const write = t.mock.method(rt, 'transaction')
  for (const actor of [admin, customer]) {
    await detail(rt, { id, actor, body: {} })
    await list(rt, { actor, body: {} })
  }
  assert.equal(snapshot.mock.callCount(), 4)
  assert.equal(write.mock.callCount(), 0)
})
