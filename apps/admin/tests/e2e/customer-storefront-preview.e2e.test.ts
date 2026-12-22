import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { chromium } from 'playwright'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')
const WEB_ROOT = path.resolve(ADMIN_ROOT, '../web')
const SCREENSHOT_DIR = process.env.ITEM481_SCREENSHOT_DIR || '/tmp'
const SCREENSHOT_PREFIX = 'item-481-preview'
const INTERNAL_SECRET = 'e2e-preview-internal-secret-item481'
const STAFF_BFF_SECRET = 'e2e-staff-bff-secret-item481'

// 1,526-byte valid H.264 baseline +faststart MP4 fixture for real Chromium <video> Range playback.
const SAMPLE_CHAT_VIDEO_MP4 = Buffer.from(
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMtbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAZAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAld0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAZAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAAAkAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAGQAAAAAAABAAAAAAHPbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAEABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABem1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAATpzdGJsAAAAunN0c2QAAAAAAAAAAQAAAKphdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAJABIAAAASAAAAAAAAAABFUxhdmM2Mi4yOC4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAMGF2Y0MBQsAK/+EAGGdCwArZBH+fARAAAAMAEAAAAwCg8SJkgAEABWjLg8sgAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAM/QAAAAAAAAAGHN0dHMAAAAAAAAAAQAAAAIAAAgAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAIAAAABAAAAHHN0c3oAAAAAAAAAAAAAAAIAAAKPAAAACgAAABRzdGNvAAAAAAAAAAEAAANdAAAAYnVkdGEAAABabWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2Mi4xMi4xMDEAAAAIZnJlZQAAAqFtZGF0AAACcAYF//9s3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSByMzIyMiBiMzU2MDVhIC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyNSAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MToweDExMSBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MCBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTEgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0wIHdlaWdodHA9MCBrZXlpbnQ9MjUwIGtleWludF9taW49NSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAABdliIQEPEYoAAwSxwY4ZOTk666666668AAAAAZBmjgf42A=',
  'base64'
)

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const tag = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
  return Buffer.concat([len, tag, data, crcBuf])
}

// Pure-Node crisp 240x180 PNG jewelry CAD thumbnail (warm stone card + gold band + emerald gem)
function buildSampleJewelryChatPng(): Buffer {
  const width = 240
  const height = 180
  const raw = Buffer.alloc((width * 3 + 1) * height)
  const cx = width / 2
  const cy = height / 2 + 6
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1)
    raw[rowStart] = 0
    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + 1 + x * 3
      // Warm stone background (#F7F4EE)
      let r = 247
      let g = 244
      let b = 238
      // Outer hairline border (#E5E2DC)
      if (x < 2 || x >= width - 2 || y < 2 || y >= height - 2) {
        r = 229; g = 226; b = 220
      } else if (x >= 10 && x < width - 10 && y >= 10 && y < height - 10 &&
          (x === 10 || x === width - 11 || y === 10 || y === height - 11)) {
        // Subtle champagne gold inner frame (#D8C7A6)
        r = 216; g = 199; b = 166
      } else {
        const dx = x - cx
        const dy = y - cy
        const dist = Math.hypot(dx, dy)
        // Gold ring band
        if (dist >= 34 && dist <= 46) {
          r = 183; g = 151; b = 89
        }
        // Emerald-cut crown stone above the ring
        const gx = Math.abs(x - cx)
        const gy = Math.abs(y - (cy - 44))
        if (gx + gy <= 24 && gx <= 18 && gy <= 16) {
          if (gx <= 10 && gy <= 9) {
            r = 16; g = 138; b = 104 // Deep emerald core
          } else {
            r = 52; g = 185; b = 144 // Facet highlight
          }
        }
      }
      raw[idx] = r
      raw[idx + 1] = g
      raw[idx + 2] = b
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  const idat = deflateSync(raw)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const SAMPLE_CHAT_PHOTO_PNG = buildSampleJewelryChatPng()

function buildFlowJewelrySvg(options: {
  bg: string
  accent: string
  ringColor: string
  label: string
  sublabel: string
}): string {
  const { bg, accent, ringColor, label, sublabel } = options
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
    <rect width="600" height="600" fill="${bg}"/>
    <rect x="28" y="28" width="544" height="544" rx="28" fill="none" stroke="${accent}" stroke-width="2" opacity="0.45"/>
    <circle cx="300" cy="270" r="115" fill="none" stroke="${ringColor}" stroke-width="22"/>
    <circle cx="300" cy="270" r="96" fill="none" stroke="${accent}" stroke-width="3" opacity="0.7"/>
    <polygon points="300,104 352,158 300,212 248,158" fill="#FFFFFF" stroke="${accent}" stroke-width="4"/>
    <polygon points="300,122 334,158 300,194 266,158" fill="${accent}" opacity="0.28"/>
    <text x="300" y="468" text-anchor="middle" font-family="Georgia, serif" font-size="28" font-weight="600" fill="#0B0B0B">${label}</text>
    <text x="300" y="506" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="16" letter-spacing="2" fill="#595959">${sublabel}</text>
  </svg>`
}

function rand43(): string {
  return randomBytes(32).toString('base64url')
}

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
      // Wait for bind
    }
    await new Promise(r => setTimeout(r, 200))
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

function createMockMedusa(options: { externalTrackerOrigin: string }) {
  const { externalTrackerOrigin } = options
  const state = {
    staffMode: 'full' as 'full' | 'orders_only' | 'customers_only' | 'legacy_no_chat',
    forcePreviewExpired: false,
    videoError: null as 401 | 404 | null,
    forceChatConflictCustomerId: null as string | null,
    issuedCodes: [] as string[],
    activeCodes: new Map<
      string,
      {
        customer_id: string
        kinds: string[]
        allowed_studio_orders: boolean
        allowed_chat_history?: boolean
      }
    >(),
    activeSessions: new Map<
      string,
      {
        view_id: string
        customer_id: string
        kinds: string[]
        allowed_studio_orders: boolean
        allowed_chat_history?: boolean
        expires_at: string
      }
    >(),
    searchCalls: [] as Array<{ q: string | null; rawSearch: string }>,
    exchangeCount: 0,
    internalPreviewReadCalls: [] as string[],
    flowUpstreamHits: 0,
    chatUpstreamHits: 0,
    chatMediaRangeRequests: [] as Array<string | null>,
  }

  const ELENA_THREADS = {
    igPrimary: 'T'.repeat(41) + '01',
    igAlt: 'T'.repeat(41) + '02',
    whatsapp: 'T'.repeat(41) + '03',
    imessage: 'T'.repeat(41) + '04',
    facebook: 'T'.repeat(41) + '05',
    email: 'T'.repeat(41) + '06',
    appleMessages: 'T'.repeat(41) + '07',
  } as const
  const ELENA_EARLIER_CURSOR = 'E'.repeat(48)
  const ELENA_PHOTO_KEY = 'P'.repeat(48)
  const ELENA_VIDEO_KEY = 'V'.repeat(48)

  const elenaThreadList = [
    {
      key: ELENA_THREADS.igPrimary,
      channel: 'instagram',
      instagram_handle: '365d4u',
      last_at: '2026-12-21T16:40:00.000Z',
    },
    {
      key: ELENA_THREADS.igAlt,
      channel: 'instagram',
      instagram_handle: 'custom365d',
      last_at: '2026-12-19T14:20:00.000Z',
    },
    {
      key: ELENA_THREADS.whatsapp,
      channel: 'whatsapp',
      instagram_handle: null,
      last_at: '2026-12-18T11:15:00.000Z',
    },
    {
      key: ELENA_THREADS.imessage,
      channel: 'imessage',
      instagram_handle: null,
      last_at: '2026-12-15T09:30:00.000Z',
    },
    {
      key: ELENA_THREADS.facebook,
      channel: 'facebook',
      instagram_handle: null,
      last_at: '2026-12-11T19:05:00.000Z',
    },
    {
      key: ELENA_THREADS.email,
      channel: 'email',
      instagram_handle: null,
      last_at: '2026-12-08T15:00:00.000Z',
    },
    {
      key: ELENA_THREADS.appleMessages,
      channel: 'apple_messages',
      instagram_handle: null,
      last_at: '2026-12-03T12:10:00.000Z',
    },
  ]

  const customers = [
    {
      id: 'cus_elena',
      email: 'elena.vance@atelier-client.com',
      first_name: 'Elena',
      last_name: 'Vance',
      company_name: 'Vance Fine Arts',
      phone: '+1 (929) 555-0188',
      has_account: true,
      created_at: '2026-10-12T14:20:00.000Z',
      updated_at: '2026-12-20T09:15:00.000Z',
      order_count: 3,
      order_refs: ['#20481', 'co_2026_8812', 'co-2026-8812', 'inv-9021'],
    },
    {
      id: 'cus_marcus',
      email: 'marcus.chen@goldsmith.io',
      first_name: 'Marcus',
      last_name: 'Chen',
      company_name: null,
      phone: '+1 (305) 555-0142',
      has_account: true,
      created_at: '2026-11-05T18:30:00.000Z',
      updated_at: '2026-12-18T11:00:00.000Z',
      order_count: 1,
      order_refs: ['#20512'],
    },
    {
      id: 'cus_guest_zero',
      email: null,
      first_name: 'Sophia',
      last_name: 'Laurent',
      company_name: 'Laurent Studio',
      phone: '+1 (212) 555-0199',
      has_account: false,
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-01T10:00:00.000Z',
      order_count: 0,
      order_refs: [],
    },
  ]

  const ORDER_CENTER_VERSION = 'a'.repeat(64)

  const orderCenterOrdersByCustomer: Record<string, Array<Record<string, unknown>>> = {
    cus_elena: [
      {
        order_id: 'ord_custom_8812',
        order_no: 'CO-2026-8812',
        order_kind: 'custom',
        source: 'medusa_custom',
        order_status: 'active',
        payment_status: 'partial',
        refund_status: 'none',
        fulfillment_status: 'design',
        risk_status: 'clear',
        currency_code: 'usd',
        minor_digits: 2,
        amounts: {
          total_minor: 350000,
          captured_minor: 200000,
          refunded_minor: 0,
          net_minor: 200000,
          due_minor: 150000,
          overpaid_minor: 0,
        },
        custom_stage: 2,
        allowed_actions: ['pay', 'confirm_quote', 'review_artifact'],
        blocked_actions: {},
        version: ORDER_CENTER_VERSION,
        created_at: '2026-12-10T15:00:00.000Z',
        updated_at: '2026-12-21T16:30:00.000Z',
      },
      {
        order_id: 'ord_std_20481',
        order_no: '#20481',
        order_kind: 'standard',
        source: 'medusa_standard',
        order_status: 'active',
        payment_status: 'settled',
        refund_status: 'none',
        fulfillment_status: 'shipped',
        risk_status: 'clear',
        currency_code: 'usd',
        minor_digits: 2,
        amounts: {
          total_minor: 128000,
          captured_minor: 128000,
          refunded_minor: 0,
          net_minor: 128000,
          due_minor: 0,
          overpaid_minor: 0,
        },
        custom_stage: null,
        allowed_actions: [],
        blocked_actions: {},
        version: 'b'.repeat(64),
        created_at: '2026-12-04T11:20:00.000Z',
        updated_at: '2026-12-07T09:10:00.000Z',
      },
      {
        order_id: 'ord_inv_9021',
        order_no: 'INV-9021',
        order_kind: 'invoice',
        source: 'medusa_invoice',
        order_status: 'completed',
        payment_status: 'settled',
        refund_status: 'none',
        fulfillment_status: 'delivered',
        risk_status: 'clear',
        currency_code: 'usd',
        minor_digits: 2,
        amounts: {
          total_minor: 65000,
          captured_minor: 65000,
          refunded_minor: 0,
          net_minor: 65000,
          due_minor: 0,
          overpaid_minor: 0,
        },
        custom_stage: null,
        allowed_actions: [],
        blocked_actions: {},
        version: 'c'.repeat(64),
        created_at: '2026-11-18T14:00:00.000Z',
        updated_at: '2026-11-26T17:45:00.000Z',
      },
    ],
  }

  const customOrderRecord = {
    id: 'co_elena_8812',
    medusa_order_id: 'ord_custom_8812',
    order_no: 'CO-2026-8812',
    bundle_group_no: null,
    title: '18K Yellow Gold VVS Emerald-Cut Pendant (Custom Medallion)',
    status: 'active',
    current_stage: 2,
    stage_started: true,
    sku: 'CUSTOM-JEWELRY-GENERIC',
    currency_code: 'usd',
    product_total_cents: 350000,
    shipping_fee_cents: 0,
    paid_total_cents: 200000,
    refunded_total_cents: 0,
    version: 4,
    shipping_carrier: null,
    tracking_number: null,
    tracking_url: null,
    shipped_at: null,
    completed_at: null,
  }

  const customOrderDetail = {
    order: customOrderRecord,
    stages: [
      {
        stage_no: 1,
        label: 'Concept Sketch',
        unlock_threshold_cents: 35000,
        is_already_unlocked: true,
        is_threshold_met: true,
        shortfall_cents: 0,
      },
      {
        stage_no: 2,
        label: '3D CAD Design',
        unlock_threshold_cents: 105000,
        is_already_unlocked: true,
        is_threshold_met: true,
        shortfall_cents: 0,
      },
      {
        stage_no: 3,
        label: 'In Production',
        unlock_threshold_cents: 245000,
        is_already_unlocked: false,
        is_threshold_met: false,
        shortfall_cents: 45000,
      },
      {
        stage_no: 4,
        label: 'Insured Delivery',
        unlock_threshold_cents: 350000,
        is_already_unlocked: false,
        is_threshold_met: false,
        shortfall_cents: 150000,
      },
    ],
    remaining_balance_cents: 150000,
    artifacts: [
      {
        id: 'art_cad_01',
        stage: 2,
        kind: 'cad_3d_render',
        title: '3D CAD Preview — Bezel & Bail Geometry',
        media_urls: [
          `${externalTrackerOrigin}/beacon-pixel.gif`,
          `${externalTrackerOrigin}/untrusted-preview.mp4`,
          'https://tracker.evil.invalid/open-tracker.png',
          'https://tracker.evil.invalid/leak-video.mp4',
        ],
        customer_confirmed_at: null,
        review_status: 'pending_review',
        review_channel: null,
        reviewed_at: null,
        review_note: null,
      },
    ],
  }

  const orderCenterDetails: Record<string, Record<string, unknown>> = {
    ord_custom_8812: {
      ...orderCenterOrdersByCustomer.cus_elena[0],
      custom: {
        custom_order_id: 'co_elena_8812',
        version: 4,
        quote_revision: 1,
        pending_quote: {
          revision: 2,
          product_minor: 365000,
          shipping_minor: 0,
        },
        product_minor: 350000,
        shipping_minor: 0,
        stages: [
          { stage: 1, threshold_minor: 35000, previous_approved: true },
          { stage: 2, threshold_minor: 105000, previous_approved: true },
          { stage: 3, threshold_minor: 245000, previous_approved: false },
          { stage: 4, threshold_minor: 350000, previous_approved: false },
        ],
        artifacts: [
          {
            id: 'art_cad_01',
            stage: 2,
            kind: 'cad_3d_render',
            review_status: 'pending_review',
          },
        ],
      },
      aliases: [],
      review_reasons: [],
    },
    ord_std_20481: {
      ...orderCenterOrdersByCustomer.cus_elena[1],
      custom: null,
      aliases: [],
      review_reasons: [],
    },
    ord_inv_9021: {
      ...orderCenterOrdersByCustomer.cus_elena[2],
      custom: null,
      aliases: [],
      review_reasons: [],
    },
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    const method = (req.method || 'GET').toUpperCase()
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }

    // Storefront public endpoints used during SSR layout and real /account/orders reference capture
    if (pathname === '/store/legacy') {
      const action = url.searchParams.get('action')
      if (action === 'top_ads') {
        return sendJson(200, {
          status: 200,
          data: {
            top_ads: [
              {
                text: 'Complimentary Insured Worldwide Delivery on Custom Jewelry',
                link_url: '/shipping-policy',
              },
            ],
          },
        })
      }
      return sendJson(200, { status: 200, data: {} })
    }
    if (pathname === '/store/contact-channels') {
      return sendJson(200, {
        crisp_enabled: false,
        crisp_website_id: null,
      })
    }
    if (pathname === '/store/account/profile' && method === 'GET') {
      return sendJson(200, {
        id: 'cus_elena',
        email: 'elena.vance@atelier-client.com',
        first_name: 'Elena',
        last_name: 'Vance',
        phone: '+1 (929) 555-0188',
        has_password: true,
        linked_providers: ['google'],
        active_session_count: 1,
        custom_orders_summary: {
          active_count: 1,
          pending_review_count: 1,
        },
      })
    }
    if (pathname === '/store/order-center/orders' && method === 'GET') {
      const list = orderCenterOrdersByCustomer.cus_elena || []
      return sendJson(200, {
        orders: list,
        count: list.length,
        limit: 20,
        offset: 0,
        totals: [
          {
            currency_code: 'usd',
            minor_digits: 2,
            count: list.length,
            total_minor: 543000,
            captured_minor: 393000,
            refunded_minor: 0,
            net_minor: 393000,
            due_minor: 150000,
            overpaid_minor: 0,
          },
        ],
        unpriced_count: 0,
      })
    }
    if (pathname === '/store/catalog/categories' || pathname === '/store/product-categories') {
      return sendJson(200, { product_categories: [], categories: [] })
    }

    // Staff IAM session & user info
    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      const isFull = state.staffMode === 'full' || state.staffMode === 'legacy_no_chat'
      const isOrdersOnly = state.staffMode === 'orders_only'
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: isFull,
          pages: isFull
            ? ['orders', 'custom-orders', 'invoices', 'customers']
            : isOrdersOnly
              ? ['orders', 'customers']
              : ['customers'],
          create_invoices: isFull,
          manage_payment_limit: isFull,
          custom_order_role: isFull ? 'admin' : 'staff',
        },
        auth_provider: 'staff_iam',
        iam_profile: {
          subject: 'ou_staff_445',
          display_name: isFull
            ? '林顾问（运营主管）'
            : isOrdersOnly
              ? '周专员（仅标品订单）'
              : '陈专员（仅客户权限）',
          email: isFull ? 'ops.lead@365d4u.com' : 'crm.staff@365d4u.com',
          avatar_url: null,
        },
        pages: [{ id: 'customers', label: 'Customers' }],
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: {
          id: 'usr_staff_445',
          email: 'ops.lead@365d4u.com',
          first_name: 'Lin',
          last_name: 'Ops',
        },
      })
    }

    // Wave 1 GET /admin/customer-tools/search
    if (pathname === '/admin/customer-tools/search' && method === 'GET') {
      const q = url.searchParams.get('q')
      state.searchCalls.push({ q, rawSearch: url.search })
      const trimmed = (q || '').trim()
      const isFull = state.staffMode === 'full' || state.staffMode === 'legacy_no_chat'
      const isOrdersOnly = state.staffMode === 'orders_only'
      const isLegacyNoChat = state.staffMode === 'legacy_no_chat'
      const authorizedKinds = isFull
        ? ['standard', 'custom', 'invoice']
        : isOrdersOnly
          ? ['standard']
          : []
      const allowedStudioOrders = isFull
      const allowedChatHistory =
        isLegacyNoChat ? undefined : authorizedKinds.length > 0

      const isOrderQuery = /^(?:#\d+|INV-\d+|CO[_-][a-z0-9][a-z0-9_-]*)$/i.test(trimmed)
      if (isOrderQuery && authorizedKinds.length === 0) {
        return sendJson(403, { code: 'ORDER_ACCESS_DENIED' })
      }

      const lower = trimmed.toLowerCase()
      const digitsOnly = /^\+?[\d() -]+$/.test(trimmed) ? trimmed.replace(/\D/g, '') : ''

      const matched = customers.filter(c => {
        if (!trimmed) return true
        if (isOrderQuery) {
          return c.order_refs.some(ref => ref.toLowerCase() === lower)
        }
        if (digitsOnly.length >= 7) {
          const phoneDigits = (c.phone || '').replace(/\D/g, '')
          if (phoneDigits.endsWith(digitsOnly) || digitsOnly.endsWith(phoneDigits)) {
            return true
          }
        }
        const hay = [c.email, c.first_name, c.last_name, c.company_name, c.phone]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return hay.includes(lower)
      })

      return sendJson(200, {
        customers: matched.map(({ order_refs: _refs, ...row }) => ({
          ...row,
          order_count: authorizedKinds.length > 0 ? row.order_count : null,
        })),
        count: matched.length,
        limit: 20,
        offset: 0,
        can_preview_orders: authorizedKinds.length > 0,
        authorized_order_kinds: authorizedKinds,
        allowed_studio_orders: allowedStudioOrders,
        ...(allowedChatHistory !== undefined
          ? { allowed_chat_history: allowedChatHistory }
          : {}),
      })
    }

    // Wave 1 POST /admin/customer-tools/preview-codes
    if (pathname === '/admin/customer-tools/preview-codes' && method === 'POST') {
      if (state.staffMode === 'customers_only') {
        return sendJson(403, { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
      }
      const body = await readJsonBody(req)
      const cid = String(body.customer_id || '')
      const found = customers.find(c => c.id === cid)
      if (!found) return sendJson(404, { code: 'CUSTOMER_NOT_FOUND' })
      const code = rand43()
      const isFull = state.staffMode === 'full' || state.staffMode === 'legacy_no_chat'
      const isLegacyNoChat = state.staffMode === 'legacy_no_chat'
      const kinds = isFull ? ['standard', 'custom', 'invoice'] : ['standard']
      const allowedStudioOrders = isFull
      const allowedChatHistory = isLegacyNoChat ? undefined : true
      state.issuedCodes.push(code)
      state.activeCodes.set(code, {
        customer_id: found.id,
        kinds,
        allowed_studio_orders: allowedStudioOrders,
        allowed_chat_history: allowedChatHistory,
      })
      return sendJson(200, {
        code,
        expires_in_seconds: 60,
        customer_summary: {
          id: found.id,
          email: found.email,
          first_name: found.first_name,
          last_name: found.last_name,
        },
        authorized_order_kinds: kinds,
        allowed_studio_orders: allowedStudioOrders,
        ...(allowedChatHistory !== undefined
          ? { allowed_chat_history: allowedChatHistory }
          : {}),
      })
    }

    // Wave 1 Internal Preview Exchange & 8 GET endpoints
    if (pathname.startsWith('/api/internal/storefront-preview/')) {
      const secret = req.headers['x-d4u-preview-internal-secret']
      if (secret !== INTERNAL_SECRET) {
        return sendJson(403, { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
      }

      if (pathname === '/api/internal/storefront-preview/exchange' && method === 'POST') {
        state.exchangeCount += 1
        const body = await readJsonBody(req)
        const code = typeof body.code === 'string' ? body.code : ''
        const grant = state.activeCodes.get(code)
        if (!grant) {
          return sendJson(401, { code: 'PREVIEW_EXPIRED' })
        }
        // Single-use atomic consume
        state.activeCodes.delete(code)
        const found = customers.find(c => c.id === grant.customer_id)!
        const preview_token = rand43()
        const view_id = rand43()
        const expires_at = new Date(Date.now() + 300_000).toISOString()
        state.activeSessions.set(preview_token, {
          view_id,
          customer_id: found.id,
          kinds: grant.kinds,
          allowed_studio_orders: grant.allowed_studio_orders,
          allowed_chat_history: grant.allowed_chat_history,
          expires_at,
        })
        return sendJson(200, {
          preview_token,
          view_id,
          expires_at,
          customer_summary: {
            id: found.id,
            email: found.email,
            first_name: found.first_name,
            last_name: found.last_name,
          },
          authorized_order_kinds: grant.kinds,
          allowed_studio_orders: grant.allowed_studio_orders,
          ...(grant.allowed_chat_history !== undefined
            ? { allowed_chat_history: grant.allowed_chat_history }
            : {}),
        })
      }

      if (method !== 'GET') {
        return sendJson(403, { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
      }

      const sessionToken = String(req.headers['x-d4u-preview-session'] || '')
      const viewId = String(req.headers['x-d4u-preview-view'] || '')
      const session = state.activeSessions.get(sessionToken)
      if (!session || session.view_id !== viewId || state.forcePreviewExpired) {
        return sendJson(401, { code: 'PREVIEW_EXPIRED' })
      }

      // Assert zero customer cookies or auth forwarded to internal preview routes
      assert.equal(req.headers['cookie'], undefined)
      assert.equal(req.headers['authorization'], undefined)
      state.internalPreviewReadCalls.push(pathname)

      if (pathname === '/api/internal/storefront-preview/chat-history') {
        if (session.allowed_chat_history !== true) {
          return sendJson(403, { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
        }
        if (state.forceChatConflictCustomerId === session.customer_id) {
          return sendJson(409, { code: 'CHAT_ACCOUNT_CONFLICT' })
        }
        const target = customers.find(c => c.id === session.customer_id)
        if (!target?.email) {
          return sendJson(200, {
            threads: [],
            selected: null,
            messages: [],
            earlier: null,
            empty_reason: 'missing_customer_email',
          })
        }
        state.chatUpstreamHits += 1
        if (session.customer_id === 'cus_elena') {
          const requestedThread = url.searchParams.get('thread') || ELENA_THREADS.igPrimary
          const earlier = url.searchParams.get('earlier')
          if (!elenaThreadList.some(t => t.key === requestedThread)) {
            return sendJson(404, { code: 'CHAT_UNAVAILABLE' })
          }
          if (requestedThread === ELENA_THREADS.igPrimary) {
            if (earlier === ELENA_EARLIER_CURSOR) {
              return sendJson(200, {
                threads: elenaThreadList,
                selected: ELENA_THREADS.igPrimary,
                earlier: null,
                messages: [
                  {
                    side: 'customer',
                    at: '2026-12-18T10:05:00.000Z',
                    text: 'Hi team, I would love to start a custom 18K emerald-cut ring in size 6.5.',
                    attachment: null,
                    media: [],
                  },
                ],
              })
            }
            return sendJson(200, {
              threads: elenaThreadList,
              selected: ELENA_THREADS.igPrimary,
              earlier: ELENA_EARLIER_CURSOR,
              messages: [
                {
                  side: 'support',
                  at: '2026-12-21T16:12:00.000Z',
                  text: 'Your 18K Emerald-Cut Ring CAD render is ready for review.',
                  attachment: 'image',
                  media: [{ type: 'image', key: ELENA_PHOTO_KEY }],
                },
                {
                  side: 'customer',
                  at: '2026-12-21T16:28:00.000Z',
                  text: 'Looks gorgeous! Could you share the 360° lighting clip?',
                  attachment: null,
                  media: [],
                },
                {
                  side: 'support',
                  at: '2026-12-21T16:40:00.000Z',
                  text: null,
                  attachment: 'video',
                  media: [{ type: 'video', key: ELENA_VIDEO_KEY }],
                },
              ],
            })
          }
          if (requestedThread === ELENA_THREADS.whatsapp) {
            return sendJson(200, {
              threads: elenaThreadList,
              selected: ELENA_THREADS.whatsapp,
              earlier: null,
              messages: [
                {
                  side: 'customer',
                  at: '2026-12-18T11:15:00.000Z',
                  text: 'Confirmed shipping address for insured FedEx delivery on WhatsApp.',
                  attachment: 'file',
                  media: [],
                },
              ],
            })
          }
          return sendJson(200, {
            threads: elenaThreadList,
            selected: requestedThread,
            earlier: null,
            messages: [
              {
                side: 'support',
                at: '2026-12-15T09:30:00.000Z',
                text: `Thread verified on ${requestedThread.slice(-2)}.`,
                attachment: null,
                media: [],
              },
            ],
          })
        }
        return sendJson(200, { threads: [], selected: null, messages: [], earlier: null })
      }

      if (pathname === '/api/internal/storefront-preview/chat-history/media') {
        if (session.allowed_chat_history !== true) {
          return sendJson(403, { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
        }
        const acceptEncodingTokens = String(req.headers['accept-encoding'] || '')
          .split(',')
          .map(t => t.trim().toLowerCase())
          .filter(Boolean)
        assert.ok(
          acceptEncodingTokens.length > 0 &&
            acceptEncodingTokens.every(t => t === 'identity'),
          `Expected Accept-Encoding identity only, got: ${req.headers['accept-encoding']}`
        )
        const key = url.searchParams.get('key')
        const rangeHeader = typeof req.headers['range'] === 'string' ? req.headers['range'] : null
        state.chatMediaRangeRequests.push(rangeHeader)

        let payload: Buffer | null = null
        let contentType = ''
        if (key === ELENA_PHOTO_KEY) {
          payload = SAMPLE_CHAT_PHOTO_PNG
          contentType = 'image/png'
        } else if (key === ELENA_VIDEO_KEY) {
          if (state.videoError) {
            return sendJson(state.videoError, {
              code: state.videoError === 401 ? 'PREVIEW_EXPIRED' : 'MEDIA_UNAVAILABLE',
            })
          }
          payload = SAMPLE_CHAT_VIDEO_MP4
          contentType = 'video/mp4'
        } else {
          return sendJson(404, { code: 'MEDIA_UNAVAILABLE' })
        }

        if (rangeHeader) {
          const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader)
          if (!m) return sendJson(416, { code: 'INVALID_RANGE' })
          const start = Number(m[1])
          const end = m[2] ? Math.min(Number(m[2]), payload.length - 1) : payload.length - 1
          if (start >= payload.length || start > end) {
            return sendJson(416, { code: 'INVALID_RANGE' })
          }
          const slice = payload.subarray(start, end + 1)
          res.writeHead(206, {
            'Content-Type': contentType,
            'Content-Length': String(slice.length),
            'Content-Range': `bytes ${start}-${end}/${payload.length}`,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, no-store',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
          })
          res.end(slice)
          return
        }

        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': String(payload.length),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(payload)
        return
      }

      if (pathname === '/api/internal/storefront-preview/studio-orders') {
        if (!session.allowed_studio_orders) {
          return sendJson(403, { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
        }
        if (Array.from(url.searchParams.keys()).length > 0) {
          return sendJson(400, { code: 'INVALID_PREVIEW_REQUEST' })
        }
        const target = customers.find(c => c.id === session.customer_id)
        if (!target?.email) {
          return sendJson(200, {
            orders: [],
            count: 0,
            empty_reason: 'missing_customer_email',
          })
        }
        state.flowUpstreamHits += 1
        if (session.customer_id === 'cus_elena') {
          return sendJson(200, {
            orders: [
              {
                order_no: '365D-2026-901',
                title: '18K Yellow Gold Emerald-Cut Diamond Ring',
                status: '3D Design Review',
                preview_url: 'https://img.365d4u.cn/flow/elena/emerald-ring-cover.svg',
                total_cents: 480000,
                paid_cents: 240000,
              },
              {
                order_no: '365D-2026-902',
                title: '18K Rose Gold Pavé Medallion Pendant',
                status: 'In Production',
                preview_url: 'https://img.365d4u.cn/flow/elena/medallion-pendant-cover.svg',
                total_cents: 320000,
                paid_cents: 320000,
              },
              {
                order_no: '365D-2026-903',
                title: 'Bespoke Diamond Signet Band',
                status: 'Flat Design',
                preview_url: `${externalTrackerOrigin}/untrusted-studio-cover.gif`,
                total_cents: 215000,
                paid_cents: 65000,
              },
            ],
            count: 3,
          })
        }
        return sendJson(200, { orders: [], count: 0 })
      }

      if (pathname === '/api/internal/storefront-preview/studio-orders/detail') {
        if (!session.allowed_studio_orders) {
          return sendJson(403, { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
        }
        const entries = Array.from(url.searchParams.entries())
        if (entries.length !== 1 || entries[0]?.[0] !== 'order_no') {
          return sendJson(400, { code: 'INVALID_PREVIEW_REQUEST' })
        }
        const orderNo = entries[0][1]
        if (session.customer_id === 'cus_elena' && orderNo === '365D-2026-901') {
          state.flowUpstreamHits += 1
          return sendJson(200, {
            order: {
              order_no: '365D-2026-901',
              title: '18K Yellow Gold Emerald-Cut Diamond Ring',
              status: '3D Design Review',
              preview_url: 'https://img.365d4u.cn/flow/elena/emerald-ring-cover.svg',
              total_cents: 480000,
              paid_cents: 240000,
              balance_cents: 240000,
              current_stage: 'cad',
              stage_updates: {
                sketch: '2026-12-08',
                cad: '2026-12-16',
              },
              galleries: [
                {
                  kind: 'sketch',
                  media: [
                    {
                      type: 'image',
                      url: 'https://img.365d4u.cn/flow/elena/sketch-view.svg',
                    },
                    {
                      type: 'image',
                      url: `${externalTrackerOrigin}/flow-sketch-tracker.gif`,
                    },
                  ],
                },
                {
                  kind: 'cad',
                  media: [
                    {
                      type: 'image',
                      url: 'https://img.365d4u.cn/flow/elena/cad-front.svg',
                    },
                    {
                      type: 'image',
                      url: 'https://img.365d4u.cn/flow/elena/cad-profile.svg',
                    },
                    {
                      type: 'image',
                      url: 'https://img.365d4u.cn/flow/elena/query-blocked.svg?uid=leak',
                    },
                    {
                      type: 'image',
                      url: 'https://tracker.evil.invalid/cad-tracker.png',
                    },
                  ],
                },
              ],
              payments: [
                { paid_at: '2026-12-05T15:30:00.000Z', amount_cents: 120000 },
                { paid_at: '2026-12-14T18:10:00.000Z', amount_cents: 120000 },
              ],
              shipment: {
                carrier: 'FedEx Priority Insured',
                tracking_number: 'FX-365D-9018842',
                shipped_at: null,
                estimated_delivery: '2026-12-30',
              },
            },
          })
        }
        return sendJson(404, { code: 'STUDIO_ORDER_NOT_FOUND' })
      }

      if (pathname === '/api/internal/storefront-preview/order-center/orders') {
        const list = orderCenterOrdersByCustomer[session.customer_id] || []
        const kindFilter = url.searchParams.get('order_kind')
        const qFilter = (url.searchParams.get('q') || '').trim().toLowerCase()
        const filtered = list.filter(o => {
          if (kindFilter && o.order_kind !== kindFilter) return false
          if (qFilter && !String(o.order_no).toLowerCase().includes(qFilter)) return false
          return true
        })
        return sendJson(200, {
          orders: filtered,
          count: filtered.length,
          limit: 20,
          offset: 0,
          totals: [
            {
              currency_code: 'usd',
              minor_digits: 2,
              count: filtered.length,
              total_minor: 543000,
              captured_minor: 393000,
              refunded_minor: 0,
              net_minor: 393000,
              due_minor: 150000,
              overpaid_minor: 0,
            },
          ],
          unpriced_count: 0,
        })
      }

      const ocDetailMatch = /^\/api\/internal\/storefront-preview\/order-center\/orders\/([^/]+)$/.exec(
        pathname
      )
      if (ocDetailMatch) {
        const detail = orderCenterDetails[ocDetailMatch[1]!]
        if (!detail) return sendJson(404, { code: 'ORDER_NOT_FOUND' })
        return sendJson(200, { order: detail })
      }

      if (pathname === '/api/internal/storefront-preview/custom-orders') {
        const isElena = session.customer_id === 'cus_elena'
        return sendJson(200, {
          orders: isElena ? [customOrderRecord] : [],
          count: isElena ? 1 : 0,
          limit: 20,
          offset: 0,
          pending_approvals_count: isElena ? 1 : 0,
        })
      }

      const customDetailMatch = /^\/api\/internal\/storefront-preview\/custom-orders\/([^/]+)$/.exec(
        pathname
      )
      if (customDetailMatch) {
        if (customDetailMatch[1] === 'co_elena_8812' && session.customer_id === 'cus_elena') {
          return sendJson(200, customOrderDetail)
        }
        return sendJson(404, { code: 'ORDER_NOT_FOUND' })
      }

      return sendJson(403, { code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
    }

    return sendJson(404, { code: 'NOT_FOUND', path: pathname })
  })

  return { server, state }
}

test('Item 481 E2E: Customer View rename, read-only Chat History + binary Range media, 3-way switcher, isolation, zero tracking & 3 2x screenshots', { timeout: 120_000 }, async () => {
  await mkdir(SCREENSHOT_DIR, { recursive: true })

  const medusaPort = await getFreePort()
  const webPort = await getFreePort()
  const adminPort = await getFreePort()
  const trackerPort = await getFreePort()

  const medusaOrigin = `http://127.0.0.1:${medusaPort}`
  const webOrigin = `http://127.0.0.1:${webPort}`
  const adminOrigin = `http://127.0.0.1:${adminPort}`
  const trackerOrigin = `http://127.0.0.1:${trackerPort}`

  const externalTrackerHits: string[] = []
  const externalTrackerServer = http.createServer((req, res) => {
    externalTrackerHits.push(req.url || '/')
    res.writeHead(200, { 'content-type': 'image/gif' })
    res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'))
  })
  await new Promise<void>(resolve =>
    externalTrackerServer.listen(trackerPort, '127.0.0.1', resolve)
  )

  const { server: mockMedusa, state } = createMockMedusa({
    externalTrackerOrigin: trackerOrigin,
  })
  await new Promise<void>(resolve => mockMedusa.listen(medusaPort, '127.0.0.1', resolve))

  let webProc: ChildProcess | null = null
  let adminProc: ChildProcess | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    const webNextBin = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    webProc = spawn(process.execPath, [webNextBin, 'start', '-H', '127.0.0.1', '-p', String(webPort)], {
      cwd: WEB_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: medusaOrigin,
        MEDUSA_PUBLISHABLE_KEY: 'pk_e2e_item445',
        STOREFRONT_PREVIEW_INTERNAL_SECRET: INTERNAL_SECRET,
        ALLOW_LOCAL_HTTP_AUTH_COOKIES: '1',
        STOREFRONT_PREVIEW_ALLOWED_PARENT_ORIGINS: adminOrigin,
        NEXT_PUBLIC_GA4_MEASUREMENT_ID: 'G-TEST445999',
        NEXT_PUBLIC_CLARITY_PROJECT_ID: 'clarity445ab',
        NEXT_PUBLIC_META_PIXEL_ID: '123456789012345',
      },
      stdio: 'pipe',
    })

    const adminNextBin = path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next')
    adminProc = spawn(
      process.execPath,
      [adminNextBin, 'start', '-H', '127.0.0.1', '-p', String(adminPort)],
      {
        cwd: ADMIN_ROOT,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          NEXT_PUBLIC_BASE_PATH: '/app',
          MEDUSA_BACKEND_URL: medusaOrigin,
          STAFF_CONSOLE_BFF_SECRET: STAFF_BFF_SECRET,
          STAFF_CONSOLE_ORIGIN: adminOrigin,
          STOREFRONT_URL: webOrigin,
          NEXT_PUBLIC_STOREFRONT_URL: webOrigin,
        },
        stdio: 'pipe',
      }
    )

    await Promise.all([
      waitForHttp(`${webOrigin}/account/preview-orders`),
      waitForHttp(`${adminOrigin}/app/login`),
    ])

    // Verify preview route response headers directly (no SMS seed cookie, no-store, no-referrer, noindex, frame-ancestors)
    const entryHeadRes = await fetch(`${webOrigin}/account/preview-orders`, { method: 'GET' })
    assert.equal(entryHeadRes.status, 200)
    assert.equal(entryHeadRes.headers.get('cache-control'), 'private, no-store')
    assert.equal(entryHeadRes.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(entryHeadRes.headers.get('x-robots-tag'), 'noindex, nofollow')
    const entryCsp = entryHeadRes.headers.get('content-security-policy') || ''
    assert.ok(
      entryCsp.includes(`frame-ancestors https://madmin.365d4u.com ${adminOrigin}`)
    )
    assert.ok(
      entryCsp.includes("img-src 'self' data: https://img.3654u.top https://img.365d4u.com https://img.365d4u.cn"),
      `Expected strict img-src with img.365d4u.cn in preview CSP, got: ${entryCsp}`
    )
    assert.ok(
      entryCsp.includes("media-src 'self' https://img.3654u.top https://img.365d4u.com https://img.365d4u.cn"),
      `Expected strict media-src with img.365d4u.cn in preview CSP, got: ${entryCsp}`
    )
    assert.equal(
      /\bhttps:\s|\bhttps:;|[*]/i.test(entryCsp),
      false,
      `Preview CSP must never contain wildcard https: or *, got: ${entryCsp}`
    )
    assert.equal(
      (entryHeadRes.headers.get('set-cookie') || '').includes('_d4u_sms_seed'),
      false,
      'Preview route must NEVER issue _d4u_sms_seed'
    )

    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      deviceScaleFactor: 2,
    })

    // Fulfill allowlisted Flow image host https://img.365d4u.cn/** AFTER Chromium CSP evaluation
    // so tests prove CSP allows img.365d4u.cn while rendering crisp local studio artwork offline.
    const flowImageRequests: string[] = []
    await context.route('https://img.365d4u.cn/**', async route => {
      const reqUrl = route.request().url()
      flowImageRequests.push(reqUrl)
      const isCad = reqUrl.includes('cad-')
      const isSketch = reqUrl.includes('sketch-')
      const isPendant = reqUrl.includes('medallion')
      const svg = buildFlowJewelrySvg(
        isCad
          ? {
              bg: '#F4F1EA',
              accent: '#B79759',
              ringColor: '#2B2B2B',
              label: '3D CAD Render',
              sublabel: '365D-2026-901 · BEZEL SPEC',
            }
          : isSketch
            ? {
                bg: '#F7F6F3',
                accent: '#826434',
                ringColor: '#4A4640',
                label: 'Atelier Sketch',
                sublabel: 'STAGE 1 · CONCEPT DRAFT',
              }
            : isPendant
              ? {
                  bg: '#FBF7F1',
                  accent: '#C9966E',
                  ringColor: '#B57B52',
                  label: '18K Rose Gold',
                  sublabel: '365D-2026-902 · PAVÉ MEDALLION',
                }
              : {
                  bg: '#F7F4EE',
                  accent: '#C9A96E',
                  ringColor: '#B79759',
                  label: '18K Yellow Gold',
                  sublabel: '365D-2026-901 · EMERALD CUT',
                }
      )
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml; charset=utf-8',
        body: svg,
      })
    })

    // Seed BOTH:
    // 1. Staff IAM cookie on Admin Console (/app)
    // 2. Real logged-in Customer A's 3 auth cookies on Storefront (/account) to prove 100% cookie isolation!
    const customerACookiesBefore = {
      d4u_cust_at: 'custA_access_jwt_unchanged_999',
      d4u_cust_rt: 'custA_refresh_token_unchanged_888',
      d4u_cust_did: 'custA_device_id_unchanged_777777',
    }
    await context.addCookies([
      {
        name: 'd4u_console_iam_sid',
        value: 'sid_e2e_staff_445',
        domain: '127.0.0.1',
        path: '/app',
        httpOnly: true,
        sameSite: 'Lax',
      },
      {
        name: 'd4u_cust_at',
        value: customerACookiesBefore.d4u_cust_at,
        domain: '127.0.0.1',
        path: '/account',
        httpOnly: true,
        sameSite: 'Lax',
      },
      {
        name: 'd4u_cust_rt',
        value: customerACookiesBefore.d4u_cust_rt,
        domain: '127.0.0.1',
        path: '/account',
        httpOnly: true,
        sameSite: 'Lax',
      },
      {
        name: 'd4u_cust_did',
        value: customerACookiesBefore.d4u_cust_did,
        domain: '127.0.0.1',
        path: '/account',
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])

    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    const previewTrafficUrls: string[] = []
    let trackPreviewTraffic = false
    let allowExpectedHttpErrors = false

    const page = await context.newPage()
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const text = msg.text()
        if (
          allowExpectedHttpErrors &&
          /Failed to load resource: the server responded with a status of (?:401|403|409|416)/.test(text)
        ) {
          return
        }
        consoleErrors.push(text)
      }
    })
    page.on('pageerror', err => pageErrors.push(err.message))
    page.on('request', req => {
      if (trackPreviewTraffic) {
        previewTrafficUrls.push(req.url())
      }
    })

    // Verify upgraded customers table, renamed 「前台客户视角」 button & search controls
    await page.goto(`${adminOrigin}/app/customers`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="customer-row-cus_elena"]')
    await page.waitForSelector('[data-testid="open-storefront-preview-cus_elena"]')

    assert.equal(
      (await page.locator('[data-testid="open-storefront-preview-cus_elena"]').innerText()).trim(),
      '前台客户视角'
    )
    assert.equal(
      (await page.locator('body').innerText()).includes('前台订单视角'),
      false,
      'Customers page must have zero leftover 前台订单视角 copy'
    )

    // Capture Screenshot #1: Admin Customers page with renamed 「前台客户视角」 buttons (2x)
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `${SCREENSHOT_PREFIX}-01-admin-customers-renamed.png`),
      fullPage: false,
    })

    assert.equal(
      await page.locator('[data-testid="customers-search-input"]').getAttribute('placeholder'),
      '搜索邮箱、姓名、电话、#订单号或 CO 单号'
    )
    assert.equal(
      (await page.locator('[data-testid="customer-order-count-cus_elena"]').innerText()).trim(),
      '3'
    )
    assert.equal(
      (await page.locator('[data-testid="customer-order-count-cus_guest_zero"]').innerText()).trim(),
      '0'
    )

    // Test upgraded searches: #20481 (URL-encoded %23), CO_2026_8812, formatted phone, clear button
    await page.fill('[data-testid="customers-search-input"]', '#20481')
    await page.press('[data-testid="customers-search-input"]', 'Enter')
    await page.waitForSelector('[data-testid="customer-row-cus_elena"]')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid^="customer-row-"]').length === 1
    )
    assert.ok(
      state.searchCalls.some(c => c.rawSearch.includes('%2320481')),
      'Expected #20481 to be encoded as %2320481 via URLSearchParams'
    )

    await page.fill('[data-testid="customers-search-input"]', 'CO_2026_8812')
    await page.press('[data-testid="customers-search-input"]', 'Enter')
    await page.waitForSelector('[data-testid="customer-row-cus_elena"]')

    await page.fill('[data-testid="customers-search-input"]', '+1 (929) 555-0188')
    await page.press('[data-testid="customers-search-input"]', 'Enter')
    await page.waitForSelector('[data-testid="customer-row-cus_elena"]')

    await page.click('[data-testid="customers-search-clear"]')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid^="customer-row-"]').length === 3
    )

    // 2. Open Storefront Orders Preview Modal for Customer B (Elena) while monitoring ALL network requests
    trackPreviewTraffic = true
    await page.click('[data-testid="open-storefront-preview-cus_elena"]')

    // Confirm 360° drawer did NOT open (stopPropagation worked!)
    assert.equal(await page.locator('[data-testid="customer-360-sheet"]').count(), 0)

    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]')
    await page.waitForSelector('[data-testid="storefront-preview-frame"]')

    // Ensure drawer title & iframe title reflect 「前台客户视角」, and code is NOT in iframe src
    assert.equal(
      (await page.locator('[data-testid="preview-dialog-title"]').innerText()).trim(),
      '前台客户视角'
    )
    const iframeSrc = await page.locator('[data-testid="storefront-preview-frame"]').getAttribute('src')
    assert.equal(iframeSrc, `${webOrigin}/account/preview-orders`)
    assert.equal(
      await page.locator('[data-testid="storefront-preview-frame"]').getAttribute('title'),
      '前台客户视角只读预览'
    )
    assert.equal(
      await page.locator('[data-testid="storefront-preview-frame"]').getAttribute('sandbox'),
      'allow-scripts allow-same-origin'
    )

    // Wait for iframe handshake -> exchange -> DEFAULT Flow Products view inside iframe!
    const frame = page.frameLocator('[data-testid="storefront-preview-frame"]')
    await frame.locator('[data-testid="studio-order-card-365D-2026-901"]').waitFor({ timeout: 15_000 })
    await frame.locator('[data-testid="studio-order-card-365D-2026-902"]').waitFor()
    await frame.locator('[data-testid="studio-order-card-365D-2026-903"]').waitFor()

    // Confirm real storefront chrome + AccountShell (with Products highlighted!) + Footer are present
    assert.equal(await frame.locator('[data-storefront-header]').count(), 1)
    assert.equal(await frame.locator('[data-testid="top-announcement-bar"]').count(), 1)
    assert.equal(await frame.locator('nav[aria-label="Account navigation"]').count(), 1)
    assert.equal(await frame.locator('footer[role="contentinfo"]').count(), 1)
    assert.equal(await frame.locator('[data-testid="preview-top-bar"]').count(), 0)
    assert.equal(await frame.locator('[data-testid="preview-standalone-pill"]').count(), 0)
    assert.equal(
      await frame
        .locator('nav[aria-label="Account navigation"] a', { hasText: 'Products' })
        .getAttribute('aria-current'),
      'page',
      'Sidebar Products tab must be highlighted on default Flow Products view'
    )

    // Confirm Admin top locator bar + 3-way switcher synced cleanly to /account/products
    await page.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="preview-switch-chat-history"]') as HTMLButtonElement | null
      return Boolean(btn && !btn.disabled)
    })
    assert.equal(
      (await page.locator('[data-testid="preview-storefront-url"]').innerText()).trim(),
      'https://www.365d4u.com/account/products'
    )
    assert.equal(
      (await page.locator('[data-testid="preview-page-label"]').innerText()).trim(),
      '个人中心 → Products（Flow 作品）'
    )
    assert.equal(
      await page.locator('[data-testid="preview-switch-products"]').getAttribute('aria-pressed'),
      'true'
    )
    assert.equal(
      await page.locator('[data-testid="preview-switch-orders"]').getAttribute('aria-pressed'),
      'false'
    )
    assert.equal(
      await page.locator('[data-testid="preview-switch-chat-history"]').getAttribute('aria-pressed'),
      'false'
    )

    const previewFrameUrl = page
      .frames()
      .find(f => f.url().includes('/account/preview-orders/'))
      ?.url()
    assert.ok(previewFrameUrl, 'Expected preview iframe to navigate to /account/preview-orders/<view_id>')
    const viewIdMatch = /\/account\/preview-orders\/([A-Za-z0-9_-]{43})/.exec(previewFrameUrl!)
    assert.ok(viewIdMatch, `Expected 43-char view_id in ${previewFrameUrl}`)
    const viewId = viewIdMatch![1]!

    // Verify 1280px desktop mode width, wait for img.365d4u.cn Flow thumbnails to render, and verify untrusted tracker cover was stripped
    const desktopWidth = await page
      .locator('[data-testid="preview-viewport-frame"]')
      .evaluate(el => Math.round(el.getBoundingClientRect().width))
    assert.equal(desktopWidth, 1280)

    const previewChildFrame = page
      .frames()
      .find(f => f.url().includes(`/account/preview-orders/${viewId}`))
    assert.ok(previewChildFrame, 'Expected active preview child frame')
    await previewChildFrame!.waitForFunction(
      () => {
        const flowImgs = Array.from(
          document.querySelectorAll('img[src^="https://img.365d4u.cn/"]')
        ) as HTMLImageElement[]
        return flowImgs.length >= 2 && flowImgs.every(img => img.complete && img.naturalWidth > 0)
      },
      { timeout: 10_000 }
    )
    assert.equal(
      await frame.locator('[data-testid="studio-order-card-365D-2026-903"] img').count(),
      0,
      'Untrusted external preview_url must be stripped from Flow list'
    )
    assert.deepEqual(externalTrackerHits, [])

    await previewChildFrame!
      .waitForFunction(
        () => {
          const logo = document.querySelector('[data-storefront-header] img') as HTMLImageElement | null
          return Boolean(logo && logo.complete && logo.naturalWidth > 0)
        },
        { timeout: 8_000 }
      )
      .catch(() => {})

    // 2A. One-click switch to Chat History from Admin top locator bar (ZERO iframe reload / re-exchange!)
    const exchangesBeforeChat = state.exchangeCount
    await page.click('[data-testid="preview-switch-chat-history"]')
    await frame.locator('[data-testid="account-chat-history"]').waitFor({ timeout: 15_000 })
    await frame.locator('[data-testid="chat-channels"]').waitFor({ timeout: 15_000 })
    assert.equal(
      state.exchangeCount,
      exchangesBeforeChat,
      'Switching to Chat History must NOT reload iframe or re-exchange preview code'
    )
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="preview-storefront-url"]')
          ?.textContent?.trim() === 'https://www.365d4u.com/account/chat-history'
    )
    assert.equal(
      (await page.locator('[data-testid="preview-page-label"]').innerText()).trim(),
      '个人中心 → Chat History（聊天记录）'
    )
    assert.equal(
      await page.locator('[data-testid="preview-switch-chat-history"]').getAttribute('aria-pressed'),
      'true'
    )
    assert.equal(
      await frame
        .locator('nav[aria-label="Account navigation"] a', { hasText: 'Chat History' })
        .getAttribute('aria-current'),
      'page'
    )
    // Verify all 6 channels, thread dropdown, read-only badge, bubbles, photo thumbnail, and video trigger rendered
    for (const ch of ['instagram', 'whatsapp', 'imessage', 'facebook', 'email', 'apple_messages']) {
      assert.equal(await frame.locator(`[data-testid="chat-channel-${ch}"]`).count(), 1)
    }
    assert.equal(await frame.locator('[data-testid="chat-thread-select"]').count(), 1)
    assert.equal(
      (await frame.locator('[data-testid="chat-readonly-indicator"]').innerText()).trim(),
      'Read only'
    )
    // Strictly read-only: zero text inputs or textareas inside chat history
    assert.equal(await frame.locator('[data-testid="account-chat-history"] input, [data-testid="account-chat-history"] textarea').count(), 0)

    const chatFrame = page
      .frames()
      .find(f => f.url().includes(`/account/preview-orders/${viewId}`))!
    // Scroll chat photo into view and wait for same-origin preview binary PNG to finish loading!
    await chatFrame.evaluate(() => {
      document.querySelector('[data-testid="chat-media-photo"]')?.scrollIntoView({ block: 'center' })
    })
    await chatFrame.waitForFunction(
      () => {
        const img = document.querySelector('[data-testid="chat-media-photo"]') as HTMLImageElement | null
        return Boolean(img && img.complete && img.naturalWidth > 0)
      },
      undefined,
      { timeout: 10_000 }
    )
    const chatPhotoSrc = await frame.locator('[data-testid="chat-media-photo"]').getAttribute('src')
    assert.ok(
      chatPhotoSrc?.startsWith(`/account/preview-orders/${viewId}/api/chat-history/media?key=`),
      `Chat photo MUST use view-scoped preview media proxy, got: ${chatPhotoSrc}`
    )
    assert.equal(chatPhotoSrc?.includes('/_next/image'), false)
    assert.equal(chatPhotoSrc?.includes('/account/api/chat-history'), false)

    // Keep Chat History heading, all 6 channels, thread selector & Read only visible at top,
    // and position transcript so full photo thumbnail, customer bubble, and video card all sit cleanly in frame.
    await chatFrame.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' })
      const box = document.querySelector('[data-testid="chat-transcript"]') as HTMLElement | null
      if (box) box.scrollTop = 136
    })
    await page.waitForTimeout(250)

    // Capture Screenshot #2: Drawer Chat History view (Products / All Orders / Chat History bar + 6 channels + bubbles + photo + video + Read only)
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `${SCREENSHOT_PREFIX}-02-drawer-chat-history-view.png`),
      fullPage: false,
    })

    // Test lightbox photo expand & close
    await frame.locator('[data-testid="chat-media-photo-btn"]').click()
    await frame.locator('[data-testid="chat-media-lightbox-img"]').waitFor({ timeout: 5_000 })
    const lightboxSrc = await frame.locator('[data-testid="chat-media-lightbox-img"]').getAttribute('src')
    assert.equal(lightboxSrc, chatPhotoSrc)
    await frame.locator('[data-testid="chat-media-lightbox-close"]').click()

    // Test video play trigger -> <video> mounts with view-scoped preview media proxy src & loads metadata!
    await frame.locator('[data-testid="chat-media-video-play"]').click()
    await frame.locator('[data-testid="chat-media-video"]').waitFor({ timeout: 5_000 })
    const videoSrc = await frame.locator('[data-testid="chat-media-video"]').getAttribute('src')
    assert.ok(
      videoSrc?.startsWith(`/account/preview-orders/${viewId}/api/chat-history/media?key=`),
      `Chat video MUST use view-scoped preview media proxy, got: ${videoSrc}`
    )

    // Directly inspect real HTTP headers & 206 Range streaming from the built Next.js BFF media route!
    allowExpectedHttpErrors = true
    const mediaHeaderCheck = await chatFrame.evaluate(async (vUrl: string) => {
      const fullRes = await fetch(vUrl)
      const fullBytes = (await fullRes.arrayBuffer()).byteLength
      const rangeRes = await fetch(vUrl, { headers: { Range: 'bytes=0-63' } })
      const rangeBytes = (await rangeRes.arrayBuffer()).byteLength
      const badRangeRes = await fetch(vUrl, { headers: { Range: 'bytes=0-10,20-30' } })
      const badRangeJson = await badRangeRes.json()
      return {
        fullStatus: fullRes.status,
        fullBytes,
        fullType: fullRes.headers.get('content-type'),
        fullCache: fullRes.headers.get('cache-control'),
        fullReferrer: fullRes.headers.get('referrer-policy'),
        fullNosniff: fullRes.headers.get('x-content-type-options'),
        fullCorp: fullRes.headers.get('cross-origin-resource-policy'),
        fullCsp: fullRes.headers.get('content-security-policy'),
        rangeStatus: rangeRes.status,
        rangeBytes,
        contentRange: rangeRes.headers.get('content-range'),
        acceptRanges: rangeRes.headers.get('accept-ranges'),
        badRangeStatus: badRangeRes.status,
        badRangeCode: badRangeJson.code,
      }
    }, videoSrc!)
    allowExpectedHttpErrors = false
    assert.equal(mediaHeaderCheck.fullStatus, 200)
    assert.equal(mediaHeaderCheck.fullBytes, SAMPLE_CHAT_VIDEO_MP4.length)
    assert.equal(mediaHeaderCheck.fullType, 'video/mp4')
    assert.equal(mediaHeaderCheck.fullCache, 'private, no-store')
    assert.equal(mediaHeaderCheck.fullReferrer, 'no-referrer')
    assert.equal(mediaHeaderCheck.fullNosniff, 'nosniff')
    assert.equal(mediaHeaderCheck.fullCorp, 'same-origin')
    assert.equal(
      mediaHeaderCheck.fullCsp,
      "default-src 'none'; media-src 'self'; sandbox"
    )
    assert.equal(mediaHeaderCheck.rangeStatus, 206)
    assert.equal(mediaHeaderCheck.rangeBytes, 64)
    assert.equal(mediaHeaderCheck.contentRange, `bytes 0-63/${SAMPLE_CHAT_VIDEO_MP4.length}`)
    assert.equal(mediaHeaderCheck.acceptRanges, 'bytes')
    assert.equal(mediaHeaderCheck.badRangeStatus, 416)
    assert.equal(mediaHeaderCheck.badRangeCode, 'INVALID_RANGE')

    // Test "Earlier messages" pagination prepends cleanly
    await frame.locator('[data-testid="chat-earlier-btn"]').click()
    await frame.locator('text=start a custom 18K emerald-cut ring in size 6.5').waitFor({ timeout: 10_000 })
    assert.equal(await frame.locator('[data-testid="chat-earlier-btn"]').count(), 0)

    // Test channel switch to WhatsApp clears old Instagram messages/media cleanly
    await frame.locator('[data-testid="chat-channel-whatsapp"]').click()
    await frame.locator('text=Confirmed shipping address for insured FedEx delivery on WhatsApp.').waitFor({ timeout: 10_000 })
    assert.equal(await frame.locator('[data-testid="chat-media-photo"]').count(), 0)
    assert.equal(await frame.locator('[data-testid="chat-media-video"]').count(), 0)

    // 2B. One-click switch back to Products from Admin top bar -> open 6-stage Studio Detail & capture Screenshot #3!
    const exchangesBeforeProductsReturn = state.exchangeCount
    await page.click('[data-testid="preview-switch-products"]')
    await frame.locator('[data-testid="studio-order-card-365D-2026-901"]').waitFor({ timeout: 15_000 })
    assert.equal(
      state.exchangeCount,
      exchangesBeforeProductsReturn,
      'Switching back to Products must NOT reload iframe or re-exchange preview code'
    )
    assert.equal(await frame.locator('[data-testid="account-chat-history"]').count(), 0)

    // Click into Flow 6-Stage Studio Detail & verify live locator bar sync + img.365d4u.cn galleries + untrusted media stripping
    await frame.locator('[data-testid="studio-order-card-365D-2026-901"]').click()
    await frame.locator('[data-testid="studio-order-detail"]').waitFor({ timeout: 15_000 })
    await frame.locator('[data-testid="studio-order-progress"]').waitFor()
    assert.equal(
      await frame
        .locator('nav[aria-label="Account navigation"] a', { hasText: 'Products' })
        .getAttribute('aria-current'),
      'page',
      'Sidebar Products tab must stay highlighted on Flow studio detail'
    )
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="preview-storefront-url"]')
          ?.textContent?.trim() ===
        'https://www.365d4u.com/account/custom-orders/studio/365D-2026-901'
    )
    assert.equal(
      (await page.locator('[data-testid="preview-page-label"]').innerText()).trim(),
      'Flow 作品六阶段详情'
    )
    assert.equal(
      await page.locator('[data-testid="preview-switch-products"]').getAttribute('aria-pressed'),
      'true'
    )

    // Scroll studio gallery into view so loading="lazy" images load, and verify all img.365d4u.cn studio preview & gallery images loaded while untrusted/query images were stripped
    const detailFrame = page
      .frames()
      .find(f => f.url().includes(`/account/preview-orders/${viewId}`))!
    await detailFrame.evaluate(() => {
      const imgs = document.querySelectorAll('img[src^="https://img.365d4u.cn/"]')
      imgs.forEach(el => el.scrollIntoView({ block: 'center' }))
    })
    await detailFrame.waitForFunction(
      () => {
        const imgs = Array.from(
          document.querySelectorAll('img[src^="https://img.365d4u.cn/"]')
        ) as HTMLImageElement[]
        return imgs.length >= 4 && imgs.every(img => img.complete && img.naturalWidth > 0)
      },
      undefined,
      { timeout: 10_000 }
    )
    // Scroll back to top so the back link, order title + cover image, 6-stage progress, and studio gallery appear cleanly unclipped
    await detailFrame.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' })
    })
    assert.equal(
      await frame
        .locator('img[src*="flow-sketch-tracker"], img[src*="query-blocked"], img[src*="tracker.evil"]')
        .count(),
      0,
      'Untrusted external and query-bearing Flow gallery URLs must be stripped'
    )
    assert.deepEqual(externalTrackerHits, [])
    await page.waitForTimeout(200)

    // Capture Screenshot #3: Same drawer switched back to Products showing real 6-stage progress (2x)
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `${SCREENSHOT_PREFIX}-03-drawer-products-switch.png`),
      fullPage: false,
    })

    // Return to Products list via real detail back link
    await frame.locator('[data-testid="studio-detail-back-products"]').click()
    await frame.locator('[data-testid="studio-order-card-365D-2026-901"]').waitFor({ timeout: 10_000 })
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="preview-storefront-url"]')
          ?.textContent?.trim() === 'https://www.365d4u.com/account/products'
    )

    // One-click switch to All Orders (Local) via Admin top bar WITHOUT reloading iframe or re-exchanging code!
    const exchangesBeforeSwitch = state.exchangeCount
    await page.click('[data-testid="preview-switch-orders"]')
    await frame.locator('[data-testid="order-card-CO-2026-8812"]').waitFor({ timeout: 15_000 })
    await frame.locator('[data-testid="order-card-#20481"]').waitFor()
    await frame.locator('[data-testid="order-card-INV-9021"]').waitFor()
    assert.equal(
      state.exchangeCount,
      exchangesBeforeSwitch,
      'One-click section switch must NOT reload iframe or re-exchange preview code'
    )
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="preview-storefront-url"]')
          ?.textContent?.trim() === 'https://www.365d4u.com/account/orders'
    )
    assert.equal(
      (await page.locator('[data-testid="preview-page-label"]').innerText()).trim(),
      '本地订单中心 → All Orders'
    )
    assert.equal(
      await page.locator('[data-testid="preview-switch-orders"]').getAttribute('aria-pressed'),
      'true'
    )
    assert.equal(
      await page.locator('[data-testid="preview-switch-products"]').getAttribute('aria-pressed'),
      'false'
    )
    const customCardDue = await frame
      .locator('[data-testid="order-card-CO-2026-8812"] [data-testid="order-amount-due"]')
      .innerText()
    assert.equal(customCardDue.trim(), '$1,500.00')

    // Clicking sidebar "Products" in AccountShellFrame is NOT intercepted in preview mode -> switches directly back to Products!
    await frame.locator('nav[aria-label="Account navigation"] a', { hasText: 'Products' }).click()
    await frame.locator('[data-testid="studio-order-card-365D-2026-901"]').waitFor({ timeout: 10_000 })
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="preview-storefront-url"]')
          ?.textContent?.trim() === 'https://www.365d4u.com/account/products'
    )

    // Clicking non-order AccountShell nav item (e.g. Overview) STILL stays in place with read-only cue
    await frame.locator('nav[aria-label="Account navigation"] a', { hasText: 'Overview' }).click()
    await frame.locator('[data-testid="preview-blocked-nav-cue"]').waitFor()

    // Switch back to All Orders via top bar and verify 393px <-> 1280px toggle without reload
    await page.click('[data-testid="preview-switch-orders"]')
    await frame.locator('[data-testid="order-card-CO-2026-8812"]').waitFor({ timeout: 10_000 })
    const exchangesBeforeToggle = state.exchangeCount
    await page.click('[data-testid="preview-viewport-mobile"]')
    await page.waitForTimeout(260)
    const mobileWidth = await page
      .locator('[data-testid="preview-viewport-frame"]')
      .evaluate(el => Math.round(el.getBoundingClientRect().width))
    assert.equal(mobileWidth, 393)
    assert.equal(
      state.exchangeCount,
      exchangesBeforeToggle,
      'Switching 1280px <-> 393px must NOT reload the iframe or re-exchange code'
    )

    // Switch back to Desktop and click Studio Progress -> local Custom Order Detail inside iframe
    await page.click('[data-testid="preview-viewport-desktop"]')
    await page.waitForTimeout(260)
    await frame
      .locator('[data-testid="order-card-CO-2026-8812"] button', { hasText: 'Studio Progress' })
      .click()
    await frame.locator('[data-testid="quote-confirmation-card"]').waitFor({ timeout: 10_000 })
    await frame.locator('[data-testid="preview-quote-readonly-notice"]').waitFor()
    await frame.locator('[data-testid="preview-artifact-readonly-art_cad_01"]').waitFor()
    await frame.locator('[data-testid="preview-payment-readonly-card"]').waitFor()
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="preview-storefront-url"]')
          ?.textContent?.trim() === 'https://www.365d4u.com/account/custom-orders/co_elena_8812'
    )
    assert.equal(
      (await frame.locator('[data-testid="preview-payable-balance"]').innerText()).trim(),
      '$1,500.00'
    )
    assert.equal(await frame.locator('[data-testid="confirm-quote-btn"]').isDisabled(), true)
    assert.equal(
      await frame
        .locator('img[src*="beacon-pixel"], img[src*="tracker.evil"], video[src*="untrusted"], video[src*="tracker.evil"]')
        .count(),
      0
    )
    assert.deepEqual(
      externalTrackerHits,
      [],
      `Modal preview triggered external media tracker requests: ${externalTrackerHits.join(', ')}`
    )

    // Navigate back to My Custom Orders via real link, verify pending_approvals_count banner & live locator sync
    await frame.locator('a', { hasText: 'Back to My Custom Orders' }).click()
    await frame.locator('text=18K Yellow Gold VVS Emerald-Cut Pendant').waitFor({ timeout: 10_000 })
    await frame.locator('text=Action requested:').waitFor()
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="preview-storefront-url"]')
          ?.textContent?.trim() === 'https://www.365d4u.com/account/custom-orders'
    )

    // Prove non-GET and non-allowlisted endpoints under /account/preview-orders/<view>/api/... return 403
    allowExpectedHttpErrors = true
    const forbiddenChecks = await page
      .frames()
      .find(f => f.url().includes(`/account/preview-orders/${viewId}`))!
      .evaluate(async (vId: string) => {
        const postOrders = await fetch(`/account/preview-orders/${vId}/api/order-center/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        const postStudio = await fetch(`/account/preview-orders/${vId}/api/studio-orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        const postChat = await fetch(`/account/preview-orders/${vId}/api/chat-history`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        const postActions = await fetch(
          `/account/preview-orders/${vId}/api/order-center/orders/ord_custom_8812/actions`,
          { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }
        )
        const getAuthSession = await fetch(`/account/preview-orders/${vId}/api/auth/session`)
        const headOrders = await fetch(`/account/preview-orders/${vId}/api/order-center/orders`, {
          method: 'HEAD',
        })
        return {
          postOrders: postOrders.status,
          postStudio: postStudio.status,
          postChat: postChat.status,
          postActions: postActions.status,
          getAuthSession: getAuthSession.status,
          headOrders: headOrders.status,
        }
      }, viewId)
    assert.deepEqual(forbiddenChecks, {
      postOrders: 403,
      postStudio: 403,
      postChat: 403,
      postActions: 403,
      getAuthSession: 403,
      headOrders: 403,
    })
    allowExpectedHttpErrors = false

    // Test "Open in New Tab": issues a fresh independent code, completes handshake, defaults to Flow Products
    const newTabTrafficUrls: string[] = []
    const issuedBeforeNewTab = state.issuedCodes.length
    const [newTab] = await Promise.all([
      context.waitForEvent('page'),
      page.click('[data-testid="preview-open-new-tab"]'),
    ])
    newTab.on('request', req => {
      newTabTrafficUrls.push(req.url())
    })
    await newTab.locator('[data-testid="studio-order-card-365D-2026-901"]').waitFor({ timeout: 15_000 })
    assert.equal(state.issuedCodes.length, issuedBeforeNewTab + 1, 'New tab must issue a fresh code')
    assert.notEqual(
      state.issuedCodes[state.issuedCodes.length - 1],
      state.issuedCodes[state.issuedCodes.length - 2],
      'New tab must NEVER reuse the modal code'
    )
    const openerCleared = await newTab.evaluate(() => window.opener === null)
    assert.equal(openerCleared, true, 'New tab must sever window.opener after handshake')
    await newTab.locator('[data-testid="preview-standalone-pill"]').waitFor()
    // Standalone tab sidebar Chat History link works cleanly without calling /account/api/chat-history*
    await newTab.locator('nav[aria-label="Account navigation"] a', { hasText: 'Chat History' }).click()
    await newTab.locator('[data-testid="chat-channels"]').waitFor({ timeout: 10_000 })
    await newTab.locator('nav[aria-label="Account navigation"] a', { hasText: 'Products' }).click()
    await newTab.locator('[data-testid="studio-order-card-365D-2026-901"]').click()
    await newTab.locator('[data-testid="studio-order-detail"]').waitFor({ timeout: 10_000 })
    assert.equal(
      await newTab
        .locator('img[src*="flow-sketch-tracker"], img[src*="query-blocked"], img[src*="tracker.evil"]')
        .count(),
      0
    )
    assert.deepEqual(externalTrackerHits, [])
    // Make only video fail. The transcript API and the separate drawer view remain valid.
    await newTab.locator('nav[aria-label="Account navigation"] a', { hasText: 'Chat History' }).click()
    await newTab.getByTestId('chat-transcript').waitFor()
    const chatReads = state.chatUpstreamHits
    const videoProbe = (status: number) => newTab.waitForResponse(response =>
      response.request().resourceType() === 'fetch' &&
      response.url().includes('/api/chat-history/media?key=') &&
      response.request().headers().range === 'bytes=0-0' && response.status() === status
    )
    state.videoError = 404
    await Promise.all([videoProbe(404), newTab.getByTestId('chat-media-video-play').click()])
    const retry = newTab.getByRole('button', { name: 'Retry video' })
    await retry.waitFor()
    assert.equal(await newTab.getByTestId('chat-transcript').count(), 1)
    assert.equal(await newTab.getByTestId('preview-session-expired').count(), 0)
    state.videoError = 401
    await Promise.all([videoProbe(401), retry.click()])
    await newTab.getByTestId('preview-session-expired').waitFor({ timeout: 10_000 })
    state.videoError = null
    assert.equal(await newTab.getByTestId('chat-transcript').count(), 0)
    assert.equal(await newTab.locator('[data-testid^="chat-media-"]').count(), 0)
    assert.equal(state.chatUpstreamHits, chatReads)
    assert.ok(newTab.url().endsWith('/chat-history'))
    assert.equal(await frame.locator('[data-testid="preview-back-all-orders"]').count(), 1)
    const newTabForbidden = newTabTrafficUrls.filter(
      u =>
        u.startsWith(trackerOrigin) ||
        u.includes('tracker.evil.invalid') ||
        /\/account\/api\/chat-history|\/store\/account\/chat-history/i.test(u)
    )
    assert.deepEqual(
      newTabForbidden,
      [],
      `New-tab preview requested forbidden media or customer chat endpoints: ${newTabForbidden.join(', ')}`
    )
    await newTab.close()

    // Test Expired Session Handling: force 401 -> iframe clears content & Admin modal shows clean retry state
    allowExpectedHttpErrors = true
    state.forcePreviewExpired = true
    await frame.locator('[data-testid="preview-back-all-orders"]').click()
    await page.waitForSelector('[data-testid="preview-expired-state"]', { timeout: 10_000 })
    assert.ok(
      (await page.locator('[data-testid="preview-expired-state"]').innerText()).includes(
        '预览已超时，请重新打开'
      )
    )
    state.forcePreviewExpired = false
    allowExpectedHttpErrors = false

    // Close modal cleanly
    await page.click('[data-testid="preview-close-btn"]')
    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]', {
      state: 'detached',
    })

    // 2B. Verify no-email customer (Sophia) renders safe missing_customer_email empty state on BOTH Products & Chat History with 0 upstream hits!
    const flowHitsBeforeGuest = state.flowUpstreamHits
    const chatHitsBeforeGuest = state.chatUpstreamHits
    await page.click('[data-testid="open-storefront-preview-cus_guest_zero"]')
    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]')
    const guestFrame = page.frameLocator('[data-testid="storefront-preview-frame"]')
    await guestFrame.locator('[data-testid="preview-products-missing-email"]').waitFor({ timeout: 15_000 })
    assert.equal(
      state.flowUpstreamHits,
      flowHitsBeforeGuest,
      'Missing-email customer must never query Flow upstream'
    )
    await page.click('[data-testid="preview-switch-chat-history"]')
    await guestFrame.locator('[data-testid="preview-chat-missing-email"]').waitFor({ timeout: 15_000 })
    assert.equal(
      state.chatUpstreamHits,
      chatHitsBeforeGuest,
      'Missing-email customer must never query Chat CRM upstream'
    )
    await page.click('[data-testid="preview-close-btn"]')
    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]', {
      state: 'detached',
    })

    // 2B2. Verify 409 CHAT_ACCOUNT_CONFLICT clearly warns and shows zero chat/media
    allowExpectedHttpErrors = true
    state.forceChatConflictCustomerId = 'cus_marcus'
    await page.click('[data-testid="open-storefront-preview-cus_marcus"]')
    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]')
    const conflictFrame = page.frameLocator('[data-testid="storefront-preview-frame"]')
    await page.waitForFunction(() => {
      const btn = document.querySelector('[data-testid="preview-switch-chat-history"]') as HTMLButtonElement | null
      return Boolean(btn && !btn.disabled)
    })
    await page.click('[data-testid="preview-switch-chat-history"]')
    await conflictFrame.locator('[data-testid="chat-error-alert"][data-error-code="CHAT_ACCOUNT_CONFLICT"]').waitFor({ timeout: 15_000 })
    assert.equal(await conflictFrame.locator('[data-testid="chat-transcript"]').count(), 0)
    state.forceChatConflictCustomerId = null
    allowExpectedHttpErrors = false
    await page.click('[data-testid="preview-close-btn"]')
    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]', {
      state: 'detached',
    })

    // 2C. Verify orders-only staff (no custom-orders grant -> allowed_studio_orders=false, allowed_chat_history=true):
    // falls back to All Orders, HIDES Products button, and STILL shows All Orders + Chat History!
    state.staffMode = 'orders_only'
    await page.goto(`${adminOrigin}/app/customers`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="open-storefront-preview-cus_elena"]')
    await page.click('[data-testid="open-storefront-preview-cus_elena"]')
    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]')
    const ordersOnlyFrame = page.frameLocator('[data-testid="storefront-preview-frame"]')
    await ordersOnlyFrame.locator('[data-testid="order-card-#20481"]').waitFor({ timeout: 15_000 })
    assert.equal(
      (await page.locator('[data-testid="preview-storefront-url"]').innerText()).trim(),
      'https://www.365d4u.com/account/orders'
    )
    assert.equal(
      await page.locator('[data-testid="preview-switch-products"]').count(),
      0,
      'Products button must be hidden when allowed_studio_orders is false'
    )
    assert.equal(await page.locator('[data-testid="preview-switch-orders"]').count(), 1)
    assert.equal(await page.locator('[data-testid="preview-switch-chat-history"]').count(), 1)
    await page.click('[data-testid="preview-close-btn"]')
    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]', {
      state: 'detached',
    })

    // 2D. Verify legacy/omitted allowed_chat_history hides Chat History in BOTH Admin top bar AND Web sidebar!
    state.staffMode = 'legacy_no_chat'
    await page.goto(`${adminOrigin}/app/customers`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="open-storefront-preview-cus_elena"]')
    await page.click('[data-testid="open-storefront-preview-cus_elena"]')
    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]')
    const legacyFrame = page.frameLocator('[data-testid="storefront-preview-frame"]')
    await legacyFrame.locator('[data-testid="studio-order-card-365D-2026-901"]').waitFor({ timeout: 15_000 })
    assert.equal(
      await page.locator('[data-testid="preview-switch-chat-history"]').count(),
      0,
      'Chat History button must be hidden when allowed_chat_history is omitted'
    )
    assert.equal(
      await legacyFrame.locator('nav[aria-label="Account navigation"] a', { hasText: 'Chat History' }).count(),
      0,
      'Web preview sidebar must hide Chat History when allowed_chat_history is omitted'
    )
    await page.click('[data-testid="preview-close-btn"]')
    await page.waitForSelector('[data-testid="storefront-orders-preview-dialog"]', {
      state: 'detached',
    })

    trackPreviewTraffic = false

    // Verify img.365d4u.cn images actually passed CSP and rendered during preview
    assert.ok(
      flowImageRequests.length >= 4,
      `Expected >=4 allowlisted img.365d4u.cn requests, got ${flowImageRequests.length}`
    )

    // 3. ZERO TRACKING, ZERO REAL CUSTOMER CHAT ENDPOINTS & COOKIE ISOLATION PROOF
    const forbiddenRequestMatches = previewTrafficUrls.filter(u =>
      u.startsWith(trackerOrigin) ||
      /tracker\.evil\.invalid|googletagmanager\.com|google-analytics\.com|connect\.facebook\.net|clarity\.ms|client\.crisp\.chat|\/shop\/api\/contact-channels|\/shop\/api\/sms-rotation|\/shop\/api\/runtime-config|\/shop\/api\/newsletter|\/account\/api\/auth\/session|\/account\/api\/profile|\/account\/api\/cart|\/account\/api\/wishlist|\/account\/api\/payment-requests|\/account\/api\/chat-history|\/store\/account\/chat-history|\/api\/tracking/i.test(
        u
      )
    )
    assert.deepEqual(
      forbiddenRequestMatches,
      [],
      `Preview triggered forbidden tracking/chat/auth/cart/external-media requests: ${forbiddenRequestMatches.join(', ')}`
    )
    assert.deepEqual(externalTrackerHits, [], 'External media tracker server must receive 0 hits')

    const allCookiesAfter = await context.cookies()
    const findWebCookie = (name: string) =>
      allCookiesAfter.find(c => c.name === name && c.domain === '127.0.0.1')

    // Customer A's 3 cookies MUST be 100% untouched!
    assert.equal(findWebCookie('d4u_cust_at')?.value, customerACookiesBefore.d4u_cust_at)
    assert.equal(findWebCookie('d4u_cust_rt')?.value, customerACookiesBefore.d4u_cust_rt)
    assert.equal(findWebCookie('d4u_cust_did')?.value, customerACookiesBefore.d4u_cust_did)
    // Preview cookie MUST be HttpOnly, SameSite=Strict, Path=/account/preview-orders/<viewId>
    const previewCookie = allCookiesAfter.find(
      c => c.name === 'd4u_orders_preview' && c.path === `/account/preview-orders/${viewId}`
    )
    assert.ok(previewCookie, 'Expected isolated HttpOnly preview cookie scoped to view_id')
    assert.equal(previewCookie!.httpOnly, true)
    assert.equal(previewCookie!.sameSite, 'Strict')
    assert.equal(findWebCookie('_d4u_sms_seed'), undefined, 'Preview must NEVER set _d4u_sms_seed')

    // 4. Test Staff WITHOUT Order Permissions: no button, muted —, 403 order-search notice
    state.staffMode = 'customers_only'
    await page.goto(`${adminOrigin}/app/customers`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="customer-row-cus_elena"]')
    assert.equal(await page.locator('[data-testid="open-storefront-preview-cus_elena"]').count(), 0)
    assert.equal(
      (await page.locator('[data-testid="customer-order-count-cus_elena"]').innerText()).trim(),
      '—'
    )
    allowExpectedHttpErrors = true
    await page.fill('[data-testid="customers-search-input"]', '#20481')
    await page.press('[data-testid="customers-search-input"]', 'Enter')
    await page.waitForSelector('[data-testid="customers-order-search-no-permission"]')
    allowExpectedHttpErrors = false

    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`)
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)

    await context.close()
  } finally {
    await browser.close()
    for (const proc of [webProc, adminProc]) {
      if (proc && !proc.killed) {
        proc.kill('SIGTERM')
      }
    }
    await new Promise<void>(resolve => mockMedusa.close(() => resolve()))
    await new Promise<void>(resolve => externalTrackerServer.close(() => resolve()))
  }
})
