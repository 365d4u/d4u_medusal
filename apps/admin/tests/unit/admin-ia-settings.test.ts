import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { StaffGrant } from '../../src/lib/admin-types.ts'
import {
  canAccessSettings,
  getVisibleNavSections,
  resolveNavPermissions,
} from '../../src/lib/permissions.ts'
import {
  getVisibleSettingsNavGroups,
  resolveLegacyStoreRedirectTarget,
  resolveSettingsLandingPath,
} from '../../src/lib/settings-navigation.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')

function makeGrant(overrides: Partial<StaffGrant> = {}): StaffGrant {
  return {
    enabled: true,
    super_admin: false,
    pages: [],
    create_invoices: false,
    manage_payment_limit: false,
    ...overrides,
  }
}

test('Item 1169 RBAC: fixes canAccessSettingsStore email-log leak and exposes semantic settings permissions', () => {
  const superAdmin = resolveNavPermissions(makeGrant({ super_admin: true }))
  assert.equal(superAdmin.canAccessSettings, true)
  assert.equal(superAdmin.canAccessSettingsStorefront, true)
  assert.equal(superAdmin.canAccessSettingsPayments, true)
  assert.equal(superAdmin.canAccessSettingsSync, true)
  assert.equal(superAdmin.canAccessSettingsStaff, true)
  assert.equal(superAdmin.canAccessSettingsStore, true)

  // email-log / email-manage ONLY: must NOT grant Store Settings / Storefront / Payments / Sync
  for (const pages of [['email-log'], ['email-manage']]) {
    const grant = makeGrant({ pages })
    const perms = resolveNavPermissions(grant)
    assert.equal(canAccessSettings(grant), true)
    assert.equal(perms.canAccessSettings, true)
    assert.equal(perms.canAccessComms, true)
    assert.equal(perms.canAccessSettingsStore, false)
    assert.equal(perms.canAccessSettingsStorefront, false)
    assert.equal(perms.canAccessSettingsPayments, false)
    assert.equal(perms.canAccessSettingsSync, false)
    assert.equal(perms.canReadContactChannels, false)
    assert.equal(resolveSettingsLandingPath(perms), '/settings/comms')
  }

  // finance ONLY: lands on /settings/payments, sees ONLY payments & payment-gateways
  const financePerms = resolveNavPermissions(makeGrant({ custom_order_role: 'finance' }))
  assert.equal(financePerms.canAccessSettings, true)
  assert.equal(financePerms.canAccessSettingsPayments, true)
  assert.equal(financePerms.canAccessSettingsStore, true)
  assert.equal(financePerms.canAccessSettingsStorefront, false)
  assert.equal(financePerms.canAccessSettingsSync, false)
  assert.equal(financePerms.canReadContactChannels, false)
  assert.equal(resolveSettingsLandingPath(financePerms), '/settings/payments')
  const financeGroups = getVisibleSettingsNavGroups(financePerms)
  assert.deepEqual(
    financeGroups.map(g => ({ id: g.id, items: g.items.map(i => i.id) })),
    [{ id: 'payments_gateways', items: ['payments', 'payment-gateways'] }]
  )

  // contact-channels-edit ONLY: lands on /settings/contact-channels, sees ONLY contact-channels
  const contactPerms = resolveNavPermissions(makeGrant({ pages: ['contact-channels-edit'] }))
  assert.equal(contactPerms.canAccessSettings, true)
  assert.equal(contactPerms.canAccessSettingsStore, false)
  assert.equal(contactPerms.canAccessSettingsStorefront, false)
  assert.equal(contactPerms.canAccessSettingsPayments, false)
  assert.equal(resolveSettingsLandingPath(contactPerms), '/settings/contact-channels')
  assert.deepEqual(
    getVisibleSettingsNavGroups(contactPerms).flatMap(g => g.items.map(i => i.id)),
    ['contact-channels']
  )

  // store-settings ONLY (read-only): lands on /settings/storefront, sees storefront + contact-channels + payments + gateways + sync
  const storeReadPerms = resolveNavPermissions(makeGrant({ pages: ['store-settings'] }))
  assert.equal(storeReadPerms.canAccessSettingsStorefront, true)
  assert.equal(storeReadPerms.canWriteWebsite, false)
  assert.equal(storeReadPerms.canAccessSettingsPayments, true)
  assert.equal(storeReadPerms.canAccessSettingsSync, true)
  assert.equal(resolveSettingsLandingPath(storeReadPerms), '/settings/storefront')
  assert.deepEqual(
    getVisibleSettingsNavGroups(storeReadPerms).flatMap(g => g.items.map(i => i.id)),
    ['storefront', 'contact-channels', 'payments', 'payment-gateways', 'sync']
  )

  // orders ONLY: zero settings access
  const ordersGrant = makeGrant({ pages: ['orders'] })
  const ordersPerms = resolveNavPermissions(ordersGrant)
  assert.equal(ordersPerms.canAccessSettings, false)
  assert.equal(getVisibleNavSections(ordersGrant).includes('settings'), false)
  assert.deepEqual(getVisibleSettingsNavGroups(ordersPerms), [])
  assert.equal(resolveSettingsLandingPath(ordersPerms), null)

  // Superadmin sees all 3 groups and all 7 items in exact Scheme A order
  const superGroups = getVisibleSettingsNavGroups(superAdmin)
  assert.deepEqual(
    superGroups.map(g => ({ id: g.id, items: g.items.map(i => i.id) })),
    [
      { id: 'storefront_touchpoints', items: ['storefront', 'contact-channels', 'comms'] },
      { id: 'payments_gateways', items: ['payments', 'payment-gateways'] },
      { id: 'sync_team', items: ['sync', 'staff'] },
    ]
  )
})

test('Item 1169 legacy /settings/store redirect matrix preserves 100% bookmark compatibility', () => {
  const superAdmin = resolveNavPermissions(makeGrant({ super_admin: true }))
  const financeOnly = resolveNavPermissions(makeGrant({ custom_order_role: 'finance' }))
  const commsOnly = resolveNavPermissions(makeGrant({ pages: ['email-log'] }))
  const ordersOnly = resolveNavPermissions(makeGrant({ pages: ['orders'] }))

  assert.equal(resolveLegacyStoreRedirectTarget('website', superAdmin), '/settings/storefront')
  assert.equal(resolveLegacyStoreRedirectTarget('payments', superAdmin), '/settings/payments')
  assert.equal(resolveLegacyStoreRedirectTarget('connections', superAdmin), '/settings/payment-gateways')
  assert.equal(resolveLegacyStoreRedirectTarget('moderation', superAdmin), '/reviews')
  assert.equal(resolveLegacyStoreRedirectTarget('email', superAdmin), '/settings/comms')
  assert.equal(resolveLegacyStoreRedirectTarget('email-templates', superAdmin), '/settings/comms')
  assert.equal(resolveLegacyStoreRedirectTarget('email-log', superAdmin), '/settings/comms?tab=logs')

  // No-param fallbacks by permission priority
  assert.equal(resolveLegacyStoreRedirectTarget(null, superAdmin), '/settings/storefront')
  assert.equal(resolveLegacyStoreRedirectTarget('', financeOnly), '/settings/payments')
  assert.equal(resolveLegacyStoreRedirectTarget(null, commsOnly), '/settings/comms')
  assert.equal(resolveLegacyStoreRedirectTarget(null, ordersOnly), null)
})

test('Item 1169 static guardrails: retired files deleted, single save bar, zero backdrop-blur, and ⌘K coverage', () => {
  // Retired monolith and dead email-templates-panel must be removed; email-log-panel must remain
  assert.equal(existsSync(path.join(ADMIN_SRC_DIR, 'components/settings/store-settings-panel.tsx')), false)
  assert.equal(existsSync(path.join(ADMIN_SRC_DIR, 'components/settings/email-templates-panel.tsx')), false)
  assert.equal(existsSync(path.join(ADMIN_SRC_DIR, 'components/settings/email-log-panel.tsx')), true)

  // Storefront panel must NOT contain retired jump cards, dual livestream-save-btn, or DailySyncPanel
  const storefrontSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'components/settings/storefront-settings-panel.tsx'),
    'utf8'
  )
  assert.doesNotMatch(storefrontSrc, /store-contact-live-chat-jump-card|store-contact-sms-jump-card/)
  assert.doesNotMatch(storefrontSrc, /livestream-save-btn/)
  assert.doesNotMatch(storefrontSrc, /DailySyncPanel/)
  assert.match(storefrontSrc, /storefront-bars-save-bar/)

  // Contact channels link points to /settings/storefront?tab=bars
  const contactSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'components/settings/contact-channels-panel.tsx'),
    'utf8'
  )
  assert.match(contactSrc, /\/settings\/storefront\?tab=bars/)

  // Command search covers /products, /reviews, /analytics/tracking, and all 7 /settings/* subroutes
  const cmdSrc = readFileSync(
    path.join(ADMIN_SRC_DIR, 'components/layout/command-search.tsx'),
    'utf8'
  )
  for (const route of [
    "'/products'",
    "'/reviews'",
    "'/analytics/tracking'",
    "'/settings/storefront'",
    "'/settings/contact-channels'",
    "'/settings/comms'",
    "'/settings/payments'",
    "'/settings/payment-gateways'",
    "'/settings/sync'",
    "'/settings/staff'",
  ]) {
    assert.ok(cmdSrc.includes(route), `command-search.tsx must include ${route}`)
  }

  // Zero backdrop-blur across all refactored layout and settings files
  const files = [
    'components/layout/admin-shell.tsx',
    'components/layout/command-search.tsx',
    'app/(console)/settings/layout.tsx',
    'app/(console)/settings/page.tsx',
    'app/(console)/settings/storefront/page.tsx',
    'app/(console)/settings/payments/page.tsx',
    'app/(console)/settings/payment-gateways/page.tsx',
    'app/(console)/settings/sync/page.tsx',
    'app/(console)/settings/store/page.tsx',
    'app/(console)/settings/media-sync/page.tsx',
    'components/settings/storefront-settings-panel.tsx',
    'components/settings/payment-methods-panel.tsx',
    'components/settings/payment-gateways-panel.tsx',
  ]
  for (const rel of files) {
    const src = readFileSync(path.join(ADMIN_SRC_DIR, rel), 'utf8')
    assert.equal(
      /backdrop-(?:blur|filter)/i.test(src),
      false,
      `${rel} must not contain backdrop-blur or backdrop-filter`
    )
  }
})
