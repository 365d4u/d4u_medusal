import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, request, type Server } from 'node:http'
import { join, resolve } from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { chromium, type Browser, type Page } from 'playwright'
import {
  paymentTargetId as contractPaymentTargetId,
  assertPaymentCardItem,
} from '../../../packages/contracts/src/combined-payment.ts'
import {
  clearCapturedReviewLock,
  clearShippingConflictLock,
  describeStoreError,
  formatPaymentCardItemKind,
  formatShippingFeeBillBadge,
  formatShippingMethodTransition,
  isCapturedNeedsReviewIntent,
  isShippingFeeBillItem,
  isShippingUpgrade,
  paymentTargetId,
  readCapturedReviewLock,
  readShippingConflictLock,
  resolvePaymentCardItemReference,
  resolvePaymentCardItemTitle,
  runStatelessReturnCheck,
  saveCapturedReviewLock,
  saveShippingConflictLock,
  shouldClearCardAttemptOnConflict,
  StoreApiError,
  type PaymentCardReceipt,
  type PublicCustomOrderCardItem,
  type PublicPaymentCard,
  type PublicShippingFeeBillCardItem,
  type StorageLike,
} from '../src/lib/store-api.ts'

const WEB_ROOT = resolve(import.meta.dirname, '..')
const HOST = '127.0.0.1'
const SHOP_HOST = 'shop.example.test'

const INVOICE_TOKEN = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const INVOICE_PATH = `/pay/${INVOICE_TOKEN}`
const LEGACY_INVOICE_KEY = 'mo_1a2b3c4'

const STANDALONE_SHIPPING_TOKEN = 'tok_item282_shipping_only_0001'
const MIXED_CARD_TOKEN = 'tok_item282_mixed_bundle_0002'
const NOT_PAYABLE_MANDATORY_TOKEN = 'tok_item282_not_payable_mand_0003'
const NOT_PAYABLE_OPTIONAL_TOKEN = 'tok_item282_not_payable_opt_0004'
const UNALLOCATED_409_TOKEN = 'tok_item282_unalloc_409_0005'
const UNALLOCATED_201_TOKEN = 'tok_item282_unalloc_201_0006'
const UNALLOCATED_RETURN_TOKEN = 'tok_item282_unalloc_ret_0007'
const OVERFLOW_MOBILE_TOKEN = 'tok_item282_mobile_375_0008'
const REFUND_UNLOCK_TOKEN = 'tok_item282_refund_unlock_0009'
const NONBLOCKING_RETURN_TOKEN = 'tok_item282_nonblocking_0010'

// Strictly match backend regex /^rt_[A-Za-z0-9_-]{43}$/ (43 chars after rt_)
const BACKEND_RETURN_REF_REGEX = /^rt_[A-Za-z0-9_-]{43}$/
const RETURN_REF_STANDALONE =
  'rt_item282standalone00000000000000000000000001'
const RETURN_REF_MIXED =
  'rt_item282mixed0000000000000000000000000000002'
const RETURN_REF_UNALLOCATED =
  'rt_item282unallocated0000000000000000000000003'
const RETURN_REF_FAILED_REAL =
  'rt_item282failedreal00000000000000000000000004'
const RETURN_REF_MOBILE =
  'rt_item282mobile000000000000000000000000000005'
const RETURN_REF_UNALLOC_200 =
  'rt_item282unalloc20000000000000000000000000006'

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v)
    },
    removeItem: (k) => {
      map.delete(k)
    },
  }
}

const SAMPLE_CUSTOM_ITEM: PublicCustomOrderCardItem = {
  item_type: 'custom_order',
  target_type: 'custom_order',
  item_kind: 'active_order_balance',
  custom_order_id: 'co_item282_ring_01',
  custom_order_no: 'CO-2026-8841',
  label: '2.5ct Emerald-Cut Platinum Solitaire Ring (Final Balance)',
  amount_cents: 145000,
  suggested_amount_cents: 145000,
  allow_customer_deselect: true,
  allow_amount_edit: false,
}

const SAMPLE_SHIPPING_UPGRADE_ITEM: PublicShippingFeeBillCardItem = {
  item_type: 'shipping_fee_bill',
  target_type: 'shipping_fee_bill',
  item_kind: 'shipping_fee_bill',
  shipping_fee_bill_id: 'shp_item282_bill_01',
  bill_no: 'SHP-20261217-A1B2C3D4E5F6',
  source_order_type: 'custom_order',
  source_order_id: 'co_item282_ring_01',
  source_order_no: 'CO-2026-8841',
  original_shipping_method: 'Standard Insured Courier',
  requested_shipping_method: 'FedEx Priority Overnight Insured',
  label: 'Shipping · FedEx Priority Overnight Insured',
  amount_cents: 6500,
  suggested_amount_cents: 6500,
  allow_customer_deselect: true,
  allow_amount_edit: false,
}

const SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM: PublicShippingFeeBillCardItem = {
  item_type: 'shipping_fee_bill',
  target_type: 'shipping_fee_bill',
  item_kind: 'shipping_fee_bill',
  shipping_fee_bill_id: 'shp_item282_legacy_02',
  bill_no: 'SHP-20261217-998877665544',
  source_order_type: 'legacy_order',
  source_order_id: null,
  source_order_no: 'WC-10942',
  original_shipping_method: null,
  requested_shipping_method: 'DHL Express Insured',
  label: 'Shipping · DHL Express Insured',
  amount_cents: 4500,
  suggested_amount_cents: 4500,
  allow_customer_deselect: false,
  allow_amount_edit: false,
}

describe('Item 282 · Unit contracts, helpers & brand guardrails', () => {
  it('uses backend-valid 43-char rt_ return references and aligns paymentTargetId, shipping badges, and transitions with @d4u/contracts', () => {
    for (const ref of [
      RETURN_REF_STANDALONE,
      RETURN_REF_MIXED,
      RETURN_REF_UNALLOCATED,
      RETURN_REF_FAILED_REAL,
      RETURN_REF_MOBILE,
    ]) {
      assert.match(ref, BACKEND_RETURN_REF_REGEX)
    }

    const legacyCustomItem: PublicCustomOrderCardItem = {
      // item_type intentionally omitted for backward compatibility
      target_type: 'custom_order',
      item_kind: 'active_order_installment',
      custom_order_id: 'co_legacy_no_type',
      custom_order_no: 'CO-2026-0009',
      label: '18K Gold Pavé Band',
      amount_cents: 50000,
      suggested_amount_cents: 50000,
      allow_customer_deselect: true,
      allow_amount_edit: false,
    }

    assert.equal(isShippingFeeBillItem(legacyCustomItem), false)
    assert.equal(isShippingFeeBillItem(SAMPLE_CUSTOM_ITEM), false)
    assert.equal(isShippingFeeBillItem(SAMPLE_SHIPPING_UPGRADE_ITEM), true)

    assert.equal(paymentTargetId(legacyCustomItem), 'co_legacy_no_type')
    assert.equal(
      paymentTargetId(SAMPLE_CUSTOM_ITEM),
      contractPaymentTargetId(assertPaymentCardItem(SAMPLE_CUSTOM_ITEM))
    )
    assert.equal(
      paymentTargetId(SAMPLE_SHIPPING_UPGRADE_ITEM),
      contractPaymentTargetId(assertPaymentCardItem(SAMPLE_SHIPPING_UPGRADE_ITEM))
    )
    assert.equal(
      paymentTargetId(SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM),
      'shp_item282_legacy_02'
    )

    assert.equal(isShippingUpgrade(SAMPLE_SHIPPING_UPGRADE_ITEM), true)
    assert.equal(
      formatShippingFeeBillBadge(SAMPLE_SHIPPING_UPGRADE_ITEM),
      'Logistics Upgrade'
    )
    assert.equal(
      formatShippingMethodTransition(SAMPLE_SHIPPING_UPGRADE_ITEM),
      'Standard Insured Courier → FedEx Priority Overnight Insured'
    )

    assert.equal(isShippingUpgrade(SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM), false)
    assert.equal(
      formatShippingFeeBillBadge(SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM),
      'Shipping Fee'
    )
    assert.equal(
      formatShippingMethodTransition(SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM),
      'DHL Express Insured'
    )

    assert.equal(
      resolvePaymentCardItemReference(SAMPLE_SHIPPING_UPGRADE_ITEM),
      'SHP-20261217-A1B2C3D4E5F6'
    )
    assert.equal(
      resolvePaymentCardItemReference(SAMPLE_CUSTOM_ITEM),
      'CO-2026-8841'
    )
    assert.equal(formatPaymentCardItemKind('shipping_fee_bill'), 'Shipping Fee')
    assert.equal(
      resolvePaymentCardItemTitle({
        ...SAMPLE_SHIPPING_UPGRADE_ITEM,
        label: '   ',
      }),
      'Logistics Upgrade · FedEx Priority Overnight Insured'
    )
  })

  it('persists captured-needs-review locks with intent_id matching, shipping-bill conflict locks, and preserves idempotency on UNALLOCATED_NEEDS_REFUND / failed return', async () => {
    const storage = createMemoryStorage()
    saveCapturedReviewLock(
      UNALLOCATED_409_TOKEN,
      {
        message: 'Captured — do not pay again.',
        reference: 'CC-282-UNALLOC',
        intent_id: 'pi_intent_A',
        created_at: '2026-12-17T10:00:00.000Z',
      },
      storage
    )
    const loadedLock = readCapturedReviewLock(UNALLOCATED_409_TOKEN, storage)
    assert.equal(loadedLock?.reference, 'CC-282-UNALLOC')
    assert.equal(loadedLock?.intent_id, 'pi_intent_A')
    // Clearing with a different intentId must NOT clear the lock
    clearCapturedReviewLock(UNALLOCATED_409_TOKEN, storage, {
      intentId: 'pi_other',
    })
    assert.ok(readCapturedReviewLock(UNALLOCATED_409_TOKEN, storage))
    // Clearing with the matching intentId DOES clear the lock
    clearCapturedReviewLock(UNALLOCATED_409_TOKEN, storage, {
      intentId: 'pi_intent_A',
    })
    assert.equal(readCapturedReviewLock(UNALLOCATED_409_TOKEN, storage), null)

    saveShippingConflictLock(
      NOT_PAYABLE_MANDATORY_TOKEN,
      {
        conflictedShippingIds: ['shp_b', 'shp_a', 'shp_b'],
        created_at: '2026-12-17T10:00:00.000Z',
      },
      storage
    )
    assert.deepEqual(
      readShippingConflictLock(NOT_PAYABLE_MANDATORY_TOKEN, storage)
        ?.conflictedShippingIds,
      ['shp_a', 'shp_b']
    )
    clearShippingConflictLock(NOT_PAYABLE_MANDATORY_TOKEN, storage)
    assert.equal(
      readShippingConflictLock(NOT_PAYABLE_MANDATORY_TOKEN, storage),
      null
    )

    assert.equal(
      isCapturedNeedsReviewIntent({ status: 'unallocated_needs_refund' }),
      true
    )
    assert.equal(
      isCapturedNeedsReviewIntent({
        status: 'captured_pending_allocation',
        failure_code: 'SHIPPING_BILL_NOT_PAYABLE',
      }),
      true
    )
    assert.equal(isCapturedNeedsReviewIntent({ status: 'settled' }), false)

    const notPayableErr = new StoreApiError(
      409,
      'SHIPPING_BILL_NOT_PAYABLE',
      'Shipping bill is unavailable for this card'
    )
    assert.equal(shouldClearCardAttemptOnConflict(notPayableErr), true)
    assert.equal(
      describeStoreError(notPayableErr),
      'This shipping fee bill is no longer payable — it may have already been settled or updated.'
    )

    const unallocatedErr = new StoreApiError(
      409,
      'UNALLOCATED_NEEDS_REFUND',
      'Payment was captured and requires refund review'
    )
    assert.equal(shouldClearCardAttemptOnConflict(unallocatedErr), false)
    const unallocatedCopy = describeStoreError(unallocatedErr, {
      phase: 'capture',
    })
    assert.match(unallocatedCopy, /captured/i)
    assert.match(unallocatedCopy, /do not submit another payment/i)
    assert.match(unallocatedCopy, /support@365d4u\.com/i)

    // 409 UNALLOCATED_NEEDS_REFUND -> unallocated with cleanupLocal: false
    const outcome409 = await runStatelessReturnCheck(
      { returnRef: RETURN_REF_UNALLOCATED },
      {
        confirmFn: async () => {
          throw unallocatedErr
        },
      }
    )
    assert.equal(outcome409.kind, 'unallocated')
    if (outcome409.kind === 'unallocated') {
      assert.equal(outcome409.cleanupLocal, false)
      assert.match(outcome409.message, /support@365d4u\.com/i)
    }

    // 200 status='unallocated_needs_refund' -> unallocated with cleanupLocal: false
    const outcome200Unalloc = await runStatelessReturnCheck(
      { returnRef: RETURN_REF_UNALLOCATED },
      {
        confirmFn: async () => ({ status: 'unallocated_needs_refund' }),
      }
    )
    assert.equal(outcome200Unalloc.kind, 'unallocated')
    if (outcome200Unalloc.kind === 'unallocated') {
      assert.equal(outcome200Unalloc.cleanupLocal, false)
    }

    // 200 status='failed' with failure_code='SHIPPING_BILL_NOT_PAYABLE' -> unallocated
    const outcome200FailedBill = await runStatelessReturnCheck(
      { returnRef: RETURN_REF_UNALLOCATED },
      {
        confirmFn: async () => ({
          status: 'failed',
          failure_code: 'SHIPPING_BILL_NOT_PAYABLE',
        }),
      }
    )
    assert.equal(outcome200FailedBill.kind, 'unallocated')
    if (outcome200FailedBill.kind === 'unallocated') {
      assert.equal(outcome200FailedBill.cleanupLocal, false)
    }

    // Real backend 200 status='failed' -> failed with cleanupLocal: false (never clears idempotency)
    const outcome200Failed = await runStatelessReturnCheck(
      { returnRef: RETURN_REF_FAILED_REAL },
      {
        confirmFn: async () => ({ status: 'failed' }),
      }
    )
    assert.equal(outcome200Failed.kind, 'failed')
    if (outcome200Failed.kind === 'failed') {
      assert.equal(outcome200Failed.cleanupLocal, false)
    }
  })

  it('enforces zero backdrop-blur / backdrop-filter and removes internal jargon across modified checkout files', () => {
    for (const relPath of [
      'src/lib/store-api.ts',
      'src/components/CardCheckoutClient.tsx',
      'src/components/PaymentReturnClient.tsx',
      'src/components/ComplianceAssurance.tsx',
    ]) {
      const content = readFileSync(join(WEB_ROOT, relPath), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(content),
        false,
        `${relPath} must not contain backdrop-blur or backdrop-filter`
      )
      assert.equal(
        /payment card snapshot|Unallocated Charge/i.test(content),
        false,
        `${relPath} must not expose internal jargon to customers`
      )
    }
  })
})

async function listen(server: Server) {
  server.listen(0, HOST)
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return address.port
}

interface MockState {
  cards: Map<string, PublicPaymentCard>
  cardGetGates: Map<string, Promise<void>>
  intentCalls: Array<{ token: string; body: Record<string, unknown> }>
  captureCalls: Array<{ token: string; intentId: string }>
  intentReplies: Map<string, { status: number; body: Record<string, unknown> }>
  captureReplies: Map<string, { status: number; body: Record<string, unknown> }>
  returnReplies: Map<string, { status: number; body: Record<string, unknown> }>
  invoiceCalls: Array<{ path: string; body: Record<string, unknown> }>
  invoiceStatus: 'unpaid' | 'paid'
}

describe('Item 282 · Real Next.js + Playwright Chromium E2E (/pay/[token], /pay/return, /pay/inv_..., /payit)', () => {
  const state: MockState = {
    cards: new Map(),
    cardGetGates: new Map(),
    intentCalls: [],
    captureCalls: [],
    intentReplies: new Map(),
    captureReplies: new Map(),
    returnReplies: new Map(),
    invoiceCalls: [],
    invoiceStatus: 'unpaid',
  }

  const medusa = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Accept, x-publishable-api-key, x-invoice-key'
    )
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }

    const url = new URL(req.url ?? '/', `http://${HOST}`)
    let raw = ''
    for await (const chunk of req) raw += chunk
    const parsedBody = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}

    // 1. Legacy /payit/:number/:key upstream lookup
    if (
      url.pathname === '/store/invoices/200005' &&
      req.method === 'GET' &&
      req.headers['x-invoice-key'] === LEGACY_INVOICE_KEY
    ) {
      res.end(JSON.stringify({ invoice: { payment_path: INVOICE_PATH } }))
      return
    }

    // 2. Manual invoice by-token endpoints (/pay/inv_...)
    const invoicePrefix = `/store/invoices/by-token/${INVOICE_TOKEN}`
    if (url.pathname.startsWith(invoicePrefix)) {
      const suffix = url.pathname.slice(invoicePrefix.length) || 'GET'
      state.invoiceCalls.push({ path: suffix, body: parsedBody })
      const invoiceView = {
        display_id: 200005,
        id: 'order_inv_282',
        status: state.invoiceStatus,
        payment_path: INVOICE_PATH,
        amount: 120.5,
        currency_code: 'usd',
        email: 'invoice-buyer@example.test',
        shipping_address: {
          first_name: 'Clara',
          last_name: 'Vance',
          address_1: '100 Fifth Ave',
          address_2: '',
          city: 'New York',
          province: 'NY',
          country_code: 'us',
          postal_code: '10011',
          phone: '5550199',
        },
        billing_address: {
          first_name: 'Clara',
          last_name: 'Vance',
          address_1: '100 Fifth Ave',
          address_2: '',
          city: 'New York',
          province: 'NY',
          country_code: 'us',
          postal_code: '10011',
          phone: '5550199',
        },
        items: [
          { title: 'Custom Engraving Adjustment', quantity: 1, unit_price: 120.5 },
        ],
        payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
        ocean_allowed: true,
        payment_methods: [
          { id: 'pp_paypal_paypal', enabled: true, label: 'PayPal' },
          {
            id: 'pp_oceanpayment_oceanpayment',
            enabled: true,
            label: 'Credit Card',
          },
        ],
      }
      res.end(JSON.stringify({ invoice: invoiceView }))
      return
    }

    // 3. Stateless card return confirmation
    if (
      url.pathname === '/store/payment-cards/returns/confirm' &&
      req.method === 'POST'
    ) {
      const ref = String(parsedBody.return_ref ?? '')
      if (!BACKEND_RETURN_REF_REGEX.test(ref)) {
        res.writeHead(404).end(
          JSON.stringify({ code: 'NOT_FOUND', message: 'Invalid return ref format' })
        )
        return
      }
      const reply = state.returnReplies.get(ref)
      if (reply) {
        res.writeHead(reply.status).end(JSON.stringify(reply.body))
        return
      }
      res
        .writeHead(404)
        .end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }))
      return
    }

    // 4. Direct card intent capture (/store/payment-cards/:token/payment-intents/:intentId/capture)
    const captureMatch = url.pathname.match(
      /^\/store\/payment-cards\/([^/]+)\/payment-intents\/([^/]+)\/capture$/
    )
    if (captureMatch && req.method === 'POST') {
      const token = decodeURIComponent(captureMatch[1])
      const intentId = decodeURIComponent(captureMatch[2])
      state.captureCalls.push({ token, intentId })
      const key = `${token}:${intentId}`
      const reply = state.captureReplies.get(key)
      if (reply) {
        res.writeHead(reply.status).end(JSON.stringify(reply.body))
        return
      }
      res
        .writeHead(409)
        .end(JSON.stringify({ code: 'PAYMENT_CONFLICT', message: 'Not capturable' }))
      return
    }

    // 5. Payment card GET & POST payment-intents
    const intentMatch = url.pathname.match(
      /^\/store\/payment-cards\/([^/]+)\/payment-intents$/
    )
    if (intentMatch && req.method === 'POST') {
      const token = decodeURIComponent(intentMatch[1])
      state.intentCalls.push({ token, body: parsedBody })
      const reply = state.intentReplies.get(token)
      if (reply) {
        res.writeHead(reply.status).end(JSON.stringify(reply.body))
        return
      }
    }

    const cardMatch = url.pathname.match(/^\/store\/payment-cards\/([^/]+)$/)
    if (cardMatch && req.method === 'GET') {
      const token = decodeURIComponent(cardMatch[1])
      const gate = state.cardGetGates.get(token)
      if (gate) {
        await gate
      }
      const card = state.cards.get(token)
      if (card) {
        res.end(JSON.stringify(card))
        return
      }
    }

    res
      .writeHead(404)
      .end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }))
  })

  let next: ChildProcess | undefined
  let workspace: string | undefined
  let port = 0
  let origin = ''
  let browser: Browser
  let page: Page
  const pageErrors: string[] = []

  before(async () => {
    const backendUrl = `http://${HOST}:${await listen(medusa)}`
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      TRUST_CF_CONNECTING_IP: 'false',
      APP_ORIGIN: `https://${SHOP_HOST}`,
      NEXT_PUBLIC_SITE_URL: `https://${SHOP_HOST}`,
      MEDUSA_BACKEND_URL: backendUrl,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: backendUrl,
      MEDUSA_PUBLISHABLE_KEY: 'pk_item282_test',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_item282_test',
    }
    const cli = join(WEB_ROOT, 'node_modules/next/dist/bin/next')
    let cwd = WEB_ROOT
    if (process.env.ITEM282_USE_BUILD !== '1') {
      workspace = await mkdtemp(join(WEB_ROOT, '.item282-'))
      cwd = join(workspace, 'apps/web')
      await mkdir(cwd, { recursive: true })
      await symlink(
        resolve(WEB_ROOT, '../../packages'),
        join(workspace, 'packages'),
        'dir'
      )
      for (const file of [
        'src',
        'public',
        'package.json',
        'next.config.ts',
        'postcss.config.mjs',
        'tsconfig.json',
      ]) {
        await cp(join(WEB_ROOT, file), join(cwd, file), { recursive: true })
      }
      const build = spawn(process.execPath, [cli, 'build'], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let buildOutput = ''
      for (const stream of [build.stdout, build.stderr]) {
        stream.on('data', (chunk) => {
          buildOutput += chunk
        })
      }
      assert.equal((await once(build, 'close'))[0], 0, buildOutput.slice(-4000))
    }

    const probe = createServer()
    port = await listen(probe)
    origin = `http://${HOST}:${port}`
    await new Promise<void>((resolveClose) => probe.close(() => resolveClose()))

    // Use the actual loopback origin for same-origin payment mutations.
    env.APP_ORIGIN = origin
    env.ALLOW_LOCAL_HTTP_AUTH_COOKIES = '1'
    const server = spawn(
      process.execPath,
      [cli, 'start', '-H', HOST, '-p', String(port)],
      { cwd, env }
    )
    next = server
    await new Promise<void>((resolveReady, rejectReady) => {
      let output = ''
      const timeout = setTimeout(() => rejectReady(new Error(output)), 20000)
      server.once('exit', () => {
        clearTimeout(timeout)
        rejectReady(new Error(output))
      })
      server.once('error', rejectReady)
      server.stderr!.on('data', (data) => {
        output += data
      })
      server.stdout!.on('data', (data) => {
        output += data
        if (output.includes('Ready in')) {
          clearTimeout(timeout)
          resolveReady()
        }
      })
    })
    browser = await chromium.launch()
  })

  after(async () => {
    await browser?.close()
    if (next?.pid && next.exitCode == null && next.signalCode == null) {
      const stopped = once(next, 'exit')
      next.kill('SIGTERM')
      const force = setTimeout(() => next?.kill('SIGKILL'), 5000)
      await stopped
      clearTimeout(force)
    }
    medusa.closeAllConnections()
    medusa.close()
    if (workspace) await rm(workspace, { recursive: true, force: true })
  })

  beforeEach(async () => {
    state.cards.clear()
    state.cardGetGates.clear()
    state.intentCalls.length = 0
    state.captureCalls.length = 0
    state.intentReplies.clear()
    state.captureReplies.clear()
    state.returnReplies.clear()
    state.invoiceCalls.length = 0
    state.invoiceStatus = 'unpaid'
    pageErrors.length = 0

    page = await browser.newPage({
      baseURL: origin,
      viewport: { width: 1440, height: 960 },
      deviceScaleFactor: 2,
    })
    page.setDefaultTimeout(8000)
    page.on('pageerror', (err) => pageErrors.push(err.message))
  })

  afterEach(async () => {
    await page?.close()
    assert.deepEqual(pageErrors, [])
  })

  async function fillValidCardContact(
    targetPage: Page,
    overrides?: Partial<{
      email: string
      country: string
      firstName: string
      lastName: string
      address1: string
      city: string
      province: string
      postalCode: string
      phone: string
    }>
  ) {
    const opts = {
      email: 'evelyn@example.com',
      country: 'US',
      firstName: 'Evelyn',
      lastName: 'Sterling',
      address1: '725 Fifth Avenue',
      city: 'New York',
      province: 'NY',
      postalCode: '10022',
      phone: '+12125550194',
      ...overrides,
    }
    await targetPage.fill('#card-email', opts.email)
    await targetPage.selectOption('#card-shipping-country', opts.country)
    await targetPage.fill('#card-shipping-first-name', opts.firstName)
    await targetPage.fill('#card-shipping-last-name', opts.lastName)
    await targetPage.fill('#card-shipping-address-1', opts.address1)
    await targetPage.fill('#card-shipping-city', opts.city)
    if (opts.country === 'US' || opts.country === 'CA') {
      await targetPage.selectOption('#card-shipping-province', opts.province)
    } else if (opts.province) {
      await targetPage.fill('#card-shipping-province', opts.province)
    }
    await targetPage.fill('#card-shipping-postal-code', opts.postalCode)
    await targetPage.fill('#card-shipping-phone', opts.phone)
  }

  it('completes a standalone shipping-fee payment card checkout and renders paid return & card receipts', async () => {
    const receipt: PaymentCardReceipt = {
      amount_cents: 4500,
      currency_code: 'usd',
      payment_method: 'paypal_ppcp',
      masked_customer_email: 'c***@example.com',
      paid_at: '2026-12-17T10:15:00.000Z',
      items: [
        {
          item_type: 'shipping_fee_bill',
          shipping_fee_bill_id:
            SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.shipping_fee_bill_id,
          bill_no: SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.bill_no,
          source_order_type: 'legacy_order',
          source_order_id: null,
          source_order_no: 'WC-10942',
          original_shipping_method: null,
          requested_shipping_method: 'DHL Express Insured',
          order_no: SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.bill_no,
          title: 'Shipping · DHL Express Insured',
          amount_cents: 4500,
        },
      ],
    }

    const openCard: PublicPaymentCard = {
      card_no: 'CC-282-SHIP-ONLY',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'c***@example.com',
      currency_code: 'usd',
      total_amount_cents: 4500,
      suggested_total_cents: 4500,
      expires_at: '2099-12-31T00:00:00.000Z',
      ocean_over_limit: false,
      ocean_exempt: false,
      items: [SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM],
      receipt: null,
    }
    state.cards.set(STANDALONE_SHIPPING_TOKEN, openCard)
    state.intentReplies.set(STANDALONE_SHIPPING_TOKEN, {
      status: 201,
      body: {
        id: 'pi_ship_only_1',
        intent_no: 'd4u_ci_ship_only_1',
        return_ref: RETURN_REF_STANDALONE,
        status: 'settled',
        amount_cents: 4500,
        currency_code: 'usd',
        payment_provider: 'paypal_ppcp',
        expires_at: '2099-12-31T00:00:00.000Z',
      },
    })
    state.returnReplies.set(RETURN_REF_STANDALONE, {
      status: 200,
      body: { status: 'settled', receipt },
    })

    await page.goto(`/pay/${STANDALONE_SHIPPING_TOKEN}`)
    await page.getByRole('heading', { name: 'Review Your Shipping Fee' }).waitFor()

    const shippingRow = page.getByTestId(
      `card-item-${SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.shipping_fee_bill_id}`
    )
    await shippingRow.waitFor()
    const rowText = await shippingRow.innerText()
    assert.match(rowText, /Shipping Fee/)
    assert.match(rowText, /DHL Express Insured/)
    assert.match(rowText, /Order #WC-10942/)
    assert.match(rowText, /SHP-20261217-998877665544/)
    assert.match(rowText, /\$45\.00/)

    // Single mandatory item hides the disabled checkbox and idle Refresh Status link
    assert.equal(await shippingRow.locator('input[type="checkbox"]').count(), 0)
    assert.equal(
      await page.getByRole('button', { name: 'Refresh Status' }).count(),
      0
    )
    const standaloneCheckoutText = await page.locator('main').innerText()
    assert.match(
      standaloneCheckoutText,
      /Covers shipping & delivery arrangements only\./
    )
    assert.doesNotMatch(standaloneCheckoutText, /Required in card/i)

    // Blank form keeps Pay clickable (Item 430) and gates submit with 0 POSTs until Contact & Delivery are filled
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    assert.equal(state.intentCalls.length, 0)
    await fillValidCardContact(page)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)

    // Submit payment -> navigates to /pay/return and shows shipping receipt
    await page.getByTestId('card-pay-button').click()
    await page.getByTestId('return-settled-receipt').waitFor()

    assert.equal(state.intentCalls.length, 1)
    assert.equal(state.intentCalls[0].body.contact_version, 1)
    assert.equal(state.intentCalls[0].body.same_address, true)
    assert.equal('billing_address' in state.intentCalls[0].body, false)
    assert.deepEqual(state.intentCalls[0].body.selected_order_ids, [
      'shp_item282_legacy_02',
    ])
    assert.equal('amount_overrides_cents' in state.intentCalls[0].body, false)
    assert.equal('amount_cents' in state.intentCalls[0].body, false)

    const returnText = await page.getByTestId('return-settled-receipt').innerText()
    assert.match(returnText, /\$45\.00/)
    assert.match(returnText, /Order #WC-10942/)
    assert.match(returnText, /SHP-20261217-998877665544/)
    assert.match(returnText, /DHL Express Insured/)

    // Revisit /pay/[token] after card transitions to paid
    state.cards.set(STANDALONE_SHIPPING_TOKEN, {
      ...openCard,
      status: 'paid',
      effective_status: 'paid',
      receipt,
      settled_total_cents: 4500,
      settled_items: [
        {
          item_type: 'shipping_fee_bill',
          shipping_fee_bill_id:
            SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.shipping_fee_bill_id,
          bill_no: SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.bill_no,
          source_order_type: 'legacy_order',
          source_order_id: null,
          source_order_no: 'WC-10942',
          original_shipping_method: null,
          requested_shipping_method: 'DHL Express Insured',
          allocated_amount_cents: 4500,
        },
      ],
      deselected_order_ids: [],
    })
    await page.goto(`/pay/${STANDALONE_SHIPPING_TOKEN}`)
    await page.getByTestId('card-paid-receipt').waitFor()
    assert.match(
      await page.getByTestId('card-receipt-settled-total').innerText(),
      /\$45\.00/
    )
    const paidShipRowText = await page
      .getByTestId(
        `receipt-shipping-item-${SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.bill_no}`
      )
      .innerText()
    assert.match(paidShipRowText, /Order #WC-10942/)
    assert.match(paidShipRowText, /DHL Express Insured/)
  })

  it('supports mixed bundled card deselection, shows unpaid items on both same-tab and cross-browser return, and reflects separate shipping in guarantee copy', async () => {
    const expiresSoon = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString()
    const mixedCard: PublicPaymentCard = {
      card_no: 'CC-282-MIXED-01',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'e***@example.com',
      currency_code: 'usd',
      total_amount_cents: 151500,
      suggested_total_cents: 151500,
      expires_at: expiresSoon,
      ocean_over_limit: false,
      ocean_exempt: false,
      items: [SAMPLE_CUSTOM_ITEM, SAMPLE_SHIPPING_UPGRADE_ITEM],
      receipt: null,
    }
    state.cards.set(MIXED_CARD_TOKEN, mixedCard)

    const settledReceipt: PaymentCardReceipt = {
      amount_cents: 6500,
      currency_code: 'usd',
      payment_method: 'paypal_ppcp',
      masked_customer_email: 'e***@example.com',
      paid_at: '2026-12-17T10:20:00.000Z',
      items: [
        {
          item_type: 'shipping_fee_bill',
          shipping_fee_bill_id:
            SAMPLE_SHIPPING_UPGRADE_ITEM.shipping_fee_bill_id,
          bill_no: SAMPLE_SHIPPING_UPGRADE_ITEM.bill_no,
          source_order_type: 'custom_order',
          source_order_id: 'co_item282_ring_01',
          source_order_no: 'CO-2026-8841',
          original_shipping_method: 'Standard Insured Courier',
          requested_shipping_method: 'FedEx Priority Overnight Insured',
          order_no: SAMPLE_SHIPPING_UPGRADE_ITEM.bill_no,
          title: SAMPLE_SHIPPING_UPGRADE_ITEM.label!,
          amount_cents: 6500,
        },
      ],
    }

    const paidMixedCard: PublicPaymentCard = {
      ...mixedCard,
      status: 'paid',
      effective_status: 'paid',
      receipt: settledReceipt,
      settled_total_cents: 6500,
      settled_items: [
        {
          item_type: 'shipping_fee_bill',
          shipping_fee_bill_id:
            SAMPLE_SHIPPING_UPGRADE_ITEM.shipping_fee_bill_id,
          bill_no: SAMPLE_SHIPPING_UPGRADE_ITEM.bill_no,
          source_order_type: 'custom_order',
          source_order_id: 'co_item282_ring_01',
          source_order_no: 'CO-2026-8841',
          original_shipping_method: 'Standard Insured Courier',
          requested_shipping_method: 'FedEx Priority Overnight Insured',
          allocated_amount_cents: 6500,
        },
      ],
      deselected_order_ids: [SAMPLE_CUSTOM_ITEM.custom_order_id],
    }

    state.intentReplies.set(MIXED_CARD_TOKEN, {
      status: 201,
      body: {
        id: 'pi_mixed_deselected_1',
        intent_no: 'd4u_ci_mixed_1',
        return_ref: RETURN_REF_MIXED,
        status: 'settled',
        amount_cents: 6500,
        currency_code: 'usd',
        payment_provider: 'paypal_ppcp',
        expires_at: expiresSoon,
      },
    })
    state.returnReplies.set(RETURN_REF_MIXED, {
      status: 200,
      body: { status: 'settled', receipt: settledReceipt },
    })

    await page.goto(`/pay/${MIXED_CARD_TOKEN}`)
    await page
      .getByRole('heading', { name: 'Review Your Order & Shipping' })
      .waitFor()

    // Concise reassurance copy replaces redundant guarantee block while shipping row stays clearly separated
    const checkoutText = await page.locator('main').innerText()
    assert.match(
      checkoutText,
      /Custom piece amount is 100% credited toward your custom piece · Shipping fee covers delivery arrangements only\./
    )
    assert.doesNotMatch(checkoutText, /Private Concierge Checkout/i)
    assert.doesNotMatch(checkoutText, /Design Sketches & 3D Previews/i)
    assert.doesNotMatch(checkoutText, /365D4U CRAFTSMANSHIP GUARANTEE/i)
    assert.doesNotMatch(checkoutText, /Encrypted Checkout/i)
    assert.equal(
      await page.getByRole('button', { name: 'Refresh Status' }).count(),
      0
    )

    // Verify both items render distinctly and summary total is $1,515.00
    assert.match(
      await page.getByTestId('card-summary-total').innerText(),
      /\$1,515\.00/
    )
    const upgradeRow = page.getByTestId(
      `card-item-${SAMPLE_SHIPPING_UPGRADE_ITEM.shipping_fee_bill_id}`
    )
    const upgradeText = await upgradeRow.innerText()
    assert.match(upgradeText, /Logistics Upgrade/)
    assert.match(
      upgradeText,
      /Standard Insured Courier → FedEx Priority Overnight Insured/
    )
    assert.match(upgradeText, /Order #CO-2026-8841/)
    assert.match(upgradeText, /SHP-20261217-A1B2C3D4E5F6/)

    if (process.env.ITEM282_CAPTURE_SCREENSHOT) {
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({
        path: process.env.ITEM282_CAPTURE_SCREENSHOT,
        fullPage: true,
      })
    }

    // Deselect custom order -> total drops cleanly to $65.00 and subcopy updates dynamically
    await page
      .getByTestId(`card-item-${SAMPLE_CUSTOM_ITEM.custom_order_id}`)
      .locator('input[type="checkbox"]')
      .uncheck()

    assert.match(
      await page.getByTestId('card-summary-total').innerText(),
      /\$65\.00/
    )
    assert.match(
      await page.getByTestId('card-summary-subcopy').innerText(),
      /Covers shipping & delivery arrangements only\./
    )

    // Card transitions to paid before same-tab return confirmation fetches paid card
    state.cards.set(MIXED_CARD_TOKEN, paidMixedCard)

    // Fill upfront Contact & Delivery, then submit -> verifies selected_order_ids contains ONLY the shipping_fee_bill_id
    await fillValidCardContact(page)
    await page.getByTestId('card-pay-button').click()
    await page.getByTestId('return-settled-receipt').waitFor()

    assert.equal(state.intentCalls.length, 1)
    assert.deepEqual(state.intentCalls[0].body.selected_order_ids, [
      SAMPLE_SHIPPING_UPGRADE_ITEM.shipping_fee_bill_id,
    ])
    assert.equal('amount_overrides_cents' in state.intentCalls[0].body, false)

    // P2-1 same-tab return confirmation shows deselected unpaid item clearly
    await page.getByTestId('return-receipt-deselected').waitFor()
    const sameTabDeselectedText = await page
      .getByTestId('return-receipt-deselected')
      .innerText()
    assert.match(sameTabDeselectedText, /CO-2026-8841/)
    assert.match(sameTabDeselectedText, /remain unpaid/i)

    // P2-1 cross-browser return (no local card token in sessionStorage) shows clear scope note
    const crossBrowserPage = await browser.newPage({
      baseURL: origin,
      viewport: { width: 1280, height: 800 },
    })
    try {
      await crossBrowserPage.goto(
        `/pay/return?ref=${encodeURIComponent(RETURN_REF_MIXED)}&target=card`
      )
      await crossBrowserPage.getByTestId('return-settled-receipt').waitFor()
      const scopeText = await crossBrowserPage
        .getByTestId('return-receipt-scope-note')
        .innerText()
      assert.match(scopeText, /covers only the items listed above/i)
    } finally {
      await crossBrowserPage.close()
    }

    // Load paid card directly and check settled_total_cents + deselected_order_ids notice
    await page.goto(`/pay/${MIXED_CARD_TOKEN}`)
    await page.getByTestId('card-paid-receipt').waitFor()
    assert.match(
      await page.getByTestId('card-receipt-settled-total').innerText(),
      /\$65\.00/
    )
    const deselectedText = await page
      .getByTestId('card-receipt-deselected')
      .innerText()
    assert.match(deselectedText, /CO-2026-8841/)
    assert.match(deselectedText, /remain unpaid/i)
  })

  it('P1-1: locks Pay across Refresh and return-page navigation after UNALLOCATED_NEEDS_REFUND (409, 201 status, and real backend 200 failed return)', async () => {
    const baseCard: PublicPaymentCard = {
      card_no: 'CC-282-UNALLOC-201',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'u***@example.com',
      currency_code: 'usd',
      total_amount_cents: 6500,
      suggested_total_cents: 6500,
      expires_at: '2099-12-31T00:00:00.000Z',
      ocean_over_limit: false,
      ocean_exempt: false,
      items: [SAMPLE_SHIPPING_UPGRADE_ITEM],
      receipt: null,
    }

    // (1) POST payment-intents returns 201 status='unallocated_needs_refund':
    // Must lock Pay immediately without redirecting to /pay/return, preserve idempotency,
    // and KEEP the lock across Refresh while card is still open.
    state.cards.set(UNALLOCATED_201_TOKEN, baseCard)
    state.intentReplies.set(UNALLOCATED_201_TOKEN, {
      status: 201,
      body: {
        id: 'pi_unalloc_201',
        intent_no: 'd4u_ci_unalloc_201',
        return_ref: RETURN_REF_UNALLOCATED,
        status: 'unallocated_needs_refund',
        amount_cents: 6500,
        currency_code: 'usd',
        payment_provider: 'paypal_ppcp',
        expires_at: '2099-12-31T00:00:00.000Z',
      },
    })

    await page.goto(`/pay/${UNALLOCATED_201_TOKEN}`)
    await fillValidCardContact(page)
    await page.getByTestId('card-pay-button').click()
    await page.getByTestId('card-unallocated-capture').waitFor()
    assert.ok(page.url().includes(`/pay/${UNALLOCATED_201_TOKEN}`))
    assert.equal(await page.getByTestId('card-pay-button').count(), 0)

    // Idempotency key MUST still be preserved in sessionStorage
    const idemBeforeRefresh = await page.evaluate(() =>
      window.sessionStorage.getItem('d4u_idem:card:CC-282-UNALLOC-201')
    )
    assert.ok(idemBeforeRefresh, 'Idempotency attempt must not be cleared')

    // Click Refresh while card is STILL open -> lock MUST persist and Pay MUST stay absent
    await page.getByRole('button', { name: 'Refresh Card Status' }).click()
    await page.getByTestId('card-unallocated-capture').waitFor()
    assert.equal(await page.getByTestId('card-pay-button').count(), 0)

    // Only when card transitions to terminal (cancelled/paid/expired) does lock clear
    state.cards.set(UNALLOCATED_201_TOKEN, {
      ...baseCard,
      status: 'cancelled',
      effective_status: 'cancelled',
    })
    await page.getByRole('button', { name: 'Refresh Card Status' }).click()
    await page
      .getByRole('heading', { name: 'This Payment Card Was Cancelled' })
      .waitFor()

    // (2) POST payment-intents returns 409 UNALLOCATED_NEEDS_REFUND -> persists lock across Refresh
    state.cards.set(UNALLOCATED_409_TOKEN, {
      ...baseCard,
      card_no: 'CC-282-UNALLOC-409',
    })
    state.intentReplies.set(UNALLOCATED_409_TOKEN, {
      status: 409,
      body: {
        code: 'UNALLOCATED_NEEDS_REFUND',
        message: 'Payment was captured and requires refund review',
      },
    })
    await page.goto(`/pay/${UNALLOCATED_409_TOKEN}`)
    await fillValidCardContact(page)
    await page.getByTestId('card-pay-button').click()
    await page.getByTestId('card-unallocated-capture').waitFor()
    const unalloc409Text = await page
      .getByTestId('card-unallocated-capture')
      .innerText()
    assert.match(unalloc409Text, /Please Do Not Pay Again/i)
    assert.match(unalloc409Text, /support@365d4u\.com/i)
    assert.match(unalloc409Text, /CC-282-UNALLOC-409/)
    assert.equal(await page.getByTestId('card-pay-button').count(), 0)

    // Refresh while still open -> lock remains active
    await page.getByRole('button', { name: 'Refresh Card Status' }).click()
    await page.getByTestId('card-unallocated-capture').waitFor()
    assert.equal(await page.getByTestId('card-pay-button').count(), 0)

    // (3) R2 P2-1: Backend 03ea4c73 returns explicit 200 { status: 'unallocated_needs_refund' }
    // vs 200 { status: 'failed' } on /returns/confirm — NEITHER fires an extra POST /capture!
    state.cards.set(UNALLOCATED_RETURN_TOKEN, {
      ...baseCard,
      card_no: 'CC-282-UNALLOC-RET',
    })
    state.intentReplies.set(UNALLOCATED_RETURN_TOKEN, {
      status: 201,
      body: {
        id: 'pi_unalloc_ret_1',
        intent_no: 'd4u_ci_unalloc_ret_1',
        return_ref: RETURN_REF_UNALLOC_200,
        status: 'captured_pending_allocation',
        amount_cents: 6500,
        currency_code: 'usd',
        payment_provider: 'paypal_ppcp',
        expires_at: '2099-12-31T00:00:00.000Z',
      },
    })
    state.returnReplies.set(RETURN_REF_UNALLOC_200, {
      status: 200,
      body: { status: 'unallocated_needs_refund' },
    })

    await page.goto(`/pay/${UNALLOCATED_RETURN_TOKEN}`)
    await fillValidCardContact(page)
    await page.getByTestId('card-pay-button').click()
    const returnUnallocated = page.getByTestId('return-unallocated-capture')
    await returnUnallocated.waitFor()
    const returnHtml = await returnUnallocated.innerHTML()
    const returnText = await returnUnallocated.innerText()
    assert.match(returnText, /Please Do Not Pay Again/i)
    assert.match(returnText, /CC-282-UNALLOC-RET/)
    assert.equal(returnHtml.includes(RETURN_REF_UNALLOC_200), false)
    assert.equal(
      await page.getByRole('link', { name: /Return to Payment Card/i }).count(),
      0
    )
    // ZERO extra POST /capture calls on 200 unallocated_needs_refund
    assert.equal(state.captureCalls.length, 0)

    // Navigating back to /pay/[token] keeps the card locked (zero Pay button)
    await page.goto(`/pay/${UNALLOCATED_RETURN_TOKEN}`)
    await page.getByTestId('card-unallocated-capture').waitFor()
    assert.equal(await page.getByTestId('card-pay-button').count(), 0)

    // Same-tab 200 { status: 'failed' } also fires ZERO extra POST /capture (even on reload!)
    const failedSameTabToken = 'tok_item282_failed_sametab'
    state.cards.set(failedSameTabToken, {
      ...baseCard,
      card_no: 'CC-282-FAILED-200',
    })
    state.intentReplies.set(failedSameTabToken, {
      status: 201,
      body: {
        id: 'pi_failed_200_1',
        intent_no: 'd4u_ci_failed_200_1',
        return_ref: RETURN_REF_FAILED_REAL,
        status: 'captured_pending_allocation',
        amount_cents: 6500,
        currency_code: 'usd',
        payment_provider: 'paypal_ppcp',
        expires_at: '2099-12-31T00:00:00.000Z',
      },
    })
    state.returnReplies.set(RETURN_REF_FAILED_REAL, {
      status: 200,
      body: { status: 'failed' },
    })
    await page.goto(`/pay/${failedSameTabToken}`)
    await fillValidCardContact(page)
    await page.getByTestId('card-pay-button').click()
    const failedSameTabCard = page.getByTestId('return-failed-notice')
    await failedSameTabCard.waitFor()
    assert.equal(
      (await failedSameTabCard.innerHTML()).includes(RETURN_REF_FAILED_REAL),
      false
    )
    assert.equal(
      await page.getByRole('link', { name: /Return to Payment Card/i }).count(),
      0
    )
    await page.reload()
    await page.getByTestId('return-failed-notice').waitFor()
    assert.equal(state.captureCalls.length, 0)

    // Once the backend confirms no charge, a same-tab return can safely switch methods.
    state.returnReplies.set(RETURN_REF_FAILED_REAL, {
      status: 200, body: { status: 'failed', safe_to_retry: true, intent_id:'pi_failed_200_1' },
    })
    await page.reload()
    await page.getByText(/haven’t been charged.*safely return/).waitFor()
    assert.equal(await page.getByTestId('return-failed-notice').count(), 0)
    assert.doesNotMatch(await page.getByRole('main').innerText(), /do not submit another payment/i)
    assert.equal(state.captureCalls.length, 0)

    // (4) R2 P2-2: 409 CAPTURE_REFUNDED clears the matching intent's captured-review lock
    // so returning to the still-open card cleanly re-enables Pay!
    state.cards.set(REFUND_UNLOCK_TOKEN, {
      ...baseCard,
      card_no: 'CC-282-REFUND-UNLOCK',
    })
    state.intentReplies.set(REFUND_UNLOCK_TOKEN, {
      status: 201,
      body: {
        id: 'pi_refund_unlock_1',
        intent_no: 'd4u_ci_refund_unlock_1',
        return_ref: RETURN_REF_UNALLOCATED,
        status: 'unallocated_needs_refund',
        amount_cents: 6500,
        currency_code: 'usd',
        payment_provider: 'paypal_ppcp',
        expires_at: '2099-12-31T00:00:00.000Z',
      },
    })
    state.captureReplies.set(`${REFUND_UNLOCK_TOKEN}:pi_refund_unlock_1`, {
      status: 409,
      body: {
        code: 'CAPTURE_REFUNDED',
        message: 'The unallocated payment has been refunded',
      },
    })
    await page.goto(`/pay/${REFUND_UNLOCK_TOKEN}`)
    await fillValidCardContact(page)
    await page.getByTestId('card-pay-button').click()
    await page.getByTestId('card-unallocated-capture').waitFor()
    assert.equal(await page.getByTestId('card-pay-button').count(), 0)

    // Visit /pay/return?intent_id=pi_refund_unlock_1 -> direct capture returns 409 CAPTURE_REFUNDED
    await page.goto('/pay/return?intent_id=pi_refund_unlock_1&target=card')
    await page.getByRole('heading', { name: 'Payment Already Refunded' }).waitFor()

    // Click Return to Payment Card -> lock was cleared; open card keeps Pay clickable and gates submit until Contact/Delivery filled!
    await page.getByRole('link', { name: 'Return to Payment Card' }).click()
    await page.getByTestId('card-pay-button').waitFor()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    await fillValidCardContact(page)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
  })

  it('R2 P1: locks by shipping_fee_bill ID across optional custom-order toggles [A,B]->[B]->[A,B] and full reload, while unchecking optional shipping bill re-enables Pay', async () => {
    // (1) Mixed card with optional custom order A + MANDATORY shipping bill B:
    // After 409 SHIPPING_BILL_NOT_PAYABLE, toggling A ([A,B] -> [B] -> [A,B]), Refresh,
    // AND full browser reload MUST keep Pay disabled with zero extra POST payment-intents!
    const mixedMandatoryCard: PublicPaymentCard = {
      card_no: 'CC-282-MIXED-MAND-409',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'm***@example.com',
      currency_code: 'usd',
      total_amount_cents: 149500,
      suggested_total_cents: 149500,
      expires_at: '2099-12-31T00:00:00.000Z',
      ocean_over_limit: false,
      ocean_exempt: false,
      items: [SAMPLE_CUSTOM_ITEM, SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM],
      receipt: null,
    }
    state.cards.set(NOT_PAYABLE_MANDATORY_TOKEN, mixedMandatoryCard)
    state.intentReplies.set(NOT_PAYABLE_MANDATORY_TOKEN, {
      status: 409,
      body: {
        code: 'SHIPPING_BILL_NOT_PAYABLE',
        message: 'Shipping bill is unavailable for this card',
      },
    })

    await page.goto(`/pay/${NOT_PAYABLE_MANDATORY_TOKEN}`)
    await fillValidCardContact(page)
    await page.getByTestId('card-pay-button').click()

    await page.getByTestId('refresh-shipping-bill-card').waitFor()
    const conflictMsg = await page
      .getByTestId('shipping-bill-conflict-message')
      .innerText()
    assert.match(conflictMsg, /no longer payable/i)
    assert.match(conflictMsg, /replacement payment card/i)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)
    assert.equal(state.intentCalls.length, 1)

    // Toggle optional custom order A: [A, B] -> [B] -> [A, B] -> Pay MUST stay disabled!
    const customCheckbox = page
      .getByTestId(`card-item-${SAMPLE_CUSTOM_ITEM.custom_order_id}`)
      .locator('input[type="checkbox"]')
    await customCheckbox.uncheck()
    await page.getByTestId('shipping-bill-conflict-message').waitFor()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)

    await customCheckbox.check()
    await page.getByTestId('shipping-bill-conflict-message').waitFor()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)

    // In-page Refresh keeps Pay disabled
    await page.getByTestId('refresh-shipping-bill-card').click()
    await page.getByTestId('shipping-bill-conflict-message').waitFor()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)

    // Full browser reload STILL keeps Pay disabled even after re-filling valid Contact & Delivery (sessionStorage persistence!)
    await page.reload()
    await page.getByTestId('shipping-bill-conflict-message').waitFor()
    await fillValidCardContact(page)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)
    assert.equal(state.intentCalls.length, 1)

    // (2) Mixed card with optional custom order A + OPTIONAL shipping bill B:
    // After 409 + full reload -> still blocked; unchecking optional shipping bill B re-enables Pay!
    const optionalMixedCard: PublicPaymentCard = {
      card_no: 'CC-282-OPT-409',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'o***@example.com',
      currency_code: 'usd',
      total_amount_cents: 151500,
      suggested_total_cents: 151500,
      expires_at: '2099-12-31T00:00:00.000Z',
      ocean_over_limit: false,
      ocean_exempt: false,
      items: [SAMPLE_CUSTOM_ITEM, SAMPLE_SHIPPING_UPGRADE_ITEM],
      receipt: null,
    }
    state.cards.set(NOT_PAYABLE_OPTIONAL_TOKEN, optionalMixedCard)
    state.intentReplies.set(NOT_PAYABLE_OPTIONAL_TOKEN, {
      status: 409,
      body: {
        code: 'SHIPPING_BILL_NOT_PAYABLE',
        message: 'Shipping bill is unavailable for this card',
      },
    })

    await page.goto(`/pay/${NOT_PAYABLE_OPTIONAL_TOKEN}`)
    await fillValidCardContact(page)
    await page.getByTestId('card-pay-button').click()
    await page.getByTestId('shipping-bill-conflict-message').waitFor()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)

    // Full reload keeps conflict lock intact while card is open
    await page.reload()
    await page.getByTestId('shipping-bill-conflict-message').waitFor()
    await fillValidCardContact(page)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), true)

    // Uncheck optional shipping bill B -> Pay is cleanly re-enabled for custom order A alone
    await page
      .getByTestId(`card-item-${SAMPLE_SHIPPING_UPGRADE_ITEM.shipping_fee_bill_id}`)
      .locator('input[type="checkbox"]')
      .uncheck()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
    assert.match(
      await page.getByTestId('card-summary-total').innerText(),
      /\$1,450\.00/
    )
  })

  it('R2 P2-3: renders settled return receipt immediately without blocking on hanging paid-card GET, then enriches deselected items asynchronously', async () => {
    const receipt: PaymentCardReceipt = {
      amount_cents: 145000,
      currency_code: 'usd',
      payment_method: 'paypal_ppcp',
      masked_customer_email: 'n***@example.com',
      paid_at: '2026-12-17T10:30:00.000Z',
      items: [
        {
          item_type: 'custom_order',
          order_no: SAMPLE_CUSTOM_ITEM.custom_order_no,
          title: SAMPLE_CUSTOM_ITEM.label!,
          amount_cents: 145000,
        },
      ],
    }

    const paidCard: PublicPaymentCard = {
      card_no: 'CC-282-NONBLOCK',
      status: 'paid',
      effective_status: 'paid',
      masked_customer_email: 'n***@example.com',
      currency_code: 'usd',
      total_amount_cents: 151500,
      suggested_total_cents: 151500,
      expires_at: '2099-12-31T00:00:00.000Z',
      ocean_over_limit: false,
      ocean_exempt: false,
      items: [SAMPLE_CUSTOM_ITEM, SAMPLE_SHIPPING_UPGRADE_ITEM],
      receipt,
      settled_total_cents: 145000,
      settled_items: [
        {
          custom_order_id: SAMPLE_CUSTOM_ITEM.custom_order_id,
          custom_order_no: SAMPLE_CUSTOM_ITEM.custom_order_no,
          allocated_amount_cents: 145000,
        },
      ],
      deselected_order_ids: [SAMPLE_SHIPPING_UPGRADE_ITEM.shipping_fee_bill_id],
    }

    let releaseCardGet!: () => void
    const cardGetGate = new Promise<void>((resolveGate) => {
      releaseCardGet = resolveGate
    })
    state.cards.set(NONBLOCKING_RETURN_TOKEN, paidCard)
    state.cardGetGates.set(NONBLOCKING_RETURN_TOKEN, cardGetGate)
    state.captureReplies.set(`${NONBLOCKING_RETURN_TOKEN}:pi_nonblock_1`, {
      status: 200,
      body: { status: 'settled', receipt },
    })

    // Seed same-tab PendingPaymentContext without ref (tests direct capture fallback path)
    await page.goto('/pay/return')
    await page.evaluate((cardToken) => {
      window.sessionStorage.setItem(
        'd4u_pi_ctx:pi_nonblock_1',
        JSON.stringify({
          intent_id: 'pi_nonblock_1',
          intent_no: 'd4u_ci_nonblock_1',
          ref: '',
          target: 'card',
          card_token: cardToken,
          card_no: 'CC-282-NONBLOCK',
          amount_cents: 145000,
          currency_code: 'usd',
          payment_provider: 'paypal_ppcp',
          created_at: new Date().toISOString(),
        })
      )
    }, NONBLOCKING_RETURN_TOKEN)

    // Navigate to /pay/return?intent_id=pi_nonblock_1 while GET card is intentionally hung!
    await page.goto('/pay/return?intent_id=pi_nonblock_1&target=card')
    await page.getByTestId('return-settled-receipt').waitFor()
    assert.match(
      await page.getByTestId('return-receipt-total').innerText(),
      /\$1,450\.00/
    )
    // Scope note is visible while background card GET is still pending
    await page.getByTestId('return-receipt-scope-note').waitFor()

    // Release the hanging GET -> deselected unpaid shipping bill enriches seamlessly!
    releaseCardGet()
    await page.getByTestId('return-receipt-deselected').waitFor()
    const enrichedText = await page
      .getByTestId('return-receipt-deselected')
      .innerText()
    assert.match(enrichedText, /SHP-20261217-A1B2C3D4E5F6/)
    assert.match(enrichedText, /remain unpaid/i)
  })

  it('P2-3: maintains zero horizontal overflow at 375px mobile viewport with 64-char source_order_no and 120-char shipping methods', async () => {
    const longOrderNo = 'W'.repeat(64)
    const longOriginalMethod = 'StandardUnbrokenCourierMethod'.padEnd(120, 'A')
    const longRequestedMethod = 'ExpressUnbrokenOvernightMethod'.padEnd(120, 'B')
    const longShippingItem: PublicShippingFeeBillCardItem = {
      item_type: 'shipping_fee_bill',
      target_type: 'shipping_fee_bill',
      item_kind: 'shipping_fee_bill',
      shipping_fee_bill_id: 'shp_item282_long_375',
      bill_no: 'SHP-20261217-AABBCCDDEEFF',
      source_order_type: 'legacy_order',
      source_order_id: null,
      source_order_no: longOrderNo,
      original_shipping_method: longOriginalMethod,
      requested_shipping_method: longRequestedMethod,
      label: `Shipping · ${longRequestedMethod}`,
      amount_cents: 8500,
      suggested_amount_cents: 8500,
      allow_customer_deselect: true,
      allow_amount_edit: false,
    }

    const mobileReceipt: PaymentCardReceipt = {
      amount_cents: 8500,
      currency_code: 'usd',
      payment_method: 'paypal_ppcp',
      masked_customer_email: 'm***@example.com',
      paid_at: '2026-12-17T10:25:00.000Z',
      items: [
        {
          item_type: 'shipping_fee_bill',
          shipping_fee_bill_id: longShippingItem.shipping_fee_bill_id,
          bill_no: longShippingItem.bill_no,
          source_order_type: 'legacy_order',
          source_order_id: null,
          source_order_no: longOrderNo,
          original_shipping_method: longOriginalMethod,
          requested_shipping_method: longRequestedMethod,
          order_no: longShippingItem.bill_no,
          title: longShippingItem.label!,
          amount_cents: 8500,
        },
      ],
    }

    const mobileCard: PublicPaymentCard = {
      card_no: 'CC-282-MOBILE-375',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'm***@example.com',
      currency_code: 'usd',
      total_amount_cents: 8500,
      suggested_total_cents: 8500,
      expires_at: '2099-12-31T00:00:00.000Z',
      ocean_over_limit: false,
      ocean_exempt: false,
      items: [longShippingItem],
      receipt: null,
    }
    state.cards.set(OVERFLOW_MOBILE_TOKEN, mobileCard)
    state.returnReplies.set(RETURN_REF_MOBILE, {
      status: 200,
      body: { status: 'settled', receipt: mobileReceipt },
    })

    await page.setViewportSize({ width: 375, height: 812 })

    // 1. Open checkout view at 375px
    await page.goto(`/pay/${OVERFLOW_MOBILE_TOKEN}`)
    await page.getByTestId(`card-item-${longShippingItem.shipping_fee_bill_id}`).waitFor()
    const checkoutOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    assert.ok(
      checkoutOverflow.scrollWidth <= checkoutOverflow.innerWidth,
      `Checkout overflow at 375px: ${JSON.stringify(checkoutOverflow)}`
    )

    // 2. Paid receipt view on /pay/[token] at 375px
    state.cards.set(OVERFLOW_MOBILE_TOKEN, {
      ...mobileCard,
      status: 'paid',
      effective_status: 'paid',
      receipt: mobileReceipt,
      settled_total_cents: 8500,
      settled_items: [
        {
          item_type: 'shipping_fee_bill',
          shipping_fee_bill_id: longShippingItem.shipping_fee_bill_id,
          bill_no: longShippingItem.bill_no,
          source_order_type: 'legacy_order',
          source_order_id: null,
          source_order_no: longOrderNo,
          original_shipping_method: longOriginalMethod,
          requested_shipping_method: longRequestedMethod,
          allocated_amount_cents: 8500,
        },
      ],
      deselected_order_ids: [],
    })
    await page.goto(`/pay/${OVERFLOW_MOBILE_TOKEN}`)
    await page.getByTestId('card-paid-receipt').waitFor()
    const paidOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    assert.ok(
      paidOverflow.scrollWidth <= paidOverflow.innerWidth,
      `Paid receipt overflow at 375px: ${JSON.stringify(paidOverflow)}`
    )

    // 3. Settled receipt view on /pay/return at 375px
    await page.goto(
      `/pay/return?ref=${encodeURIComponent(RETURN_REF_MOBILE)}&target=card`
    )
    await page.getByTestId('return-settled-receipt').waitFor()
    const returnOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }))
    assert.ok(
      returnOverflow.scrollWidth <= returnOverflow.innerWidth,
      `Return receipt overflow at 375px: ${JSON.stringify(returnOverflow)}`
    )
  })

  it('renders the verified /payit link in place and confirms manual invoices on the receipt page', async () => {
    const sharePath = `/payit/200005/${LEGACY_INVOICE_KEY}?utm=regression`
    const req = request({
      host: HOST,
      port,
      method: 'GET',
      path: sharePath,
      headers: {
        Host: SHOP_HOST,
        'X-Forwarded-Host': SHOP_HOST,
        'X-Forwarded-Proto': 'https',
      },
    })
    req.end()
    const [response] = await once(req, 'response')
    response.resume()
    assert.equal(response.statusCode, 200)
    assert.equal(response.headers.location, undefined)
    assert.equal(response.headers['referrer-policy'], 'no-referrer')

    await page.goto(sharePath)
    await page.getByTestId('invoice-pay-button').waitFor()
    assert.equal(page.url(), origin + sharePath)
    assert.equal(await page.getByTestId('header-main-nav').count(), 1)
    assert.equal(await page.locator('footer').count(), 1)
    assert.equal(await page.locator('#invoice-navigation').count(), 0)
    assert.equal(await page.getByTestId('footer-payment-badges').count(), 1)
    const unpaidText = await page.locator('main').innerText()
    assert.match(unpaidText, /Custom Engraving Adjustment/)
    assert.match(unpaidText, /\$120\.50/)

    state.invoiceStatus = 'paid'
    await page.goto(`${INVOICE_PATH}?payment_return=1`)
    await page.getByTestId('invoice-paid-receipt').waitFor()
    assert.equal(page.url(), origin + INVOICE_PATH + '/thank-you')
    assert.ok(state.invoiceCalls.some((c) => c.path === '/complete'))
  })

  it('Item 347: renders clean single custom deposit checkout without internal UUIDs, redundant badges, or idle Refresh Status', async () => {
    await page.route('https://img.365d4u.com/test-ring.svg', route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="20"/></svg>',
    }))
    const token = 'tok_item347_single_deposit_01'
    const internalCardNo = '550e8400-e29b-41d4-a716-446655440000'
    const internalOrderNo = 'CO_550e8400-e29b-41d4-a716-446655440001'
    const depositItem: PublicCustomOrderCardItem = {
      item_type: 'custom_order',
      target_type: 'custom_draft',
      item_kind: 'new_draft_deposit',
      custom_order_id: 'co_item347_deposit_01',
      thumbnail: 'https://img.365d4u.com/test-ring.svg',
      custom_order_no: internalOrderNo,
      label: 'Bespoke Oval Solitaire Ring',
      amount_cents: 10000,
      suggested_amount_cents: 10000,
      allow_customer_deselect: false,
      allow_amount_edit: false,
    }
    state.cards.set(token, {
      card_no: internalCardNo,
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'v***@example.com',
      currency_code: 'usd',
      total_amount_cents: 10000,
      suggested_total_cents: 10000,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false,
      ocean_exempt: false,
      items: [depositItem],
      receipt: null,
    })

    await page.goto(`/pay/${token}`)
    await page.getByRole('heading', { name: 'Custom Deposit', level: 1 }).waitFor()
    await page.getByRole('heading', { name: 'Order summary', level: 2 }).waitFor()

    const itemCard = page.getByTestId(`card-item-${depositItem.custom_order_id}`)
    const thumbnail = itemCard.locator('img')
    await thumbnail.waitFor()
    await thumbnail.evaluate((img: HTMLImageElement) => img.decode())
    await page.setViewportSize({ width: 375, height: 812 })
    assert.ok(await itemCard.evaluate(el => el.scrollWidth <= el.clientWidth))
    await page.setViewportSize({ width: 1440, height: 960 })
    assert.equal(await thumbnail.getAttribute('src'), depositItem.thumbnail)
    assert.equal(await thumbnail.getAttribute('referrerpolicy'), 'no-referrer')
    assert.equal(await itemCard.locator('input[type="checkbox"]').count(), 0)
    assert.equal(
      await page.getByRole('button', { name: 'Refresh Status' }).count(),
      0
    )

    const mainText = await page.locator('main').innerText()
    assert.match(mainText, /Order for\s+v\*\*\*@example\.com/)
    assert.match(mainText, /remaining/)
    assert.match(mainText, /Bespoke Oval Solitaire Ring/)
    assert.match(mainText, /Design Deposit/)
    assert.match(
      mainText,
      /100% credited toward your custom piece · Insured worldwide delivery\./
    )
    assert.equal(mainText.includes(internalCardNo), false)
    assert.equal(mainText.includes(internalOrderNo), false)
    assert.doesNotMatch(mainText, /Private Concierge Checkout/i)
    assert.doesNotMatch(mainText, /Complete payment securely in one step/i)
    assert.doesNotMatch(mainText, /Draft Deposit/i)
    assert.doesNotMatch(mainText, /Insured Physical Delivery/i)
    assert.doesNotMatch(mainText, /Required in card/i)
    assert.doesNotMatch(mainText, /Design Sketches & 3D Previews/i)
    assert.doesNotMatch(mainText, /Every payment is verified directly/i)
    assert.doesNotMatch(mainText, /365D4U CRAFTSMANSHIP GUARANTEE/i)
    assert.doesNotMatch(mainText, /Encrypted Checkout/i)
    assert.match(
      await page.getByTestId('card-summary-total').innerText(),
      /\$100\.00/
    )
    // Upfront Contact/Delivery required on all 5 channels including $100 deposits (clickable CTA gates submit with 0 POSTs)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    assert.equal(state.intentCalls.length, 0)
    await fillValidCardContact(page)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
  })

  it('Item 347 Wave 2: renders all 5 channels with hosted Apple Pay enabled on desktop Chromium, supports Klarna/Afterpay ocean_redirect validation, and handles country/policy fallbacks', async () => {
    const token = 'tok_item347_wave2_channels_01'
    const depositItem: PublicCustomOrderCardItem = {
      item_type: 'custom_order',
      target_type: 'custom_draft',
      item_kind: 'new_draft_deposit',
      custom_order_id: 'co_item347_wave2_01',
      custom_order_no: 'CO_550e8400-e29b-41d4-a716-446655440099',
      label: 'Custom Emerald Cut Ring',
      amount_cents: 45000,
      suggested_amount_cents: 45000,
      allow_customer_deselect: false,
      allow_amount_edit: false,
    }
    const fiveChannelPolicy = {
      methods: {
        paypal_ppcp: { enabled: true },
        ocean_card: { enabled: true },
        ocean_applepay: { enabled: true },
        klarna: { enabled: true },
        afterpay: { enabled: true },
      },
      applepay_hosted: true,
      ocean_sandbox: false,
      ocean: { enabled: true, threshold: 1000, currency: 'usd' },
      installment_currencies: ['USD'],
      installment_countries: ['US'],
    }
    state.cards.set(token, {
      card_no: '550e8400-e29b-41d4-a716-446655440098',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'w***@example.com',
      currency_code: 'usd',
      total_amount_cents: 45000,
      suggested_total_cents: 45000,
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      ocean_over_limit: false,
      ocean_exempt: false,
      payment_policy: fiveChannelPolicy,
      items: [depositItem],
      receipt: null,
    })

    await page.goto(`/pay/${token}`)
    await page.getByRole('heading', { name: 'Custom Deposit', level: 1 }).waitFor()

    assert.equal(await page.getByTestId('card-payment-method-ocean_applepay').count(),0)
    await page.addInitScript('window.ApplePaySession = { canMakePayments: () => true }')
    await page.reload()
    await page.getByTestId('card-payment-method-ocean_applepay').waitFor()
    // All five channels render in canonical order on a capable device.
    const methodIds = await page
      .locator('[data-testid^="card-payment-method-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')))
    assert.deepEqual(methodIds, [
      'card-payment-method-paypal_ppcp',
      'card-payment-method-ocean_card',
      'card-payment-method-ocean_applepay',
      'card-payment-method-klarna',
      'card-payment-method-afterpay',
    ])

    // 1b. Exact 1:1 /payit-aligned single-line payment-method labels with button-radio semantics (zero subtitles / Express / hosted checkout copy)
    const expectedLabels: Array<[string, string]> = [
      ['card-payment-method-paypal_ppcp', 'PayPal'],
      ['card-payment-method-ocean_card', 'Debit or Credit Card Payment'],
      ['card-payment-method-ocean_applepay', 'Apple Pay'],
      ['card-payment-method-klarna', 'Pay with Klarna'],
      ['card-payment-method-afterpay', 'Afterpay'],
    ]
    for (const [testId, exactTitle] of expectedLabels) {
      const label = page.getByTestId(testId)
      assert.equal(await label.getAttribute('role'), 'radio')
      const text = (await label.innerText()).trim()
      // Badge SVG text belongs to the same radio button, outside its title span.
      assert.equal((await label.locator(':scope > span').nth(1).innerText()).trim(), exactTitle)
      assert.doesNotMatch(text, /hosted checkout/i)
      assert.doesNotMatch(text, /Fastest Checkout/i)
      assert.doesNotMatch(text, /\bExpress\b/i)
    }
    assert.equal(
      await page.locator('[role="radiogroup"] span').filter({ hasText: /^(Express|Fastest Checkout)$/i }).count(),
      0
    )

    // 2. Hosted Apple Pay is enabled on a supported device
    const applePayRadio = page.getByTestId('card-payment-method-ocean_applepay')
    const applePayLabel = applePayRadio
    assert.equal(await applePayRadio.isDisabled(), false)
    assert.doesNotMatch(await applePayLabel.innerText(), /Safari \/ Apple Device Only/i)
    await applePayRadio.click()
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    assert.equal(state.intentCalls.length, 0)

    // Fill upfront Contact & Delivery details (including city & ZIP)
    await fillValidCardContact(page)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)

    // Intercept hosted Apple Pay form POST to https://secure.oceanpayment.com/gateway/service/pay
    let hostedFormBody = ''
    await page.route('https://secure.oceanpayment.com/gateway/service/pay', async (route) => {
      hostedFormBody = route.request().postData() ?? ''
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Hosted Apple Pay OK</h1>' })
    })
    state.intentReplies.set(token, {
      status: 201,
      body: {
        id: 'pi_applepay_hosted_1',
        intent_no: 'd4u_ci_applepay_1',
        return_ref: 'rt_item347applepay00000000000000000000000001',
        status: 'pending_gateway',
        amount_cents: 45000,
        currency_code: 'usd',
        payment_provider: 'ocean_applepay',
        expires_at: '2099-12-31T00:00:00.000Z',
        session: {
          mode: 'hosted',
          method: 'ApplePay',
          sandbox: false,
          action_url: 'https://secure.oceanpayment.com/gateway/service/pay',
          fields: {
            account: 'acc_test',
            terminal: 'term_test',
            methods: 'ApplePay',
            order_number: 'ord_apple_1',
            signValue: 'sig_apple_1',
            backUrl: `${origin}/pay/callback?target=card`,
          },
        },
      },
    })

    await page.getByTestId('card-pay-button').click()
    await page.waitForURL('https://secure.oceanpayment.com/gateway/service/pay')
    assert.match(hostedFormBody, /methods=ApplePay/)
    assert.equal(state.intentCalls[0].body.payment_provider, 'ocean_applepay')
    assert.equal(state.intentCalls[0].body.contact_version, 1)

    // 3. Reload cleanly for Klarna & Afterpay ocean_redirect + country fallback checks
    const klarnaToken = 'tok_item347_wave2_klarna_02'
    state.cards.set(klarnaToken, {
      ...state.cards.get(token)!,
      card_no: '550e8400-e29b-41d4-a716-446655440097',
    })
    await page.goto(`/pay/${klarnaToken}`)
    await page.getByTestId('card-payment-method-klarna').click()

    // Missing required Contact & Delivery details keeps Pay clickable and gates submit (0 extra requests)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)
    await page.getByTestId('card-pay-button').click()
    await page.waitForFunction(() => document.activeElement?.id === 'card-email')
    assert.equal(state.intentCalls.length, 1)

    await fillValidCardContact(page)
    assert.equal(await page.getByTestId('card-pay-button').isDisabled(), false)

    // Switching country to CA hides Klarna & Afterpay, shows fallback notice, falls back to PayPal, and preserves entered fields
    await page.selectOption('#card-shipping-country', 'CA')
    assert.equal(await page.getByTestId('card-payment-method-klarna').count(), 0)
    assert.equal(await page.getByTestId('card-payment-method-afterpay').count(), 0)
    await page.getByTestId('card-method-fallback-notice').waitFor()
    await page.getByTestId('card-payment-method-ocean_card').click()
    assert.equal(await page.inputValue('#card-shipping-first-name'), 'Evelyn')
    assert.equal(await page.inputValue('#card-shipping-city'), 'New York')
    assert.equal(await page.inputValue('#card-shipping-country'), 'CA')

    // Switch back to US (and re-select state cleared on country change) -> Klarna & Afterpay reappear
    await page.selectOption('#card-shipping-country', 'US')
    await page.selectOption('#card-shipping-province', 'NY')
    await page.getByTestId('card-payment-method-klarna').waitFor()
    await page.getByTestId('card-payment-method-afterpay').waitFor()
    await page.getByTestId('card-payment-method-klarna').click()

    // Reject spoofed ocean_redirect URL without navigating away
    state.intentReplies.set(klarnaToken, {
      status: 201,
      body: {
        id: 'pi_klarna_bad_1',
        intent_no: 'd4u_ci_klarna_bad_1',
        return_ref: 'rt_item347klarnabad0000000000000000000000001',
        status: 'pending_gateway',
        amount_cents: 45000,
        currency_code: 'usd',
        payment_provider: 'klarna',
        expires_at: '2099-12-31T00:00:00.000Z',
        session: {
          kind: 'ocean_redirect',
          mode: 'installment',
          method: 'Klarna',
          sandbox: false,
          approval_url: 'https://evil.example/phish',
        },
      },
    })
    await page.getByTestId('card-pay-button').click()
    await page.waitForTimeout(300)
    assert.ok(page.url().includes(`/pay/${klarnaToken}`))

    // Valid Afterpay ocean_redirect navigates to https://secure.oceanpayment.com/...
    const afterpayUrl = 'https://secure.oceanpayment.com/gateway/afterpay?token=ok347'
    await page.route(afterpayUrl, async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Afterpay Redirect OK</h1>' })
    })
    await page.getByTestId('card-payment-method-afterpay').click()
    state.intentReplies.set(klarnaToken, {
      status: 201,
      body: {
        id: 'pi_afterpay_ok_1',
        intent_no: 'd4u_ci_afterpay_ok_1',
        return_ref: 'rt_item347afterpay0000000000000000000000001',
        status: 'pending_gateway',
        amount_cents: 45000,
        currency_code: 'usd',
        payment_provider: 'afterpay',
        expires_at: '2099-12-31T00:00:00.000Z',
        session: {
          kind: 'ocean_redirect',
          mode: 'installment',
          method: 'Afterpay',
          sandbox: false,
          approval_url: afterpayUrl,
        },
      },
    })
    await page.getByTestId('card-pay-button').click()
    await page.waitForURL(afterpayUrl)
    const afterpayCall = state.intentCalls.at(-1)!
    assert.equal(afterpayCall.body.payment_provider, 'afterpay')
    assert.equal(afterpayCall.body.payment_mode, 'installment')
    assert.equal(afterpayCall.body.contact_version, 1)

    // 4. Policy with paypal_ppcp & klarna disabled and applepay_hosted=false hides them and auto-selects ocean_card
    const disabledToken = 'tok_item347_wave2_disabled_03'
    state.cards.set(disabledToken, {
      ...state.cards.get(token)!,
      card_no: '550e8400-e29b-41d4-a716-446655440096',
      payment_policy: {
        ...fiveChannelPolicy,
        applepay_hosted: false,
        methods: {
          paypal_ppcp: { enabled: false },
          ocean_card: { enabled: true },
          ocean_applepay: { enabled: false },
          klarna: { enabled: false },
          afterpay: { enabled: true },
        },
      },
    })
    await page.goto(`/pay/${disabledToken}`)
    await page.getByTestId('card-payment-method-ocean_card').waitFor()
    assert.equal(
      await page
        .getByTestId('card-payment-method-ocean_card')
        .getAttribute('aria-checked'),
      'true'
    )
    assert.equal(
      await page.getByTestId('card-payment-method-ocean_card').isChecked(),
      true
    )
    const filteredIds = await page
      .locator('[data-testid^="card-payment-method-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')))
    assert.deepEqual(filteredIds, [
      'card-payment-method-ocean_card',
      'card-payment-method-afterpay',
    ])
  })
})
