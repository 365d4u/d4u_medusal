const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { existsSync, mkdtempSync, rmSync } = require('node:fs')
const { once } = require('node:events')
const { join } = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { Pool } = require('pg')
const { configuration } = require('../dist/config')
const { classify, createLink } = require('../dist/links')
const { shortlinkServer } = require('../dist/server')

const target_url = 'https://www.365d4u.com/track/test'
const fallback = 'https://www.365d4u.com/track/expired'
const config = configuration({ SHORTLINK_API_TOKEN: 'local-test' })

test('public bases reject unsafe raw paths and allowed origins stay path-free', () => {
  const host = 'https://testmedusa.365d4u.com'
  assert.equal(configuration({ SHORTLINK_PUBLIC_BASE_URL: host+'/A_b-9/s/' }).base, host+'/A_b-9/s')
  for (const raw of ['http://example.test/s','https://user:pass@example.test/s','https://@example.test/s',
    ...['?','#','/s?foo=1','/s#frag','/.','/..','/s/../p','/s/./p','/%2e%2e/s','//','/s//','/s//p',
      '/s/p.q','/s/a b','/s/%2F','/s/+','/s\\p','/s/中'].map(path => host+path)]) {
    assert.throws(() => configuration({ SHORTLINK_PUBLIC_BASE_URL: raw }), /HTTPS shortlink base/, raw)
  }
  for (const path of ['/s','/s/','/s/..','/.','/?','/#'])
    assert.throws(() => configuration({ SHORTLINK_ALLOWED_ORIGINS: host+path }), /HTTPS origin/)
})

test('classifies previews and stores only finite user-agent families', () => {
  for (const ua of ['WhatsApp','facebookexternalhit','Applebot','Googlebot','Slackbot','Twitterbot','Discordbot',
    'TelegramBot','LinkedInBot','Preview','curl','Wget','bot','crawler','spider']) {
    assert.deepEqual(classify('GET', ua), { bot:true, family:'bot' })
  }
  assert.deepEqual(classify('HEAD','Firefox'), { bot:true, family:'bot' })
  assert.deepEqual(classify('GET','unknown agent'), { bot:false, family:'other' })
})

test('targets permit HTTPS subdomains and explicitly configured exact hosts only', () => {
  const rules=configuration({SHORTLINK_ALLOWED_HOSTS:'Partner.EXAMPLE, cdn.example'})
  for (const host of ['www.365d4u.com','sub.shop.365d4u.com','partner.example','cdn.example'])
    assert.equal(rules.target('https://'+host+'/'), 'https://'+host+'/')
  for (const host of ['partner.example.evil','evilpartner.example','sub.partner.example','365d4u.com.evil','x365d4u.com','www.365d4u.com:3333'])
    assert.equal(rules.target('https://'+host+'/'), null)
  assert.equal(config.target('https://partner.example/'),null)
})

test('retries a code collision without changing target', async () => {
  const inserts = []
  const db = { async query(sql, values) {
    inserts.push(values)
    return inserts.length === 1 ? { rows:[] } : { rowCount:1, rows:[{ target_url }] }
  } }
  assert.equal((await createLink(db, config, { target_url })).status, 201)
  assert.equal(inserts.length, 2)
  for (const row of inserts) {
    assert.match(row[2], /^[A-Za-z0-9]{8}$/)
    assert.equal(row[3], target_url)
  }
})

// Never reuse a developer or production database. A private Unix socket needs no free TCP port.
function temporaryDatabase(t) {
  const brew = '/opt/homebrew/opt/postgresql@17/bin'
  const bin = process.env.PG17_BIN || (existsSync(brew) ? brew : '')
  const run = (program, ...args) => execFileSync(join(bin, program), args)
  assert.match(run('postgres','--version').toString(), /PostgreSQL\) 17\./)
  const dir = mkdtempSync('/tmp/shortlink-test-')
  const data = join(dir, 'data')
  let started = false
  t.after(() => {
    if (started) run('pg_ctl','-D',data,'-m','fast','-w','stop')
    rmSync(dir, { recursive:true, force:true })
  })
  run('initdb','-D',data,'-U','tester','--locale=C','--encoding=UTF8','-A','trust')
  run('pg_ctl','-D',data,'-l',join(dir,'server.log'),'-o',"-h '' -k "+dir,'-w','start')
  started = true
  const url = 'postgres://tester@localhost/postgres?host=' + encodeURIComponent(dir)
  for (let i=0; i<2; i++) execFileSync(process.execPath,['scripts/migrate.cjs'], {
    env: { ...process.env, SHORTLINK_DATABASE_URL:url },
  })
  return new Pool({connectionString:url})
}

test('PostgreSQL 17 creates, lists and redirects links with or without a public prefix', async t => {
  const db = temporaryDatabase(t)
  t.after(() => db.end())
  for (const base of ['https://s.365d4u.com','https://testmedusa.365d4u.com/s']) {
    for (const suffix of ['', '/']) {
      const cfg = configuration({ SHORTLINK_PUBLIC_BASE_URL: base+suffix, SHORTLINK_API_TOKEN:'local-test' })
      assert.equal(cfg.base, base)
      const app = shortlinkServer(db, cfg)
      app.listen(0, '127.0.0.1')
      await once(app, 'listening')
      const origin = 'http://127.0.0.1:'+app.address().port
      const headers = { 'Content-Type':'application/json', 'X-Shortlink-Api-Token':'local-test' }
      try {
        for (const namespace of ['p','pay','g']) {
          const res = await fetch(origin+'/api/links', {
            method:'POST', headers, body:JSON.stringify({ namespace, target_url }),
          })
          assert.equal(res.status, 201)
          const link = await res.json()
          assert.equal(link.short_url, base+'/'+namespace+'/'+link.code)
          const page = await (await fetch(origin+'/api/links?namespace='+namespace, { headers })).json()
          assert.equal(page.links.find(row => row.id === link.id).short_url, link.short_url)
          for (const path of new Set([new URL(link.short_url).pathname, '/'+namespace+'/'+link.code])) {
            const redirect = await fetch(origin+path, { redirect:'manual' })
            assert.equal(redirect.status, 302)
            assert.equal(redirect.headers.get('location'), target_url)
          }
        }
        for (const path of ['/s/api/links','/s/health','/wrong/p/abc123AB']) {
          const res = await fetch(origin+path, { headers, redirect:'manual' })
          assert.equal(res.headers.get('location'), fallback)
        }
      } finally {
        await new Promise(resolve => app.close(resolve))
      }
    }
  }
})

test('PostgreSQL 17 HTTP lifecycle', async t => {
  const db = temporaryDatabase(t)
  const server = shortlinkServer(db, { ...config, secret:undefined })
  t.after(async () => {
    await new Promise(resolve => server.close(resolve))
    await db.end()
  })
  async function listen(instance) {
    instance.listen(0,'127.0.0.1')
    await once(instance,'listening')
    return 'http://127.0.0.1:'+instance.address().port
  }
  const disabled = await listen(server)
  assert.equal((await fetch(disabled+'/api/links',{ method:'POST' })).status, 503)
  const app = shortlinkServer(db, config)
  const origin = await listen(app)
  t.after(() => new Promise(resolve => app.close(resolve)))
  const api = (path, body, token = 'local-test') => fetch(origin+'/api/links'+path, {
    method:body ? 'POST' : 'GET', headers:{ 'Content-Type':'application/json','X-Shortlink-Api-Token':token },
    body:JSON.stringify(body),
  })
  assert.deepEqual(await (await fetch(origin+'/health')).json(), {ok:true})
  assert.equal((await api('',{},'incorrect')).status,401)
  assert.equal((await api('/p/Abcd1234',undefined,'')).status,401)
  assert.equal((await api('',{ target_url:'a'.repeat(32768) })).status,413)
  for (const url of ['https://www.365d4u.com.evil.test/', 'https://www.365d4u.com@evil.test/',
    'https://user@www.365d4u.com/', 'http://www.365d4u.com/', '//evil.test/', 'javascript:alert(1)',
    'https://www.365d4u.com:8080/', target_url+'\r\nLocation: x', target_url+'\\evil.test']) {
    assert.equal((await api('',{target_url:url})).status,400)
  }
  for (const extra of [{namespace:'P'}, {namespace:'p'.repeat(13)}, {ttl_days:0}, {ttl_days:366}, {ttl_days:1.1}]) {
    assert.equal((await api('',{target_url,...extra})).status,400)
  }
  const input = { target_url, entity_type:'order_progress', entity_ref:'CD1' }
  const pair = await Promise.all([1,2].map(() => api('',{...input,idempotency_key:'key'})))
  assert.deepEqual(pair.map(r => r.status).sort(), [200,201])
  const link = await pair[0].json()
  assert.deepEqual(await pair[1].json(), link)
  assert.match(link.id,/^SL_[a-f0-9]+$/)
  assert.match(link.code,/^[a-zA-Z0-9]{8}$/)
  assert.equal(link.short_url,'https://s.365d4u.com/p/'+link.code)
  assert.ok(Math.abs(Date.parse(link.expires_at)-Date.now()-90*86400000)<10000)
  const path = '/p/'+link.code
  const redirect = async (path, location, method='GET', ua='Chrome/120 confidential') => {
    const res = await fetch(origin+path, {redirect:'manual', method, headers:{'User-Agent':ua}})
    assert.equal(res.status,302)
    assert.equal(res.headers.get('location'),location)
    assert.equal(res.headers.get('cache-control'),'private, no-store')
    assert.equal(res.headers.get('referrer-policy'),'no-referrer')
    assert.equal(res.headers.get('x-robots-tag'),'noindex, nofollow')
  }
  await redirect(path,target_url)
  await redirect(path,target_url,'HEAD')
  await redirect(path,target_url,'GET','WhatsApp')
  for (let i=0; i<100; i++) {
    if ((await db.query('SELECT * FROM public.d4u_short_link_click')).rowCount===3) break
    await delay(10)
  }
  const stats = await (await api(path)).json()
  assert.equal(stats.status,'active')
  assert.equal(Number(stats.click_count),1)
  assert.equal(Number(stats.bot_click_count),2)
  assert.doesNotMatch(JSON.stringify(stats), /target_url|entity_ref|created_by|idempotency_key/)
  const human = await (await api('?namespace=p&status=active&q=CD1')).json()
  assert.equal(human.count,1)
  assert.equal(human.links[0].click_count,1)
  assert.equal(human.links[0].bot_click_count,2)
  assert.ok(human.links[0].last_clicked_at)
  assert.equal(human.links[0].short_url,link.short_url)
  assert.ok(!('idempotency_key' in human.links[0]))
  const events = (await db.query('SELECT * FROM public.d4u_short_link_click ORDER BY is_bot')).rows
  assert.deepEqual(events.map(e => [e.is_bot,e.ua_family]),[[false,'chrome'],[true,'bot'],[true,'bot']])
  assert.doesNotMatch(JSON.stringify(events), /127\.0\.0\.1|confidential/)
  assert.equal((await api(path+'/revoke',{})).status,200)
  await redirect(path,fallback)
  await redirect('/p/MISSING0',fallback)
  await redirect('/p/invalid',fallback)
  const expired = await (await api('',{target_url})).json()
  const expiredPath = '/p/'+expired.code
  await db.query("UPDATE public.d4u_short_link SET target_url='https://evil.test' WHERE id=$1",[expired.id])
  await redirect(expiredPath,fallback)
  await db.query('UPDATE public.d4u_short_link SET target_url=$2,expires_at=now() WHERE id=$1',[expired.id,target_url])
  await redirect(expiredPath,fallback)
  assert.equal((await (await api(expiredPath)).json()).status,'expired')
  const links = await Promise.all(['a','b'].map(async namespace => (await api('',{ ...input,namespace })).json()))
  const bulk = await api('/revoke-by-entity',{entity_type:input.entity_type,entity_ref:input.entity_ref})
  assert.deepEqual(await bulk.json(),{revoked:2})
  for (const other of links) await redirect('/'+other.namespace+'/'+other.code,fallback)
  for (const custom_code of ['aa','_ab','-xy','y a','ab/','a'.repeat(33),false])
    assert.equal((await api('',{target_url,custom_code})).status,400)
  const custom={target_url:'https://shop.365d4u.com/special-product',namespace:'g',title:'December Campaign',
    custom_code:'Go_42-X',entity_ref:'ref642'}
  const created=await (await api('',custom)).json()
  assert.equal(created.code,custom.custom_code)
  assert.equal(created.title,custom.title)
  await redirect('/g/'+created.code,custom.target_url)
  const conflict=await api('',custom)
  assert.equal(conflict.status,409)
  assert.deepEqual(await conflict.json(),{code:'SHORT_CODE_TAKEN'})
  for (const q of ['go_42','CAMPAIGN','special-prod','Ref642']) {
    const page=await (await api('?namespace=g&q='+q)).json()
    assert.deepEqual(page.links.map(l=>l.id),[created.id])
    assert.equal(page.count,1)
  }
  assert.deepEqual(await (await api('?namespace=g&offset=1&limit=1')).json(),{count:1,limit:1,offset:1,links:[]})
  for (const invalid of ['limit=0','offset=-1','limit=101','status=pending','namespace=A'])
    assert.equal((await api('?'+invalid)).status,400)
  const pay={...custom,namespace:'pay',custom_code:'',idempotency_key:'pay:642'}
  const bill=await (await api('',pay)).json()
  assert.match(bill.code,/^[A-Za-z0-9]{8}$/)
  assert.deepEqual(await (await api('',pay)).json(),bill)
  assert.equal((await api('',{...pay,target_url})).status,409)
  assert.equal((await api('/g/'+created.code+'/revoke',{})).status,200)
  await redirect('/g/'+created.code,fallback)
  assert.equal((await (await api('?namespace=g&status=revoked')).json()).count,1)
  assert.equal((await (await api('?namespace=p&status=expired')).json()).count,1)
  const { Migration20261224052401 }=require('../dist/migrations/Migration20261224052401')
  const migration=new Migration20261224052401()
  await migration.up(db)
  await migration.up(db)
  await migration.down(db)
  const preserved=(await db.query('SELECT code,title,revoked_at FROM d4u_short_link WHERE id=$1',[created.id])).rows[0]
  assert.equal(preserved.code,created.code)
  assert.equal(preserved.title,created.title)
  assert.ok(preserved.revoked_at)
})
