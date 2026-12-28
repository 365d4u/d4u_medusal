import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import type { AdminTrackingChannel } from '../../../../packages/contracts/src/tracking.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolve(port)))
    })
  })
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.status > 0) return
    } catch {
      // Wait for server bind
    }
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>)
      } catch {
        resolve({})
      }
    })
  })
}

function createTrackingChannelsMockMedusa() {
  const gates = {
    node_env: false,
    business_environment: false,
    https_origin: true,
    allowed_host: false,
  }

  const channels: Record<string, AdminTrackingChannel> = {
    ga4: {
      channel: 'ga4',
      public_config: { enabled: true, measurement_id: 'G-5XQ68B4WML' },
      delivery_engine: 'direct',
      mode: 'test',
      test_event_code: null,
      version: 2,
      has_secret: true,
      secret_hint: '••••9a2f',
      stats_24h: { sent: 48, failed: 1, rate: 48 / 49, p95_ms: 210, last_error: 'HTTP 429' },
      production_gates: gates,
    },
    meta: {
      channel: 'meta',
      public_config: { enabled: true, pixel_id: '123456789012345', advanced_matching_enabled: true },
      delivery_engine: 'direct',
      mode: 'test',
      test_event_code: 'TEST999',
      version: 3,
      has_secret: true,
      secret_hint: '••••4b1c',
      stats_24h: { sent: 120, failed: 0, rate: 1, p95_ms: 180, last_error: null },
      production_gates: gates,
    },
    pinterest: {
      channel: 'pinterest',
      public_config: { enabled: false, tag_id: null, enhanced_match_enabled: false },
      delivery_engine: 'direct',
      mode: 'disabled',
      test_event_code: null,
      version: 0,
      has_secret: false,
      secret_hint: null,
      stats_24h: { sent: 0, failed: 0, rate: null, p95_ms: null, last_error: null },
      production_gates: gates,
    },
    google_ads: {
      channel: 'google_ads',
      public_config: {
        enabled: false,
        conversion_id: null,
        enhanced_conversions_enabled: false,
        labels: {},
      },
      delivery_engine: 'zernio',
      mode: 'disabled',
      test_event_code: null,
      version: 0,
      has_secret: false,
      secret_hint: null,
      stats_24h: { sent: 0, failed: 0, rate: null, p95_ms: null, last_error: null },
      production_gates: gates,
    },
    tiktok: {
      channel: 'tiktok',
      public_config: { enabled: false, pixel_id: null },
      delivery_engine: 'zernio',
      mode: 'disabled',
      test_event_code: null,
      version: 0,
      has_secret: false,
      secret_hint: null,
      stats_24h: { sent: 0, failed: 0, rate: null, p95_ms: null, last_error: null },
      production_gates: gates,
    },
    clarity: {
      channel: 'clarity',
      public_config: { enabled: true, project_id: 'zxe8g3qxm1' },
      delivery_engine: 'direct',
      mode: 'disabled',
      test_event_code: null,
      version: 1,
      has_secret: false,
      secret_hint: null,
      stats_24h: { sent: 0, failed: 0, rate: null, p95_ms: null, last_error: null },
      production_gates: gates,
    },
    gtm_restricted: {
      channel: 'gtm_restricted',
      public_config: { enabled: false, container_id: null },
      delivery_engine: 'direct',
      mode: 'disabled',
      test_event_code: null,
      version: 0,
      has_secret: false,
      secret_hint: null,
      stats_24h: { sent: 0, failed: 0, rate: null, p95_ms: null, last_error: null },
      production_gates: gates,
    },
    site_verifications: {
      channel: 'site_verifications',
      public_config: [{ name: 'google-site-verification', content: 'google_tok_initial' }],
      delivery_engine: 'direct',
      mode: 'disabled',
      test_event_code: null,
      version: 1,
      has_secret: false,
      secret_hint: null,
      stats_24h: { sent: 0, failed: 0, rate: null, p95_ms: null, last_error: null },
      production_gates: gates,
    },
  }

  let failNextPinterestSave409 = true
  const recordedPutPayloads: Array<{ path: string; body: Record<string, unknown> }> = []
  const recordedSecretPayloads: Array<{ path: string; body: Record<string, unknown> }> = []

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = reqUrl.pathname
    const method = (req.method || 'GET').toUpperCase()
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      const body = await readJsonBody(req)
      if (body.email === 'manager@365d4u.com') return sendJson(200, { token: 'tok_manager' })
      if (body.email === 'viewer@365d4u.com') return sendJson(200, { token: 'tok_viewer' })
      return sendJson(401, { message: 'Invalid credentials' })
    }

    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return sendJson(401, { code: 'UNAUTHORIZED' })
    const isManager = token === 'tok_manager'

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: false,
          pages: isManager ? ['tracking', 'tracking-manage'] : ['tracking'],
          create_invoices: false,
          manage_payment_limit: false,
          custom_order_role: 'staff',
        },
        auth_provider: 'feishu',
        iam_profile: {
          subject: isManager ? 'sub_mgr' : 'sub_view',
          display_name: isManager ? 'Manager' : 'Viewer',
          email: isManager ? 'manager@365d4u.com' : 'viewer@365d4u.com',
          avatar_url: null,
        },
        pages: [],
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: {
          id: isManager ? 'usr_mgr' : 'usr_view',
          email: isManager ? 'manager@365d4u.com' : 'viewer@365d4u.com',
          first_name: isManager ? 'Manager' : 'Viewer',
          last_name: 'Staff',
        },
      })
    }

    if (pathname === '/admin/tracking/overview' && method === 'GET') {
      return sendJson(200, {
        mode: 'test',
        enabled_adapters: ['meta_capi', 'ga4_mp'],
        counts: { pending: 0, sent: 168, partial_failed: 0, failed: 1, skipped_dry_run: 0 },
        test_code_configured: true,
        success_rate_24h: 0.994,
        warnings: [],
        adapter_cards: [
          {
            key: 'meta_capi',
            status: 'test',
            mode: 'test',
            enabled: true,
            implemented: true,
            note: 'Direct Meta CAPI',
          },
          {
            key: 'ga4_mp',
            status: 'test',
            mode: 'test',
            enabled: true,
            implemented: true,
            measurement_id: 'G-5XQ68B4WML',
            supported_events: ['purchase'],
            missing_env: [],
          },
        ],
      })
    }

    if (pathname === '/admin/tracking/events' && method === 'GET') {
      return sendJson(200, { events: [], count: 0, limit: 25, offset: 0 })
    }

    if (pathname === '/admin/tracking/attributions' && method === 'GET') {
      return sendJson(200, { attributions: [], count: 0, limit: 25, offset: 0 })
    }

    if (pathname === '/admin/tracking/channels' && method === 'GET') {
      return sendJson(200, { channels: Object.values(channels) })
    }

    const secretMatch = /^\/admin\/tracking\/channels\/([^/]+)\/secret$/.exec(pathname)
    if (secretMatch && method === 'PUT') {
      if (!isManager) return sendJson(403, { code: 'FORBIDDEN' })
      const key = secretMatch[1]
      const body = await readJsonBody(req)
      recordedSecretPayloads.push({ path: pathname, body })
      if (body.clear === true) {
        channels[key].has_secret = false
        channels[key].secret_hint = null
        channels[key].version += 1
        return sendJson(200, { has_secret: false, secret_hint: null })
      }
      const tokenVal = String(body.access_token || body.api_secret || body.zernio_api_key || 'abcd')
      const hint = '••••' + tokenVal.slice(-4)
      channels[key].has_secret = true
      channels[key].secret_hint = hint
      channels[key].version += 1
      return sendJson(200, { has_secret: true, secret_hint: hint })
    }

    const testMatch = /^\/admin\/tracking\/channels\/([^/]+)\/test-event$/.exec(pathname)
    if (testMatch && method === 'POST') {
      if (!isManager) return sendJson(403, { code: 'FORBIDDEN' })
      const body = await readJsonBody(req)
      return sendJson(200, {
        status: 'sent',
        http_status: 200,
        duration_ms: 142,
        summary: { channel: testMatch[1], event: body.event ?? 'purchase', events_received: 1 },
        error: null,
      })
    }

    const updateMatch = /^\/admin\/tracking\/channels\/([^/]+)$/.exec(pathname)
    if (updateMatch && method === 'PUT') {
      if (!isManager) return sendJson(403, { code: 'FORBIDDEN' })
      const key = updateMatch[1]
      const body = await readJsonBody(req)
      recordedPutPayloads.push({ path: pathname, body })
      if (key === 'pinterest' && failNextPinterestSave409) {
        failNextPinterestSave409 = false
        channels.pinterest.version = 1
        return sendJson(409, { code: 'TRACKING_VERSION_CONFLICT' })
      }
      if (body.expected_version !== undefined && body.expected_version !== channels[key].version) {
        return sendJson(409, { code: 'TRACKING_VERSION_CONFLICT' })
      }
      channels[key] = {
        ...channels[key],
        public_config: body.public_config as AdminTrackingChannel['public_config'],
        mode: (body.mode as AdminTrackingChannel['mode']) ?? channels[key].mode,
        delivery_engine:
          (body.delivery_engine as AdminTrackingChannel['delivery_engine']) ??
          channels[key].delivery_engine,
        test_event_code:
          body.test_event_code === undefined
            ? channels[key].test_event_code
            : (body.test_event_code as string | null),
        version: channels[key].version + 1,
      }
      return sendJson(200, {
        channel: key,
        version: channels[key].version,
        public_config: channels[key].public_config,
        mode: channels[key].mode,
        delivery_engine: channels[key].delivery_engine,
        test_event_code: channels[key].test_event_code,
        production_gates: gates,
      })
    }

    return sendJson(404, { message: 'Not found' })
  })

  return { server, recordedPutPayloads, recordedSecretPayloads }
}

test('Wave 1A Tracking Channels E2E: 7 channels, EN/ZH, 409 conflict, secret write/clear, test event, site verifications, read-only & mobile', async () => {
  const medusaPort = await getFreePort()
  const adminPort = await getFreePort()
  const mock = createTrackingChannelsMockMedusa()
  await new Promise<void>(resolve => mock.server.listen(medusaPort, '127.0.0.1', resolve))

  let adminProc: ChildProcess | null = null
  const browser = await chromium.launch()
  try {
    adminProc = spawn(
      process.execPath,
      [path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', String(adminPort)],
      {
        cwd: ADMIN_ROOT,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          MEDUSA_BACKEND_URL: `http://127.0.0.1:${medusaPort}`,
          ADMIN_EMERGENCY_PASSWORD_LOGIN: '1',
        },
        stdio: 'ignore',
      }
    )

    const baseUrl = `http://127.0.0.1:${adminPort}`
    await waitForHttp(`${baseUrl}/login`)

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', err => pageErrors.push(err.message))

    // Sign in as tracking-manage user via BFF login
    const loginRes = await page.request.post(`${baseUrl}/api/auth/login`, {
      data: { email: 'manager@365d4u.com', password: 'demo' },
      headers: { Origin: baseUrl },
    })
    assert.equal(loginRes.status(), 200)

    await page.goto(`${baseUrl}/analytics/tracking`, { waitUntil: 'networkidle' })
    await page.getByTestId('tracking-tab-channels').click()
    await page.getByTestId('tracking-channels-table').waitFor({ state: 'visible' })

    // Verify all 7 channels render
    for (const ch of ['ga4', 'meta', 'pinterest', 'google_ads', 'tiktok', 'clarity', 'gtm_restricted']) {
      await page.getByTestId(`tracking-channel-row-${ch}`).waitFor({ state: 'visible' })
    }
    await page.getByTestId('tracking-production-gates-banner').waitFor({ state: 'visible' })

    // Open Pinterest sheet -> test 409 conflict & reload -> save succeeds
    await page.getByTestId('tracking-channel-configure-pinterest').click()
    await page.getByTestId('tracking-channel-sheet').waitFor({ state: 'visible' })
    await page.getByTestId('channel-public-id-input').fill('2612345678901')
    await page.getByTestId('channel-enabled-switch').click()
    await page.getByTestId('channel-save-btn').click()

    // First save hits 409 conflict
    await page.getByTestId('channel-conflict-reload-btn').waitFor({ state: 'visible' })
    assert.equal(mock.recordedPutPayloads[0].body.expected_version, 0)
    await page.getByTestId('channel-conflict-reload-btn').click()
    await page.waitForTimeout(200)

    // Retry with refreshed version 1 -> succeeds
    await page.getByTestId('channel-public-id-input').fill('2612345678901')
    await page.getByTestId('channel-enabled-switch').click()
    await page.getByTestId('channel-save-btn').click()
    await page.waitForTimeout(300)
    assert.equal(mock.recordedPutPayloads[1].body.expected_version, 1)

    // Save Pinterest server secret (access_token + numeric ad_account_id)
    await page.getByTestId('channel-secret-input-access_token').fill('pina_live_token_7788')
    await page.getByTestId('channel-secret-input-ad_account_id').fill('549761234567')
    await page.getByTestId('channel-secret-save-btn').click()
    await page.waitForTimeout(300)
    assert.deepEqual(mock.recordedSecretPayloads[0].body, {
      access_token: 'pina_live_token_7788',
      ad_account_id: '549761234567',
    })
    assert.equal(await page.getByTestId('channel-secret-input-access_token').inputValue(), '')

    // One-click test event
    await page.getByTestId('channel-send-test-event-btn').click()
    await page.getByTestId('channel-test-event-result').waitFor({ state: 'visible' })
    const resultText = await page.getByTestId('channel-test-event-result').textContent()
    assert.match(resultText ?? '', /HTTP 200/)
    assert.match(resultText ?? '', /142 ms/)

    // Clear secret
    await page.getByTestId('channel-secret-clear-btn').click()
    await page.waitForTimeout(300)
    assert.deepEqual(mock.recordedSecretPayloads[1].body, { clear: true })

    // Close sheet and add Pinterest site verification tag
    await page.keyboard.press('Escape')
    await page.getByTestId('site-verification-code-input').fill('pin_domain_code_999')
    await page.getByTestId('site-verification-add-btn').click()
    await page.getByTestId('site-verification-save-btn').click()
    await page.waitForTimeout(300)
    await page.getByTestId('site-verification-item-p:domain_verify').waitFor({ state: 'visible' })

    // Switch locale to English via cookie & verify mobile viewport (390x844)
    await context.addCookies([
      { name: 'd4u_admin_locale', value: 'en', url: baseUrl },
    ])
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload({ waitUntil: 'networkidle' })
    await page.getByTestId('tracking-tab-channels').click()
    await page.getByTestId('tracking-channels-table').waitFor({ state: 'visible' })
    const tabTextEn = await page.getByTestId('tracking-tab-channels').textContent()
    assert.match(tabTextEn ?? '', /Channels & Pixels/)

    // Verify read-only user sees disabled controls & no save/secret/test actions
    const roCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const roPage = await roCtx.newPage()
    roPage.on('pageerror', err => pageErrors.push(err.message))
    const roLogin = await roPage.request.post(`${baseUrl}/api/auth/login`, {
      data: { email: 'viewer@365d4u.com', password: 'demo' },
      headers: { Origin: baseUrl },
    })
    assert.equal(roLogin.status(), 200)
    await roPage.goto(`${baseUrl}/analytics/tracking`, { waitUntil: 'networkidle' })
    await roPage.getByTestId('tracking-tab-channels').click()
    await roPage.getByTestId('tracking-channel-configure-meta').click()
    await roPage.getByTestId('channel-sheet-readonly-notice').waitFor({ state: 'visible' })
    assert.equal(await roPage.getByTestId('channel-save-btn').count(), 0)
    assert.equal(await roPage.getByTestId('channel-secret-save-btn').count(), 0)
    assert.equal(await roPage.getByTestId('channel-public-id-input').isDisabled(), true)
    await roCtx.close()

    assert.deepEqual(pageErrors, [])
    // Ignore expected 409 network console log from intentional conflict test
    const unexpectedConsoleErrors = consoleErrors.filter(msg => !msg.includes('409'))
    assert.deepEqual(unexpectedConsoleErrors, [])
  } finally {
    await browser.close()
    adminProc?.kill('SIGTERM')
    mock.server.close()
  }
})
