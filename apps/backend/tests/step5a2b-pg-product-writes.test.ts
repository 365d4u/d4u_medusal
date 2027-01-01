import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { sharedPool, activeSharedPoolCount } from '../src/db/pool'
import { PRODUCT_OPTION_MERGE_LOCK_KEY } from '../src/lib/admin-option-governance'
import { productSpecSchema } from '../src/modules/customization/schema-product-spec'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import {
  FASTIFY_COPROCESS_ROUTES,
  STEP5A2B_FASTIFY_ROUTES,
  createRouteMatcher,
} from '../src/server/core/routes-manifest'
import { apiMethods, catalogStaff, catalogTestEnv, concrete, files, listen, src } from './catalog-http-fixture'

test('four product POST routes, no framework writes, no intersections with the 191 Express methods', () => {
  for (const file of [
    ...files(join(src, 'server')),
    ...files(join(src, 'lib/catalog')),
    ...['admin-product-options', 'admin-option-governance', 'catalog-cli/products', 'catalog-cli/variants'].map(n =>
      join(src, 'lib', n + '.ts'),
    ),
  ]) {
    assert.doesNotMatch(
      readFileSync(file, 'utf8'),
      /['"]@medusajs\/|new\s+(?:pg\.)?Pool\s*\(|resolve\(Modules\.PRODUCT/,
      file,
    )
  }
  const routes = FASTIFY_COPROCESS_ROUTES.flatMap(e => e.methods.map(m => m + ' ' + e.pattern))
  const remaining = apiMethods()
  assert.equal(routes.length, 314)
  for (const route of routes) assert.ok(remaining.delete(route), route)
  assert.equal(remaining.size, 191)
  assert.equal(STEP5A2B_FASTIFY_ROUTES.length, 4)
  const matcher = createRouteMatcher()
  for (const entry of STEP5A2B_FASTIFY_ROUTES) {
    const path = concrete(entry.pattern)
    assert.equal(matcher.match('POST', path + '/?a=1'), entry)
    assert.equal(matcher.match('OPTIONS', path, { 'access-control-request-method': 'POST' }), entry)
    const own = entry.pattern.split('/')
    for (const route of remaining) {
      const [method, template] = route.split(' ')
      const parts = template.split('/')
      if (method !== 'POST' || own.length !== parts.length) continue
      assert.ok(
        own.some((part, i) => !part.startsWith(':') && !parts[i].startsWith(':') && parts[i] !== part),
        route,
      )
    }
  }
})

// Set STEP5A2B_TEST_PG_URL only for a fresh local database initialized with
// native Medusa 2.23.2 migrations. Never load application jobs or subscribers.
async function nativeReadback(url: string, ids: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-native-'))
  const backend = join(__dirname, '..')
  try {
    mkdirSync(join(dir, 'src'))
    symlinkSync(join(backend, 'node_modules'), join(dir, 'node_modules'), 'dir')
    copyFileSync(join(backend, 'package.json'), join(dir, 'package.json'))
    copyFileSync(join(__dirname, 'catalog-native-readback.cjs'), join(dir, 'read.js'))
    writeFileSync(
      join(dir, 'medusa-config.js'),
      `
      const {defineConfig}=require('@medusajs/framework/utils')
      module.exports=defineConfig({admin:{disable:true},projectConfig:{databaseUrl:process.env.DATABASE_URL,
        databaseDriverOptions:{connection:{ssl:false}},http:{storeCors:'',adminCors:'',authCors:'',jwtSecret:'local',cookieSecret:'local'}}})
    `,
    )
    await promisify(execFile)(join(backend, 'node_modules/.bin/medusa'), ['exec', './read.js'], {
      cwd: dir,
      timeout: 90000,
      env: {
        PATH: dirname(process.execPath),
        HOME: dir,
        MEDUSA_DISABLE_TELEMETRY: 'true',
        DATABASE_URL: url,
        PRODUCT_IDS: JSON.stringify(ids),
      },
    }).catch(e => {
      throw new Error(e.stdout + e.stderr)
    })
    return JSON.parse(readFileSync(join(dir, 'readback.json'), 'utf8'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const pgUrl = process.env.STEP5A2B_TEST_PG_URL
test(
  'PG17 product writes through Fastify and native Medusa pricing, graph and inventory',
  { skip: !pgUrl },
  async t => {
    const url = new URL(pgUrl!)
    assert.equal(url.hostname, '127.0.0.1')
    assert.match(url.pathname, /^\/step5a2b_test_\d+$/)
    assert.ok(Number(url.port) > 1024 && url.port !== '5432' && !url.search)
    assert.equal(
      JSON.parse(readFileSync(join(__dirname, '../node_modules/@medusajs/medusa/package.json'), 'utf8')).version,
      '2.23.2',
    )
    catalogTestEnv(t)
    process.env.PG_RAW_POOL_MAX = '4'
    process.env.DATABASE_URL = url.href
    const db = sharedPool()
    const query = (sql: string, args?: unknown[]) => db.query(sql, args)
    const rows = async (sql: string, args?: unknown[]) => (await query(sql, args)).rows
    assert.match((await rows('SHOW server_version'))[0].server_version, /^17\./)
    assert.equal((await rows('SELECT id FROM product LIMIT 1')).length, 0)
    const { admin, version, cli } = await catalogStaff({ query, exec: query })
    const audit: any[] = []
    t.mock.method(auditQueue, 'add', event => {
      audit.push(event)
    })
    await query(productSpecSchema.join(';'))
    await query(`
    CREATE TABLE d4u_content_record(id text PRIMARY KEY,key text,payload jsonb,created_at timestamptz,updated_at timestamptz,deleted_at timestamptz);
    CREATE UNIQUE INDEX active_content_key ON d4u_content_record(key) WHERE deleted_at IS NULL;
    CREATE FUNCTION d4u_invoice_actor_name(text) RETURNS text LANGUAGE sql AS 'SELECT $1';
    INSERT INTO sales_channel(id,name) VALUES ('sc_test','365D4U Storefront');
    INSERT INTO stock_location(id,name) VALUES ('loc_test','Primary'),('other','Other');
    INSERT INTO sales_channel_stock_location(id,sales_channel_id,stock_location_id) VALUES ('link','sc_test','loc_test');
    INSERT INTO store(id,default_location_id) VALUES ('store_test','loc_test');
    INSERT INTO region(id,name,currency_code) VALUES ('reg_test','Test','usd');
    INSERT INTO product_category(id,handle,name,mpath,is_active) VALUES ('cat_test','rings','Rings','cat_test',true);
    INSERT INTO product_tag(id,value) VALUES ('tag_test','Gold');
    INSERT INTO product_collection(id,title,handle) VALUES ('col_test','Aurora','aurora');
  `)
    const { request } = await listen(t)
    const send = async (path: string, headers: Record<string, string>, body: unknown, status = 200) => {
      const res = await request(path, headers, body)
      const text = await res.text()
      assert.equal(res.headers.get('x-fallback'), null, path)
      assert.equal(res.status, status, path + ' ' + text.slice(0, 400))
      return JSON.parse(text)
    }
    const pushPath = '/admin/catalog-cli/products/upsert',
      publishPath = '/admin/catalog-cli/products/publish'
    const syncPath = (id: string, opt: string) => '/admin/products/' + id + '/options/' + opt + '/sync'
    const merge = '/admin/products/option-governance/merge/'
    const push = (body: unknown, status = 200) => send(pushPath, cli, body, status)
    const grant = (value: string) => query('UPDATE d4u_staff_direct_grant SET permissions=$1', ['{' + value + '}'])
    for (const path of [pushPath, publishPath]) {
      await send(path, admin, {}, 426)
      await send(path, { ...admin, ...version }, {}, 401)
      await send(path, cli, { padding: 'x'.repeat(100 * 1024) }, 413)
    }
    await send(publishPath, cli, {}, 403)
    for (const [path, kb] of [
      [syncPath('prod_x', 'opt_x'), 64],
      [merge + 'apply', 32],
    ] as const) {
      await send(path, {}, {}, 401)
      await send(path, { ...admin, 'x-d4u-integration-key': 'blocked' }, {}, 403)
      await send(path, admin, { padding: 'x'.repeat(kb * 1024) }, 413)
      await grant('orders')
      await send(path, admin, {}, 403)
      await grant('products')
    }
    await grant('products,products-publish')
    const ring = {
      mode: 'standard',
      handle: 'test-ring',
      title: 'Test ring',
      categories: ['rings'],
      tags: ['Gold'],
      collection: 'aurora',
      images: ['https://example.test/front.webp', 'https://example.test/back.webp'],
      options: [
        { title: 'Metal', values: ['Gold', 'Silver'] },
        { title: 'Size', values: ['6', '7'] },
      ],
      variants: [
        {
          sku: 'AA',
          options: { Metal: 'Gold', Size: '6' },
          price_usd: 29.95,
          sale_price_usd: 19.95,
          stocked_quantity: 10,
        },
        { sku: 'BB', options: { Metal: 'Silver', Size: '6' }, price_usd: 45, sale_price_usd: 35, stocked_quantity: 6 },
      ],
      seckill: { total: 10, end_ts: Math.floor(Date.now() / 1000) + 3600 },
    }
    const first = await push(ring)
    assert.deepEqual([first.status, first.variant_count, first.price_usd], ['draft', 2, 19.95])
    const id = first.product_id
    const [profile] = await rows("SELECT id FROM shipping_profile WHERE type='default' AND deleted_at IS NULL")
    const [old] =
      await rows(`SELECT v.id,ps.price_set_id,l.inventory_item_id,base.id AS base,sale.id AS sale,sale.price_list_id
    FROM product_variant v JOIN product_variant_price_set ps ON ps.variant_id=v.id
    JOIN product_variant_inventory_item l ON l.variant_id=v.id JOIN price base ON base.price_set_id=ps.price_set_id
    JOIN price sale ON sale.price_set_id=ps.price_set_id WHERE v.sku='AA' AND base.price_list_id IS NULL AND sale.price_list_id IS NOT NULL`)
    const imageIds = await rows('SELECT id,url FROM image ORDER BY url')
    await query(
      `UPDATE inventory_level SET reserved_quantity=3,incoming_quantity=8,
    raw_reserved_quantity='{"value":"3","precision":20}',raw_incoming_quantity='{"value":"8","precision":20}'
    WHERE inventory_item_id=$1`,
      [old.inventory_item_id],
    )
    await query(
      "INSERT INTO inventory_level(id,inventory_item_id,location_id,stocked_quantity) VALUES ('other',$1,'other',99)",
      [old.inventory_item_id],
    )
    await query(
      `UPDATE product SET metadata=jsonb_set(jsonb_set(metadata,'{legacy,seckill,sold}','2'),'{legacy,keep}','true') WHERE id=$1`,
      [id],
    )
    await query(
      `INSERT INTO price(id,price_set_id,currency_code,amount,raw_amount,min_quantity) VALUES
    ('eur',$1,'eur',23,'{"value":"23","precision":20}',NULL),('bulk',$1,'usd',13,'{"value":"13","precision":20}',20)`,
      [old.price_set_id],
    )
    const edit = {
      ...ring,
      images: [...ring.images].reverse(),
      variants: [
        { ...ring.variants[0], price_usd: 32.75, sale_price_usd: 21.25, stocked_quantity: 14 },
        { sku: 'CC', options: { Metal: 'Gold', Size: '7' }, price_usd: 55, stocked_quantity: 4 },
      ],
    }
    // A concurrent metadata writer holds the same lock as the sales subscriber.
    // Wait for the CLI transaction to block, then commit an unseen legacy field.
    const other = await db.connect()
    let pending: ReturnType<typeof push>
    try {
      await other.query('BEGIN')
      await other.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['catalog-metadata:' + id])
      pending = push(edit)
      const deadline = Date.now() + 5000
      while (
        !(
          await other.query(`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted
      AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`)
        ).rows.length
      ) {
        assert.ok(Date.now() < deadline, 'upsert did not wait for metadata lock')
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      await other.query(`UPDATE product SET metadata=jsonb_set(metadata,'{legacy,concurrent}','42') WHERE id=$1`, [id])
      await other.query('COMMIT')
    } catch (error) {
      await other.query('ROLLBACK')
      throw error
    } finally {
      other.release()
    }
    const changed = await pending
    assert.deepEqual(
      [changed.product_id, changed.action, changed.variant_count, changed.price_usd],
      [id, 'updated', 3, 21.25],
    )
    assert.deepEqual(await rows('SELECT id,url FROM image ORDER BY url'), imageIds)
    assert.deepEqual(
      await rows('SELECT id FROM price WHERE price_set_id=$1 AND price_list_id=$2', [
        old.price_set_id,
        old.price_list_id,
      ]),
      [{ id: old.sale }],
    )
    const [level] = await rows("SELECT * FROM inventory_level WHERE location_id='loc_test' AND inventory_item_id=$1", [
      old.inventory_item_id,
    ])
    for (const [field, n] of Object.entries({ stocked_quantity: 14, reserved_quantity: 3, incoming_quantity: 8 })) {
      assert.equal(Number(level[field]), n)
      assert.deepEqual(level['raw_' + field], { value: String(n), precision: 20 })
    }
    assert.equal(
      Number((await rows("SELECT stocked_quantity FROM inventory_level WHERE id='other'"))[0].stocked_quantity),
      99,
    )
    for (const [key, n] of [
      [old.base, 32.75],
      [old.sale, 21.25],
      ['eur', 23],
      ['bulk', 13],
    ]) {
      const [price] = await rows('SELECT * FROM price WHERE id=$1 AND deleted_at IS NULL', [key])
      assert.equal(Number(price.amount), n)
      assert.deepEqual(price.raw_amount, { value: String(n), precision: 20 })
    }
    const quote = await push({
      mode: 'custom_quote',
      title: 'Quote',
      handle: 'quote',
      images: ring.images,
      deposit_cents: 100,
    })
    assert.deepEqual([quote.variant_count, quote.price_usd], [0, null])
    const live = await send(publishPath, cli, {
      handles: [ring.handle, 'missing', 'quote'],
      product_ids: [id],
      confirm: true,
    })
    assert.equal(live.published.length, 2)
    assert.equal(live.failed.length, 1)
    const [meta] = await rows("SELECT metadata->'legacy' AS legacy FROM product WHERE id=$1", [id])
    assert.equal(meta.legacy.sale_price_list_id, old.price_list_id)
    assert.equal(meta.legacy.concurrent, 42)
    assert.deepEqual([meta.legacy.keep, meta.legacy.seckill.sold, meta.legacy.seckill.total], [true, 2, 8])
    const [list] = await rows('SELECT * FROM price_list WHERE id=$1', [old.price_list_id])
    assert.deepEqual(
      [list.status, list.type, list.metadata.d4u_product_id, list.ends_at.getTime()],
      ['active', 'sale', id, ring.seckill.end_ts * 1000],
    )

    async function checkNative(metal: string, extras: string[] = []) {
      const data = await nativeReadback(url.href, [id, quote.product_id, ...extras])
      const p = data.products.find(p => p.id === id)
      assert.equal(data.products.find(p => p.id === quote.product_id).variants.length, 0)
      assert.deepEqual(
        [p.title, p.status, p.shipping_profile.id, p.sales_channels.map(c => c.id)],
        [ring.title, 'published', profile.id, ['sc_test']],
      )
      assert.deepEqual(
        p.images.sort((a, b) => a.rank - b.rank).map(i => i.url),
        edit.images,
      )
      assert.deepEqual([p.categories[0].handle, p.tags[0].value, p.collection.handle], ['rings', 'Gold', 'aurora'])
      assert.equal(p.options.length, 2)
      assert.deepEqual(
        p.options
          .find(o => o.title === 'Metal')
          .values.map(o => o.value)
          .sort(),
        [metal, 'Silver'].sort(),
      )
      assert.equal(p.variants.length, 3)
      for (const [sku, regular, final, available, values] of [
        ['AA', 32.75, 21.25, 11, [metal, '6']],
        ['BB', 45, 35, 6, ['Silver', '6']],
        ['CC', 55, 55, 4, [metal, '7']],
      ] as const) {
        const v = p.variants.find(v => v.sku === sku)
        assert.equal(v.inventory_items.length, 1)
        assert.equal(Number(v.inventory_items[0].required_quantity), 1)
        const variant = data.variants.find(r => r.id === v.id)
        if (sku === 'AA') {
          assert.equal(v.id, old.id)
          assert.equal(v.price_set.id, old.price_set_id)
          assert.equal(v.inventory_items[0].inventory_item_id, old.inventory_item_id)
        }
        assert.deepEqual(
          [variant.manage_inventory, variant.allow_backorder, variant.product.status],
          [true, false, 'published'],
        )
        assert.deepEqual(variant.options.map(o => o.value).sort(), [...values].sort())
        assert.equal(variant.title, values.join(' / '))
        const price = data.prices.find(r => r.id === v.price_set.id)
        for (const match of [price, variant.calculated_price]) {
          assert.deepEqual([Number(match.original_amount), Number(match.calculated_amount)], [regular, final])
          if (regular !== final) assert.equal(match.calculated_price.price_list_id, old.price_list_id)
        }
        assert.equal(data.stock[v.id].availability, available)
      }
      return data.products
    }
    await checkNative('Gold')
    await push({ ...edit, seckill: undefined, variants: [edit.variants[1]] })
    const [retained] = await rows('SELECT metadata FROM product WHERE id=$1', [id])
    assert.deepEqual(retained.metadata.legacy.seckill, meta.legacy.seckill)
    const option = async (product: string, title: string) =>
      (
        await rows(
          `SELECT o.id,po.id AS pivot FROM product_option o JOIN product_product_option po ON po.product_option_id=o.id
      WHERE po.product_id=$1 AND o.title=$2 AND po.deleted_at IS NULL`,
          [product, title],
        )
      )[0]
    const metal = await option(id, 'Metal')
    const sync = syncPath(id, metal.id)
    await send(syncPath(id, 'opt_foreign'), admin, {}, 403)
    await send(sync, admin, { id, title: 'Metal', values: ['Gold'] }, 403)
    await query('UPDATE product SET metadata=metadata||\'{"internal_only":true}\' WHERE id=$1', [id])
    await send(sync, admin, { title: 'Metal', values: ['Gold'] }, 403)
    await query("UPDATE product SET metadata=metadata-'internal_only' WHERE id=$1", [id])
    assert.equal((await send(sync, admin, { title: 'Metal', values: ['Gold'] }, 400)).code, 'OPTION_VALUE_IN_USE')
    const rename = (from: string, to: string) => ({
      title: 'Metal',
      values: [to, 'Silver'],
      renames: [{ from, to }],
      sync_variant_titles: true,
    })
    const conflict = await send(sync, admin, { ...rename('Gold', 'Silver'), values: ['Silver'] }, 409)
    assert.equal(conflict.code, 'VARIANT_OPTION_COMBINATION_CONFLICT')
    const renamed = await send(sync, admin, rename('Gold', 'Yellow'))
    assert.equal(renamed.updated_variant_title_count, 2)
    await checkNative('Yellow')

    const single = (handle: string, sku: string, value = 'Blue', title = 'Shade') => ({
      mode: 'standard',
      handle,
      title: handle,
      images: ring.images,
      options: [{ title, values: [value] }],
      variants: [{ sku, price_usd: 25, stocked_quantity: 7, options: { [title]: value } }],
    })
    const retries = await Promise.all([push(single('retry', 'RR')), push(single('retry', 'RR'))])
    assert.deepEqual(retries.map(r => r.action).sort(), ['created', 'updated'])
    const collisions = await Promise.all(
      ['collision-a', 'collision-b'].map(handle => request(pushPath, cli, single(handle, 'DUP'))),
    )
    assert.deepEqual(collisions.map(r => r.status).sort(), [200, 409])
    assert.equal((await rows("SELECT id FROM product WHERE handle LIKE 'collision-%'")).length, 1)
    assert.equal((await rows("SELECT id FROM product_variant WHERE sku='DUP'")).length, 1)
    const counts = async () =>
      Promise.all(
        [
          'product',
          'image',
          'product_variant',
          'product_option',
          'product_option_value',
          'product_product_option',
          'product_product_option_value',
          'product_variant_option',
          'product_shipping_profile',
          'product_sales_channel',
          'product_category_product',
          'product_tags',
          'price_set',
          'product_variant_price_set',
          'price',
          'price_list',
          'inventory_item',
          'product_variant_inventory_item',
          'inventory_level',
          'd4u_custom_product_spec',
        ].map(async table => (await rows('SELECT count(*) FROM ' + table))[0].count),
      )
    const before = await counts()
    await query(`ALTER TABLE product ADD CONSTRAINT injected CHECK(handle<>'rollback' OR metadata IS NULL)`)
    await push(
      { ...ring, handle: 'rollback', variants: ring.variants.map(v => ({ ...v, sku: 'fault-' + v.sku })) },
      500,
    )
    assert.deepEqual(await counts(), before)
    await push({ ...edit, variants: [{ ...edit.variants[0], stocked_quantity: 2 }] }, 400)
    await push({ ...edit, variants: [{ ...edit.variants[0], options: { Metal: 'Silver', Size: '6' } }] }, 409)
    await query('UPDATE product_variant_inventory_item SET required_quantity=2 WHERE variant_id=$1', [old.id])
    await push(edit, 400)
    await query('UPDATE product_variant_inventory_item SET required_quantity=1 WHERE variant_id=$1', [old.id])
    await query(
      `INSERT INTO price(id,price_set_id,currency_code,raw_amount,amount)
    VALUES ('ambiguous',$1,'usd','{"value":"3","precision":20}',3)`,
      [old.price_set_id],
    )
    await push(edit, 409)
    await query("UPDATE price SET deleted_at=now() WHERE id='ambiguous'")
    await query(
      `INSERT INTO product_variant_price_set(id,variant_id,price_set_id)
    SELECT 'shared',id,$1 FROM product_variant WHERE sku='RR'`,
      [old.price_set_id],
    )
    await push(edit, 409)
    const batch = await send(publishPath, cli, { handles: ['retry', 'quote'], confirm: true })
    assert.equal(batch.failed[0].handle, 'retry')
    assert.equal(batch.published[0].handle, 'quote')
    await query("UPDATE product_variant_price_set SET deleted_at=now() WHERE id='shared'")
    await query("UPDATE price_list SET metadata='{}' WHERE id=$1", [old.price_list_id])
    await push(edit, 409)
    await query('UPDATE price_list SET metadata=$2 WHERE id=$1', [old.price_list_id, list.metadata])
    await query('UPDATE shipping_profile SET deleted_at=now() WHERE id=$1', [profile.id])
    await push(single('no-profile', 'NOP'), 400)
    await query('UPDATE shipping_profile SET deleted_at=NULL WHERE id=$1', [profile.id])
    await query("UPDATE sales_channel SET is_disabled=true WHERE id='sc_test'")
    await push(single('no-channel', 'NOC'), 400)
    await query("UPDATE sales_channel SET is_disabled=false WHERE id='sc_test'")
    assert.deepEqual(
      await rows("SELECT handle FROM product WHERE handle IN ('no-profile','no-channel','rollback')"),
      [],
    )

    // Two owners of a single dictionary. A value edit changes only the first owner's pivot and variant.
    const left = (await push(single('left', 'LEFT'))).product_id
    const right = (await push(single('right', 'RIGHT'))).product_id
    const a = await option(left, 'Shade'),
      b = await option(right, 'Shade')
    await query('UPDATE product_option SET is_exclusive=false WHERE id=$1', [a.id])
    await query('UPDATE product_product_option SET product_option_id=$1 WHERE id=$2', [a.id, b.pivot])
    const blue = (await rows('SELECT id FROM product_option_value WHERE option_id=$1', [a.id]))[0].id
    await query(
      'UPDATE product_product_option_value SET product_option_value_id=$1 WHERE product_product_option_id=$2',
      [blue, b.pivot],
    )
    await query(
      "UPDATE product_variant_option SET option_value_id=$1 WHERE variant_id=(SELECT id FROM product_variant WHERE sku='RIGHT')",
      [blue],
    )
    await send(syncPath(left, a.id), admin, { title: 'Tone', values: ['Blue'] }, 400)
    await send(syncPath(left, a.id), admin, {
      title: 'Shade',
      values: ['Red'],
      renames: [{ from: 'Blue', to: 'Red' }],
      sync_variant_titles: true,
    })

    const fail = (await push(single('fail', 'FAIL', 'Yellow', 'Metal'))).product_id
    const plan = {
      title: 'Metal',
      from_values: ['Yellow'],
      to_value: 'Amber',
      sync_variant_titles: true,
      add_to_library: true,
    }
    const preview = await send(merge + 'preview', admin, plan)
    assert.equal(preview.affected_product_count, 2)
    const apply = { ...plan, preview_token: preview.preview_token }
    const locked = await db.connect()
    try {
      await locked.query('SELECT pg_advisory_lock(hashtext($1))', [PRODUCT_OPTION_MERGE_LOCK_KEY])
      assert.equal((await send(merge + 'apply', admin, apply, 409)).code, 'MERGE_IN_PROGRESS')
    } finally {
      await locked.query('SELECT pg_advisory_unlock(hashtext($1))', [PRODUCT_OPTION_MERGE_LOCK_KEY])
      locked.release()
    }
    await query("UPDATE product_variant SET title='Different' WHERE sku='FAIL'")
    assert.equal((await send(merge + 'apply', admin, apply, 409)).code, 'MERGE_PREVIEW_STALE')
    await query("UPDATE product_variant SET title='Yellow' WHERE sku='FAIL'")
    await query("ALTER TABLE product_variant ADD CONSTRAINT reject_rename CHECK (sku<>'FAIL' OR title<>'Amber')")
    const applied = await send(merge + 'apply', admin, apply)
    assert.deepEqual([applied.updated_product_count, applied.failed_product_count], [1, 1])
    assert.equal(applied.library_updated, true)
    assert.equal(applied.results.find(r => r.product_id === fail).status, 'failed')
    assert.equal(applied.results.find(r => r.product_id === id).status, 'updated')
    const final = await checkNative('Amber', [left, right, fail])
    for (const [pid, value] of [
      [left, 'Red'],
      [right, 'Blue'],
      [fail, 'Yellow'],
    ]) {
      const p = final.find(p => p.id === pid)
      assert.deepEqual(
        p.options[0].values.map(v => v.value),
        [value],
      )
      assert.deepEqual(
        p.variants[0].options.map(v => v.value),
        [value],
      )
      assert.equal(p.variants[0].title, value)
    }
    assert.equal(
      (await rows("SELECT count(*)::int AS n FROM product_option_value WHERE value='Amber' AND deleted_at IS NULL"))[0]
        .n,
      1,
    )
    // A retry with the same campaign end must not restore an exhausted allocation.
    const exhausted = {
      ...edit,
      options: [{ title: 'Metal', values: ['Amber', 'Silver'] }, ring.options[1]],
      variants: edit.variants.map(v => ({ ...v, options: { ...v.options, Metal: 'Amber' } })),
      seckill: { ...ring.seckill, total: 2 },
    }
    assert.equal((await push(exhausted)).price_usd, 32.75)
    assert.equal((await rows('SELECT status FROM price_list WHERE id=$1', [old.price_list_id]))[0].status, 'draft')
    assert.deepEqual(await rows('SELECT id FROM price WHERE price_list_id=$1 AND deleted_at IS NULL', [old.price_list_id]), [])
    const regular = await nativeReadback(url.href, [id])
    for (const price of regular.prices) assert.equal(Number(price.calculated_amount), Number(price.original_amount))
    assert.equal(Number(regular.variants.find(v => v.sku === 'AA').calculated_price.calculated_amount), 32.75)
    const next = { ...exhausted, seckill: { ...ring.seckill, end_ts: ring.seckill.end_ts + 3600 } }
    assert.equal((await push(next)).price_usd, 21.25)
    const [reopened] = await rows('SELECT metadata FROM product WHERE id=$1', [id])
    assert.equal(reopened.metadata.legacy.seckill.sold, 0)
    assert.equal(reopened.metadata.legacy.seckill.total, 10)
    await checkNative('Amber')
    assert.equal(activeSharedPoolCount(), 1)
    assert.ok(audit.some(row => row.actor_id === 'staff' && row.status_code === 200))
  },
)
