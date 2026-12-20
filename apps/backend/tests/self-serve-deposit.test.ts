import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { startSelfServeDeposit } from '../src/workflows/customization/self-serve-deposit'
import { fixture } from './customization-fixture'

async function depositFixture(t: TestContext) {
  const setup = await fixture()
  const { pg, rt } = setup
  t.after(() => pg.close())
  await pg.exec(`CREATE TEMP VIEW customer AS SELECT id,email,null AS deleted_at FROM (VALUES
      ('a','a@example.test'),('b','b@example.test'),('bad','no-mail'),('empty',null)) c(id,email);
    CREATE TEMP VIEW product AS SELECT id,id AS title,id AS handle,null AS thumbnail,'published' AS status,
      CASE WHEN id='deleted' THEN now() END AS deleted_at FROM (VALUES ('one'),('two'),('three'),('deleted')) p(id);
    INSERT INTO d4u_custom_product_spec (id,product_id,deposit_cents,estimated_total_min_cents,estimated_total_max_cents,self_serve_deposit_enabled)
      VALUES ('1','one',3000,null,5000,true),('2','two',3200,1000,9000,true),('3','three',1500,null,null,true)`)
  const submit = (key: string, fields = {}, salesChannelIds?: string[]) => startSelfServeDeposit(rt, {
    actor: { type: 'customer', id: 'a' }, body: { product_id: 'one', idempotency_key: key, ...fields }, salesChannelIds,
  })
  return { ...setup, submit }
}

test('self-serve validates the account, rolls back a failed card and snapshots each customer/product/key independently', async t => {
  const { rt, pg } = await depositFixture(t)
  const start = (id: string, product_id = 'one', idempotency_key = 'same') =>
    startSelfServeDeposit(rt, { actor: { type: 'customer', id }, body: { product_id, idempotency_key } })
  await assert.rejects(start('unknown'), { httpStatus: 401 })
  for (const id of ['bad','empty']) await assert.rejects(start(id), { httpStatus: 400, code: 'INVALID_CUSTOMER_EMAIL' })
  await assert.rejects(start('a','deleted'), { httpStatus: 404 })
  const counts = async () => (await pg.query(`SELECT (SELECT count(*)::int FROM d4u_custom_order) drafts,
    (SELECT count(*)::int FROM d4u_custom_payment_card) cards`)).rows[0]
  const resolve = rt.acl.resolvePhysicalAnchorSku
  rt.acl.resolvePhysicalAnchorSku = async input => {
    if (input.variant_id) throw new Error('Card snapshot failed')
    return resolve(input)
  }
  await assert.rejects(start('a'), /Card snapshot failed/)
  assert.deepEqual(await counts(), { drafts: 0, cards: 0 })
  rt.acl.resolvePhysicalAnchorSku = resolve
  const first = await start('a')
  assert.equal(first.estimated_total_cents, 5000)
  await pg.query("UPDATE d4u_custom_product_spec SET deposit_cents=3500 WHERE id='1'")
  assert.deepEqual(await start('a'), { ...first, reused: true })
  assert.equal((await start('b')).deposit_cents, 3500)
  assert.equal((await start('a','two')).estimated_total_cents, 3200)
  assert.equal((await start('a','three')).estimated_total_cents, 1500)
  assert.equal((await start('a','one','new')).reused, false)
  assert.deepEqual(await counts(), { drafts: 5, cards: 5 })
})

test('checkout and unpaid replay require an active product link in the supplied channel scope', async t => {
  const { pg, submit } = await depositFixture(t)
  await pg.exec(`CREATE TEMP VIEW sales_channel AS SELECT id, id='disabled' AS is_disabled,
      CASE WHEN id='deleted' THEN now() END AS deleted_at
      FROM (VALUES ('public'),('disabled'),('deleted'),('removed')) c(id);
    CREATE TEMP VIEW product_sales_channel AS SELECT 'one' AS product_id, id AS sales_channel_id,
      CASE WHEN id='removed' THEN now() END AS deleted_at FROM sales_channel`)
  const denied = [[], ['other'], ['disabled'], ['deleted'], ['removed']]
  for (const ids of denied) await assert.rejects(submit('key', {}, ids), { httpStatus: 404 })
  const issued = await submit('key', {}, ['other', 'public'])
  assert.equal(issued.reused, false)
  for (const ids of denied) await assert.rejects(submit('key', {}, ids), { httpStatus: 404 })
  assert.deepEqual(await submit('key', {}, ['public']), { ...issued, reused: true })
})

test('replay rejects expired or cancelled cards, cancelled drafts and inaccessible orders', async t => {
  const { pg, submit } = await depositFixture(t)
  const expired = { httpStatus: 409, code: 'CARD_EXPIRED' }
  const conflict = { httpStatus: 409, code: 'PAYMENT_CONFLICT' }
  const { card_id } = await submit('elapsed')
  await pg.query('UPDATE d4u_custom_payment_card SET expires_at=now() WHERE id=$1', [card_id])
  await assert.rejects(submit('elapsed'), expired)
  for (const status of ['cancelled', 'expired']) {
    const card = await submit(status)
    await pg.query('UPDATE d4u_custom_payment_card SET status=$1 WHERE id=$2', [status, card.card_id])
    await assert.rejects(submit(status), status === 'expired' ? expired : conflict)
  }
  const { draft_id } = await submit('draft')
  await pg.query("UPDATE d4u_custom_order SET status='cancelled' WHERE id=$1", [draft_id])
  await assert.rejects(submit('draft'), conflict)
  const order = await submit('order')
  await pg.query("UPDATE d4u_custom_order SET customer_id='b' WHERE id=$1", [order.draft_id])
  await assert.rejects(submit('order'), conflict)
  await pg.query("UPDATE d4u_custom_order SET customer_id='a', deleted_at=now() WHERE id=$1", [order.draft_id])
  await assert.rejects(submit('order'), conflict)
})

test('only a matching normalized brief can replay a paid receipt after staff opt-out', async t => {
  const { pg, submit, settle } = await depositFixture(t)
  const brief = { notes: 'Round stone', preferred_contact: 'Email', metal_preference: 'Gold', size_note: '7' }
  const issued = await submit('paid', brief)
  const replay = { ...issued, reused: true }
  const conflict = { httpStatus: 409, code: 'PAYMENT_CONFLICT' }
  assert.deepEqual(await submit('paid', { ...brief, notes: ' Round\nstone ' }), replay)
  for (const field of Object.keys(brief)) {
    await assert.rejects(submit('paid', { ...brief, [field]: 'changed' }), conflict)
    await assert.rejects(submit('paid', { ...brief, [field]: '' }), conflict)
  }
  await submit('open')
  await assert.rejects(submit('open', { notes: 'added' }), conflict)
  await settle(issued.card_token, 'settle-deposit')
  await pg.query('UPDATE d4u_custom_product_spec SET self_serve_deposit_enabled=false')
  const expires_at = new Date(Date.now() - 60_000).toISOString()
  await pg.query('UPDATE d4u_custom_payment_card SET expires_at=$1 WHERE id=$2', [expires_at, issued.card_id])
  await assert.rejects(submit('open'), { httpStatus: 409, code: 'SELF_SERVE_DEPOSIT_DISABLED' })
  await assert.rejects(submit('paid', { ...brief, size_note: '8' }), conflict)
  assert.deepEqual(await submit('paid', brief), { ...replay, expires_at })
  await pg.query('UPDATE d4u_custom_order SET deleted_at=now() WHERE id=$1', [issued.draft_id])
  await assert.rejects(submit('paid', brief), conflict)
})
