import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CONTACT_SURFACE_CHANNELS,
  DEFAULT_CONTACT_CHANNELS_SETTINGS,
  isContactNumberId,
  type AdminContactChannelsResponse,
  type ContactChannelsPrivateSettings,
} from '@d4u/contracts'
import type { StaffGrant, StaffSession } from '../../src/lib/admin-types.ts'
import {
  canAccessSettings,
  canReadContactChannels,
  canWriteContactChannels,
  getVisibleNavSections,
  resolveNavPermissions,
} from '../../src/lib/permissions.ts'
import {
  ContactChannelsApiError,
  addPoolRow,
  areContactChannelsDraftsEqual,
  buildSafeWhatsAppPreviewUrl,
  computePoolPinReassignmentImpact,
  contactChannelsApi,
  contactSocialUrl,
  countActiveDirectChannels,
  createDraftFromSettings,
  formatContactChannelsError,
  generateOpaqueContactNumberId,
  getContactChannelLabel,
  hasReachableDirectContactOnPage,
  isChannelGloballyActive,
  isContactChannelsAdoptionBlockedError,
  isContactChannelsConfigChangedError,
  isContactChannelsInvalidStoredError,
  isContactChannelsNetworkError,
  movePoolRow,
  moveSurfaceChannel,
  removePoolRow,
  toggleSurfaceChannel,
  updatePoolRowPhone,
  validateContactChannelsDraft,
} from '../../src/lib/contact-channels-api.ts'
import {
  applyTopAdsToHomepage,
  omitFrozenContactChannelsFromHomepage,
} from '../../src/lib/phase3-api.ts'
import {
  STAFF_PERMISSION_CODES,
  getPermissionDescription,
  getPermissionLabel,
} from '../../src/lib/staff-access-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')

function collectTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...collectTsFiles(full))
    else if (/\.(ts|tsx|css)$/.test(entry)) out.push(full)
  }
  return out
}

function makeGrant(overrides: Partial<StaffGrant> = {}): StaffGrant {
  return {
    enabled: true,
    super_admin: false,
    pages: [],
    create_invoices: false,
    manage_payment_limit: false,
    custom_order_role: 'staff',
    ...overrides,
  }
}

function makeSession(grant: StaffGrant | null, overrides: Partial<StaffSession> = {}): StaffSession {
  return {
    authenticated: true,
    pending_access: false,
    grant,
    auth_provider: 'staff_iam',
    iam_profile: null,
    pages: [],
    ...overrides,
  }
}

test('Item 372 RBAC matrix: narrow contact-channels read/write permissions never leak via email-log or finance', () => {
  const superAdmin = makeGrant({ super_admin: true })
  const contactEditor = makeGrant({ pages: ['contact-channels-edit'] })
  const storeSettingsOnly = makeGrant({ pages: ['store-settings'] })
  const emailLogOnly = makeGrant({ pages: ['email-log'] })
  const financeOnly = makeGrant({ custom_order_role: 'finance', pages: ['orders'] })
  const unrelatedOrders = makeGrant({ pages: ['orders', 'products', 'tracking'] })
  const disabledSuper = makeGrant({ enabled: false, super_admin: true, pages: ['contact-channels-edit'] })
  const disabledEditor = makeGrant({ enabled: false, pages: ['contact-channels-edit', 'store-settings'] })

  // Super Admin: read + write
  assert.equal(canReadContactChannels(superAdmin), true)
  assert.equal(canWriteContactChannels(superAdmin), true)
  assert.equal(canReadContactChannels(makeSession(superAdmin)), true)
  assert.equal(canWriteContactChannels(makeSession(superAdmin)), true)

  // Narrow contact-channels-edit: read + write, settings nav visible, NO store-settings access!
  assert.equal(canReadContactChannels(contactEditor), true)
  assert.equal(canWriteContactChannels(contactEditor), true)
  assert.equal(canReadContactChannels(makeSession(contactEditor)), true)
  assert.equal(canWriteContactChannels(makeSession(contactEditor)), true)
  const editorNav = resolveNavPermissions(contactEditor)
  assert.equal(editorNav.canReadContactChannels, true)
  assert.equal(editorNav.canWriteContactChannels, true)
  assert.equal(editorNav.canAccessSettingsStore, false)
  assert.equal(editorNav.canAccessSettingsStaff, false)
  assert.equal(canAccessSettings(contactEditor), true)
  assert.deepEqual(getVisibleNavSections(contactEditor), ['operations', 'settings'])

  // store-settings only: read ONLY, write DENIED!
  assert.equal(canReadContactChannels(storeSettingsOnly), true)
  assert.equal(canWriteContactChannels(storeSettingsOnly), false)
  assert.equal(canReadContactChannels(makeSession(storeSettingsOnly)), true)
  assert.equal(canWriteContactChannels(makeSession(storeSettingsOnly)), false)
  const storeNav = resolveNavPermissions(storeSettingsOnly)
  assert.equal(storeNav.canReadContactChannels, true)
  assert.equal(storeNav.canWriteContactChannels, false)

  // email-log only: can access Settings (Comms only), NOT Store Settings and NOT Contact Channels!
  assert.equal(resolveNavPermissions(emailLogOnly).canAccessSettings, true)
  assert.equal(resolveNavPermissions(emailLogOnly).canAccessComms, true)
  assert.equal(resolveNavPermissions(emailLogOnly).canAccessSettingsStore, false)
  assert.equal(canReadContactChannels(emailLogOnly), false)
  assert.equal(canWriteContactChannels(emailLogOnly), false)
  assert.equal(canReadContactChannels(makeSession(emailLogOnly)), false)
  assert.equal(canWriteContactChannels(makeSession(emailLogOnly)), false)

  // finance only: DENIED both read and write
  assert.equal(resolveNavPermissions(financeOnly).canAccessFinance, true)
  assert.equal(canReadContactChannels(financeOnly), false)
  assert.equal(canWriteContactChannels(financeOnly), false)

  // unrelated / disabled / unauthenticated / pending sessions: DENIED
  for (const denied of [unrelatedOrders, disabledSuper, disabledEditor, null, undefined]) {
    assert.equal(canReadContactChannels(denied), false)
    assert.equal(canWriteContactChannels(denied), false)
  }
  assert.equal(canReadContactChannels(makeSession(contactEditor, { authenticated: false })), false)
  assert.equal(canWriteContactChannels(makeSession(contactEditor, { pending_access: true })), false)

  // Permission catalog registration
  assert.ok(STAFF_PERMISSION_CODES.includes('contact-channels-edit'))
  assert.notEqual(getPermissionLabel('contact-channels-edit', 'zh-CN'), 'contact-channels-edit')
  assert.notEqual(getPermissionLabel('contact-channels-edit', 'en'), 'contact-channels-edit')
  assert.ok(getPermissionDescription('contact-channels-edit', 'zh-CN').length > 0)
  assert.ok(getPermissionDescription('contact-channels-edit', 'en').length > 0)
})

test('Item 372 Opaque IDs: preserved across reorder/display/label/toggle and regenerated on phone destination change', () => {
  const customSettings: ContactChannelsPrivateSettings = structuredClone(DEFAULT_CONTACT_CHANNELS_SETTINGS)
  customSettings.sms.pool = {
    enabled: true,
    cookie_days: 30,
    numbers: [
      {
        id: 'sms_adopted_01',
        phone: '+19298727151',
        display: 'VIP Desk +1 929-872-7151',
        label: 'NYC Primary',
        enabled: true,
      },
      {
        id: 'sms_adopted_02',
        phone: '+16173097363',
        display: '+1 (617) 309-7363',
        label: 'Boston Backup',
        enabled: true,
      },
    ],
  }

  const draft = createDraftFromSettings(customSettings)

  // 1. Adopted custom display is preserved verbatim on load without overwriting!
  assert.equal(draft.sms.numbers[0].display, 'VIP Desk +1 929-872-7151')
  assert.equal(draft.sms.numbers[0].id, 'sms_adopted_01')

  // 2. Reordering preserves exact IDs, displays, and labels
  const reordered = movePoolRow(draft.sms.numbers, 0, 1)
  assert.equal(reordered[0].id, 'sms_adopted_02')
  assert.equal(reordered[1].id, 'sms_adopted_01')
  assert.equal(reordered[1].display, 'VIP Desk +1 929-872-7151')

  // 3. Adding a new row generates a fresh opaque non-reusable ID
  const withNew = addPoolRow(draft.sms.numbers, 'sms')
  assert.equal(withNew.length, 3)
  assert.ok(isContactNumberId(withNew[2].id))
  assert.match(withNew[2].id, /^sms_[a-f0-9]{16}$/)
  assert.notEqual(withNew[2].id, 'sms_adopted_01')
  assert.notEqual(withNew[2].id, 'sms_adopted_02')

  const waId1 = generateOpaqueContactNumberId('whatsapp')
  const waId2 = generateOpaqueContactNumberId('whatsapp', [waId1])
  assert.match(waId1, /^wa_[a-f0-9]{16}$/)
  assert.notEqual(waId1, waId2)

  // 4. Formatting-only edit of same E.164 phone keeps the exact origin ID
  const reformatted = updatePoolRowPhone(draft.sms.numbers, 0, '+1 (929) 872-7151', 'sms')
  assert.equal(reformatted[0].id, 'sms_adopted_01')
  assert.equal(reformatted[0].display, 'VIP Desk +1 929-872-7151')

  // 5. Changing normalized phone destination rotates to a fresh opaque ID while keeping rowKey & custom display!
  const changedPhone = updatePoolRowPhone(draft.sms.numbers, 0, '+1 (212) 555-0199', 'sms')
  assert.notEqual(changedPhone[0].id, 'sms_adopted_01')
  assert.ok(isContactNumberId(changedPhone[0].id))
  assert.equal(changedPhone[0].rowKey, draft.sms.numbers[0].rowKey)
  assert.equal(changedPhone[0].display, 'VIP Desk +1 929-872-7151')

  // Changing phone on row with default auto-formatted display updates display automatically
  const changedAutoDisplay = updatePoolRowPhone(draft.sms.numbers, 1, '+1 (310) 555-0144', 'sms')
  assert.notEqual(changedAutoDisplay[1].id, 'sms_adopted_02')
  assert.equal(changedAutoDisplay[1].display, '+1 (310) 555-0144')

  // 6. Reverting back to the original phone restores originId (prevents churn on accidental typo)
  const reverted = updatePoolRowPhone(changedPhone, 0, '+19298727151', 'sms')
  assert.equal(reverted[0].id, 'sms_adopted_01')

  // 7. Pin reassignment impact detects disabled or phone-changed/removed active rows
  const disabledRows = draft.sms.numbers.map((r, i) => (i === 0 ? { ...r, enabled: false } : r))
  assert.deepEqual(computePoolPinReassignmentImpact(disabledRows, draft.sms.numbers), {
    disabledActiveCount: 1,
    replacedOrRemovedActiveCount: 0,
    hasImpact: true,
  })
  assert.deepEqual(computePoolPinReassignmentImpact(changedPhone, draft.sms.numbers), {
    disabledActiveCount: 0,
    replacedOrRemovedActiveCount: 1,
    hasImpact: true,
  })
  assert.deepEqual(computePoolPinReassignmentImpact(removePoolRow(draft.sms.numbers, 1), draft.sms.numbers), {
    disabledActiveCount: 0,
    replacedOrRemovedActiveCount: 1,
    hasImpact: true,
  })

  // 8. Round-trip validation preserves adopted custom display verbatim!
  const valid = validateContactChannelsDraft(draft, 'en')
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.normalized.sms.pool.numbers[0].display, 'VIP Desk +1 929-872-7151')
    assert.equal(valid.normalized.sms.pool.numbers[0].id, 'sms_adopted_01')
  }
})

test('Item 372 Validation guardrails: empty pool, zero direct channels on /contact, duplicates, social & WhatsApp preview', () => {
  const baseDraft = createDraftFromSettings(DEFAULT_CONTACT_CHANNELS_SETTINGS)
  assert.equal(areContactChannelsDraftsEqual(baseDraft, structuredClone(baseDraft)), true)
  assert.equal(countActiveDirectChannels(baseDraft), 4)
  assert.equal(hasReachableDirectContactOnPage(baseDraft), true)

  // 1. Visible enabled SMS pool with 0 active numbers -> blocked!
  const emptyActiveSms = structuredClone(baseDraft)
  emptyActiveSms.sms.visible = true
  emptyActiveSms.sms.poolEnabled = true
  emptyActiveSms.sms.numbers = emptyActiveSms.sms.numbers.map(n => ({ ...n, enabled: false }))
  const resSmsEmpty = validateContactChannelsDraft(emptyActiveSms, 'zh-CN')
  assert.equal(resSmsEmpty.ok, false)
  assert.ok(resSmsEmpty.errors.sms.poolMaster)

  // SMS with poolEnabled = false and 0 active numbers -> allowed (falls back to fixed primary)
  const fallbackPrimarySms = structuredClone(emptyActiveSms)
  fallbackPrimarySms.sms.poolEnabled = false
  assert.equal(validateContactChannelsDraft(fallbackPrimarySms, 'en').ok, true)

  // 2. Visible WhatsApp pool with 0 active numbers -> blocked!
  const emptyActiveWa = structuredClone(baseDraft)
  emptyActiveWa.whatsapp.numbers = emptyActiveWa.whatsapp.numbers.map(n => ({ ...n, enabled: false }))
  const resWaEmpty = validateContactChannelsDraft(emptyActiveWa, 'en')
  assert.equal(resWaEmpty.ok, false)
  assert.ok(resWaEmpty.errors.whatsapp.poolMaster)

  // 3. Zero reachable direct non-chat channels in surfaces.contact -> blocked!
  // Leaving only live_chat + instagram in surfaces.contact must NOT pass!
  const noDirectContact = structuredClone(baseDraft)
  noDirectContact.crispEnabled = true
  noDirectContact.surfaces = toggleSurfaceChannel(noDirectContact.surfaces, 'contact', 'sms', false)
  noDirectContact.surfaces = toggleSurfaceChannel(noDirectContact.surfaces, 'contact', 'whatsapp', false)
  noDirectContact.surfaces = toggleSurfaceChannel(noDirectContact.surfaces, 'contact', 'phone', false)
  noDirectContact.surfaces = toggleSurfaceChannel(noDirectContact.surfaces, 'contact', 'email', false)
  assert.equal(hasReachableDirectContactOnPage(noDirectContact), false)
  const resNoDirect = validateContactChannelsDraft(noDirectContact, 'zh-CN')
  assert.equal(resNoDirect.ok, false)
  assert.ok(resNoDirect.errors.surfaces.contact)

  // Also blocked if all 4 direct channels are globally hidden even while listed in surfaces.contact!
  const allDirectHidden = structuredClone(baseDraft)
  allDirectHidden.sms.visible = false
  allDirectHidden.whatsapp.visible = false
  allDirectHidden.phone.visible = false
  allDirectHidden.email.visible = false
  assert.equal(countActiveDirectChannels(allDirectHidden), 0)
  assert.equal(validateContactChannelsDraft(allDirectHidden, 'en').ok, false)

  // 4. Duplicate E.164 phone in pool -> blocked
  const dupPhone = structuredClone(baseDraft)
  dupPhone.sms.poolEnabled = true
  dupPhone.sms.numbers = addPoolRow(dupPhone.sms.numbers, 'sms')
  dupPhone.sms.numbers[1].phone = '+1 (929) 872-7151'
  const resDup = validateContactChannelsDraft(dupPhone, 'en')
  assert.equal(resDup.ok, false)
  assert.ok(resDup.errors.sms.rows[dupPhone.sms.numbers[0].rowKey]?.phone)
  assert.ok(resDup.errors.sms.rows[dupPhone.sms.numbers[1].rowKey]?.phone)

  // 5. Invalid social handles, email, WhatsApp greeting & over-length fields -> blocked
  const badFields = structuredClone(baseDraft)
  badFields.email.address = 'not-an-email, second@365d4u.com'
  badFields.social.instagram.handle = '@accounts'
  badFields.social.facebook.handle = 'https://evil.test/custom365d'
  badFields.whatsapp.greeting = 'a'.repeat(241)
  badFields.support.concierge_title = '<script>alert(1)</script>'
  badFields.sms.cookie_days = '999'
  const resBad = validateContactChannelsDraft(badFields, 'en')
  assert.equal(resBad.ok, false)
  assert.ok(resBad.errors.email.address)
  assert.ok(resBad.errors.social.instagram)
  assert.ok(resBad.errors.social.facebook)
  assert.ok(resBad.errors.whatsapp.greeting)
  assert.ok(resBad.errors.support.concierge_title)
  assert.ok(resBad.errors.sms.cookie_days)

  // 6. Valid Facebook path, WhatsApp URL preview & surface reordering
  assert.equal(
    contactSocialUrl('facebook', 'p/Custom365d-100085503407078'),
    'https://www.facebook.com/p/Custom365d-100085503407078/'
  )
  assert.equal(
    buildSafeWhatsAppPreviewUrl('+1 (617) 309-7363', ''),
    'https://wa.me/16173097363'
  )
  assert.equal(
    buildSafeWhatsAppPreviewUrl('+1 (617) 309-7363', 'Hello 365D4U!'),
    'https://wa.me/16173097363?text=Hello%20365D4U!'
  )
  const movedSurfaces = moveSurfaceChannel(baseDraft.surfaces, 'quick', 0, 2)
  assert.deepEqual(movedSurfaces.quick, ['sms', 'whatsapp', 'live_chat', 'phone'])
})

test('Item 372 HTTP error handling: 409 CONFIG_CHANGED preserves server revision, exact save payload, and network recovery messaging', async () => {
  const originalFetch = globalThis.fetch
  const capturedCalls: Array<{ url: string; method?: string; body?: string }> = []

  try {
    // 1. 409 CONFIG_CHANGED preserves serverRevision & formats bilingual conflict message
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedCalls.push({
        url: String(input),
        method: init?.method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      })
      return new Response(
        JSON.stringify({
          code: 'CONFIG_CHANGED',
          message: 'Contact settings changed. Reload before saving.',
          revision: 'rev_remote_999',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      )
    }) as typeof fetch

    let caught: unknown = null
    try {
      await contactChannelsApi.save({
        revision: 'rev_stale_001',
        value: structuredClone(DEFAULT_CONTACT_CHANNELS_SETTINGS),
      })
    } catch (err) {
      caught = err
    }

    assert.equal(isContactChannelsConfigChangedError(caught), true)
    assert.equal((caught as ContactChannelsApiError).serverRevision, 'rev_remote_999')
    assert.match(formatContactChannelsError(caught, 'zh-CN'), /本地草稿已保留/)
    assert.match(formatContactChannelsError(caught, 'en'), /local draft has been preserved/i)

    // Verify POST body contains ONLY exact `{ revision, value }` keys!
    assert.equal(capturedCalls.length, 1)
    assert.equal(capturedCalls[0].method, 'POST')
    assert.equal(capturedCalls[0].url, '/api/admin/store-management/contact-channels')
    const parsedBody = JSON.parse(capturedCalls[0].body || '{}') as Record<string, unknown>
    assert.deepEqual(Object.keys(parsedBody).sort(), ['revision', 'value'])
    assert.equal(parsedBody.revision, 'rev_stale_001')

    // 2. 409 ADOPTION_BLOCKED & 503 INVALID_CONTACT_CHANNELS & Network errors
    const adoptionErr = new ContactChannelsApiError(409, 'Conflicting root and nested sms_rotation.', {
      code: 'ADOPTION_BLOCKED',
    })
    assert.equal(isContactChannelsAdoptionBlockedError(adoptionErr), true)
    assert.match(formatContactChannelsError(adoptionErr, 'zh-CN'), /采纳/)

    const corruptErr = new ContactChannelsApiError(503, 'Stored contact settings need repair.', {
      code: 'INVALID_CONTACT_CHANNELS',
    })
    assert.equal(isContactChannelsInvalidStoredError(corruptErr), true)
    assert.match(formatContactChannelsError(corruptErr, 'en'), /INVALID_CONTACT_CHANNELS/)

    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch')
    }) as typeof fetch
    let netErr: unknown = null
    try {
      await contactChannelsApi.get()
    } catch (err) {
      netErr = err
    }
    assert.equal(isContactChannelsNetworkError(netErr), true)
    assert.match(formatContactChannelsError(netErr, 'en'), /reload and verify/i)
    assert.match(formatContactChannelsError(netErr, 'zh-CN'), /刷新.*核对/)

    // 3. Successful GET response parsing
    const validResponse: AdminContactChannelsResponse = {
      value: structuredClone(DEFAULT_CONTACT_CHANNELS_SETTINGS),
      version: 'ver_abc',
      source: 'inherited_homepage',
      updated_at: '2026-12-21T00:00:00.000Z',
      adoption_warning: null,
    }
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(validResponse), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch
    const fetched = await contactChannelsApi.get()
    assert.equal(fetched.version, 'ver_abc')
    assert.equal(fetched.source, 'inherited_homepage')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Item 372 Store Settings migration: homepage saves omit frozen crisp_enabled and sms_rotation & zero backdrop-blur across apps/admin/src', () => {
  const enveloped = {
    status: 200,
    crisp_enabled: true,
    sms_rotation: { enabled: true, cookie_days: 30, numbers: [] },
    data: {
      top_ads: [{ id: 'ad1', text: 'Promo', link_url: '/shop' }],
      crisp_enabled: true,
      sms_rotation: { enabled: true, cookie_days: 30, numbers: [] },
      contact_email: 'support@365d4u.com',
      livestream: { enabled: false, label: 'Live', url: '' },
    },
  }

  const stripped = omitFrozenContactChannelsFromHomepage(enveloped)
  assert.equal(Object.prototype.hasOwnProperty.call(stripped, 'crisp_enabled'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(stripped, 'sms_rotation'), false)
  const strippedData = stripped.data as Record<string, unknown>
  assert.equal(Object.prototype.hasOwnProperty.call(strippedData, 'crisp_enabled'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(strippedData, 'sms_rotation'), false)
  assert.equal(strippedData.contact_email, 'support@365d4u.com')

  const savedHomepage = applyTopAdsToHomepage(
    enveloped,
    [{ text: 'Updated Promo', link_url: '/shop', rawExtra: { id: 'ad1' } }],
    { enabled: true, label: 'Watch Live', url: 'https://live.example.test/show' }
  )
  assert.equal(Object.prototype.hasOwnProperty.call(savedHomepage, 'crisp_enabled'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(savedHomepage, 'sms_rotation'), false)
  const savedData = savedHomepage.data as Record<string, unknown>
  assert.equal(Object.prototype.hasOwnProperty.call(savedData, 'crisp_enabled'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(savedData, 'sms_rotation'), false)
  assert.equal((savedData.top_ads as Array<{ text: string }>)[0].text, 'Updated Promo')

  // Flat legacy shape also omits frozen contact fields cleanly
  const flatStripped = omitFrozenContactChannelsFromHomepage({
    hero_title: '365D4U',
    crisp_enabled: true,
    sms_rotation: { enabled: false, cookie_days: 30, numbers: [] },
  })
  assert.deepEqual(flatStripped, { hero_title: '365D4U' })

  // Solid-surface guardrail: ZERO backdrop-blur or backdrop-filter anywhere in apps/admin/src
  const files = collectTsFiles(ADMIN_SRC_DIR)
  assert.ok(files.length > 0)
  for (const filePath of files) {
    const src = readFileSync(filePath, 'utf8')
    assert.equal(
      /backdrop-(?:blur|filter)/i.test(src),
      false,
      `${path.relative(ADMIN_SRC_DIR, filePath)} must not use backdrop-blur or backdrop-filter`
    )
  }
})

test('Item 419 Opt-in quick email & header WhatsApp: unchecked defaults, missing-list fallbacks, empty arrays, reordering, global-off badges & validation', () => {
  // 1. Supported picker options include email in quick (5) and whatsapp in header (4), while defaults omit both (4/5 and 3/4)
  assert.deepEqual(CONTACT_SURFACE_CHANNELS.quick, ['live_chat', 'sms', 'whatsapp', 'phone', 'email'])
  assert.deepEqual(CONTACT_SURFACE_CHANNELS.header, ['email', 'sms', 'phone', 'whatsapp'])
  assert.equal(getContactChannelLabel('email', 'zh-CN'), '客服邮箱')
  assert.equal(getContactChannelLabel('email', 'en'), 'Support Email')
  assert.equal(getContactChannelLabel('whatsapp', 'zh-CN'), 'WhatsApp')
  assert.equal(getContactChannelLabel('whatsapp', 'en'), 'WhatsApp')

  const defaultDraft = createDraftFromSettings(DEFAULT_CONTACT_CHANNELS_SETTINGS)
  assert.deepEqual(defaultDraft.surfaces.quick, ['live_chat', 'sms', 'whatsapp', 'phone'])
  assert.deepEqual(defaultDraft.surfaces.header, ['email', 'sms', 'phone'])

  // 2. Missing-list fallbacks in createDraftFromSettings MUST use DEFAULT_CONTACT_CHANNELS_SETTINGS.surfaces (NOT CONTACT_SURFACE_CHANNELS)
  const missingSurfacesSettings = structuredClone(DEFAULT_CONTACT_CHANNELS_SETTINGS) as unknown as Record<string, unknown>
  missingSurfacesSettings.surfaces = {
    floating_enabled: true,
    // quick, header, footer_social, contact, custom365d omitted
  }
  const fromMissingLists = createDraftFromSettings(
    missingSurfacesSettings as unknown as ContactChannelsPrivateSettings
  )
  assert.deepEqual(fromMissingLists.surfaces.quick, ['live_chat', 'sms', 'whatsapp', 'phone'])
  assert.deepEqual(fromMissingLists.surfaces.header, ['email', 'sms', 'phone'])
  assert.equal(fromMissingLists.surfaces.quick.includes('email'), false)
  assert.equal(fromMissingLists.surfaces.header.includes('whatsapp'), false)

  // 3. Explicit saved lists — including empty arrays [] and opted-in lists — are preserved verbatim!
  const emptySaved = structuredClone(DEFAULT_CONTACT_CHANNELS_SETTINGS)
  emptySaved.surfaces.quick = []
  emptySaved.surfaces.header = []
  const draftEmpty = createDraftFromSettings(emptySaved)
  assert.deepEqual(draftEmpty.surfaces.quick, [])
  assert.deepEqual(draftEmpty.surfaces.header, [])

  // 4. Toggling ON, reordering up/down, validating, and toggling OFF both quick.email and header.whatsapp
  const optedIn = structuredClone(defaultDraft)
  optedIn.surfaces = toggleSurfaceChannel(optedIn.surfaces, 'quick', 'email', true)
  optedIn.surfaces = toggleSurfaceChannel(optedIn.surfaces, 'header', 'whatsapp', true)
  assert.deepEqual(optedIn.surfaces.quick, ['live_chat', 'sms', 'whatsapp', 'phone', 'email'])
  assert.deepEqual(optedIn.surfaces.header, ['email', 'sms', 'phone', 'whatsapp'])
  assert.equal(areContactChannelsDraftsEqual(defaultDraft, optedIn), false)

  optedIn.surfaces = moveSurfaceChannel(optedIn.surfaces, 'quick', 4, 2)
  optedIn.surfaces = moveSurfaceChannel(optedIn.surfaces, 'header', 3, 1)
  assert.deepEqual(optedIn.surfaces.quick, ['live_chat', 'sms', 'email', 'whatsapp', 'phone'])
  assert.deepEqual(optedIn.surfaces.header, ['email', 'whatsapp', 'sms', 'phone'])

  const validatedOptIn = validateContactChannelsDraft(optedIn, 'en')
  assert.equal(validatedOptIn.ok, true)
  if (validatedOptIn.ok) {
    assert.deepEqual(validatedOptIn.normalized.surfaces.quick, ['live_chat', 'sms', 'email', 'whatsapp', 'phone'])
    assert.deepEqual(validatedOptIn.normalized.surfaces.header, ['email', 'whatsapp', 'sms', 'phone'])
    const reloadedDraft = createDraftFromSettings(validatedOptIn.normalized)
    assert.deepEqual(reloadedDraft.surfaces.quick, ['live_chat', 'sms', 'email', 'whatsapp', 'phone'])
    assert.deepEqual(reloadedDraft.surfaces.header, ['email', 'whatsapp', 'sms', 'phone'])
  }

  // 5. Global-off badge state for email (visible=false) & whatsapp (visible=false OR poolEnabled=false)
  assert.equal(isChannelGloballyActive(optedIn, 'email'), true)
  assert.equal(isChannelGloballyActive(optedIn, 'whatsapp'), true)

  const hiddenEmail = structuredClone(optedIn)
  hiddenEmail.email.visible = false
  assert.equal(isChannelGloballyActive(hiddenEmail, 'email'), false)
  // Remains valid to keep email checked in quick even while globally hidden
  assert.equal(validateContactChannelsDraft(hiddenEmail, 'zh-CN').ok, true)

  const hiddenWa = structuredClone(optedIn)
  hiddenWa.whatsapp.visible = false
  assert.equal(isChannelGloballyActive(hiddenWa, 'whatsapp'), false)
  assert.equal(validateContactChannelsDraft(hiddenWa, 'zh-CN').ok, true)

  const pausedWaPool = structuredClone(optedIn)
  pausedWaPool.whatsapp.poolEnabled = false
  assert.equal(isChannelGloballyActive(pausedWaPool, 'whatsapp'), false)
  assert.equal(validateContactChannelsDraft(pausedWaPool, 'zh-CN').ok, true)

  // Toggling OFF returns cleanly to defaults
  const toggledOff = structuredClone(optedIn)
  toggledOff.surfaces = toggleSurfaceChannel(toggledOff.surfaces, 'quick', 'email', false)
  toggledOff.surfaces = toggleSurfaceChannel(toggledOff.surfaces, 'header', 'whatsapp', false)
  assert.deepEqual(toggledOff.surfaces.quick, ['live_chat', 'sms', 'whatsapp', 'phone'])
  assert.deepEqual(toggledOff.surfaces.header, ['email', 'sms', 'phone'])
  assert.equal(areContactChannelsDraftsEqual(defaultDraft, toggledOff), true)
})
