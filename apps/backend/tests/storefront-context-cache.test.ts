import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Pool } from 'pg'
import { cachedDetailContext, clearStorefrontContextCache } from '../src/lib/storefront-context-cache'
import invalidateStorefrontContext, { config } from '../src/subscribers/storefront-context'

function fixture() {
  const calls = {region:0,channels:0}
  const region = {id:'r',currency_code:'usd',name:'USD',countries:[{iso_2:'us',display_name:'United States'}]}
  const db = {async query(sql:string,params:unknown[]) {
    if (sql.includes('FROM region r')) {
      calls.region++
      assert.deepEqual(params,[null])
      return {rows:[region]}
    }
    assert.match(sql,/FROM sales_channel/)
    calls.channels++
    return {rows:['sc_z','sc_a'].filter(id=>(params[0] as string[]).includes(id)).map(id=>({id}))}
  }}
  const read = (channels=['sc_z','sc_a'],key='pk_a')=>cachedDetailContext(db as unknown as Pool,channels,key)
  return {calls,db,read,region}
}

test('detail context coalesces concurrent SQL by pool, publishable key and grant, without changing database order',async t=>{
  let now = 0
  t.mock.method(Date,'now',()=>now)
  const {calls,read,region} = fixture()
  const [first,second] = await Promise.all([read(),read(['sc_a','sc_z','sc_a'])])
  assert.deepEqual(first,[region,['sc_z','sc_a']])
  assert.deepEqual(first,second)
  first[0]!.countries.length = 0
  first[1].reverse()
  assert.deepEqual(await read(),[region,['sc_z','sc_a']])
  assert.equal(second[0]!.countries.length,1)
  assert.deepEqual(calls,{region:1,channels:1})
  now = 19_999
  await read()
  assert.deepEqual(calls,{region:1,channels:1})
  now++
  await Promise.all([read(),read()])
  assert.deepEqual(calls,{region:1,channels:2})
  now = 120_000
  await read()
  assert.deepEqual(calls,{region:2,channels:3})
  assert.deepEqual((await read(['sc_a']))[1],['sc_a'])
  await read(undefined,'pk_b')
  assert.deepEqual(calls,{region:2,channels:5})
  const other = fixture()
  await other.read()
  assert.deepEqual(other.calls,{region:1,channels:1})
  clearStorefrontContextCache()
  await read()
  assert.deepEqual(calls,{region:3,channels:6})
  assert.ok(Array.isArray(config.event) && config.event.includes('sales-channel.updated') && config.event.includes('region.deleted'))
  await invalidateStorefrontContext()
  await read()
  assert.deepEqual(calls,{region:4,channels:7})
})

test('neither exceptions nor missing regions or empty grants poison the context cache',async ()=>{
  const {db,read,region} = fixture()
  const query = db.query
  let attempts = 0
  db.query = async ()=>{
    attempts++
    throw new Error('transient')
  }
  await assert.rejects(Promise.all([read(),read()]),/transient/)
  assert.equal(attempts,2)
  db.query = async ()=>{
    attempts++
    return {rows:[]}
  }
  assert.deepEqual(await read(),[undefined,[]])
  assert.equal(attempts,4)
  db.query = query
  assert.deepEqual(await read(),[region,['sc_z','sc_a']])
})

test('channel entries are bounded and invalidating during a read prevents stale repopulation',async ()=>{
  const {db,read,calls} = fixture()
  await read()
  for (let i=0;i<128;i++) await read(undefined,'other-'+i)
  await read()
  assert.deepEqual(calls,{region:1,channels:130})

  clearStorefrontContextCache()
  const query = db.query
  let release!: ()=>void
  const waiting = new Promise<void>(resolve=>{release=resolve})
  db.query = async (sql,params)=>{
    await waiting
    return query(sql,params)
  }
  const stale = read()
  clearStorefrontContextCache()
  db.query = async (sql,params)=>query(sql,sql.includes('FROM region r') ? params : [['sc_z']])
  assert.deepEqual((await read())[1],['sc_z'])
  release()
  assert.deepEqual((await stale)[1],['sc_z','sc_a'])
  assert.deepEqual((await read())[1],['sc_z'])
  assert.deepEqual(calls,{region:3,channels:132})
})
