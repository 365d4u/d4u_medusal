const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { mkdtempSync, rmSync, writeFileSync, mkdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const binary = join(__dirname, '../dist/bin.js')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const FIXED_UUID = '123e4567-e89b-42d3-a456-426614174000'
const SECRET_TOKEN = 'd4u_cli_supersecret_token_value_1234567890'
const LONG_PAY_URL = 'https://testmedusa.365d4u.com/pay/inv_abc123.secretDigestToken999'

async function startServer(t, handler) {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      const body = text ? JSON.parse(text) : undefined
      const record = { method: req.method, url: req.url, headers: req.headers, body }
      requests.push(record)
      handler(record, res)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections?.()
    server.close()
  })
  return { baseUrl: 'http://127.0.0.1:' + server.address().port, requests }
}

function makeWorkspace(t, baseUrl, extraConfig) {
  const home = mkdtempSync(join(tmpdir(), 'd4u-pay-cli-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  if (extraConfig) {
    mkdirSync(join(home, '.d4u'), { recursive: true })
    writeFileSync(join(home, '.d4u/config.json'), JSON.stringify({ url: baseUrl, ...extraConfig }))
  }
  const run = (args, env = {}, extraNodeArgs = []) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [...extraNodeArgs, binary, 'pay', ...args], {
        env: {
          HOME: home,
          D4U_API_URL: baseUrl,
          D4U_TOKEN: SECRET_TOKEN,
          ...env,
        },
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        stdout += chunk
      })
      child.stderr.on('data', chunk => {
        stderr += chunk
      })
      child.on('error', reject)
      child.on('close', status => resolve({ status, stdout, stderr }))
    })
  return { home, run }
}

test('pay create: single-item, items.json, dry-run, USD validation, pay.short config & --no-short, AI header, and SHORT_UNAVAILABLE exit 0', async t => {
  const { baseUrl, requests } = await startServer(t, (req, res) => {
    assert.equal(req.headers['x-d4u-cli-version'], '0.16.0')
    assert.equal(req.headers['x-d4u-cli-command'], 'pay create')
    assert.equal(req.headers.authorization, 'Bearer ' + SECRET_TOKEN)
    if (req.body.dry_run) {
      assert.equal(req.headers['idempotency-key'], undefined)
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          request_id: 'req-dry',
          data: {
            dry_run: true,
            bill_no: null,
            invoice_number: null,
            currency_code: 'usd',
            amount: '100.00',
            gross_cents: 10000,
            captured_cents: 0,
            status: 'preview',
            confirm_required: false,
            payment_url: null,
            short_url: null,
            mail: 'pending_confirm',
            items: req.body.items.map(i => ({ ...i, unit_price_cents: 1000, total_cents: 1000 })),
          },
        }),
      )
      return
    }
    assert.match(req.headers['idempotency-key'] || '', UUID_RE)
    const wantShort = req.body.short === true
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        ok: true,
        request_id: 'req-create',
        idempotency_key: req.headers['idempotency-key'],
        data: {
          dry_run: false,
          bill_no: 'INV-123456',
          invoice_number: '123456',
          currency_code: 'usd',
          amount: '100.00',
          gross_cents: 10000,
          captured_cents: 0,
          status: 'unpaid',
          payment_url: LONG_PAY_URL,
          short_url: null,
          mail: req.body.email ? 'queued' : 'not_requested',
          items: req.body.items.map(i => ({ ...i, unit_price_cents: 10000, total_cents: 10000 })),
        },
        ...(wantShort ? { warnings: ['SHORT_UNAVAILABLE'] } : {}),
      }),
    )
  })

  const { home, run } = makeWorkspace(t, baseUrl, { pay: { short: true } })

  // 1. Single-item create uses pay.short=true default, returns SHORT_UNAVAILABLE warning with exit code 0!
  const res1 = await run(['create', '--title', 'Custom Pendant Deposit', '--amount', '100', '--json'], {
    D4U_ACTOR_MODE: 'ai',
  })
  assert.equal(res1.status, 0, res1.stderr)
  const json1 = JSON.parse(res1.stdout)
  assert.equal(json1.ok, true)
  assert.equal(json1.data.bill_no, 'INV-123456')
  assert.equal(json1.data.payment_url, LONG_PAY_URL)
  assert.equal(json1.data.short_url, null)
  assert.deepEqual(json1.warnings, ['SHORT_UNAVAILABLE'])
  assert.equal(requests[0].headers['x-d4u-actor-mode'], 'ai')
  assert.equal(requests[0].body.short, true)
  assert.deepEqual(requests[0].body.items, [{ title: 'Custom Pendant Deposit', unit_price: '100.00', quantity: 1 }])

  // Human mode prints SHORT_UNAVAILABLE recovery hint without rotating key and still exits 0
  const human1 = await run(['create', '--title', 'Pendant', '--amount', '100.00'])
  assert.equal(human1.status, 0)
  assert.match(human1.stdout, /INV-123456\s+待付款\s+USD 100\.00/)
  assert.match(human1.stdout, /付款链接\s+https:\/\/testmedusa\.365d4u\.com\/pay\//)
  assert.match(human1.stdout, /未填写邮箱，未发邀请/)
  assert.match(human1.stderr, /d4u pay link INV-123456 --short/)

  // 2. --no-short overrides pay.short=true config
  const res2 = await run(['create', '--title', 'Ring', '--amount', '100.00', '--no-short', '--json'])
  assert.equal(res2.status, 0)
  assert.equal(requests.at(-1).body.short, undefined)

  // 3. items.json with --dry-run (no Idempotency-Key sent)
  const itemsFile = join(home, 'items.json')
  writeFileSync(
    itemsFile,
    JSON.stringify([
      { title: 'Pendant', unit_price: '80.00', quantity: 1 },
      { title: 'Engraving', unit_price: '10.00', quantity: 2 },
    ]),
  )
  const dryRes = await run(['create', '--file', itemsFile, '--email', 'a@b.com', '--dry-run', '--json'])
  assert.equal(dryRes.status, 0, dryRes.stderr)
  const dryJson = JSON.parse(dryRes.stdout)
  assert.equal(dryJson.data.dry_run, true)
  assert.equal(dryJson.data.mail, 'pending_confirm')

  // 4. Local validation rejections (zero network calls!)
  const countBefore = requests.length
  const badItemsFile = join(home, 'bad-items.json')
  writeFileSync(badItemsFile, JSON.stringify([{ title: 'X', unit_price: '10.00', quantity: 1, extra: true }]))
  const objItemsFile = join(home, 'obj-items.json')
  writeFileSync(objItemsFile, JSON.stringify({ items: [{ title: 'X', unit_price: '10.00', quantity: 1 }] }))

  for (const args of [
    ['create', '--title', 'A', '--amount', '1e2', '--json'],
    ['create', '--title', 'A', '--amount', '1,000', '--json'],
    ['create', '--title', 'A', '--amount', '-10', '--json'],
    ['create', '--title', 'A', '--amount', '0', '--json'],
    ['create', '--title', 'A', '--amount', '10.001', '--json'],
    ['create', '--title', 'A', '--amount', '10', '--file', itemsFile, '--json'],
    ['create', '--file', badItemsFile, '--json'],
    ['create', '--file', objItemsFile, '--json'],
    ['create', '--title', 'A', '--amount', '10', '--short', '--no-short', '--json'],
    ['create', '--title', 'A', '--amount', '10', '--idempotency-key', 'not-a-uuid', '--json'],
    ['create', '--title', 'A', '--amount-cents', '1000', '--json'],
  ]) {
    const bad = await run(args)
    assert.equal(bad.status, 1, `Expected failure for ${args.join(' ')}`)
    const parsed = JSON.parse(bad.stdout)
    assert.equal(parsed.ok, false)
    assert.ok(parsed.request_id)
    assert.ok(parsed.code)
    assert.ok(parsed.next_action)
  }
  assert.equal(requests.length, countBefore, 'Invalid inputs must fail locally before any HTTP call')
})

test('pay list, get, link (GET vs POST --short + preserved payment_url on error), resend, and void', async t => {
  const { baseUrl, requests } = await startServer(t, (req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/admin/catalog-cli/pay/invoices?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          request_id: 'req-list',
          data: {
            rows: [
              {
                bill_no: 'INV-123456',
                invoice_number: '123456',
                title: 'Pendant',
                currency_code: 'usd',
                amount: '100.00',
                gross_cents: 10000,
                captured_cents: 0,
                refunded_cents: 0,
                net_cents: 0,
                payment_status: 'unpaid',
                risk_status: 'clear',
                gateway: null,
                recipient_email_masked: 'al***@example.com',
                created_at: '2026-12-28T10:00:00.000Z',
                paid_at: null,
              },
            ],
            total: 1,
            limit: 20,
            offset: 0,
          },
        }),
      )
      return
    }
    if (req.method === 'GET' && req.url === '/admin/catalog-cli/pay/invoices/123456') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          request_id: 'req-get',
          data: {
            bill_no: 'INV-123456',
            invoice_number: '123456',
            title: 'Pendant',
            items: [{ title: 'Pendant', quantity: 1, unit_price: '100.00', unit_price_cents: 10000, total_cents: 10000 }],
            note: 'Deposit',
            recipient_email: 'alice@example.com',
            contact_version: 1,
            currency_code: 'usd',
            amount: '100.00',
            gross_cents: 10000,
            captured_cents: 0,
            refunded_cents: 0,
            net_cents: 0,
            payment_status: 'unpaid',
            risk_status: 'clear',
            risk_reasons: [],
            order_status: 'pending',
            gateway: null,
            transaction_summary: null,
            created_at: '2026-12-28T10:00:00.000Z',
            paid_at: null,
            payment_url: LONG_PAY_URL,
            can_share_link: true,
            can_resend: true,
            can_void: true,
            unified_active: false,
          },
        }),
      )
      return
    }
    if (req.method === 'GET' && req.url === '/admin/catalog-cli/pay/invoices/123456/link') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          request_id: 'req-link-get',
          data: {
            bill_no: 'INV-123456',
            invoice_number: '123456',
            payment_url: LONG_PAY_URL,
            short_url: null,
            short_expires_at: null,
          },
        }),
      )
      return
    }
    if (req.method === 'POST' && req.url === '/admin/catalog-cli/pay/invoices/123456/link') {
      res.writeHead(409, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: false,
          request_id: 'req-link-short-fail',
          code: 'SHORT_LINK_INACTIVE',
          message: 'Existing short link for this invoice is revoked or expired.',
          retryable: false,
          next_action: 'Share the returned payment_url directly.',
          bill_no: 'INV-123456',
          payment_url: LONG_PAY_URL,
        }),
      )
      return
    }
    if (req.method === 'POST' && req.url === '/admin/catalog-cli/pay/invoices/123456/resend') {
      res.writeHead(202, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          request_id: 'req-resend',
          idempotency_key: req.headers['idempotency-key'],
          data: {
            bill_no: 'INV-123456',
            invoice_number: '123456',
            queued: true,
            mail: 'queued',
            contact_version: 1,
          },
        }),
      )
      return
    }
    if (req.method === 'POST' && req.url === '/admin/catalog-cli/pay/invoices/123456/void') {
      if (req.body.confirmed !== true) {
        res.writeHead(409, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            ok: false,
            request_id: 'req-void-confirm',
            code: 'CONFIRM_REQUIRED',
            message: 'Voiding INV-123456 requires explicit confirmation.',
            retryable: false,
            next_action: 'Re-run with --yes.',
            bill_no: 'INV-123456',
            amount: '100.00',
            gross_cents: 10000,
            summary: 'Void INV-123456 (USD 100.00)',
          }),
        )
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          ok: true,
          request_id: 'req-void-ok',
          data: {
            bill_no: 'INV-123456',
            invoice_number: '123456',
            status: 'canceled',
            order_status: 'canceled',
            payment_url: null,
          },
        }),
      )
      return
    }
    res.writeHead(404).end(JSON.stringify({ ok: false, code: 'NOT_FOUND' }))
  })

  const { run } = makeWorkspace(t, baseUrl)

  // list
  const listRes = await run(['list', '--status', 'unpaid', '--email', 'Alice@Example.com', '--q', 'Pendant', '--limit', '20', '--json'])
  assert.equal(listRes.status, 0, listRes.stderr)
  assert.equal(JSON.parse(listRes.stdout).data.total, 1)

  // get normalizes INV-123456 -> 123456 and rejects fuzzy patterns
  const getRes = await run(['get', 'INV-123456', '--json'])
  assert.equal(getRes.status, 0, getRes.stderr)
  assert.equal(JSON.parse(getRes.stdout).data.payment_url, LONG_PAY_URL)

  const badGet = await run(['get', '123*', '--json'])
  assert.equal(badGet.status, 1)
  assert.equal(JSON.parse(badGet.stdout).code, 'INVALID_INVOICE_NUMBER')

  // link without --short uses GET; link --short uses POST and exits non-zero while preserving payment_url!
  const linkGet = await run(['link', '123456', '--json'])
  assert.equal(linkGet.status, 0)
  assert.equal(requests.at(-1).method, 'GET')
  assert.equal(JSON.parse(linkGet.stdout).data.payment_url, LONG_PAY_URL)

  const linkShort = await run(['link', 'INV-123456', '--short', '--json'])
  assert.equal(linkShort.status, 1)
  assert.equal(requests.at(-1).method, 'POST')
  const linkShortErr = JSON.parse(linkShort.stdout)
  assert.equal(linkShortErr.ok, false)
  assert.equal(linkShortErr.code, 'SHORT_LINK_INACTIVE')
  assert.equal(linkShortErr.payment_url, LONG_PAY_URL)

  const linkShortHuman = await run(['link', 'INV-123456', '--short'])
  assert.equal(linkShortHuman.status, 1)
  assert.match(linkShortHuman.stderr, /付款链接\s+https:\/\/testmedusa\.365d4u\.com\/pay\//)

  // resend rejects --email override, sends UUID Idempotency-Key
  const resendBadEmail = await run(['resend', '123456', '--email', 'other@example.com', '--json'])
  assert.equal(resendBadEmail.status, 1)
  assert.equal(JSON.parse(resendBadEmail.stdout).ok, false)

  const resendOk = await run(['resend', '123456', '--idempotency-key', FIXED_UUID, '--json'])
  assert.equal(resendOk.status, 0)
  assert.equal(requests.at(-1).headers['idempotency-key'], FIXED_UUID)
  assert.equal(JSON.parse(resendOk.stdout).data.queued, true)

  // void without --yes returns 409 CONFIRM_REQUIRED and NEVER auto-confirms!
  const voidCountBefore = requests.length
  const voidNoYes = await run(['void', '123456', '--json'])
  assert.equal(voidNoYes.status, 1)
  assert.equal(requests.length, voidCountBefore + 1)
  assert.equal(JSON.parse(voidNoYes.stdout).code, 'CONFIRM_REQUIRED')

  // void with --confirm succeeds
  const voidYes = await run(['void', 'INV-123456', '--confirm', '--json'])
  assert.equal(voidYes.status, 0)
  assert.equal(JSON.parse(voidYes.stdout).data.status, 'canceled')
  assert.equal(JSON.parse(voidYes.stdout).data.payment_url, null)
})

test('network retry discipline: create retries with same Idempotency-Key & reports key on failure; void NEVER retries; 403 pay hint, 426 exit 42, and diagnostic redaction', async t => {
  const { home, run } = makeWorkspace(t, 'http://127.0.0.1:9')
  const hook = join(home, 'net-hook.cjs')
  const logFile = join(home, 'fetch-calls.json')
  writeFileSync(
    hook,
    `
    const fs = require('node:fs')
    const calls = []
    globalThis.fetch = async (url, init) => {
      calls.push({ url, method: init.method, key: init.headers['Idempotency-Key'] || null })
      fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(calls))
      const mode = process.env.MOCK_MODE
      if (mode === 'net_fail') throw new TypeError('fetch failed: ECONNRESET')
      if (mode === 'retry_once_then_ok') {
        if (calls.length === 1) throw new TypeError('fetch failed: timeout')
        return Response.json({
          ok: true, request_id: 'r-ok', idempotency_key: init.headers['Idempotency-Key'],
          data: {
            dry_run: false, bill_no: 'INV-777', invoice_number: '777', currency_code: 'usd',
            amount: '50.00', gross_cents: 5000, captured_cents: 0, status: 'unpaid',
            payment_url: ${JSON.stringify(LONG_PAY_URL)}, short_url: null, mail: 'not_requested', items: []
          }
        }, { status: 201 })
      }
      if (mode === '403_plain') {
        return Response.json({ message: 'Forbidden for https://shop.example/pay/inv_secret_1?email=leak@test.com Bearer ' + ${JSON.stringify(SECRET_TOKEN)} }, { status: 403 })
      }
      if (mode === '426') {
        return Response.json({
          code: 'CLI_UPGRADE_REQUIRED', min_version: '0.17.0', latest_version: '0.17.0',
          message: 'Please upgrade'
        }, { status: 426 })
      }
      throw new Error('unexpected mode')
    }
    `,
  )

  // 1. create retries once with the EXACT SAME Idempotency-Key and succeeds
  const retryOk = await run(
    ['create', '--title', 'Retry Test', '--amount', '50', '--json'],
    { MOCK_MODE: 'retry_once_then_ok' },
    ['--require', hook],
  )
  assert.equal(retryOk.status, 0, retryOk.stderr)
  const calls1 = JSON.parse(fs.readFileSync(logFile, 'utf8'))
  assert.equal(calls1.length, 2)
  assert.equal(calls1[0].key, calls1[1].key)
  assert.match(calls1[0].key, UUID_RE)

  // 2. create fails after retry -> reports original idempotency_key & retry instructions
  const retryFail = await run(
    ['create', '--title', 'Fail Test', '--amount', '50', '--idempotency-key', FIXED_UUID, '--json'],
    { MOCK_MODE: 'net_fail' },
    ['--require', hook],
  )
  assert.equal(retryFail.status, 1)
  const failJson = JSON.parse(retryFail.stdout)
  assert.equal(failJson.ok, false)
  assert.equal(failJson.code, 'NETWORK_ERROR')
  assert.equal(failJson.retryable, true)
  assert.equal(failJson.idempotency_key, FIXED_UUID)
  assert.match(failJson.next_action, new RegExp(FIXED_UUID))

  // 3. void NEVER auto-retries on network failure (fetch called strictly ONCE!)
  const voidNet = await run(
    ['void', '123456', '--yes', '--json'],
    { MOCK_MODE: 'net_fail' },
    ['--require', hook],
  )
  assert.equal(voidNet.status, 1)
  const voidCalls = JSON.parse(fs.readFileSync(logFile, 'utf8'))
  assert.equal(voidCalls.length, 1, 'void MUST NEVER auto-retry')
  const voidJson = JSON.parse(voidNet.stdout)
  assert.equal(voidJson.code, 'VOID_RESULT_UNKNOWN')
  assert.equal(voidJson.retryable, false)
  assert.match(voidJson.next_action, /d4u pay get INV-123456/)

  // 4. 403 fallback identifies pay-cli-create (NOT products) and redacts /pay/, email query, and bearer token!
  const denied = await run(
    ['create', '--title', 'No Perm', '--amount', '10', '--json'],
    { MOCK_MODE: '403_plain' },
    ['--require', hook],
  )
  assert.equal(denied.status, 1)
  const deniedJson = JSON.parse(denied.stdout)
  assert.equal(deniedJson.ok, false)
  assert.equal(deniedJson.code, 'FORBIDDEN')
  assert.match(deniedJson.message, /pay-cli-create/)
  assert.doesNotMatch(deniedJson.message, /products|inv_secret_1|leak@test\.com|d4u_cli_supersecret/)

  // 5. 426 exits with code 42 and structured JSON envelope
  const upgrade = await run(['list', '--json'], { MOCK_MODE: '426' }, ['--require', hook])
  assert.equal(upgrade.status, 42)
  const upJson = JSON.parse(upgrade.stdout)
  assert.equal(upJson.ok, false)
  assert.equal(upJson.code, 'CLI_UPGRADE_REQUIRED')
})
