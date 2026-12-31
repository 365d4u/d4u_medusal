import { publicBanners } from '../src/lib/homepage-banners'
import { catalogFixture } from './storefront-catalog-fixture'
import { GET } from '../src/api/store/homepage-banners/route'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { getHttpResponseFromError } from '@medusajs/framework/http'
import { GET as adminGet, POST as adminSave } from '../src/api/admin/store-management/[section]/route'
import { GET as storeGet } from '../src/api/store/legacy/route'
import {
  formatSmsPhoneDisplay,
  normalizeSmsPhone,
  readHomepageSettings,
  readPublicHomepageSettings,
} from '../src/lib/homepage-settings'
import { managementDb } from '../src/lib/store-management'

const key = 'homepage_settings'
const admin = { params: { section: 'website' }, auth_context: { actor_id: 'staff' } }
const content = {
  top_ads: [{ text: 'Hello', color: 'red' }],
  statement_video: { preview_url: '/poster.jpg', video_url: '/intro.mp4' },
  slides: [{ id: 'new', title: 'New', enabled: true, click_action: 'none' }],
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
      assert.equal(record.revision, record.version)
      assert.ok(Date.parse(record.server_now))
      const { server_now, ...stable } = record
      return stable
    },
    save: async (revision: string, value: unknown) => {
      const res = response()
      await adminSave({ ...admin, body: { key, revision, value } } as any, res as any)
      if (res.code === 409) throw new Error(res.body.message)
      return res.body.value
    },
    store: async () => {
      const res = response()
      await storeGet({ query: { action: key }, scope } as any, res as any)
      assert.equal(res.headers['Cache-Control'], 'no-store')
      const { server_now, next_change_at, ...page } = res.body
      assert.ok(Date.parse(server_now))
      assert.equal(next_change_at, null)
      return page
    },
  }
}

function response() {
  return {
    code: 200, status(code: number) { this.code = code; return this },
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
  assert.deepEqual(await store(), {data:{crisp_enabled:false, slides:[]}})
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

test('sms_rotation normalizes E.164 phones, preserves admin labels, and strictly sanitizes public /store/legacy output', async t => {
  assert.equal(normalizeSmsPhone('+1 (929) 872-7151'), '+19298727151')
  assert.equal(normalizeSmsPhone('+1-617-309-7363'), '+16173097363')
  assert.equal(normalizeSmsPhone('+44 7911 123456'), '+447911123456')
  assert.equal(normalizeSmsPhone('9298727151'), null)
  assert.equal(normalizeSmsPhone('+01234567'), null)
  assert.equal(formatSmsPhoneDisplay('+19298727151'), '+1 (929) 872-7151')
  assert.equal(formatSmsPhoneDisplay('+447911123456'), '+447911123456')

  const envelope = { status: 200, msg: 'success' }
  const { read, save, store } = await fixture(t, { ...envelope, data: content })
  const initial = await read()
  assert.equal(Object.hasOwn(initial.value.data, 'sms_rotation'), false)
  assert.equal(Object.hasOwn((await store()).data, 'sms_rotation'), false)

  const saved = await save(initial.version, {
    data: {
      sms_rotation: {
        enabled: true,
        numbers: [
          {
            id: 'sms_1',
            phone: '+1 (929) 872-7151',
            label: '客服1号机（主力）',
            enabled: true,
          },
          {
            id: 'sms_2',
            phone: '+16173097363',
            label: '客服2号机（备机-停用）',
            enabled: false,
          },
          {
            id: 'sms_3',
            phone: '+44 7911 123456',
            display: '+44 7911 123456',
            label: 'UK Line',
            enabled: true,
          },
        ],
      },
    },
  })

  const expectedAdminSms = {
    enabled: true,
    cookie_days: 30,
    numbers: [
      {
        id: 'sms_1',
        phone: '+19298727151',
        display: '+1 (929) 872-7151',
        label: '客服1号机（主力）',
        enabled: true,
      },
      {
        id: 'sms_2',
        phone: '+16173097363',
        display: '+1 (617) 309-7363',
        label: '客服2号机（备机-停用）',
        enabled: false,
      },
      {
        id: 'sms_3',
        phone: '+447911123456',
        display: '+44 7911 123456',
        label: 'UK Line',
        enabled: true,
      },
    ],
  }
  assert.deepEqual(saved.data.sms_rotation, expectedAdminSms)
  assert.deepEqual((await read()).value.data.sms_rotation, expectedAdminSms)

  // Public storefront endpoint MUST strip internal labels AND disabled entries!
  const publicHomepage = await store()
  assert.deepEqual(publicHomepage.data.sms_rotation, {
    enabled: true,
    cookie_days: 30,
    numbers: [
      { id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151' },
      { id: 'sms_3', phone: '+447911123456', display: '+44 7911 123456' },
    ],
  })
  for (const entry of publicHomepage.data.sms_rotation.numbers) {
    assert.deepEqual(Object.keys(entry).sort(), ['display', 'id', 'phone'])
    assert.equal(Object.hasOwn(entry, 'label'), false)
    assert.equal(Object.hasOwn(entry, 'enabled'), false)
  }
  assert.equal(JSON.stringify(publicHomepage).includes('客服'), false)
  assert.equal(JSON.stringify(publicHomepage).includes('UK Line'), false)
  assert.equal(JSON.stringify(publicHomepage).includes('6173097363'), false)

  // Subsequent Crisp toggle preserves sms_rotation including internal labels and disabled entries
  const afterCrisp = await save((await read()).version, { data: { crisp_enabled: true } })
  assert.deepEqual(afterCrisp.data.sms_rotation, expectedAdminSms)
  assert.equal((await store()).data.crisp_enabled, true)
  assert.equal((await store()).data.sms_rotation.numbers.length, 2)

  // Disabling rotation still strips disabled entries and labels publicly, and allows 0 enabled entries
  await save((await read()).version, {
    data: {
      sms_rotation: {
        enabled: false,
        cookie_days: 7,
        numbers: [
          { id: 'sms_1', phone: '+19298727151', label: 'Paused primary', enabled: false },
        ],
      },
    },
  })
  assert.deepEqual((await store()).data.sms_rotation, {
    enabled: false,
    cookie_days: 7,
    numbers: [],
  })
})

test('sms_rotation rejects invalid payloads, duplicates, over-limit entries, and active-with-0-enabled with HTTP 400', async t => {
  const { read, save, store } = await fixture(t, { data: content })
  const record = await read()

  const validEntry = { id: 'sms_1', phone: '+1 (929) 872-7151', enabled: true }
  const elevenEntries = Array.from({ length: 11 }, (_, idx) => ({
    id: `sms_${idx + 1}`,
    phone: `+192987271${String(idx).padStart(2, '0')}`,
    enabled: true,
  }))

  const invalidCases: Array<{ patch: unknown; pattern: RegExp }> = [
    { patch: { data: { sms_rotation: null } }, pattern: /sms_rotation must be an object/ },
    { patch: { data: { sms_rotation: [] } }, pattern: /sms_rotation must be an object/ },
    {
      patch: { data: { sms_rotation: { enabled: 'true', cookie_days: 30, numbers: [validEntry] } } },
      pattern: /sms_rotation\.enabled must be a boolean/,
    },
    {
      patch: { data: { sms_rotation: { enabled: false, cookie_days: 0, numbers: [] } } },
      pattern: /cookie_days/,
    },
    {
      patch: { data: { sms_rotation: { enabled: false, cookie_days: 366, numbers: [] } } },
      pattern: /cookie_days/,
    },
    {
      patch: { data: { sms_rotation: { enabled: false, cookie_days: 30.5, numbers: [] } } },
      pattern: /cookie_days/,
    },
    {
      patch: { data: { sms_rotation: { enabled: false, cookie_days: '30', numbers: [] } } },
      pattern: /cookie_days/,
    },
    {
      patch: { data: { sms_rotation: { enabled: false, cookie_days: 30, numbers: 'bad' } } },
      pattern: /numbers must be an array/,
    },
    {
      patch: { data: { sms_rotation: { enabled: true, cookie_days: 30, numbers: elevenEntries } } },
      pattern: /at most 10/,
    },
    {
      patch: { data: { sms_rotation: { enabled: true, cookie_days: 30, numbers: [] } } },
      pattern: /Enable at least one SMS number/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: true,
            cookie_days: 30,
            numbers: [{ ...validEntry, enabled: false }],
          },
        },
      },
      pattern: /Enable at least one SMS number/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: false,
            cookie_days: 30,
            numbers: [{ id: 'BAD ID', phone: '+19298727151', enabled: true }],
          },
        },
      },
      pattern: /entry id/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: false,
            cookie_days: 30,
            numbers: [
              { id: 'sms_1', phone: '+19298727151', enabled: true },
              { id: 'sms_1', phone: '+16173097363', enabled: true },
            ],
          },
        },
      },
      pattern: /Duplicate sms_rotation entry id/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: false,
            cookie_days: 30,
            numbers: [
              { id: 'sms_1', phone: '+1 (929) 872-7151', enabled: true },
              { id: 'sms_2', phone: '+19298727151', enabled: true },
            ],
          },
        },
      },
      pattern: /Duplicate sms_rotation phone number/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: false,
            cookie_days: 30,
            numbers: [{ id: 'sms_1', phone: '9298727151', enabled: true }],
          },
        },
      },
      pattern: /valid E\.164/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: false,
            cookie_days: 30,
            numbers: [{ id: 'sms_1', phone: '+123456', enabled: true }],
          },
        },
      },
      pattern: /valid E\.164/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: false,
            cookie_days: 30,
            numbers: [{ id: 'sms_1', phone: '+1234567890123456', enabled: true }],
          },
        },
      },
      pattern: /valid E\.164/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: false,
            cookie_days: 30,
            numbers: [{ id: 'sms_1', phone: '+19298727151;body=hi', enabled: true }],
          },
        },
      },
      pattern: /valid E\.164/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: false,
            cookie_days: 30,
            numbers: [{ id: 'sms_1', phone: '+19298727151', label: 'x'.repeat(61), enabled: true }],
          },
        },
      },
      pattern: /at most 60/,
    },
    {
      patch: {
        data: {
          sms_rotation: {
            enabled: false,
            cookie_days: 30,
            numbers: [{ id: 'sms_1', phone: '+19298727151', label: '<script>alert(1)</script>', enabled: true }],
          },
        },
      },
      pattern: /Active scripts/,
    },
    {
      patch: {
        sms_rotation: { enabled: false, cookie_days: 30, numbers: [] },
        data: { sms_rotation: { enabled: false, cookie_days: 30, numbers: [] } },
      },
      pattern: /Specify sms_rotation only once/,
    },
  ]

  for (const { patch, pattern } of invalidCases) {
    await assert.rejects(save(record.version, patch), error => {
      const { statusCode, body } = getHttpResponseFromError(error)
      assert.equal(statusCode, 400)
      assert.match(body.message!, pattern)
      return true
    })
  }

  // Exact boundary: 10 numbers, cookie_days=365, 60-char label succeeds cleanly
  const tenEntries = elevenEntries.slice(0, 10).map((entry, idx) => ({
    ...entry,
    label: idx === 0 ? 'A'.repeat(60) : undefined,
  }))
  const savedTen = await save(record.version, {
    data: { sms_rotation: { enabled: true, cookie_days: 365, numbers: tenEntries } },
  })
  assert.equal(savedTen.data.sms_rotation.numbers.length, 10)
  assert.equal(savedTen.data.sms_rotation.cookie_days, 365)
  assert.equal((await store()).data.sms_rotation.numbers.length, 10)
})

test('legacy JSON suppresses dormant active rows and private duplicate fields', async t => {
  const sms_rotation = { enabled: false, cookie_days: 91, numbers: [
    { id: 'dormant', phone: '+44123456789', label: 'private canary', enabled: true },
  ] }
  const { read, store } = await fixture(t, {
    crisp_enabled: true, sms_rotation: { ...sms_rotation, enabled: true }, crisp_website_id: 'secret',
    data: { ...content, sms_rotation, contact_channels_settings: { sms_rotation }, actor: 'private' },
  })
  assert.deepEqual((await read()).value.data.sms_rotation.numbers[0].label, 'private canary')
  assert.deepEqual(await store(), { data: { ...content, crisp_enabled: false,
    sms_rotation: { enabled: false, cookie_days: 91, numbers: [] } } })
})

test('sms_rotation handles flat legacy records and fails closed on corrupted stored records', () => {
  const flatRaw = {
    ...content,
    sms_rotation: {
      enabled: true,
      cookie_days: 999,
      numbers: [
        { id: 'sms_1', phone: '+1 (929) 872-7151', label: 'Internal A', enabled: true },
        { id: 'sms_2', phone: '+16173097363', label: 'Retired B', enabled: false },
      ],
    },
  }
  const publicFlat = readPublicHomepageSettings(flatRaw) as Record<string, any>
  assert.deepEqual(publicFlat.sms_rotation, {
    enabled: true,
    cookie_days: 365,
    numbers: [{ id: 'sms_1', phone: '+19298727151', display: '+1 (929) 872-7151' }],
  })
  assert.equal(Object.hasOwn(publicFlat, 'data'), false)

  // Stored record with enabled: true but 0 active numbers fails closed to enabled: false
  const corrupted = {
    sms_rotation: { enabled: true, cookie_days: 30, numbers: [{ id: 'sms_root', phone: '+19298727151', label: 'Leak', enabled: true }] },
    data: {
      sms_rotation: {
        enabled: true,
        cookie_days: -10,
        numbers: [{ id: 'sms_1', phone: '+19298727151', label: 'Disabled', enabled: false }],
      },
    },
  }
  const publicCorrupted = readPublicHomepageSettings(corrupted) as Record<string, any>
  assert.equal(Object.hasOwn(publicCorrupted, 'sms_rotation'), false)
  assert.deepEqual(publicCorrupted.data.sms_rotation, {
    enabled: false,
    cookie_days: 1,
    numbers: [],
  })
})

test('banner saves persist legacy IDs, preserve siblings, reject conflicting revisions and audit staff', async t => {
  const legacy = { image_url: '/a.webp', link_url: '/contact#open-contact' }
  const siblings = { livestream: { url: '/watch' }, scalar: 42, top_ads: ['keep'] }
  const { read, save } = await fixture(t, { status: 200, opaque: 'keep', data: { ...siblings, slides: [legacy] } })
  const record = await read()
  const [first] = record.value.data.slides
  assert.equal(first.id, (await read()).value.data.slides[0].id)
  assert.equal(first.enabled, true)
  assert.equal(first.click_action, 'contact_menu')
  await assert.rejects(save(record.version, { slides: [{ ...first, starts_at:'bad' }] }), /Invalid slides/)
  const slides = [{ ...first, enabled:false }, { id:'future', starts_at:'2099-01-01T00:00:00Z' }]
  const saved = await save(record.version, { slides })
  assert.deepEqual(saved, { status:200, opaque:'keep', data:{...siblings, slides:[
    slides[0], { ...slides[1], enabled:true, click_action:'none' },
  ]} })
  await assert.rejects(save(record.version, { slides:[] }), /section changed/)
  const audit = await managementDb().query("SELECT payload FROM d4u_content_record WHERE key LIKE 'admin-event:%'")
  assert.equal(audit.rows.length, 1)
  assert.equal(audit.rows[0].payload.actor, 'staff')
  const res = response()
  await storeGet({ query:{action:key} } as any, res as any)
  assert.deepEqual(res.body.data.slides, [])
  assert.deepEqual(res.body.data.livestream, siblings.livestream)
  assert.equal(res.body.next_change_at, '2099-01-01T00:00:00.000Z')
  assert.ok(Date.parse(res.body.server_now))
  assert.equal(res.headers['Cache-Control'], 'no-store')
})

test('flat settings accept wrapped patches and never expose stale shadow slides', async t => {
  const { read, save, store } = await fixture(t, { slides:[{image_url:'/a.webp'}], top_ads:[] })
  const record = await read()
  const saved = await save(record.version, { data:{slides:[{image_url:'/b.webp'}]} })
  assert.equal(saved.slides[0].image_url, '/b.webp')
  assert.equal(saved.slides[0].id, (await store()).slides[0].id)
  assert.deepEqual(saved.top_ads, [])
  assert.equal(saved.data, undefined)
})

test('store banner view uses nested slides first, filters live sales and rejects missing channels', async () => {
  const page = { slides:[{id:'shadow'}], data:{slides:[
    {id:'off',enabled:false}, {id:'normal'}, {id:'live',show_during_live_sale:true},
    {id:'future',starts_at:'2099-01-01T00:00:00Z'}, {id:'broken',ends_at:'bad'},
  ]} }
  const view = publicBanners(page,0,true)
  assert.deepEqual(view.slides.map(s=>s.id),['live'])
  assert.equal(view.next_change_at,'2099-01-01T00:00:00.000Z')
  assert.equal(view.is_live_sale,true)
  const res = response()
  await GET({} as any,res as any)
  assert.equal(res.code,403)
  assert.equal(res.headers['Cache-Control'],'no-store')
})

test('dedicated store endpoint follows channel-scoped live inventory without leaking settings', async t => {
  const { pg, scope } = await catalogFixture(t, 2)
  await pg.exec(`INSERT INTO d4u_content_record VALUES ('home','homepage_settings',
    '{"data":{"sms_rotation":{"private":"hidden"},"slides":[{"id":"normal"},{"id":"sale","show_during_live_sale":true}]}}',null);
    UPDATE product_variant SET manage_inventory=false,
      metadata='{"sale":{"enabled":true,"price":25,"for_live":true,"total":3}}' WHERE product_id='p2'`)
  const read = async (channel: string) => {
    const res = response()
    await GET({scope,publishable_key_context:{sales_channel_ids:[channel]}} as any,res as any)
    assert.equal(res.headers['Cache-Control'],'no-store')
    assert.deepEqual(Object.keys(res.body).sort(),['is_live_sale','next_change_at','server_now','slides'])
    return [res.body.is_live_sale, ...res.body.slides.map(row=>row.id)]
  }
  assert.deepEqual(await read('A'),[true,'sale'])
  assert.deepEqual(await read('B'),[false,'normal','sale'])
  await pg.exec("UPDATE product SET status='draft' WHERE id='p2'")
  assert.deepEqual(await read('A'),[false,'normal','sale'])
})
