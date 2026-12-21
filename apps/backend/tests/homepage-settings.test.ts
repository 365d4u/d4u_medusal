import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { getHttpResponseFromError } from '@medusajs/framework/http'
import { GET as adminGet, POST as adminSave } from '../src/api/admin/store-management/[section]/route'
import { GET as storeGet } from '../src/api/store/legacy/route'
import { readHomepageSettings } from '../src/lib/homepage-settings'
import { managementDb } from '../src/lib/store-management'

const key = 'homepage_settings'
const admin = { params: { section: 'website' }, auth_context: { actor_id: 'staff' } }
const content = {
  top_ads: [{ text: 'Hello', color: 'red' }],
  statement_video: { preview_url: '/poster.jpg', video_url: '/intro.mp4' },
  slides: [{ title: 'New' }],
}

async function fixture(t: TestContext, initial?: object) {
  const env = process.env
  process.env = { ...env, DATABASE_URL: 'postgres://homepage-fixture' }
  t.after(() => { process.env = env })
  const pg = new PGlite()
  t.after(() => pg.close())
  await pg.exec(`
    CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,
      created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
    CREATE UNIQUE INDEX active_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1';
  `)
  if (initial) await pg.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)', ['home',key,initial])
  const query = pg.query.bind(pg)
  t.mock.method(managementDb(), 'query', query)
  t.mock.method(managementDb(), 'connect', async () => ({ query, release() {} }))
  const scope = { resolve: () => ({
    listContentRecords: async ({ key }) =>
      (await pg.query('SELECT payload FROM d4u_content_record WHERE key=$1', [key])).rows,
  }) }
  return {
    read: async () => {
      const res = response()
      await adminGet(admin as any, res as any)
      assert.equal(res.headers['Cache-Control'], 'private, no-store')
      const record = res.body.records.find(r => r.key === key)
      assert.ok(record.version)
      return record
    },
    save: async (revision: string, value: unknown) => {
      const res = response()
      await adminSave({ ...admin, body: { key, revision, value } } as any, res as any)
      return res.body.value
    },
    store: async () => {
      const res = response()
      await storeGet({ query: { action: key }, scope } as any, res as any)
      assert.equal(res.headers['Cache-Control'], 'no-store')
      return res.body
    },
  }
}

function response() {
  return {
    headers: {} as Record<string, string>, body: undefined as any,
    setHeader(name: string, value: string) { this.headers[name] = value },
    json(value: unknown) { this.body = value },
  }
}

test('only a stored boolean true enables Crisp, including on legacy documents', () => {
  for (const crisp_enabled of [null, undefined, 'false', 'true', 0, 1, {}, [], false, true]) {
    const fields = { ...content, crisp_enabled }
    const expected = { ...content, crisp_enabled: crisp_enabled === true }
    assert.deepEqual(readHomepageSettings(fields), expected)
    assert.deepEqual(readHomepageSettings({ data: fields }), { data: expected })
  }
})

test('an absent homepage defaults off and can be saved with its original revision', async t => {
  const { read, save, store } = await fixture(t)
  const record = await read()
  assert.deepEqual(record.value, { data: { crisp_enabled: false } })
  assert.deepEqual(await store(), record.value)
  assert.deepEqual(await save(record.version, { data: content }), { data: { ...content, crisp_enabled: false } })
})

test('Crisp updates preserve the homepage, honor revisions and reach the next Store request', async t => {
  const envelope = { status: 200, msg: 'success' }
  const { read, save, store } = await fixture(t, { ...envelope, data: content })
  const record = await read()
  assert.deepEqual(record.value, { ...envelope, data: { ...content, crisp_enabled: false } })
  const enabled = { ...envelope, data: { ...content, crisp_enabled: true } }
  assert.deepEqual(await save(record.version, { data: { crisp_enabled: true } }), enabled)
  assert.deepEqual(await store(), enabled)
  const next = await read()
  assert.deepEqual(next.value, enabled)
  assert.notEqual(next.version, record.version)
  await assert.rejects(save(record.version, { data: { crisp_enabled: false } }), /section changed/)
  const changed = { ...enabled, data: { ...enabled.data, top_ads: [] } }
  assert.deepEqual(await save(next.version, { data: { top_ads: [] } }), changed)
  assert.deepEqual(await store(), changed)
  const disabled = { ...changed, data: { ...changed.data, crisp_enabled: false } }
  assert.deepEqual(await save((await read()).version, { data: { crisp_enabled: false } }), disabled)
  assert.deepEqual(await store(), disabled)
  assert.deepEqual((await read()).value, disabled)
})

test('invalid Crisp writes return HTTP 400 without changing the revision or the switch', async t => {
  const { read, save, store } = await fixture(t, { data: { ...content, crisp_enabled: true } })
  const record = await read()
  for (const crisp_enabled of [null, undefined, 'false', 'true', 0, 1, {}, []]) {
    for (const patch of [{ crisp_enabled }, { data: { crisp_enabled } }]) {
      await assert.rejects(save(record.version, patch), error => {
        const { statusCode, body } = getHttpResponseFromError(error)
        assert.equal(statusCode, 400)
        assert.match(body.message!, /crisp_enabled/)
        return true
      })
    }
  }
  assert.deepEqual(await read(), record)
  assert.deepEqual(await store(), record.value)
})

test('a flat legacy homepage stays flat and a null flag fails closed', async t => {
  const { read, save, store } = await fixture(t, { ...content, crisp_enabled: null })
  const record = await read()
  assert.deepEqual(record.value, { ...content, crisp_enabled: false })
  assert.deepEqual(await store(), record.value)
  await save(record.version, { crisp_enabled: true })
  assert.deepEqual(await store(), { ...content, crisp_enabled: true })
  await save((await read()).version, { data: { crisp_enabled: false } })
  assert.deepEqual(await store(), record.value)
})
