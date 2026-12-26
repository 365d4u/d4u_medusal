import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildUpstreamAdminUrl,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  buildUpstreamStaffHeaders,
  resolveUpstreamStaffAuth,
} from '../../src/lib/bff/upstream-auth.ts'
import {
  CONSOLE_BFF_SECRET_HEADER,
  CONSOLE_IAM_SID_COOKIE_NAME,
  STAFF_IAM_SID_COOKIE_NAME,
} from '../../src/lib/bff/config.ts'
import {
  DELETE as adminProxyDelete,
  GET as adminProxyGet,
  PATCH as adminProxyPatch,
  POST as adminProxyPost,
  PUT as adminProxyPut,
} from '../../src/app/api/admin/[...path]/route.ts'
import {
  auditChannels,
  auditOutcomes,
  buildStaffAuditQueryParams,
  canViewStaffAuditTab,
  formatAuditActor,
  formatAuditDurationMs,
  formatAuditOutcomeLabel,
  formatAuditResource,
  formatAuditSourceLabel,
  formatStoriesAudit,
  formatContentAudit,
  formatAuditTimestamp,
  formatSafeSummary,
  formatStaffAuditError,
  getAuditOutcomeBadgeVariant,
  listStaffAuditLogs,
  STAFF_AUDIT_OUTCOME_FILTERS,
  STAFF_AUDIT_SOURCE_FILTERS,
  StaffAuditApiError,
  type StaffAuditLog,
} from '../../src/lib/staff-audit-api.ts'
import { registerStaffAccessUnauthorizedHandler } from '../../src/lib/staff-access-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..')

test('proxy-guard allowlists ONLY exact GET /admin/staff/audit-logs and rejects other paths/methods/traversals', () => {
  const withoutMethod = validateAdminProxySegments(['staff', 'audit-logs'])
  assert.equal(withoutMethod.ok, true)
  if (withoutMethod.ok) {
    assert.equal(withoutMethod.prefix, 'staff')
    assert.equal(withoutMethod.adminPath, '/admin/staff/audit-logs')
  }

  const withGet = validateAdminProxySegments(['staff', 'audit-logs'], 'GET')
  assert.equal(withGet.ok, true)
  if (withGet.ok) {
    assert.equal(withGet.adminPath, '/admin/staff/audit-logs')
  }

  const withLowerGet = validateAdminProxySegments(['staff', 'audit-logs'], 'get')
  assert.equal(withLowerGet.ok, true)

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const res = validateAdminProxySegments(['staff', 'audit-logs'], method)
    assert.equal(res.ok, false, `Expected ${method} /admin/staff/audit-logs to be rejected`)
    if (!res.ok) {
      assert.equal(res.status, 405)
      assert.equal(res.code, 'METHOD_NOT_ALLOWED')
      assert.equal(res.allow, 'GET')
    }
  }

  const forbiddenPaths: string[][] = [
    ['staff'],
    ['staff', 'other'],
    ['staff', 'audit-logs', '123'],
    ['staff', 'audit-logs', 'export'],
    ['staff', 'AUDIT-LOGS'],
  ]
  for (const segs of forbiddenPaths) {
    const res = validateAdminProxySegments(segs, 'GET')
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segs)} to be rejected`)
    if (!res.ok) {
      assert.equal(res.status, 403)
      assert.equal(res.code, 'PROXY_PREFIX_FORBIDDEN')
    }
  }

  const traversalVectors: string[][] = [
    ['staff', '..'],
    ['staff', 'audit-logs', '..'],
    ['staff', '%2e%2e'],
    ['staff', 'audit-logs%2f..'],
    ['staff', 'audit-logs?q=1'],
    ['staff', 'audit-logs#frag'],
    ['staff', 'audit-logs\\x'],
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
      '/admin/staff/audit-logs',
      '?source_channel=cli&outcome=denied&limit=50&offset=0'
    ),
    'http://127.0.0.1:9000/admin/staff/audit-logs?source_channel=cli&outcome=denied&limit=50&offset=0'
  )
})

test('BFF route forwards trusted console headers (Origin + x-d4u-console-bff-secret) on GET /admin/staff/audit-logs and blocks non-GET/other staff paths', async t => {
  const prevOrigin = process.env.STAFF_CONSOLE_ORIGIN
  const prevSecret = process.env.STAFF_CONSOLE_BFF_SECRET
  const prevBackend = process.env.MEDUSA_BACKEND_URL
  const originalFetch = globalThis.fetch

  process.env.STAFF_CONSOLE_ORIGIN = 'https://admin.365d4u.com'
  process.env.STAFF_CONSOLE_BFF_SECRET = 'shared-console-bff-secret-0123456789abcdef'
  process.env.MEDUSA_BACKEND_URL = 'http://127.0.0.1:9000'

  t.after(() => {
    if (prevOrigin === undefined) delete process.env.STAFF_CONSOLE_ORIGIN
    else process.env.STAFF_CONSOLE_ORIGIN = prevOrigin
    if (prevSecret === undefined) delete process.env.STAFF_CONSOLE_BFF_SECRET
    else process.env.STAFF_CONSOLE_BFF_SECRET = prevSecret
    if (prevBackend === undefined) delete process.env.MEDUSA_BACKEND_URL
    else process.env.MEDUSA_BACKEND_URL = prevBackend
    globalThis.fetch = originalFetch
  })

  // Direct unit check on buildUpstreamStaffHeaders: strips Authorization & x-d4u-integration-key in staff_iam mode
  const resolved = resolveUpstreamStaffAuth({
    headers: new Headers({
      cookie: `${CONSOLE_IAM_SID_COOKIE_NAME}=sid-super-123`,
    }),
    url: 'https://admin.365d4u.com/api/admin/staff/audit-logs',
  })
  assert.ok(resolved && resolved.mode === 'staff_iam')
  const builtHeaders = buildUpstreamStaffHeaders(resolved, {
    Accept: 'application/json',
    Authorization: 'Bearer should-be-stripped',
    'x-d4u-integration-key': 'should-be-stripped',
  })
  assert.equal(builtHeaders.get('cookie'), `${STAFF_IAM_SID_COOKIE_NAME}=sid-super-123`)
  assert.equal(builtHeaders.get('origin'), 'https://admin.365d4u.com')
  assert.equal(
    builtHeaders.get(CONSOLE_BFF_SECRET_HEADER),
    'shared-console-bff-secret-0123456789abcdef'
  )
  assert.equal(builtHeaders.get('authorization'), null)
  assert.equal(builtHeaders.get('x-d4u-integration-key'), null)

  let upstreamCalls = 0
  let capturedUrl = ''
  let capturedHeaders: Headers | null = null

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    upstreamCalls++
    capturedUrl = String(input)
    capturedHeaders = new Headers(init?.headers)
    return new Response(
      JSON.stringify({ logs: [], count: 0, limit: 50, offset: 0 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  }) as typeof fetch

  // Allowed GET /api/admin/staff/audit-logs
  const getReq = new Request(
    'https://admin.365d4u.com/api/admin/staff/audit-logs?source_channel=cli&limit=50&offset=0',
    {
      method: 'GET',
      headers: {
        cookie: `${CONSOLE_IAM_SID_COOKIE_NAME}=sid-super-123`,
        accept: 'application/json',
      },
    }
  )
  const getRes = await adminProxyGet(getReq, {
    params: Promise.resolve({ path: ['staff', 'audit-logs'] }),
  })
  assert.equal(getRes.status, 200)
  assert.equal(upstreamCalls, 1)
  assert.equal(
    capturedUrl,
    'http://127.0.0.1:9000/admin/staff/audit-logs?source_channel=cli&limit=50&offset=0'
  )
  assert.ok(capturedHeaders !== null)
  const forwarded = capturedHeaders as Headers
  assert.equal(forwarded.get('origin'), 'https://admin.365d4u.com')
  assert.equal(
    forwarded.get(CONSOLE_BFF_SECRET_HEADER),
    'shared-console-bff-secret-0123456789abcdef'
  )
  assert.equal(forwarded.get('cookie'), `${STAFF_IAM_SID_COOKIE_NAME}=sid-super-123`)
  assert.equal(forwarded.get('authorization'), null)
  assert.equal(forwarded.get('x-d4u-integration-key'), null)

  // Non-GET mutations must be rejected with 405 before hitting upstream
  const mutationHandlers = [
    ['POST', adminProxyPost],
    ['PUT', adminProxyPut],
    ['PATCH', adminProxyPatch],
    ['DELETE', adminProxyDelete],
  ] as const

  for (const [method, handler] of mutationHandlers) {
    const req = new Request('https://admin.365d4u.com/api/admin/staff/audit-logs', {
      method,
      headers: {
        origin: 'https://admin.365d4u.com',
        cookie: `${CONSOLE_IAM_SID_COOKIE_NAME}=sid-super-123`,
      },
    })
    const res = await handler(req, {
      params: Promise.resolve({ path: ['staff', 'audit-logs'] }),
    })
    assert.equal(res.status, 405, `Expected ${method} /api/admin/staff/audit-logs to return 405`)
    assert.equal(res.headers.get('allow'), 'GET')
  }

  // Unauthorized subpath under /admin/staff/* must return 403 without hitting upstream
  const badPathReq = new Request('https://admin.365d4u.com/api/admin/staff/other', {
    method: 'GET',
    headers: {
      cookie: `${CONSOLE_IAM_SID_COOKIE_NAME}=sid-super-123`,
    },
  })
  const badPathRes = await adminProxyGet(badPathReq, {
    params: Promise.resolve({ path: ['staff', 'other'] }),
  })
  assert.equal(badPathRes.status, 403)
  assert.equal(upstreamCalls, 1)
})

test('Super-admin visibility guard hides Audit Log tab for all non-superadmin states', () => {
  assert.equal(canViewStaffAuditTab(true), true)
  assert.equal(canViewStaffAuditTab(false), false)
  assert.equal(canViewStaffAuditTab(null), false)
  assert.equal(canViewStaffAuditTab(undefined), false)

  const staffPageSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'app/(console)/settings/staff/page.tsx'),
    'utf8'
  )
  assert.match(staffPageSrc, /if\s*\(\s*!permissions\.isSuperAdmin\s*\)/)
  assert.match(staffPageSrc, /<StaffAccessPanel\s+isSuperAdmin=\{permissions\.isSuperAdmin === true\}\s*\/>/)

  const panelSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'components/settings/staff-access-panel.tsx'),
    'utf8'
  )
  assert.match(panelSrc, /isSuperAdmin = false/)
  assert.match(panelSrc, /const showAuditTab = canViewStaffAuditTab\(isSuperAdmin\)/)
  assert.match(panelSrc, /\{showAuditTab && \(\s*<TabsTrigger[\s\S]*value="audit"/)
  assert.match(panelSrc, /\{showAuditTab && \(\s*<TabsContent value="audit"/)
})

test('Step 1 contract parity, query builder, formatters, empty/error states, and API client', async t => {
  // Parity with packages/contracts/src/staff-audit.ts
  const contractSrc = readFileSync(
    path.join(REPO_ROOT, 'packages/contracts/src/staff-audit.ts'),
    'utf8'
  )
  assert.deepEqual([...auditChannels], ['cli', 'admin_web', 'crm', 'marketing_hub', 'unknown'])
  assert.deepEqual([...auditOutcomes], ['success', 'denied', 'error'])
  assert.deepEqual([...STAFF_AUDIT_SOURCE_FILTERS], ['cli', 'admin_web', 'crm'])
  assert.deepEqual([...STAFF_AUDIT_OUTCOME_FILTERS], ['success', 'denied', 'error'])
  assert.match(contractSrc, /auditChannels/)
  assert.match(contractSrc, /StaffAuditPage/)

  // Query builder strictly omits empty values and clamps bounds
  const params = buildStaffAuditQueryParams({
    q: '   prod_abc   ',
    source_channel: 'cli',
    outcome: 'denied',
    limit: 500,
    offset: -10,
  })
  assert.equal(params.get('q'), 'prod_abc')
  assert.equal(params.get('source_channel'), 'cli')
  assert.equal(params.get('outcome'), 'denied')
  assert.equal(params.get('limit'), '100')
  assert.equal(params.get('offset'), '0')

  const emptyParams = buildStaffAuditQueryParams({ q: '   ' })
  assert.equal(emptyParams.toString(), '')

  // Timestamp formatting (local precise to seconds)
  assert.equal(formatAuditTimestamp(null), '—')
  assert.equal(formatAuditTimestamp(''), '—')
  assert.match(
    formatAuditTimestamp('2026-12-23T14:05:09.123Z'),
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
  )

  // Source channel formatting (CLI with version, admin_web, crm, unknown)
  assert.equal(formatAuditSourceLabel('cli', '0.7.0', 'zh-CN'), '发布工具 v0.7.0')
  assert.equal(formatAuditSourceLabel('cli', 'v0.7.0', 'zh-CN'), '发布工具 v0.7.0')
  assert.equal(formatAuditSourceLabel('cli', null, 'zh-CN'), '发布工具')
  assert.equal(formatAuditSourceLabel('admin_web', null, 'zh-CN'), '后台')
  assert.equal(formatAuditSourceLabel('admin_web', null, 'en'), 'Admin')
  assert.equal(formatAuditSourceLabel('marketing_hub', null, 'zh-CN'), '营销中台')
  assert.equal(formatAuditSourceLabel('marketing_hub', null, 'en'), 'Marketing Hub')
  assert.equal(formatAuditSourceLabel('crm', null, 'zh-CN'), 'CRM')
  assert.equal(formatAuditSourceLabel('unknown', null, 'zh-CN'), '未知')
  assert.equal(formatAuditSourceLabel('unknown', null, 'en'), 'Unknown')

  // Outcome label & badge variant
  assert.equal(formatAuditOutcomeLabel('success', 'zh-CN'), '成功')
  assert.equal(formatAuditOutcomeLabel('denied', 'zh-CN'), '已拒绝')
  assert.equal(formatAuditOutcomeLabel('error', 'zh-CN'), '异常')
  assert.equal(getAuditOutcomeBadgeVariant('success'), 'success')
  assert.equal(getAuditOutcomeBadgeVariant('denied'), 'warning')
  assert.equal(getAuditOutcomeBadgeVariant('error'), 'destructive')

  // Actor, resource, duration, safe_summary_json
  assert.deepEqual(
    formatAuditActor({
      actor_name: '陈奕廷',
      actor_id: 'usr_01',
      actor_open_id: 'ou_01',
      actor_type: 'staff',
    }),
    { primary: '陈奕廷', secondary: 'usr_01' }
  )
  assert.deepEqual(
    formatAuditActor({
      actor_name: null,
      actor_id: null,
      actor_open_id: null,
      actor_type: 'anonymous',
    }),
    { primary: '匿名', secondary: null }
  )
  assert.equal(formatAuditResource('products', 'prod_abc'), 'products / prod_abc')
  assert.equal(formatAuditResource('orders', null), 'orders')
  assert.equal(formatAuditResource(null, null), null)
  assert.equal(formatAuditDurationMs(18.6), '19 ms')
  assert.equal(formatAuditDurationMs(null), '—')

  const summary = formatSafeSummary({
    body_keys: ['title', 'status'],
    query_keys: ['q'],
    error_code: 'HTTP_403',
  })
  assert.equal(summary.hasContent, true)
  assert.deepEqual(summary.bodyKeys, ['title', 'status'])
  assert.deepEqual(summary.queryKeys, ['q'])
  assert.equal(summary.errorCode, 'HTTP_403')
  assert.match(summary.formattedJson, /"error_code": "HTTP_403"/)

  const emptySummary = formatSafeSummary({ body_keys: [], query_keys: [] })
  assert.equal(emptySummary.hasContent, false)

  // Error formatting never leaks technical terms
  assert.match(formatStaffAuditError(new StaffAuditApiError(403, 'Forbidden'), 'zh-CN'), /超级管理员/)
  assert.match(formatStaffAuditError(new StaffAuditApiError(500, 'pg error Medusa'), 'zh-CN'), /加载失败/)
  assert.doesNotMatch(
    formatStaffAuditError(new StaffAuditApiError(500, 'pg error Medusa'), 'zh-CN'),
    /pg|Medusa|stack/i
  )
  assert.match(formatStaffAuditError(new Error('fetch failed'), 'zh-CN'), /网络请求失败/)

  // API client fetch behavior (200 page, 403 error, 401 unauthorized hook)
  const originalFetch = globalThis.fetch
  let unauthorizedCount = 0
  registerStaffAccessUnauthorizedHandler(() => {
    unauthorizedCount++
  })
  t.after(() => {
    globalThis.fetch = originalFetch
    registerStaffAccessUnauthorizedHandler(null)
  })

  const sampleLog: StaffAuditLog = {
    id: 'audit_01',
    occurred_at: '2026-12-23T14:05:09.000Z',
    request_id: 'req_01',
    actor_type: 'cli_staff',
    actor_id: 'usr_01',
    actor_open_id: 'ou_01',
    actor_name: '陈奕廷',
    source_channel: 'cli',
    cli_version: '0.7.0',
    cli_command: 'catalog push',
    http_method: 'POST',
    route_template: '/admin/catalog-cli/products/upsert',
    action: 'POST /admin/catalog-cli/products/upsert',
    resource_type: 'products',
    resource_id: 'prod_abc',
    status_code: 200,
    outcome: 'success',
    duration_ms: 42,
    safe_summary_json: { body_keys: ['title'], query_keys: [] },
    ip_hash: null,
    user_agent: 'd4u-cli/0.7.0',
  }

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ logs: [sampleLog], count: 1, limit: 50, offset: 0 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch

  const page = await listStaffAuditLogs({ source_channel: 'cli', limit: 50, offset: 0 })
  assert.equal(page.count, 1)
  assert.equal(page.logs.length, 1)
  assert.equal(page.logs[0].cli_command, 'catalog push')

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ code: 'FORBIDDEN' }), { status: 403 })) as typeof fetch
  await assert.rejects(
    () => listStaffAuditLogs(),
    (err: unknown) => err instanceof StaffAuditApiError && err.status === 403
  )

  globalThis.fetch = (async () => new Response('', { status: 401 })) as typeof fetch
  await assert.rejects(
    () => listStaffAuditLogs(),
    (err: unknown) => err instanceof StaffAuditApiError && err.status === 401
  )
  assert.equal(unauthorizedCount, 1)
})

test('Static UI guardrails: zero backdrop-blur, zero redundant prose/jargon, left-aligned table, tabular-nums, and complete states', () => {
  const tabSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'components/settings/staff/staff-audit-log-tab.tsx'),
    'utf8'
  )
  const panelSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'components/settings/staff-access-panel.tsx'),
    'utf8'
  )

  for (const [name, src] of [
    ['staff-audit-log-tab.tsx', tabSrc],
    ['staff-access-panel.tsx', panelSrc],
  ] as const) {
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(src),
      false,
      `Forbidden backdrop-blur/backdrop-filter in ${name}`
    )
    assert.equal(
      /Medusa/i.test(src),
      false,
      `Forbidden Medusa jargon in ${name}`
    )
  }

  // Zero redundant explanatory subtitles or technical database/BFF words in audit tab
  assert.equal(
    /SheetDescription|PostgreSQL|JSONB|BFF|Middleware|Zod|审计日志用于|本页面展示|此处查看/i.test(
      tabSrc
    ),
    false,
    'Audit tab must stay ultra-minimal without explanatory subtitles or backend jargon'
  )

  // Left-aligned headers/cells & tabular-nums for numeric/time/status/duration fields
  assert.match(tabSrc, /<TableHead className="px-4 text-left/)
  assert.match(tabSrc, /<TableCell className="px-4 py-3 text-left/)
  assert.match(tabSrc, /tabular-nums/)

  // Essential states & detail drawer markers
  assert.match(tabSrc, /data-testid="staff-audit-loading"/)
  assert.match(tabSrc, /data-testid="staff-audit-error"/)
  assert.match(tabSrc, /data-testid="staff-audit-empty"/)
  assert.match(tabSrc, /data-testid="staff-audit-table"/)
  assert.match(tabSrc, /data-testid="staff-audit-pagination"/)
  assert.match(tabSrc, /data-testid="staff-audit-detail-drawer"/)
  assert.match(tabSrc, /data-testid="staff-audit-summary-json"/)
})

test('Stories audit translates routes and placements without exposing commands, filenames or summary keys', () => {
  const log = {
    resource_type: 'stories', resource_id: 'high-custom', http_method: 'POST',
    route_template: '/admin/catalog-cli/stories/:id/draft', action: 'POST /admin/catalog-cli/stories/:id/draft',
    cli_command: null, safe_summary_json: { body_keys: ['upload_ticket'], query_keys: [] },
  }
  for (const [route, method, zh, en] of [
    [':placement/draft', 'PUT', '保存草稿', 'Save draft'],
    [':id/draft', 'DELETE', '撤销草稿', 'Discard draft'],
    [':id/prepend', 'POST', '置顶短视频', 'Add videos at the top'],
    [':id/publish', 'POST', '发布短视频', 'Publish videos'],
    [':id/rollback', 'POST', '恢复历史版本', 'Restore a previous version'],
    ['media/prepare', 'POST', '准备上传素材', 'Prepare media upload'],
    ['media/complete', 'POST', '完成素材上传', 'Complete media upload'],
    [':id/diff', 'GET', '对比变更', 'Compare changes'],
    [':id/history', 'GET', '查看历史版本', 'View version history'],
    [':id/validate', 'POST', '检查短视频', 'Check videos'],
    [':id', 'GET', '查看短视频', 'View videos'],
    ['', 'GET', '查看展示位置', 'View placements'],
  ]) {
    const row = { ...log, http_method: method, route_template: '/admin/catalog-cli/stories/' + route }
    assert.deepEqual(formatStoriesAudit(row, 'zh-CN'), { action: zh, resource: '故事短视频 / 高级定制', summary: '—' })
    assert.deepEqual(formatStoriesAudit(row, 'en'), { action: en, resource: 'Story Videos / High Custom', summary: '—' })
  }
  const upload = { ...log, resource_id: 'homepage', route_template: '/admin/catalog-cli/stories/media/complete',
    cli_command: 'stories media upload', safe_summary_json: { ...log.safe_summary_json, summary: 'Complete poster private.webp', count: 1 } }
  assert.deepEqual(formatStoriesAudit(upload, 'zh-CN'), { action: '上传封面', resource: '故事短视频 / 首页', summary: '数量 1' })
  const published = { ...log, route_template: '/admin/catalog-cli/stories/:id/prepend', cli_command: 'stories prepend',
    safe_summary_json: { ...log.safe_summary_json, summary: 'Prepend 2 and publish', previous_version: 1, version: 2, revision: 3, count: 55 } }
  assert.deepEqual(formatStoriesAudit(published, 'zh-CN'), {
    action: '置顶并发布短视频', resource: '故事短视频 / 高级定制', summary: '线上版本 1 → 2 · 草稿版本 3 · 数量 55',
  })
  assert.equal(formatStoriesAudit({ ...log, route_template: '/', cli_command: 'stories revoke' }, 'en')?.action, 'Discard draft')
  const restored = { ...log, route_template: '/admin/catalog-cli/stories/:placement/rollback',
    safe_summary_json: { ...log.safe_summary_json, summary: 'Rollback to version 1', previous_version: 2, version: 3, count: 0 } }
  assert.equal(formatStoriesAudit(restored, 'en')?.summary, 'Restored version 1 · Live version 2 → 3 · Count 0')
  const unknown = { ...log, route_template: '/unknown', action: 'unknown_action', resource_id: 'unknown_placement' }
  assert.deepEqual(formatStoriesAudit(unknown, 'zh-CN'), { action: '管理故事短视频', resource: '故事短视频', summary: '—' })
  assert.equal(formatStoriesAudit({ ...log, resource_type: 'products' }, 'en'), null)
})

test('pin audit labels use the route and known categories without exposing request data', () => {
  const log = { resource_type: 'high-custom-pins', resource_id: 'ring', http_method: 'POST',
    route_template: '/admin/catalog-cli/high-custom-pins/:scope/prepend', action: '', cli_command: 'pins reset',
    safe_summary_json: { body_keys: [], query_keys: [], count: 3, summary: 'Prepend 2 and publish' } }
  assert.deepEqual(formatContentAudit(log, 'zh-CN'), {
    action: '置顶并发布', resource: '高级定制置顶 / 戒指', summary: '数量 3',
  })
  assert.equal(formatContentAudit({ ...log, route_template: '/admin/catalog-cli/high-custom-pins/:id/reset' }, 'en')?.action, 'Restore default order')
})

test('Marketing Hub and legacy CLI pin releases translate the action, category and version counts', () => {
  const details = { body_keys: [], query_keys: [], version: 4, revision: 7, count: 3 }
  const hub = {
    resource_type: 'high_custom_pins', source_channel: 'marketing_hub', resource_id: 'ring',
    http_method: 'POST', action: '', cli_command: null,
    route_template: '/admin/marketing-hub/high-custom-pins/:scope/publish',
    safe_summary_json: { ...details, action_kind: 'publish' as const },
  }
  const expected = { resource: '高级定制置顶 / 戒指', summary: '线上版本 4 · 草稿版本 7 · 数量 3' }
  assert.deepEqual(formatContentAudit(hub, 'zh-CN'), { ...expected, action: '发布置顶内容' })
  const prepend = {
    ...hub, route_template: '/admin/marketing-hub/high-custom-pins/:scope/prepend',
    safe_summary_json: { ...details, action_kind: 'prepend_publish' as const, summary: 'Summer launch' },
  }
  assert.deepEqual(formatContentAudit(prepend, 'zh-CN'), { ...expected, action: '置顶并发布' })
  const legacy = {
    ...hub, resource_type: 'high-custom-pins', source_channel: 'cli',
    route_template: '/admin/catalog-cli/high-custom-pins/:scope/prepend',
    safe_summary_json: { ...details, summary: 'Prepend 2 and publish' },
  }
  assert.deepEqual(formatContentAudit(legacy, 'zh-CN'), { ...expected, action: '置顶并发布' })
})
