import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildFallbackContactChannelsResponse,
  filterSurfacesByAvailability,
  parseStorefrontContactChannelsResponse,
  resolveContactChannelsView,
} from '../src/lib/contact-channels.ts'
import {
  handleContactChannelsQuery,
  handleRuntimeConfigQuery,
} from '../src/lib/runtime-config-bff.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

function collectSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      out.push(...collectSourceFiles(full))
    } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

describe('Crisp Live Chat Removal Regression', () => {
  it('removes Crisp runtime/components from RootLayout, StorefrontProviders, contact menus, and .env.example with zero client.crisp.chat references', () => {
    // Deleted Crisp modules must not exist
    assert.equal(existsSync(path.join(SRC_ROOT, 'lib/crisp.ts')), false)
    assert.equal(existsSync(path.join(SRC_ROOT, 'components/chat/CrispChatProvider.tsx')), false)
    assert.equal(existsSync(path.join(SRC_ROOT, 'components/chat/ContactLiveChatCard.tsx')), false)

    // RootLayout & StorefrontProviders must not mount CrispChatProvider or reference client.crisp.chat
    const rootLayoutSrc = readFileSync(path.join(SRC_ROOT, 'app/layout.tsx'), 'utf8')
    const providersSrc = readFileSync(
      path.join(SRC_ROOT, 'components/layout/StorefrontProviders.tsx'),
      'utf8'
    )
    assert.equal(/CrispChatProvider|client\.crisp\.chat/i.test(rootLayoutSrc), false)
    assert.equal(/CrispChatProvider|client\.crisp\.chat/i.test(providersSrc), false)

    // Contact surfaces must never reference Crisp and must preserve zero backdrop-blur (only MobileBottomTabBar pill <nav> is exempted)
    for (const rel of [
      'components/storefront/ContactChannelMenuPanel.tsx',
      'components/storefront/FloatingContactWidget.tsx',
      'components/contact/DynamicContactSurfaces.tsx',
      'components/layout/MobileBottomTabBar.tsx',
      'components/layout/MobileMessageGuestSheet.tsx',
    ]) {
      const src = readFileSync(path.join(SRC_ROOT, rel), 'utf8')
      assert.equal(/openCrispChat|CrispChatProvider|ContactLiveChatCard|client\.crisp\.chat/.test(src), false, `${rel} must not reference Crisp`)
      if (rel !== 'components/layout/MobileBottomTabBar.tsx') {
        assert.equal(/backdrop-(?:blur|filter)/i.test(src), false, `${rel} must preserve zero backdrop-blur`)
      }
    }

    // Zero client.crisp.chat or NEXT_PUBLIC_CRISP_WEBSITE_ID anywhere in apps/web/src or .env.example
    for (const file of collectSourceFiles(SRC_ROOT)) {
      const src = readFileSync(file, 'utf8')
      assert.equal(
        /client\.crisp\.chat|NEXT_PUBLIC_CRISP_WEBSITE_ID|CRISP_WEBSITE_ID/.test(src),
        false,
        `${path.relative(WEB_ROOT, file)} must not reference client.crisp.chat or Crisp env vars`
      )
    }

    const envExample = readFileSync(path.join(WEB_ROOT, '.env.example'), 'utf8')
    assert.equal(/CRISP_WEBSITE_ID|NEXT_PUBLIC_CRISP_WEBSITE_ID|CRISP_ENABLED/i.test(envExample), false)
  })

  it('strips live_chat from all contact surfaces and forces Crisp OFF even if backend returns crisp_enabled=true, while preserving WhatsApp, SMS, Phone, Email, and Instagram', async () => {
    const base = buildFallbackContactChannelsResponse()
    const backendWithCrispOn = {
      schema_version: 1,
      crisp_enabled: true,
      channels: base.channels,
      surfaces: {
        floating_enabled: true,
        quick: ['live_chat', 'sms', 'whatsapp', 'phone', 'email'] as const,
        header: ['email', 'sms', 'phone'] as const,
        footer_social: ['instagram', 'tiktok', 'facebook', 'youtube'] as const,
        contact: ['live_chat', 'sms', 'whatsapp', 'phone', 'email', 'instagram'] as const,
        custom365d: ['email', 'sms', 'whatsapp', 'phone'] as const,
      },
      support: base.support,
    }

    const filtered = filterSurfacesByAvailability(
      {
        ...backendWithCrispOn.surfaces,
        quick: [...backendWithCrispOn.surfaces.quick],
        header: [...backendWithCrispOn.surfaces.header],
        footer_social: [...backendWithCrispOn.surfaces.footer_social],
        contact: [...backendWithCrispOn.surfaces.contact],
        custom365d: [...backendWithCrispOn.surfaces.custom365d],
      },
      base.channels,
      true
    )
    assert.deepEqual(filtered.quick, ['sms', 'whatsapp', 'phone', 'email'])
    assert.deepEqual(filtered.contact, ['sms', 'whatsapp', 'phone', 'email', 'instagram'])

    const parsed = parseStorefrontContactChannelsResponse({
      ...backendWithCrispOn,
      crisp_website_id: '11111111-2222-4333-8444-555555555555',
    })
    assert.ok(parsed)
    assert.equal(parsed.crisp_enabled, false)
    assert.equal(parsed.crisp_website_id, null)
    assert.equal(parsed.surfaces.quick.includes('live_chat'), false)
    assert.equal(parsed.surfaces.contact.includes('live_chat'), false)
    assert.deepEqual(parsed.surfaces.quick, ['sms', 'whatsapp', 'phone', 'email'])
    assert.deepEqual(parsed.surfaces.contact, ['sms', 'whatsapp', 'phone', 'email', 'instagram'])

    const view = resolveContactChannelsView({ payload: parsed, loaded: true, pathname: '/contact' })
    assert.equal(view.crispEnabled, false)
    assert.equal(view.crispWebsiteId, null)
    assert.equal(view.email?.address, 'support@365d4u.com')
    assert.ok(view.sms)
    assert.ok(view.whatsapp)
    assert.ok(view.social.instagram)

    const env = {
      MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
      MEDUSA_PUBLISHABLE_KEY: 'pk_test',
      CRISP_WEBSITE_ID: '11111111-2222-4333-8444-555555555555',
      NEXT_PUBLIC_CRISP_WEBSITE_ID: '11111111-2222-4333-8444-555555555555',
    }
    const ccRes = await handleContactChannelsQuery(
      new Request('https://www.365d4u.com/shop/api/contact-channels'),
      { env, fetchImpl: async () => Response.json(backendWithCrispOn, { status: 200 }) }
    )
    const ccJson = await ccRes.json()
    assert.equal(ccJson.crisp_enabled, false)
    assert.equal(ccJson.crisp_website_id, null)
    assert.equal(ccJson.surfaces.quick.includes('live_chat'), false)
    assert.equal(ccJson.channels.email.address, 'support@365d4u.com')

    let rtUpstreamCalls = 0
    const rtRes = await handleRuntimeConfigQuery(
      new Request('https://www.365d4u.com/shop/api/runtime-config'),
      {
        env,
        fetchImpl: async () => {
          rtUpstreamCalls += 1
          return Response.json(backendWithCrispOn, { status: 200 })
        },
      }
    )
    assert.equal(rtUpstreamCalls, 0)
    assert.deepEqual(await rtRes.json(), { crisp_enabled: false, crisp_website_id: null })
  })
})
