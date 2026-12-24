import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import nextConfig from '../../next.config.ts'
import {
  handleCategoryPreviewHandoffPost,
  resolveCategoryPreviewExchangeUrl,
} from '../../src/lib/category-preview-handoff.ts'
import { STAFF_PAGE_IDS, translateStaffPage } from '../../src/lib/phase3-api.ts'
import {
  STAFF_PERMISSION_CODES,
  getPermissionDescription,
  getPermissionLabel,
} from '../../src/lib/staff-access-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')
const REPO_ROOT = path.resolve(ADMIN_ROOT, '../..')

test('Item 548 Admin: category-preview, category-edit, category-publish labels and descriptions', () => {
  assert.ok(STAFF_PERMISSION_CODES.includes('category-preview'))
  assert.ok(STAFF_PERMISSION_CODES.includes('category-edit'))
  assert.ok(STAFF_PERMISSION_CODES.includes('category-publish'))

  assert.equal(getPermissionLabel('category-preview', 'zh-CN'), '分类页预览')
  assert.equal(getPermissionLabel('category-edit', 'zh-CN'), '分类页编辑')
  assert.equal(getPermissionLabel('category-publish', 'zh-CN'), '分类页发布')

  assert.ok(getPermissionDescription('category-preview', 'zh-CN').length > 0)
  assert.ok(getPermissionDescription('category-edit', 'zh-CN').length > 0)
  assert.ok(getPermissionDescription('category-publish', 'zh-CN').length > 0)

  assert.ok(STAFF_PAGE_IDS.includes('category-preview'))
  assert.ok(STAFF_PAGE_IDS.includes('category-edit'))
  assert.ok(STAFF_PAGE_IDS.includes('category-publish'))
  assert.equal(translateStaffPage('category-preview', 'zh-CN'), '分类页预览')
  assert.equal(translateStaffPage('category-edit', 'zh-CN'), '分类页编辑')
  assert.equal(translateStaffPage('category-publish', 'zh-CN'), '分类页发布')
})

test('Item 548 Admin: strict-origin headers, document referrer policy, and nginx madmin config', async () => {
  const rules = await nextConfig.headers!()
  const catRule = rules.find((r) => r.source === '/preview/category/:id')
  assert.ok(catRule, 'Missing /preview/category/:id header rule in apps/admin/next.config.ts')
  assert.ok(
    catRule.headers.some((h) => h.key === 'Referrer-Policy' && h.value === 'strict-origin')
  )

  const pageSrc = readFileSync(
    path.join(ADMIN_ROOT, 'src/app/preview/category/[id]/page.tsx'),
    'utf8'
  )
  assert.match(pageSrc, /referrer:\s*'strict-origin'/)

  const nginxSrc = readFileSync(
    path.join(REPO_ROOT, 'deploy/domains/madmin.365d4u.com.conf'),
    'utf8'
  )
  const blockIdx = nginxSrc.indexOf('location ^~ /app/preview/category/')
  assert.ok(blockIdx > 0, 'Missing location ^~ /app/preview/category/ in madmin nginx conf')
  const blockSlice = nginxSrc.slice(blockIdx, blockIdx + 500)
  assert.ok(blockSlice.includes('proxy_hide_header Referrer-Policy;'))
  assert.ok(blockSlice.includes('add_header Referrer-Policy strict-origin always;'))
  assert.ok(blockSlice.includes('add_header X-Robots-Tag noindex always;'))
})

test('Item 548 Admin: category handoff canonicalizes exchange URL, validates CSRF/auth, and avoids backdrop effects', async () => {
  for (const base of ['https://365d4u.com', 'http://365d4u.com', 'http://www.365d4u.com', 'https://www.365d4u.com']) {
    assert.equal(
      resolveCategoryPreviewExchangeUrl(base),
      'https://www.365d4u.com/preview/category/api/exchange'
    )
  }
  assert.equal(
    resolveCategoryPreviewExchangeUrl('http://localhost:3001'),
    'http://localhost:3001/preview/category/api/exchange'
  )

  // Missing IAM cookie -> 401
  const unauthRes = await handleCategoryPreviewHandoffPost(
    new Request('https://madmin.365d4u.com/app/api/category-preview/handoff', {
      method: 'POST',
      headers: {
        Origin: 'https://madmin.365d4u.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ draft_id: 'cpd_123' }),
    }),
    { allowedOrigin: 'https://madmin.365d4u.com' }
  )
  assert.equal(unauthRes.status, 401)

  // Authenticated IAM cookie -> forwards to /admin/category-preview/handoff and returns www exchange_url
  let seenUpstreamUrl = ''
  const okRes = await handleCategoryPreviewHandoffPost(
    new Request('https://madmin.365d4u.com/app/api/category-preview/handoff', {
      method: 'POST',
      headers: {
        Origin: 'https://madmin.365d4u.com',
        'Content-Type': 'application/json',
        Cookie: 'd4u_console_iam_sid=iam_session_token_abc123',
      },
      body: JSON.stringify({ draft_id: 'cpd_123' }),
    }),
    {
      allowedOrigin: 'https://madmin.365d4u.com',
      backendUrl: 'http://127.0.0.1:9000',
      storefrontUrl: 'https://365d4u.com',
      fetchImpl: async (url) => {
        seenUpstreamUrl = String(url)
        return Response.json({ code: 'C'.repeat(43), expires_in_seconds: 60 })
      },
    }
  )
  assert.equal(okRes.status, 200)
  assert.equal(seenUpstreamUrl, 'http://127.0.0.1:9000/admin/category-preview/handoff')
  const payload = (await okRes.json()) as { code: string; exchange_url: string }
  assert.equal(payload.code, 'C'.repeat(43))
  assert.equal(payload.exchange_url, 'https://www.365d4u.com/preview/category/api/exchange')

  // Zero backdrop effects across new admin preview files
  for (const rel of [
    'src/app/preview/category/[id]/page.tsx',
    'src/app/preview/category/[id]/category-preview-bridge.tsx',
    'src/lib/category-preview-handoff.ts',
  ]) {
    const src = readFileSync(path.join(ADMIN_ROOT, rel), 'utf8')
    assert.equal(/backdrop-(?:blur|filter)/i.test(src), false, `${rel} must not use backdrop effects`)
  }
})
