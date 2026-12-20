import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startSelfServeDeposit } from '../src/workflows/customization/self-serve-deposit'
import { fixture } from './customization-fixture'

test('self-serve validates the account, rolls back a failed card and snapshots each customer/product/key independently', async t => {
  const { rt, pg } = await fixture()
  t.after(() => pg.close())
  await pg.exec(`CREATE TEMP VIEW customer AS SELECT id,email,null AS deleted_at FROM (VALUES
      ('a','a@example.test'),('b','b@example.test'),('bad','no-mail'),('empty',null)) c(id,email);
    CREATE TEMP VIEW product AS SELECT id,id AS title,id AS handle,null AS thumbnail,'published' AS status,
      CASE WHEN id='deleted' THEN now() END AS deleted_at FROM (VALUES ('one'),('two'),('three'),('deleted')) p(id);
    INSERT INTO d4u_custom_product_spec (id,product_id,deposit_cents,estimated_total_min_cents,estimated_total_max_cents,self_serve_deposit_enabled)
      VALUES ('1','one',3000,null,5000,true),('2','two',3200,1000,9000,true),('3','three',1500,null,null,true)`)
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
