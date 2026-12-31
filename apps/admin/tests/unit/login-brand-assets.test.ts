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
  assert.doesNotMatch(source, /legacy_feishu_enabled|\/api\/staff\/feishu\/start/)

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

test('admin-shell sidebar uses official brand logo, theme switching, zero backdrop-blur, and removes text placeholder', () => {
  const adminShellPath = path.resolve(
    import.meta.dirname,
    '../../src/components/layout/admin-shell.tsx'
  )
  const source = fs.readFileSync(adminShellPath, 'utf8')

  assert.equal(source.includes('backdrop-blur'), false, 'admin-shell must not use backdrop-blur')
  assert.equal(
    source.includes('<span>365</span>'),
    false,
    'admin-shell must not render legacy 365 text placeholder'
  )
  assert.equal(
    source.includes('<span>D4U</span>'),
    false,
    'admin-shell must not render legacy D4U text placeholder'
  )
  assert.ok(source.includes('ADMIN_BRAND_ASSETS'), 'admin-shell should use official ADMIN_BRAND_ASSETS')
  assert.ok(
    source.includes('ADMIN_BRAND_LOGO_INTRINSIC_SIZE'),
    'admin-shell should preserve official logo intrinsic aspect ratio'
  )
  assert.ok(source.includes('useTheme'), 'admin-shell should switch logo tone with resolvedTheme')
  assert.ok(source.includes('alt="365D4U"'), 'sidebar brand logo should set alt="365D4U"')
  assert.ok(
    source.includes('data-testid="sidebar-brand-logo"'),
    'sidebar brand logo should expose data-testid="sidebar-brand-logo"'
  )
})

test('admin app router defines official favicon, icon, and apple-icon files and middleware allows public access', () => {
  const adminAppDir = path.resolve(import.meta.dirname, '../../src/app')
  const webAppDir = path.resolve(import.meta.dirname, '../../../web/src/app')

  const adminFavicon = fs.readFileSync(path.join(adminAppDir, 'favicon.ico'))
  const webFavicon = fs.readFileSync(path.join(webAppDir, 'favicon.ico'))
  assert.ok(adminFavicon.length > 0, 'admin favicon.ico should be non-empty')
  assert.equal(
    Buffer.compare(adminFavicon, webFavicon),
    0,
    'admin favicon.ico should match official storefront favicon.ico'
  )

  const adminIcon = fs.readFileSync(path.join(adminAppDir, 'icon.png'))
  const webIcon = fs.readFileSync(path.join(webAppDir, 'icon.png'))
  assert.ok(adminIcon.length > 0, 'admin icon.png should be non-empty')
  assert.equal(
    Buffer.compare(adminIcon, webIcon),
    0,
    'admin icon.png should match official storefront icon.png'
  )

  const appleIcon = fs.readFileSync(path.join(adminAppDir, 'apple-icon.png'))
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok(appleIcon.length > 0, 'admin apple-icon.png should be non-empty')
  assert.equal(
    appleIcon.subarray(0, 8).equals(pngSignature),
    true,
    'admin apple-icon.png should be a valid PNG'
  )

  const middlewareSource = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../src/middleware.ts'),
    'utf8'
  )
  for (const iconPath of ['/favicon.ico', '/icon.png', '/apple-icon.png']) {
    assert.ok(
      middlewareSource.includes(`'${iconPath}'`),
      `middleware should allow unauthenticated access to ${iconPath}`
    )
  }
  assert.ok(
    middlewareSource.includes('favicon.ico|icon.png|apple-icon.png'),
    'middleware matcher should exclude all app icon routes'
  )
})
