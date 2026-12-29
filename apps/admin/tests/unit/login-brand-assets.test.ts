import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  ADMIN_BRAND_ASSETS,
  ADMIN_BRAND_LOGO_INTRINSIC_SIZE,
  buildAdminBrandAssets,
  resolveAdminBrandOrigin,
} from '../../src/lib/brand-assets.ts'

test('resolveAdminBrandOrigin allows official 365D4U CDN hosts and falls back safely', () => {
  assert.equal(resolveAdminBrandOrigin(undefined), 'https://img.3654u.top')
  assert.equal(resolveAdminBrandOrigin('https://img.3654u.top/'), 'https://img.3654u.top')
  assert.equal(resolveAdminBrandOrigin('https://img.365d4u.com'), 'https://img.365d4u.com')
  assert.equal(resolveAdminBrandOrigin('https://evil.example.com'), 'https://img.3654u.top')
  assert.equal(resolveAdminBrandOrigin('http://img.3654u.top'), 'https://img.3654u.top')
})

test('buildAdminBrandAssets resolves official dark and light 365D4U logo URLs with master dimensions', () => {
  assert.deepEqual(ADMIN_BRAND_LOGO_INTRINSIC_SIZE, { width: 512, height: 467 })
  assert.equal(
    ADMIN_BRAND_ASSETS.logoDark,
    'https://img.3654u.top/c365/brand/logo-365d4u-dark.png'
  )
  assert.equal(
    ADMIN_BRAND_ASSETS.logoLight,
    'https://img.3654u.top/c365/brand/logo-365d4u-light.png'
  )
  assert.deepEqual(buildAdminBrandAssets('https://img.365d4u.com/'), {
    logoDark: 'https://img.365d4u.com/c365/brand/logo-365d4u-dark.png',
    logoLight: 'https://img.365d4u.com/c365/brand/logo-365d4u-light.png',
  })
})

test('login-form uses official brand logo, multi-color Feishu SVG, zero backdrop-blur, and preserves auth testids', () => {
  const loginFormPath = path.resolve(import.meta.dirname, '../../src/app/login/login-form.tsx')
  const source = fs.readFileSync(loginFormPath, 'utf8')

  assert.equal(source.includes('backdrop-blur'), false, 'login-form must not use backdrop-blur')
  assert.ok(source.includes('ADMIN_BRAND_ASSETS'), 'login-form should use official ADMIN_BRAND_ASSETS')
  assert.ok(source.includes('alt="365D4U"'), 'brand logo img should set alt="365D4U"')
  assert.ok(source.includes('#00D6B9'), 'Feishu icon should include official mint wing color')
  assert.ok(source.includes('#3370FF'), 'Feishu icon should include official blue wing color')
  assert.ok(source.includes('#1456F0'), 'Feishu icon should include official deep blue wing color')

  for (const testId of [
    'login-brand-logo',
    'login-feishu-brand-icon',
    'login-feishu-iam-link',
    'login-emergency-password-toggle',
    'login-form',
    'login-submit',
    'login-access-pending',
    'login-iam-error',
    'login-config-retry-btn',
  ]) {
    assert.ok(source.includes(`data-testid="${testId}"`), `missing required data-testid="${testId}"`)
  }
})
