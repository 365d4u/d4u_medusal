import assert from 'node:assert/strict'
import test from 'node:test'
import { localSite } from './flow-sync-fixture'

if (process.env.FLOW_SYNC_TEST_PG_DIR) test('PG17 Flow CRM reassignment through apply-batch',async t=>{
  const {db,request}=await localSite(t,'crm_664')
  const oldNo='CUS009503', newNo='CUS002519'
  const customer=(customer_no:string,crm_id:string|null,updated_at?:string)=>({customer_no,crm_id,updated_at,emails:[]})
  const apply=async(...customers:ReturnType<typeof customer>[])=>{
    // A single POST must succeed without a retry, including when the new owner sorts first.
    assert.deepEqual(await request('apply-batch',{customers},200),{ok:true})
  }
  const seed=async()=>{
    await db.query('DELETE FROM d4u_customer_profile WHERE customer_no IN ($1,$2)',[oldNo,newNo])
    await db.query(`INSERT INTO d4u_customer_profile(customer_no,source,crm_id)
      VALUES ($1,'legacy_flow_migration','9774'),($2,'legacy_flow_migration',NULL)`,[oldNo,newNo])
  }
  const ownership=async()=>{
    const {rows}=await db.query('SELECT customer_no,crm_id FROM d4u_customer_profile ORDER BY customer_no')
    return rows.map(r=>[r.customer_no,r.crm_id])
  }
  const transferred=[[newNo,'9774'],[oldNo,null]]

  await t.test('09:50 same page, new owner before released owner',async()=>{
    await seed()
    await apply(customer(newNo,'9774'),customer(oldNo,null))
    assert.deepEqual(await ownership(),transferred)
  })

  await t.test('new owner arrives alone, old owner clears in a later batch',async()=>{
    await seed()
    await apply(customer(newNo,'9774'))
    assert.deepEqual(await ownership(),transferred)
    await apply(customer(oldNo,null))
    assert.deepEqual(await ownership(),transferred)
  })

  await t.test('two occupied CRM IDs swap in one page',async()=>{
    await seed()
    await db.query("UPDATE d4u_customer_profile SET crm_id='1234' WHERE customer_no=$1",[newNo])
    await apply(customer(newNo,'9774'),customer(oldNo,'1234'))
    assert.deepEqual(await ownership(),[[newNo,'9774'],[oldNo,'1234']])
  })

  await t.test('duplicate claims keep the latest source instant and preserve both profiles on replay',async()=>{
    await seed()
    // The newer row sorts last by customer number, so rounding both instants
    // to JS Dates would pick the wrong owner.
    const newer=customer(oldNo,'9774','2026-12-25T01:50:00.123457Z')
    const older=customer(newNo,'9774','2026-12-25T09:50:00.123456+08:00')
    await apply(newer,older)
    assert.deepEqual(await ownership(),[[newNo,null],[oldNo,'9774']])
    const versions=async()=> (await db.query('SELECT customer_no,version FROM d4u_customer_profile ORDER BY customer_no')).rows
    const before=await versions()
    await apply(older,newer)
    assert.deepEqual(await ownership(),[[newNo,null],[oldNo,'9774']])
    assert.deepEqual(await versions(),before)
    await apply({...older,updated_at:'2026-12-25T09:50:00.123458+08:00'},newer)
    assert.deepEqual(await ownership(),transferred)
  })

  await t.test('legacy snapshots with no timestamp break ties consistently by customer number',async()=>{
    await seed()
    const a=customer(newNo,'9774'), b=customer(oldNo,'9774')
    await apply(b,a)
    assert.deepEqual(await ownership(),transferred)
    await apply(a,b)
    assert.deepEqual(await ownership(),transferred)
  })

  await t.test('a later batch error rolls back both release and assignment',async()=>{
    await seed()
    const before=await ownership()
    const result=await request('apply-batch',{customers:[customer(newNo,'9774')],
      shipping_media:[{order_no:'ABSENT',source_url:'https://img.365d4u.cn/test.jpg'}]},409)
    assert.equal(result.code,'FLOW_MEDIA_ORDER_MISSING')
    assert.deepEqual(await ownership(),before)
  })

  await t.test('microsecond SQL seed accepts the state endpoint watermark but rejects an older millisecond',async()=>{
    await seed()
    await db.query(`INSERT INTO d4u_flow_sync_state(stream_key,cursor_ts)
      VALUES ('new_customers','2026-12-25T01:50:00.123999Z')`)
    const expected_watermark=(await request('state')).streams[0].cursor_ts
    assert.equal(expected_watermark,'2026-12-25T01:50:00.123Z')
    const cursor={stream_key:'new_customers',cursor_ts:expected_watermark}
    await request('apply-batch',{expected_watermark,stream_cursors:[cursor]},200)
    const {rows:[row]}=await db.query("SELECT cursor_ts='2026-12-25T01:50:00.123999Z'::timestamptz AS preserved FROM d4u_flow_sync_state")
    assert.equal(row.preserved,true)
    const stale='2026-12-25T01:50:00.122999Z'
    for (const input of [{expected_watermark:stale},{expected_watermark,stream_cursors:[{...cursor,cursor_ts:stale}]}]) {
      const result=await request('apply-batch',{...input,customers:[customer(newNo,'9774')]},409)
      assert.equal(result.code,'FLOW_SNAPSHOT_STALE')
      assert.deepEqual(await ownership(),[[newNo,null],[oldNo,'9774']])
    }
  })
})
