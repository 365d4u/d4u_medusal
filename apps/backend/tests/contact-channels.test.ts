import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { getHttpResponseFromError } from '@medusajs/framework/http'
import { GET, POST } from '../src/api/admin/store-management/[section]/route'
import { GET as store } from '../src/api/store/contact-channels/route'
import { GET as legacy } from '../src/api/store/legacy/route'
import { CONTACT_CHANNELS_KEY, websiteVersion } from '../src/lib/contact-channels'
import { inheritedContactChannels } from '../src/lib/homepage-settings'
import { managementDb, WEBSITE_CONTENT } from '../src/lib/store-management'
import {
  DEFAULT_CONTACT_CHANNELS_SETTINGS, PRIMARY_SMS_CONTACT, type AdminContactChannelsResponse,
} from '../src/shared/contracts'

const home = 'homepage_settings'
const section = 'contact-channels'
const schemaSql = [
  'CREATE TABLE d4u_content_record(id text PRIMARY KEY, key text, payload jsonb NOT NULL, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), deleted_at timestamptz)',
  'CREATE UNIQUE INDEX active_key ON d4u_content_record(key) WHERE deleted_at IS NULL',
  "CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1'",
]
const inherited = {
  crisp_enabled: true,
  sms_rotation: {
    enabled: true, cookie_days: 71, numbers: [
      { id: 'sms_3', phone: '+44 7911 123456', display: 'London 07911 123456', enabled: true, label: 'PRIVATE-A' },
      { id: 'old', phone: '+16175559999', display: 'INACTIVE', enabled: false, label: 'PRIVATE-B' },
      { id: 'sms_1', phone: '+1 (929) 872-7151', enabled: true, label: 'PRIVATE-C' },
    ],
  },
}
const expectedPool = {
  enabled: true, cookie_days: 71, numbers: [
    { ...inherited.sms_rotation.numbers[0], phone: '+447911123456' },
    inherited.sms_rotation.numbers[1],
    { ...inherited.sms_rotation.numbers[2], phone: '+19298727151', display: '+1 (929) 872-7151' },
  ],
}
const page = {
  status: 200, msg: 'ok', data: { ...inherited, top_ads: [{ text: 'old' }], custom: 'keep privately' },
}

async function fixture(t: TestContext, initial?: unknown, postgres = false) {
  const previous = process.env
  process.env = { ...previous, DATABASE_URL: 'postgres://contacts-fixture' }
  t.after(() => { process.env = previous })
  if (postgres) {
    const url = new URL(process.env.CONTACT_CHANNELS_TEST_PG_URL!)
    assert.equal(url.hostname, '127.0.0.1')
    assert.ok(Number(url.port) > 10000 && !url.search)
    const schema = 'contact_test_' + randomUUID().replace(/-/g, '')
    url.searchParams.set('options', '-c search_path=' + schema)
    process.env.DATABASE_URL = url.href
    const db = managementDb()
    await db.query('CREATE SCHEMA ' + schema)
    t.after(async () => {
      try { await db.query('DROP SCHEMA ' + schema + ' CASCADE') } finally { await db.end() }
    })
  } else {
    const pg = new PGlite()
    t.after(() => pg.close())
    const query = pg.query.bind(pg)
    t.mock.method(managementDb(), 'query', query)
    t.mock.method(managementDb(), 'connect', async () => ({ query, release() {} }))
  }
  const db = managementDb()
  for (const sql of schemaSql) await db.query(sql)
  if (initial !== undefined) await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$1,$2)',
    [home, JSON.stringify(initial)])
  return {
    db,
    async stored(key = CONTACT_CHANNELS_KEY) {
      return (await db.query('SELECT payload FROM d4u_content_record WHERE key=$1', [key])).rows[0]?.payload
    },
    async audits() {
      return (await db.query("SELECT payload FROM d4u_content_record WHERE key LIKE 'admin-event:%'")).rows
    },
    async replace(value: unknown, key = home) {
      await db.query('UPDATE d4u_content_record SET payload=$2 WHERE key=$1', [key, JSON.stringify(value)])
    },
  }
}

async function call(handler: typeof GET, body?: unknown, resource = section) {
  const req = {
    params: { section: resource }, body, query: { action: home }, auth_context: { actor_id: 'operator' },
    scope: { resolve() { return {} } },
  }
  const response = {
    headers: {} as Record<string, string>, code: 200, data: undefined as any,
    setHeader(key: string, value: string) { this.headers[key] = value },
    status(code: number) { this.code = code; return this },
    json(data: unknown) { this.data = data },
  }
  await handler(req as any, response as any)
  assert.match(response.headers['Cache-Control'], /no-store/)
  return response
}
async function read(): Promise<AdminContactChannelsResponse> {
  const res = await call(GET)
  assert.equal(res.code, 200)
  return res.data
}
const save = (settings: AdminContactChannelsResponse) =>
  call(POST, { revision: settings.version, value: settings.value })
const website = (value: unknown, revision: string) => call(POST, { key: home, revision, value }, 'website')
async function publicBodies() {
  const current = await call(store)
  const old = await call(legacy)
  assert.equal(current.code, 200)
  assert.equal(old.code, 200)
  const bodies = { current: current.data, old: old.data }
  assert.doesNotMatch(JSON.stringify(bodies), /PRIVATE|INACTIVE|16175559999|CANARY|crisp_website_id|"label":|contact_channels_settings|actor_id|custom":/)
  return bodies
}

test('flat and wrapped legacy settings preserve exact active and inactive order, remarks, formatting and days', () => {
  for (const raw of [inherited, page, { ...page, ...inherited }]) {
    const { value, adoption_warning } = inheritedContactChannels(raw)
    assert.equal(adoption_warning, null)
    assert.equal(value.crisp.enabled, true)
    assert.equal(value.sms.visible, true)
    assert.deepEqual(value.sms.pool, expectedPool)
  }
  assert.deepEqual(inheritedContactChannels(undefined).value, DEFAULT_CONTACT_CHANNELS_SETTINGS)
  assert.equal(inheritedContactChannels({ sms_rotation: { enabled: false, numbers: [] } }).value.sms.pool.cookie_days, 30)
  assert.equal(inheritedContactChannels({ data: null, ...inherited }).value.sms.pool.numbers[0].label, 'PRIVATE-A')
  for (const bad of [null, 'wrong', [], { data: null }, { data: [] }, { data: { crisp_enabled: 'true' } },
    { ...page, crisp_enabled: false }, { data: {}, sms_rotation: inherited.sms_rotation },
    { sms_rotation: { ...inherited.sms_rotation, extra: true } },
    { sms_rotation: { ...inherited.sms_rotation, cookie_days: 0 } },
    { sms_rotation: { enabled: true, numbers: [] } },
    { sms_rotation: { ...inherited.sms_rotation, numbers: [...inherited.sms_rotation.numbers, {}] } }])
    assert.ok(inheritedContactChannels(bad).adoption_warning)
})

test('defaults enable quick email while keeping header WhatsApp off until selected', async t => {
  const { db, stored, audits } = await fixture(t)
  const { value } = await read()
  assert.equal(value.sms.public_label, 'iMessage')
  assert.deepEqual(value.surfaces.quick, ['live_chat', 'sms', 'whatsapp', 'phone', 'email'])
  assert.deepEqual(value.surfaces.header, ['email', 'sms', 'phone'])
  const { current } = await publicBodies()
  assert.ok(current.channels.email && current.channels.whatsapp)
  assert.deepEqual(current.surfaces.quick, ['sms', 'whatsapp', 'phone', 'email'])
  assert.deepEqual(current.surfaces.header, ['email', 'sms', 'phone'])

  value.crisp.enabled = true
  value.surfaces.quick = ['phone', 'live_chat', 'whatsapp']
  value.surfaces.header = ['sms', 'email']
  await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$1,$2)',
    [CONTACT_CHANNELS_KEY, JSON.stringify(value)])
  const saved = await read()
  assert.equal(saved.source, 'contact_channels')
  assert.deepEqual(saved.value, value)
  assert.deepEqual((await publicBodies()).current.surfaces, value.surfaces)
  assert.deepEqual((await save(saved)).data, saved)
  assert.deepEqual(await stored(), value)
  assert.deepEqual(await audits(), [])
})

test('publishing quick email and header WhatsApp preserves order and filters unavailable destinations', async t => {
  const { stored } = await fixture(t)
  const draft = await read()
  draft.value.email.address = 'quotes@example.com'
  draft.value.surfaces.quick = ['phone', 'email', 'sms']
  draft.value.surfaces.header = ['sms', 'whatsapp', 'phone']
  const published = await save(draft)
  assert.equal(published.code, 200)
  assert.deepEqual(published.data.value, draft.value)
  assert.deepEqual(await stored(), draft.value)
  const { current } = await publicBodies()
  assert.equal(current.channels.email.address, 'quotes@example.com')
  assert.deepEqual(current.channels.whatsapp.numbers, [
    { id: 'wa_1', phone: '+16173097363', display: '+1 (617) 309-7363' },
  ])
  assert.deepEqual(current.surfaces.quick, draft.value.surfaces.quick)
  assert.deepEqual(current.surfaces.header, draft.value.surfaces.header)

  const hide = await read()
  hide.value.email.visible = false
  hide.value.whatsapp.visible = false
  assert.equal((await save(hide)).code, 200)
  const hidden = (await publicBodies()).current
  assert.equal(hidden.channels.email, undefined)
  assert.equal(hidden.channels.whatsapp, undefined)
  assert.deepEqual(hidden.surfaces.quick, ['phone', 'sms'])
  assert.deepEqual(hidden.surfaces.header, ['sms', 'phone'])

  const disablePool = await read()
  disablePool.value.email.visible = true
  disablePool.value.whatsapp.visible = true
  disablePool.value.whatsapp.pool.enabled = false
  assert.equal((await save(disablePool)).code, 200)
  const disabled = (await publicBodies()).current
  assert.deepEqual(disabled.surfaces.quick, draft.value.surfaces.quick)
  assert.equal(disabled.channels.whatsapp, undefined)
  assert.deepEqual(disabled.surfaces.header, ['sms', 'phone'])
  assert.deepEqual((await stored()).surfaces, draft.value.surfaces)
})

test('absence, raw revision invalidation, blocked lossy adoption and no resurrection from a broken hub', async t => {
  const { db, stored, replace, audits } = await fixture(t)
  const absent = await read()
  assert.equal(absent.updated_at, null)
  assert.equal(absent.source, 'inherited_homepage')
  assert.deepEqual(absent.value, DEFAULT_CONTACT_CHANNELS_SETTINGS)
  assert.equal(await stored(), undefined)
  assert.equal(WEBSITE_CONTENT.includes(CONTACT_CHANNELS_KEY), false)
  await db.query("INSERT INTO d4u_content_record(id,key,payload) VALUES ('h',$1,'{}')", [home])
  const empty = await read()
  assert.notEqual(absent.version, empty.version)
  assert.deepEqual(absent.value, empty.value)
  const stale = await save(absent)
  assert.equal(stale.code, 409)
  assert.equal(stale.data.code, 'CONFIG_CHANGED')
  assert.equal(stale.data.revision, empty.version)
  for (const broken of [{ ...page, crisp_enabled: false }, { data: ['CANARY'], ...inherited },
    { ...inherited, sms_rotation: { ...inherited.sms_rotation, cookie_days: -1 } }]) {
    await replace(broken)
    const warning = await read()
    assert.ok(warning.adoption_warning)
    const result = await save(warning)
    assert.equal(result.code, 409)
    assert.equal(result.data.code, 'ADOPTION_BLOCKED')
    assert.equal(await stored(), undefined)
    const { current, old } = await publicBodies()
    assert.equal(current.crisp_enabled, false)
    assert.equal(current.channels.sms, undefined)
    if ('data' in broken && Array.isArray(broken.data)) {
      assert.equal(old.crisp_enabled, false)
      assert.deepEqual(old.sms_rotation.numbers, [])
    }
  }
  assert.deepEqual(await audits(), [])
  await replace(inherited)
  const fixed = await read()
  assert.equal((await save(fixed)).code, 200)
  const invalidEmail = structuredClone(fixed.value)
  invalidEmail.surfaces.quick.push('email')
  invalidEmail.email.address = 'invalid'
  const emptyWhatsApp = structuredClone(fixed.value)
  emptyWhatsApp.surfaces.header.push('whatsapp')
  emptyWhatsApp.whatsapp.pool.numbers[0].enabled = false
  for (const corrupt of [null, { ...fixed.value, schema_version: 2 }, { ...fixed.value, actor_id: 'CANARY' },
    invalidEmail, emptyWhatsApp]) {
    await replace(corrupt, CONTACT_CHANNELS_KEY)
    assert.equal((await call(GET)).code, 503)
    assert.equal((await call(store)).code, 503)
    assert.equal((await save(fixed)).code, 503)
    const old = (await call(legacy)).data
    assert.equal(old.crisp_enabled, false)
    assert.equal(old.sms_rotation.enabled, false)
    assert.deepEqual(old.sms_rotation.numbers, [])
    assert.doesNotMatch(JSON.stringify(old), /PRIVATE|CANARY/)
  }
})

test('first save adopts without rewriting the homepage, returns JSONB revision, audits sections and protects both projections', async t => {
  const source = { ...page, actor_id: 'CANARY', data: {
    ...page.data, crisp_website_id: 'CANARY', contact_channels_settings: { label: 'CANARY' },
  } }
  const { stored, audits, replace } = await fixture(t, source)
  const draft = await read()
  assert.equal(draft.source, 'inherited_homepage')
  assert.deepEqual(draft.value.sms.pool, expectedPool)
  const active = [
    { id: 'sms_3', phone: '+447911123456', display: 'London 07911 123456' }, { ...PRIMARY_SMS_CONTACT, id: 'sms_1' },
  ]
  const inheritedPublic = await publicBodies()
  assert.deepEqual(inheritedPublic.current.channels.sms.numbers, active)
  assert.deepEqual(inheritedPublic.old.data.sms_rotation.numbers, active)
  draft.value.whatsapp.greeting = 'Can you help?'
  draft.value.whatsapp.pool.cookie_days = 11
  draft.value.whatsapp.pool.numbers.push(
    { id: 'wa_2', phone: '+44223344556', display: 'London', label: 'PRIVATE-D', enabled: true },
    { id: 'wa_3', phone: '+16175559999', display: 'INACTIVE', label: 'PRIVATE-E', enabled: false })
  draft.value.social.tiktok.visible = false
  draft.value.email.visible = false
  draft.value.phone.visible = false
  draft.value.crisp.enabled = false
  const result = await save(draft)
  assert.equal(result.code, 200)
  assert.equal(result.data.source, 'contact_channels')
  assert.equal(result.data.adoption_warning, null)
  assert.ok(result.data.updated_at)
  assert.notEqual(result.data.version, draft.version)
  assert.deepEqual(result.data, await read())
  assert.deepEqual(result.data.value, await stored())
  assert.deepEqual(result.data.value, draft.value)
  assert.deepEqual(await stored(home), source)
  const { current, old } = await publicBodies()
  assert.deepEqual(Object.keys(current).sort(), ['channels', 'crisp_enabled', 'schema_version', 'support', 'surfaces'])
  assert.equal(current.crisp_enabled, false)
  assert.deepEqual(current.channels.sms.numbers, active)
  assert.equal(current.channels.whatsapp.greeting, 'Can you help?')
  assert.equal(current.channels.whatsapp.cookie_days, 11)
  assert.deepEqual(current.channels.whatsapp.numbers, [
    { id: 'wa_1', phone: '+16173097363', display: '+1 (617) 309-7363' },
    { id: 'wa_2', phone: '+44223344556', display: 'London' },
  ])
  assert.equal(current.channels.facebook.url, 'https://www.facebook.com/p/Custom365d-100085503407078/')
  assert.equal(current.channels.phone, undefined)
  assert.equal(current.channels.email, undefined)
  assert.equal(current.channels.tiktok, undefined)
  assert.deepEqual(current.surfaces, { floating_enabled: true, quick: ['sms','whatsapp'], header: ['sms'],
    custom365d: ['sms','whatsapp'], contact: ['sms','whatsapp','instagram'], footer_social: ['instagram','facebook','youtube'] })
  assert.ok(Date.parse(old.server_now))
  assert.deepEqual(old, { server_now: old.server_now, next_change_at: null,
    status: 200, msg: 'ok', data: { slides: [], top_ads: page.data.top_ads, crisp_enabled: false,
    sms_rotation: { enabled: true, cookie_days: 71, numbers: active } } })
  await replace({ ...source, data: { ...source.data, top_ads: [] }, sms_rotation: { label: 'CANARY' } })
  assert.deepEqual(await read(), result.data)
  assert.deepEqual((await publicBodies()).current, current)
  assert.deepEqual((await save(result.data)).data, result.data)
  const events = await audits()
  assert.equal(events.length, 1)
  const audit = events[0].payload
  assert.equal(audit.subject, CONTACT_CHANNELS_KEY)
  assert.equal(audit.actor, 'operator')
  assert.equal(audit.before.version, draft.version)
  assert.equal(audit.after.version, result.data.version)
  assert.deepEqual(audit.after.changed_sections.sort(), ['crisp','email','phone','social','whatsapp'])
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE|INACTIVE|CANARY|London|447911123456/)
})

test('disabled legacy pool is preserved privately, only approved SMS primary is served, and invisible means no destination', async t => {
  const source = { ...inherited, sms_rotation: { ...inherited.sms_rotation, enabled: false } }
  await fixture(t, source)
  const draft = await read()
  assert.deepEqual(draft.value.sms.pool, { ...expectedPool, enabled: false })
  const off = { enabled: false, cookie_days: 71, numbers: [] }
  for (const publish of [false, true]) {
    if (publish) assert.equal((await save(draft)).code, 200)
    const { current, old } = await publicBodies()
    assert.deepEqual(current.channels.sms.numbers, [PRIMARY_SMS_CONTACT])
    assert.deepEqual(old.sms_rotation, off)
    assert.doesNotMatch(JSON.stringify({ current, old }), /447911123456|London|sms_3|sms_1/)
  }
  const hidden = await read()
  hidden.value.sms.pool.enabled = true
  hidden.value.sms.visible = false
  hidden.value.whatsapp.visible = false
  hidden.value.whatsapp.greeting = 'CANARY'
  assert.equal((await save(hidden)).code, 200)
  const { current, old } = await publicBodies()
  assert.equal(current.channels.sms, undefined)
  assert.equal(current.channels.whatsapp, undefined)
  assert.deepEqual(current.surfaces.quick, ['live_chat','phone','email'])
  assert.deepEqual(old.sms_rotation, off)
  assert.doesNotMatch(JSON.stringify({ current, old }), /447911123456|929|16173097363/)
})

test('malformed saves, duplicate or reassigned IDs, empty pools and dead ends never commit', async t => {
  const { stored, audits } = await fixture(t)
  const settings = await read()
  for (const mutate of [
    (v: any) => v.email.extra = 'x', (v: any) => v.crisp.enabled = 'true',
    (v: any) => v.social.instagram.handle = 'http://elsewhere',
    (v: any) => v.sms.pool.numbers[0].phone = '+14155557777',
    (v: any) => { v.surfaces.quick = ['email']; v.email.address = 'invalid' },
    (v: any) => { v.surfaces.header = ['whatsapp']; v.whatsapp.pool.numbers[0].enabled = false },
    (v: any) => v.surfaces.quick = ['email', 'email'],
    (v: any) => v.surfaces.header = ['whatsapp', 'sms', 'whatsapp'],
    (v: any) => { v.sms.pool.enabled = true; v.sms.pool.numbers = [] },
    (v: any) => v.sms.pool.numbers.push(v.sms.pool.numbers[0]),
    (v: any) => v.whatsapp.pool.numbers.push({ ...v.whatsapp.pool.numbers[0], id: 'a', phone: '+1(617)3097363' }),
    (v: any) => v.surfaces.contact = ['instagram','live_chat'],
    (v: any) => { v.surfaces.contact = ['email']; v.email.visible = false },
  ]) {
    const draft = structuredClone(settings)
    mutate(draft.value)
    await assert.rejects(save(draft), error => getHttpResponseFromError(error).statusCode === 400)
  }
  await assert.rejects(call(POST, { revision: settings.version, value: settings.value, actor: 'other' }), /revision/)
  await assert.rejects(call(POST, { revision: settings.version, changes: {} }), /revision/)
  await assert.rejects(call(POST, { key: CONTACT_CHANNELS_KEY, value: {} }, 'website'), /Unsupported/)
  assert.equal(await stored(), undefined)
  assert.deepEqual(await audits(), [])
  const initial = (await save(settings)).data
  assert.notEqual(initial.version, settings.version)
  initial.value.whatsapp.pool.numbers[0].id = 'new_wa'
  const replaced = (await save(initial)).data
  replaced.value.whatsapp.pool.numbers[0].id = 'wa_1'
  await assert.rejects(save(replaced), /Retired/)
  assert.equal((await stored()).whatsapp.pool.numbers[0].id, 'new_wa')
})

test('audit failure rolls back first adoption and subsequent edits', async t => {
  const { db, stored, audits } = await fixture(t, page)
  for (const first of [true, false]) {
    const draft = await read()
    const before = await stored()
    const records = await audits()
    draft.value.phone.visible = false
    await db.query("ALTER TABLE d4u_content_record ADD CONSTRAINT stop_audit CHECK (key NOT LIKE 'admin-event:%') NOT VALID")
    await assert.rejects(save(draft), /stop_audit/)
    assert.deepEqual(await stored(), before)
    assert.deepEqual(await audits(), records)
    await db.query('ALTER TABLE d4u_content_record DROP CONSTRAINT stop_audit')
    if (first) assert.equal((await save(await read())).code, 200)
  }
})

test('old website clients can carry unchanged contacts and edit unrelated data but never overwrite adopted settings', async t => {
  const { stored, audits } = await fixture(t, page)
  const record = (await call(GET, undefined, 'website')).data.records.find(r => r.key === home)
  const inheritedDraft = await read()
  const edited = await website({ data: { top_ads: [] } }, record.version)
  assert.equal(edited.code, 200)
  const conflict = await save(inheritedDraft)
  assert.equal(conflict.code, 409)
  assert.equal(conflict.data.code, 'CONFIG_CHANGED')
  assert.equal(conflict.data.revision, (await read()).version)
  const draft = await read()
  draft.value.crisp.enabled = false
  draft.value.sms.visible = false
  const published = (await save(draft)).data
  const before = await stored(home)
  const revision = websiteVersion(before)
  for (const patch of [{ crisp_enabled: false }, { data: { crisp_enabled: false } },
    { sms_rotation: { enabled: false, numbers: [] } }, { data: { sms_rotation: null } },
    { crisp_enabled: true, data: { crisp_enabled: false } }]) {
    const blocked = await website(patch, revision)
    assert.equal(blocked.code, 409)
    assert.equal(blocked.data.code, 'CONTACT_CHANNELS_MOVED')
    assert.deepEqual(await stored(home), before)
  }
  const livestream = { enabled: true, label: 'Live', url: 'https://example.test' }
  const result = await website({ ...record.value, data: { ...record.value.data, livestream } }, revision)
  assert.equal(result.code, 200)
  assert.deepEqual(await stored(home), { ...before, data: { ...before.data, top_ads: page.data.top_ads, livestream } })
  assert.equal((await website({ slides: [{ title: 'New' }] }, websiteVersion(await stored(home)))).code, 200)
  const [slide] = (await stored(home)).data.slides
  assert.match(slide.id, /^hero_/)
  assert.deepEqual(slide, { id: slide.id, title: 'New', enabled: true, click_action: 'none' })
  assert.deepEqual(await read(), published)
  assert.doesNotMatch(JSON.stringify(await audits()), /PRIVATE/)
})

test('unrelated edits preserve a damaged adoption source and frozen flat raw fields after repair', async t => {
  const source = { ...inherited, sms_rotation: { ...inherited.sms_rotation, cookie_days: 999 } }
  const { replace, stored } = await fixture(t, source)
  const old = (await call(GET, undefined, 'website')).data.records.find(r => r.key === home)
  assert.ok((await read()).adoption_warning)
  assert.equal((await website({ ...old.value, top_ads: [] }, old.version)).code, 200)
  assert.deepEqual(await stored(home), { ...source, top_ads: [] })
  assert.ok((await read()).adoption_warning)
  await replace(inherited)
  assert.equal((await save(await read())).code, 200)
  const revision = websiteVersion(await stored(home))
  assert.equal((await website({ data: { sms_rotation: { enabled: false } } }, revision)).code, 409)
  const carried = { data: { sms_rotation: expectedPool, crisp_enabled: true, hero_title: 'New' } }
  assert.equal((await website(carried, revision)).code, 200)
  assert.deepEqual(await stored(home), { ...inherited, hero_title: 'New' })
})

if (process.env.CONTACT_CHANNELS_TEST_PG_URL) test('PG17 serializes competing publishers and the website adoption race', async t => {
  const { db, stored, audits } = await fixture(t, page, true)
  const initial = await read()
  const a = structuredClone(initial)
  a.value.crisp.enabled = false
  const b = structuredClone(initial)
  b.value.sms.visible = false
  const responses = await Promise.all([save(a), save(b)])
  assert.deepEqual(responses.map(r => r.code).sort(), [200, 409])
  const error = responses.find(r => r.code === 409)!.data
  assert.equal(error.code, 'CONFIG_CHANGED')
  assert.equal(error.revision, (await read()).version)
  assert.equal((await audits()).length, 1)
  assert.deepEqual((await read()).value, await stored())
  await db.query('DELETE FROM d4u_content_record WHERE key=$1', [CONTACT_CHANNELS_KEY])
  const draft = await read()
  const [websiteResult, first] = await Promise.all([
    website({ crisp_enabled: false }, websiteVersion(await stored(home))), save(draft),
  ])
  assert.deepEqual([websiteResult.code, first.code].sort(), [200, 409])
  if (first.code === 409) {
    assert.equal(first.data.code, 'CONFIG_CHANGED')
    assert.equal(await stored(), undefined)
    assert.equal((await read()).value.crisp.enabled, false)
  } else {
    assert.equal(websiteResult.data.code, 'CONTACT_CHANNELS_MOVED')
    assert.deepEqual((await read()).value, draft.value)
  }
})
