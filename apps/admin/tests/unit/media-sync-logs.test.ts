import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildUpstreamAdminUrl,
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  DELETE as adminProxyDelete,
  GET as adminProxyGet,
  PATCH as adminProxyPatch,
  POST as adminProxyPost,
  PUT as adminProxyPut,
} from '../../src/app/api/admin/[...path]/route.ts'
import { CONSOLE_IAM_SID_COOKIE_NAME } from '../../src/lib/bff/config.ts'
import {
  MEDIA_SYNC_REASON_CODES,
  MEDIA_SYNC_REASON_LABELS,
  buildMediaSyncLogsQueryParams,
  buildMediaSyncOrderHref,
  fetchMediaSyncLogs,
  formatBeijingDateTime,
  formatMediaBytes,
  formatMediaDuration,
  formatMediaMetaLine,
  formatMediaSyncDriveLabel,
  formatMediaSyncLogsError,
  formatMediaSyncReason,
  formatMediaSyncStageLabel,
  getMediaSyncDriveStatusMeta,
  getMediaSyncRowStatusMeta,
  MediaSyncLogsApiError,
  registerMediaSyncLogsUnauthorizedHandler,
} from '../../src/lib/media-sync-logs-api.ts'
import {
  canReadMediaSyncLogs,
  getVisibleNavSections,
  resolveNavPermissions,
} from '../../src/lib/permissions.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..')

const FORBIDDEN_TECHNICAL_TERMS = [
  /\bR2\b/i,
  /\bPDS\b/i,
  /\bSHA1\b/i,
  /\bBFF\b/i,
  /\bGraphile\b/i,
  /needs_review_capacity/i,
  /pds_order_media/i,
  /stage_bucket/i,
]

test('proxy-guard allowlists ONLY GET /admin/order-media/pds-logs and strictly blocks pds-import/* and write methods', () => {
  const withoutMethod = validateAdminProxySegments(['order-media', 'pds-logs'])
  assert.equal(withoutMethod.ok, true)
  if (withoutMethod.ok) {
    assert.equal(withoutMethod.prefix, 'order-media')
    assert.equal(withoutMethod.adminPath, '/admin/order-media/pds-logs')
  }

  const withGet = validateAdminProxySegments(['order-media', 'pds-logs'], 'GET')
  assert.equal(withGet.ok, true)
  assert.equal(validateAdminProxySegments(['order-media', 'pds-logs'], 'get').ok, true)
  assert.equal(
    validateAdminProxyMethod('order-media', '/admin/order-media/pds-logs', 'GET').ok,
    true
  )

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const segRes = validateAdminProxySegments(['order-media', 'pds-logs'], method)
    assert.equal(segRes.ok, false, `Expected ${method} /admin/order-media/pds-logs to be blocked`)
    if (!segRes.ok) {
      assert.equal(segRes.status, 405)
      assert.equal(segRes.code, 'METHOD_NOT_ALLOWED')
      assert.equal(segRes.allow, 'GET')
    }

    const methodRes = validateAdminProxyMethod('order-media', '/admin/order-media/pds-logs', method)
    assert.equal(methodRes.ok, false, `Expected method guard to reject ${method}`)
    if (!methodRes.ok) {
      assert.equal(methodRes.status, 405)
      assert.equal(methodRes.allow, 'GET')
    }
  }

  const forbiddenPaths: string[][] = [
    ['order-media'],
    ['order-media', 'pds-import'],
    ['order-media', 'pds-import', 'trigger'],
    ['order-media', 'pds-import', 'scan'],
    ['order-media', 'pds-import', 'backfill'],
    ['order-media', 'pds-logs', 'export'],
    ['order-media', 'PDS-LOGS'],
  ]
  for (const segs of forbiddenPaths) {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = validateAdminProxySegments(segs, method)
      assert.equal(res.ok, false, `Expected ${method} ${JSON.stringify(segs)} to be rejected`)
      if (!res.ok) {
        assert.equal(res.status, 403)
        assert.equal(res.code, 'PROXY_PREFIX_FORBIDDEN')
      }
    }
  }

  const traversalVectors: string[][] = [
    ['order-media', '..'],
    ['order-media', 'pds-logs', '..'],
    ['order-media', '%2e%2e'],
    ['order-media', 'pds-logs%2f..'],
    ['order-media', 'pds-logs?status=failed'],
    ['order-media', 'pds-logs#top'],
    ['order-media', 'pds-logs\\x'],
  ]
  for (const segs of traversalVectors) {
    const res = validateAdminProxySegments(segs, 'GET')
    assert.equal(res.ok, false, `Expected traversal ${JSON.stringify(segs)} to be blocked`)
    if (!res.ok) {
      assert.equal(res.status, 400)
      assert.equal(res.code, 'PATH_TRAVERSAL_BLOCKED')
    }
  }

  assert.equal(
    buildUpstreamAdminUrl(
      'http://127.0.0.1:9000',
      '/admin/order-media/pds-logs',
      '?status=needs_review&range=7d&limit=30&offset=0'
    ),
    'http://127.0.0.1:9000/admin/order-media/pds-logs?status=needs_review&range=7d&limit=30&offset=0'
  )
})

test('BFF /api/admin/[...path] route forwards GET /admin/order-media/pds-logs and blocks POST pds-import/* and non-GET writes', async t => {
  const prevOrigin = process.env.STAFF_CONSOLE_ORIGIN
  const prevSecret = process.env.STAFF_CONSOLE_BFF_SECRET
  const prevBackend = process.env.MEDUSA_BACKEND_URL
  const originalFetch = globalThis.fetch

  process.env.STAFF_CONSOLE_ORIGIN = 'https://admin.365d4u.com'
  process.env.STAFF_CONSOLE_BFF_SECRET = 'shared-console-bff-secret-0123456789abcdef'
  process.env.MEDUSA_BACKEND_URL = 'http://127.0.0.1:9000'

  let upstreamCalls = 0
  let lastUpstreamUrl = ''

  t.after(() => {
    if (prevOrigin === undefined) delete process.env.STAFF_CONSOLE_ORIGIN
    else process.env.STAFF_CONSOLE_ORIGIN = prevOrigin
    if (prevSecret === undefined) delete process.env.STAFF_CONSOLE_BFF_SECRET
    else process.env.STAFF_CONSOLE_BFF_SECRET = prevSecret
    if (prevBackend === undefined) delete process.env.MEDUSA_BACKEND_URL
    else process.env.MEDUSA_BACKEND_URL = prevBackend
    globalThis.fetch = originalFetch
  })

  globalThis.fetch = (async (input: string | URL | Request) => {
    upstreamCalls += 1
    lastUpstreamUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    return new Response(
      JSON.stringify({ drives: [], summary: { needs_review: 0, failed: 0, skipped: 0, committed_today: 0, committed_in_range: 0, total: 0 }, rows: [], total: 0, limit: 30, offset: 0 }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }) as typeof fetch

  const cookie = `${CONSOLE_IAM_SID_COOKIE_NAME}=sid-settings-reader`
  const makeReq = (method: string, pathStr: string) =>
    new Request(`https://admin.365d4u.com/api/admin/${pathStr}`, {
      method,
      headers: {
        cookie,
        origin: 'https://admin.365d4u.com',
        'content-type': 'application/json',
      },
      body: method === 'GET' ? undefined : JSON.stringify({}),
    })

  // Allowed GET
  const getRes = await adminProxyGet(
    makeReq('GET', 'order-media/pds-logs?range=7d&status=failed'),
    { params: Promise.resolve({ path: ['order-media', 'pds-logs'] }) }
  )
  assert.equal(getRes.status, 200)
  assert.equal(upstreamCalls, 1)
  assert.equal(
    lastUpstreamUrl,
    'http://127.0.0.1:9000/admin/order-media/pds-logs?range=7d&status=failed'
  )

  // Blocked POST /admin/order-media/pds-import/* (must never hit upstream)
  const importRes = await adminProxyPost(
    makeReq('POST', 'order-media/pds-import/trigger'),
    { params: Promise.resolve({ path: ['order-media', 'pds-import', 'trigger'] }) }
  )
  assert.equal(importRes.status, 403)

  // Blocked write methods on pds-logs
  const postLogs = await adminProxyPost(
    makeReq('POST', 'order-media/pds-logs'),
    { params: Promise.resolve({ path: ['order-media', 'pds-logs'] }) }
  )
  assert.equal(postLogs.status, 405)

  const putLogs = await adminProxyPut(
    makeReq('PUT', 'order-media/pds-logs'),
    { params: Promise.resolve({ path: ['order-media', 'pds-logs'] }) }
  )
  assert.equal(putLogs.status, 405)

  const patchLogs = await adminProxyPatch(
    makeReq('PATCH', 'order-media/pds-logs'),
    { params: Promise.resolve({ path: ['order-media', 'pds-logs'] }) }
  )
  assert.equal(patchLogs.status, 405)

  const deleteLogs = await adminProxyDelete(
    makeReq('DELETE', 'order-media/pds-logs'),
    { params: Promise.resolve({ path: ['order-media', 'pds-logs'] }) }
  )
  assert.equal(deleteLogs.status, 405)

  assert.equal(upstreamCalls, 1, 'Blocked requests must never call upstream')
})

test('all 21 backend reason_code values have non-empty Chinese business descriptions with zero forbidden technical words', () => {
  assert.equal(MEDIA_SYNC_REASON_CODES.length, 21)

  // Cross-check against backend logs.ts so no backend reason_code can drift unmapped
  const backendLogsSrc = readFileSync(
    path.join(REPO_ROOT, 'apps/backend/src/lib/pds-media/logs.ts'),
    'utf8'
  )
  const mappedPairs = Array.from(backendLogsSrc.matchAll(/\['[^']+','([a-z0-9_]+)'\]/g))
  const backendReasonSet = new Set<string>(mappedPairs.map(m => m[1]))
  backendReasonSet.add('unknown')

  assert.equal(backendReasonSet.size, 21, 'Expected 21 distinct backend reason_code values')
  for (const code of backendReasonSet) {
    assert.ok(
      (MEDIA_SYNC_REASON_CODES as readonly string[]).includes(code),
      `Backend reason_code "${code}" missing from MEDIA_SYNC_REASON_CODES`
    )
  }

  for (const code of MEDIA_SYNC_REASON_CODES) {
    const label = MEDIA_SYNC_REASON_LABELS[code]
    assert.equal(typeof label, 'string')
    assert.ok(label.trim().length > 0, `Empty label for reason_code=${code}`)
    assert.ok(/[\u4e00-\u9fff]/.test(label), `Label for ${code} should be clear Chinese copy`)
    for (const pattern of FORBIDDEN_TECHNICAL_TERMS) {
      assert.equal(
        pattern.test(label),
        false,
        `Reason label for ${code} ("${label}") must not contain technical term ${pattern}`
      )
    }
    assert.equal(formatMediaSyncReason('needs_review', code), label)
  }

  // Normal committed rows display "—"
  assert.equal(formatMediaSyncReason('committed', 'unknown'), '—')
  assert.equal(formatMediaSyncReason('committed', 'recycle_bin'), '—')
  assert.equal(formatMediaSyncReason('processing', 'unknown'), '—')
  assert.equal(formatMediaSyncReason('failed', 'unmapped_future_code'), MEDIA_SYNC_REASON_LABELS.unknown)
})

test('static check: media-sync UI files contain zero backdrop-blur and zero forbidden technical terms', () => {
  const uiFiles = [
    path.join(ADMIN_SRC_DIR, 'app/(console)/settings/media-sync/page.tsx'),
    path.join(ADMIN_SRC_DIR, 'app/(console)/settings/sync/page.tsx'),
    path.join(ADMIN_SRC_DIR, 'components/settings/media-sync-logs-panel.tsx'),
  ]
  for (const filePath of uiFiles) {
    const source = readFileSync(filePath, 'utf8')
    assert.equal(
      /backdrop-blur/i.test(source),
      false,
      `${path.basename(filePath)} must not use backdrop-blur`
    )
    for (const pattern of FORBIDDEN_TECHNICAL_TERMS) {
      assert.equal(
        pattern.test(source),
        false,
        `${path.basename(filePath)} must not contain forbidden technical term ${pattern}`
      )
    }
  }

  // Also verify all formatted helper outputs contain zero forbidden technical terms
  const helperOutputs = [
    ...Object.values(MEDIA_SYNC_REASON_LABELS),
    formatMediaSyncDriveLabel('1070'),
    formatMediaSyncDriveLabel('1040'),
    formatMediaSyncStageLabel('sketch'),
    formatMediaSyncStageLabel('cad'),
    formatMediaSyncStageLabel('wax'),
    formatMediaSyncStageLabel('casting'),
    formatMediaSyncStageLabel('finished'),
    getMediaSyncRowStatusMeta('committed').label,
    getMediaSyncRowStatusMeta('needs_review').label,
    getMediaSyncRowStatusMeta('skipped_protected').label,
    getMediaSyncRowStatusMeta('skipped_ineligible').label,
    getMediaSyncRowStatusMeta('failed').label,
    getMediaSyncRowStatusMeta('processing').label,
    getMediaSyncDriveStatusMeta({ status: 'idle', hasError: false }).label,
    getMediaSyncDriveStatusMeta({ status: 'scanning', hasError: false }).label,
    getMediaSyncDriveStatusMeta({ status: 'capped', hasError: false }).label,
    getMediaSyncDriveStatusMeta({ status: 'failed', hasError: true }).label,
    formatMediaSyncLogsError(new MediaSyncLogsApiError(401, 'HTTP 401')),
    formatMediaSyncLogsError(new MediaSyncLogsApiError(403, 'HTTP 403')),
    formatMediaSyncLogsError(new MediaSyncLogsApiError(400, 'HTTP 400')),
    formatMediaSyncLogsError(new MediaSyncLogsApiError(503, 'HTTP 503')),
    formatMediaSyncLogsError(new Error('network')),
  ]
  for (const text of helperOutputs) {
    for (const pattern of FORBIDDEN_TECHNICAL_TERMS) {
      assert.equal(
        pattern.test(text),
        false,
        `Helper output "${text}" must not contain forbidden technical term ${pattern}`
      )
    }
  }
})

test('buildMediaSyncOrderHref follows exact order link generation rules', () => {
  // 1. Unique order_id -> /unified-orders?openId=<order_id>
  assert.equal(
    buildMediaSyncOrderHref({ orderId: 'ord_01ABC', orderNo: 'CD26NOV0382' }),
    '/unified-orders?openId=ord_01ABC'
  )
  assert.equal(
    buildMediaSyncOrderHref({ order_id: 'ord_01 XYZ', order_no: 'TE100' }),
    '/unified-orders?openId=ord_01%20XYZ'
  )

  // 2. No unique order_id, has order_no -> /unified-orders?q=<order_no>
  assert.equal(
    buildMediaSyncOrderHref({ orderId: null, orderNo: 'CD26NOV0382' }),
    '/unified-orders?q=CD26NOV0382'
  )
  assert.equal(
    buildMediaSyncOrderHref({ orderId: '   ', orderNo: 'TE 100/2' }),
    '/unified-orders?q=TE%20100%2F2'
  )

  // 3. Neither order_id nor order_no -> null (UI renders "—")
  assert.equal(buildMediaSyncOrderHref({ orderId: null, orderNo: null }), null)
  assert.equal(buildMediaSyncOrderHref({ orderId: '', orderNo: '   ' }), null)
})

test('permissions align strictly with backend canReadWebsite (enabled + super_admin | store-settings | store-settings-edit)', () => {
  const base = {
    enabled: true,
    super_admin: false,
    pages: [] as string[],
    create_invoices: false,
    manage_payment_limit: false,
  }

  for (const allowed of [
    { ...base, super_admin: true },
    { ...base, pages: ['store-settings'] },
    { ...base, pages: ['store-settings-edit'] },
  ]) {
    assert.equal(canReadMediaSyncLogs(allowed), true)
    assert.equal(resolveNavPermissions(allowed).canReadMediaSyncLogs, true)
    assert.ok(getVisibleNavSections(allowed).includes('settings'))
    assert.equal(canReadMediaSyncLogs({ ...allowed, enabled: false }), false)
    assert.equal(resolveNavPermissions({ ...allowed, enabled: false }).canReadMediaSyncLogs, false)
  }

  for (const denied of [
    { ...base, pages: ['orders', 'custom-orders', 'email-log', 'contact-channels-edit'] },
    { ...base, custom_order_role: 'finance' as const },
    { ...base, pages: ['email-manage'] },
  ]) {
    assert.equal(canReadMediaSyncLogs(denied), false)
    assert.equal(resolveNavPermissions(denied).canReadMediaSyncLogs, false)
  }
})

test('fetchMediaSyncLogs builds strict query params, normalizes response, and triggers 401 handler', async () => {
  const params = buildMediaSyncLogsQueryParams({
    status: 'needs_review',
    range: '30d',
    driveId: '1070',
    stage: 'sketch',
    q: '  5mm-6网球手链\x00  ',
    limit: 500,
    offset: -5,
  })
  assert.equal(params.get('status'), 'needs_review')
  assert.equal(params.get('range'), '30d')
  assert.equal(params.get('drive_id'), '1070')
  assert.equal(params.get('stage'), 'sketch')
  assert.equal(params.get('q'), '5mm-6网球手链')
  assert.equal(params.get('limit'), '100')
  assert.equal(params.get('offset'), '0')

  let requestedUrl = ''
  const data = await fetchMediaSyncLogs(
    { status: 'all', range: '7d', driveId: 'all', stage: 'all', limit: 30, offset: 0 },
    {
      fetchImpl: (async (url: string | URL | Request) => {
        requestedUrl = String(url)
        return new Response(
          JSON.stringify({
            drives: [
              {
                drive_id: '1070',
                status: 'idle',
                last_scanned_at: '2026-12-29T01:30:00.000Z',
                scanned_count: 42,
                committed_count: 18,
                last_error: null,
                updated_at: '2026-12-29T01:30:05.000Z',
              },
            ],
            summary: {
              needs_review: 3,
              failed: 1,
              skipped: 5,
              committed_today: 7,
              committed_in_range: 18,
              total: 27,
            },
            rows: [
              {
                drive_id: '1070',
                pds_file_id: 'file_001',
                order_no: 'CD26NOV0382',
                order_id: 'ord_123',
                stage_bucket: 'sketch',
                original_name: '5mm-6网球手链-R_02.jpg',
                media_kind: 'image',
                bytes: 201728,
                width: 1200,
                height: 1200,
                duration_ms: null,
                status: 'needs_review',
                reason_code: 'capacity_limit',
                version_hint: 'R',
                retries: 0,
                source_created_at: null,
                source_updated_at: null,
                updated_at: '2026-12-29T01:25:00.000Z',
              },
            ],
            total: 1,
            limit: 30,
            offset: 0,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }) as typeof fetch,
    }
  )

  assert.match(requestedUrl, /^\/api\/admin\/order-media\/pds-logs\?/)
  assert.equal(data.drives.length, 1)
  assert.equal(data.drives[0].driveId, '1070')
  assert.equal(data.drives[0].scannedCount, 42)
  assert.equal(data.summary.needsReview, 3)
  assert.equal(data.summary.committedToday, 7)
  assert.equal(data.rows[0].fileName, '5mm-6网球手链-R_02.jpg')
  assert.equal(data.rows[0].stage, 'sketch')
  assert.equal(data.rows[0].reasonCode, 'capacity_limit')
  assert.equal(formatBeijingDateTime(data.drives[0].lastScannedAt), '2026-12-29 09:30')
  assert.equal(formatMediaBytes(201728), '197 KB')
  assert.equal(formatMediaBytes(34498150), '32.9 MB')
  assert.equal(formatMediaDuration(14000), '0:14')
  assert.equal(
    formatMediaMetaLine({ mediaKind: 'video', bytes: 34498150, durationMs: 14000 }),
    '视频 · 32.9 MB · 0:14'
  )

  // 401 unauthorized handler
  let unauthorizedCount = 0
  registerMediaSyncLogsUnauthorizedHandler(() => {
    unauthorizedCount += 1
  })
  try {
    await assert.rejects(
      fetchMediaSyncLogs(
        {},
        {
          fetchImpl: (async () =>
            new Response(JSON.stringify({ code: 'UNAUTHORIZED' }), { status: 401 })) as typeof fetch,
        }
      ),
      (err: unknown) => err instanceof MediaSyncLogsApiError && err.status === 401
    )
    assert.equal(unauthorizedCount, 1)
  } finally {
    registerMediaSyncLogsUnauthorizedHandler(null)
  }
})
