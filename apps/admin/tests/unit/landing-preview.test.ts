import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import nextConfig from '../../next.config.ts'

import {
  handleLandingPreviewHandoffPost,
  isValidLandingDraftId,
  resolveLandingPreviewExchangeUrl,
} from '../../src/lib/landing-preview-handoff.ts'
import { STAFF_PAGE_IDS, translateStaffPage } from '../../src/lib/phase3-api.ts'
import {
  getPermissionDescription,
  getPermissionLabel,
  STAFF_PERMISSION_CODES,
} from '../../src/lib/staff-access-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

describe('Landing V1 M3 (Admin): New permission labels & protected preview handoff', () => {
  it('exposes accurate Chinese labels and descriptions for catalog-read, landing-edit, and landing-preview', () => {
    assert.ok(STAFF_PERMISSION_CODES.includes('catalog-read'))
    assert.ok(STAFF_PERMISSION_CODES.includes('landing-edit'))
    assert.ok(STAFF_PERMISSION_CODES.includes('landing-preview'))

    assert.equal(getPermissionLabel('catalog-read', 'zh-CN'), '商品目录只读')
    assert.equal(getPermissionLabel('landing-edit', 'zh-CN'), '落地页草稿编辑')
    assert.equal(getPermissionLabel('landing-preview', 'zh-CN'), '落地页草稿预览')

    assert.ok(getPermissionDescription('catalog-read', 'zh-CN').length > 0)
    assert.ok(getPermissionDescription('landing-edit', 'zh-CN').length > 0)
    assert.ok(getPermissionDescription('landing-preview', 'zh-CN').length > 0)

    // Phase 3 page IDs & translator parity
    assert.ok(STAFF_PAGE_IDS.includes('catalog-read'))
    assert.ok(STAFF_PAGE_IDS.includes('landing-edit'))
    assert.ok(STAFF_PAGE_IDS.includes('landing-preview'))

    assert.equal(translateStaffPage('catalog-read', 'zh-CN'), '商品目录只读')
    assert.equal(translateStaffPage('landing-edit', 'zh-CN'), '落地页草稿编辑')
    assert.equal(translateStaffPage('landing-preview', 'zh-CN'), '落地页草稿预览')
  })

  it('preserves the trusted form Origin only on the landing bridge', async () => {
    const headers = await nextConfig.headers!()
    const policies = headers.flatMap(({ source, headers }) =>
      headers.filter(h => h.key === 'Referrer-Policy').map(h => [source, h.value])
    )
    assert.deepEqual(policies, [
      ['/:path*', 'no-referrer'],
      ['/preview/landing/:id', 'strict-origin'],
      ['/preview/category/:id', 'strict-origin'],
    ])
    const page = readFileSync(path.join(ADMIN_ROOT, 'src/app/preview/landing/[id]/page.tsx'), 'utf8')
    assert.match(page, /referrer:\s*'strict-origin'/)
  })

  it('posts directly to canonical HTTPS www and preserves local development targets', () => {
    for (const base of ['https://365d4u.com/app/', 'http://365d4u.com', 'http://www.365d4u.com']) {
      assert.equal(resolveLandingPreviewExchangeUrl(base), 'https://www.365d4u.com/preview/landing/api/exchange')
    }
    assert.equal(resolveLandingPreviewExchangeUrl('http://localhost:3001'), 'http://localhost:3001/preview/landing/api/exchange')
  })

  it('validates CSRF, maps d4u_console_iam_sid -> d4u_staff_iam_sid without Authorization Bearer, and handles 200/401/403/410', async () => {
    assert.equal(isValidLandingDraftId('drf_summer_01'), true)
    assert.equal(isValidLandingDraftId('../bad'), false)
    assert.equal(
      resolveLandingPreviewExchangeUrl('https://www.365d4u.com'),
      'https://www.365d4u.com/preview/landing/api/exchange'
    )

    // 1. Cross-origin CSRF rejected with 403
    const csrfRes = await handleLandingPreviewHandoffPost(
      new Request('https://madmin.365d4u.com/api/landing-preview/handoff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example.com',
          Cookie: 'd4u_console_iam_sid=sid_abc123',
        },
        body: JSON.stringify({ draft_id: 'drf_summer_01' }),
      }),
      { allowedOrigin: 'https://madmin.365d4u.com' }
    )
    assert.equal(csrfRes.status, 403)

    // 2. Missing staff_iam cookie rejected 401
    const unauthRes = await handleLandingPreviewHandoffPost(
      new Request('https://madmin.365d4u.com/api/landing-preview/handoff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://madmin.365d4u.com',
        },
        body: JSON.stringify({ draft_id: 'drf_summer_01' }),
      }),
      { allowedOrigin: 'https://madmin.365d4u.com' }
    )
    assert.equal(unauthRes.status, 401)

    // 3. Valid staff_iam cookie forwards d4u_staff_iam_sid, refreshes cookie, returns exchange_url
    const captured: { headers: Headers | null; body: string } = {
      headers: null,
      body: '',
    }
    const okRes = await handleLandingPreviewHandoffPost(
      new Request('https://madmin.365d4u.com/api/landing-preview/handoff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://madmin.365d4u.com',
          Cookie: 'd4u_console_iam_sid=sid_live_999',
          'x-forwarded-proto': 'https',
        },
        body: JSON.stringify({ draft_id: 'drf_summer_01' }),
      }),
      {
        allowedOrigin: 'https://madmin.365d4u.com',
        backendUrl: 'https://api.365d4u.com',
        storefrontUrl: 'https://365d4u.com',
        fetchImpl: async (input, init) => {
          assert.equal(
            String(input),
            'https://api.365d4u.com/admin/landing-preview/handoff'
          )
          captured.headers = new Headers(init?.headers)
          captured.body = String(init?.body || '')
          return new Response(
            JSON.stringify({ code: 'C'.repeat(43), expires_in_seconds: 60 }),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                'x-d4u-staff-iam-max-age-ms': '3600000',
              },
            }
          )
        },
      }
    )

    assert.equal(okRes.status, 200)
    assert.equal(captured.headers?.get('cookie'), 'd4u_staff_iam_sid=sid_live_999')
    assert.equal(captured.headers?.get('authorization'), null)
    assert.equal(captured.body, JSON.stringify({ draft_id: 'drf_summer_01' }))
    assert.equal(okRes.headers.get('cache-control'), 'private, no-store')
    assert.ok(
      (okRes.headers.get('set-cookie') || '').includes('d4u_console_iam_sid=sid_live_999')
    )
    const okData = (await okRes.json()) as {
      code: string
      expires_in_seconds: number
      exchange_url: string
    }
    assert.equal(okData.code, 'C'.repeat(43))
    assert.equal(okData.expires_in_seconds, 60)
    assert.equal(okData.exchange_url, 'https://www.365d4u.com/preview/landing/api/exchange')

    // 4. 403 Forbidden & 410 Gone return clean operator-facing Chinese messages
    const res403 = await handleLandingPreviewHandoffPost(
      new Request('https://madmin.365d4u.com/api/landing-preview/handoff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://madmin.365d4u.com',
          Cookie: 'd4u_console_iam_sid=sid_live_999',
        },
        body: JSON.stringify({ draft_id: 'drf_summer_01' }),
      }),
      {
        allowedOrigin: 'https://madmin.365d4u.com',
        backendUrl: 'https://api.365d4u.com',
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: 'LANDING_FORBIDDEN' }), { status: 403 }),
      }
    )
    assert.equal(res403.status, 403)
    const body403 = (await res403.json()) as { message: string }
    assert.ok(body403.message.includes('落地页草稿预览'))

    const res410 = await handleLandingPreviewHandoffPost(
      new Request('https://madmin.365d4u.com/api/landing-preview/handoff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://madmin.365d4u.com',
          Cookie: 'd4u_console_iam_sid=sid_live_999',
        },
        body: JSON.stringify({ draft_id: 'drf_summer_01' }),
      }),
      {
        allowedOrigin: 'https://madmin.365d4u.com',
        backendUrl: 'https://api.365d4u.com',
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: 'DRAFT_GONE' }), { status: 410 }),
      }
    )
    assert.equal(res410.status, 410)
    const body410 = (await res410.json()) as { message: string }
    assert.ok(body410.message.includes('过期') || body410.message.includes('撤销'))
  })

  it('enforces zero backdrop-blur and zero technical jargon in new admin preview bridge UI', () => {
    for (const rel of [
      'src/app/preview/landing/[id]/page.tsx',
      'src/app/preview/landing/[id]/landing-preview-bridge.tsx',
    ]) {
      const content = readFileSync(path.join(ADMIN_ROOT, rel), 'utf8')
      assert.equal(/backdrop-blur|backdrop-filter/i.test(content), false)
      for (const term of ['BFF', 'Redis', 'ETag', 'IAM', 'Outbox']) {
        assert.equal(content.includes(term), false, `Forbidden term ${term} in ${rel}`)
      }
    }
  })
})
