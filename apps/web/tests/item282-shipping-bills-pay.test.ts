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
  describeStoreError,
  formatPaymentCardItemKind,
  formatShippingFeeBillBadge,
  formatShippingMethodTransition,
  isShippingFeeBillItem,
  isShippingUpgrade,
  paymentTargetId,
  resolvePaymentCardItemReference,
  resolvePaymentCardItemTitle,
  runStatelessReturnCheck,
  shouldClearCardAttemptOnConflict,
  StoreApiError,
  type PaymentCardReceipt,
  type PublicCustomOrderCardItem,
  type PublicPaymentCard,
  type PublicShippingFeeBillCardItem,
} from '../src/lib/store-api.ts'

const WEB_ROOT = resolve(import.meta.dirname, '..')
const HOST = '127.0.0.1'
const SHOP_HOST = 'shop.example.test'

const INVOICE_TOKEN = 'inv_4abp.dlltXvAz9fcGwy6rU7fxZTE-'
const INVOICE_PATH = `/pay/${INVOICE_TOKEN}`
const LEGACY_INVOICE_KEY = 'mo_1a2b3c4'

const STANDALONE_SHIPPING_TOKEN = 'tok_item282_shipping_only_0001'
const MIXED_CARD_TOKEN = 'tok_item282_mixed_bundle_0002'
const NOT_PAYABLE_TOKEN = 'tok_item282_not_payable_0003'
const UNALLOCATED_TOKEN = 'tok_item282_unallocated_0004'
const RETURN_REF_STANDALONE =
  'rt_item282standalone0000000000000000000000001'
const RETURN_REF_MIXED =
  'rt_item282mixed000000000000000000000000000002'
const RETURN_REF_UNALLOCATED =
  'rt_item282unallocated000000000000000000000003'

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
  it('aligns paymentTargetId, shipping badges, transitions, and backward-compatible absent item_type with @d4u/contracts', () => {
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

  it('maps 409 SHIPPING_BILL_NOT_PAYABLE and 409 UNALLOCATED_NEEDS_REFUND cleanly and routes stateless return unallocated capture honestly', async () => {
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
    assert.match(unallocatedCopy, /support@custom365d\.com/i)

    const outcome = await runStatelessReturnCheck(
      { returnRef: RETURN_REF_UNALLOCATED },
      {
        confirmFn: async () => {
          throw unallocatedErr
        },
      }
    )
    assert.equal(outcome.kind, 'unallocated')
    if (outcome.kind === 'unallocated') {
      assert.equal(outcome.cleanupLocal, true)
      assert.match(outcome.message, /support@custom365d\.com/i)
    }
  })

  it('enforces zero backdrop-blur / backdrop-filter across modified payment checkout files', () => {
    for (const relPath of [
      'src/lib/store-api.ts',
      'src/components/CardCheckoutClient.tsx',
      'src/components/PaymentReturnClient.tsx',
    ]) {
      const content = readFileSync(join(WEB_ROOT, relPath), 'utf8')
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(content),
        false,
        `${relPath} must not contain backdrop-blur or backdrop-filter`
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
  intentCalls: Array<{ token: string; body: Record<string, unknown> }>
  intentReplies: Map<string, { status: number; body: Record<string, unknown> }>
  returnReplies: Map<string, { status: number; body: Record<string, unknown> }>
  invoiceCalls: Array<{ path: string; body: Record<string, unknown> }>
  invoiceStatus: 'unpaid' | 'paid'
}

describe('Item 282 · Real Next.js + Playwright Chromium E2E (/pay/[token], /pay/return, /pay/inv_..., /payit)', () => {
  const state: MockState = {
    cards: new Map(),
    intentCalls: [],
    intentReplies: new Map(),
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
        items: [{ title: 'Custom Engraving Adjustment', quantity: 1, unit_price: 120.5 }],
        payment_choice: { provider_id: 'pp_paypal_paypal', version: 1 },
        ocean_allowed: true,
        payment_methods: [
          { id: 'pp_paypal_paypal', enabled: true, label: 'PayPal' },
          { id: 'pp_oceanpayment_oceanpayment', enabled: true, label: 'Credit Card' },
        ],
      }
      if (suffix === 'GET' || suffix === '/complete') {
        res.end(JSON.stringify({ invoice: invoiceView }))
        return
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
      const reply = state.returnReplies.get(ref)
      if (reply) {
        res.writeHead(reply.status).end(JSON.stringify(reply.body))
        return
      }
      res.writeHead(404).end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }))
      return
    }

    // 4. Payment card GET & POST payment-intents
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
      const card = state.cards.get(token)
      if (card) {
        res.end(JSON.stringify(card))
        return
      }
    }

    res.writeHead(404).end(JSON.stringify({ code: 'NOT_FOUND', message: 'Not found' }))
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
    state.intentCalls.length = 0
    state.intentReplies.clear()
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
          shipping_fee_bill_id: SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.shipping_fee_bill_id,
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

    // Mandatory item checkbox is checked and disabled
    const checkbox = shippingRow.locator('input[type="checkbox"]')
    assert.equal(await checkbox.isChecked(), true)
    assert.equal(await checkbox.isDisabled(), true)

    // Submit payment -> navigates to /pay/return and shows shipping receipt
    await page.getByTestId('card-pay-button').click()
    await page.getByTestId('return-settled-receipt').waitFor()

    assert.equal(state.intentCalls.length, 1)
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
          shipping_fee_bill_id: SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.shipping_fee_bill_id,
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
      .getByTestId(`receipt-shipping-item-${SAMPLE_STANDALONE_LEGACY_SHIPPING_ITEM.bill_no}`)
      .innerText()
    assert.match(paidShipRowText, /Order #WC-10942/)
    assert.match(paidShipRowText, /DHL Express Insured/)
  })

  it('supports mixed bundled card deselection, sends exact paymentTargetId values, captures 2x DPR screenshot, and shows settled total + deselected notice on receipt', async () => {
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
          shipping_fee_bill_id: SAMPLE_SHIPPING_UPGRADE_ITEM.shipping_fee_bill_id,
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
        expires_at: '2099-12-31T00:00:00.000Z',
      },
    })
    state.returnReplies.set(RETURN_REF_MIXED, {
      status: 200,
      body: { status: 'settled', receipt: settledReceipt },
    })

    await page.goto(`/pay/${MIXED_CARD_TOKEN}`)
    await page.getByRole('heading', { name: 'Review Your Order & Shipping' }).waitFor()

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

    // Optional 2x DPR visual verification screenshot capture when requested
    if (process.env.ITEM282_CAPTURE_SCREENSHOT) {
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({
        path: process.env.ITEM282_CAPTURE_SCREENSHOT,
        fullPage: true,
      })
    }

    // Deselect custom order -> total drops cleanly to $65.00
    await page
      .getByTestId(`card-item-${SAMPLE_CUSTOM_ITEM.custom_order_id}`)
      .locator('input[type="checkbox"]')
      .uncheck()

    assert.match(
      await page.getByTestId('card-summary-total').innerText(),
      /\$65\.00/
    )

    // Submit -> verifies selected_order_ids contains ONLY the shipping_fee_bill_id
    await page.getByTestId('card-pay-button').click()
    await page.getByTestId('return-settled-receipt').waitFor()

    assert.equal(state.intentCalls.length, 1)
    assert.deepEqual(state.intentCalls[0].body.selected_order_ids, [
      SAMPLE_SHIPPING_UPGRADE_ITEM.shipping_fee_bill_id,
    ])
    assert.equal('amount_overrides_cents' in state.intentCalls[0].body, false)

    // Load paid card directly and check settled_total_cents + deselected_order_ids notice
    state.cards.set(MIXED_CARD_TOKEN, {
      ...mixedCard,
      status: 'paid',
      effective_status: 'paid',
      receipt: settledReceipt,
      settled_total_cents: 6500,
      settled_items: [
        {
          item_type: 'shipping_fee_bill',
          shipping_fee_bill_id: SAMPLE_SHIPPING_UPGRADE_ITEM.shipping_fee_bill_id,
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
    })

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

  it('recovers cleanly from 409 SHIPPING_BILL_NOT_PAYABLE with refresh action and handles 409 UNALLOCATED_NEEDS_REFUND honestly without pay-again prompt', async () => {
    const openCard: PublicPaymentCard = {
      card_no: 'CC-282-CONFLICT',
      status: 'open',
      effective_status: 'open',
      masked_customer_email: 'r***@example.com',
      currency_code: 'usd',
      total_amount_cents: 6500,
      suggested_total_cents: 6500,
      expires_at: '2099-12-31T00:00:00.000Z',
      ocean_over_limit: false,
      ocean_exempt: false,
      items: [SAMPLE_SHIPPING_UPGRADE_ITEM],
      receipt: null,
    }
    state.cards.set(NOT_PAYABLE_TOKEN, openCard)
    state.intentReplies.set(NOT_PAYABLE_TOKEN, {
      status: 409,
      body: {
        code: 'SHIPPING_BILL_NOT_PAYABLE',
        message: 'Shipping bill is unavailable for this card',
      },
    })

    await page.goto(`/pay/${NOT_PAYABLE_TOKEN}`)
    await page.getByTestId('card-pay-button').click()

    await page.getByTestId('refresh-shipping-bill-card').waitFor()
    const bodyText = await page.locator('main').innerText()
    assert.match(
      bodyText,
      /This shipping fee bill is no longer payable — it may have already been settled or updated\./
    )

    // Simulate bill already settled / card cancelled when user refreshes card state
    state.cards.set(NOT_PAYABLE_TOKEN, {
      ...openCard,
      status: 'cancelled',
      effective_status: 'cancelled',
    })
    await page.getByTestId('refresh-shipping-bill-card').click()
    await page
      .getByRole('heading', { name: 'This Payment Card Was Cancelled' })
      .waitFor()

    // Now test 409 UNALLOCATED_NEEDS_REFUND on checkout (no pay button, support@custom365d.com + reference)
    state.cards.set(UNALLOCATED_TOKEN, {
      ...openCard,
      card_no: 'CC-282-UNALLOC',
    })
    state.intentReplies.set(UNALLOCATED_TOKEN, {
      status: 409,
      body: {
        code: 'UNALLOCATED_NEEDS_REFUND',
        message: 'Payment was captured and requires refund review',
      },
    })
    await page.goto(`/pay/${UNALLOCATED_TOKEN}`)
    await page.getByTestId('card-pay-button').click()

    const unallocatedCard = page.getByTestId('card-unallocated-capture')
    await unallocatedCard.waitFor()
    const unallocatedText = await unallocatedCard.innerText()
    assert.match(unallocatedText, /Please Do Not Pay Again/i)
    assert.match(unallocatedText, /support@custom365d\.com/i)
    assert.match(unallocatedText, /CC-282-UNALLOC/)
    assert.equal(await page.getByTestId('card-pay-button').count(), 0)

    // Also verify /pay/return stateless 409 UNALLOCATED_NEEDS_REFUND renders honest unallocated state
    state.returnReplies.set(RETURN_REF_UNALLOCATED, {
      status: 409,
      body: {
        code: 'UNALLOCATED_NEEDS_REFUND',
        message: 'Payment was captured and requires refund review',
      },
    })
    await page.goto(
      `/pay/return?ref=${encodeURIComponent(RETURN_REF_UNALLOCATED)}&target=card`
    )
    const returnUnallocated = page.getByTestId('return-unallocated-capture')
    await returnUnallocated.waitFor()
    const returnUnallocText = await returnUnallocated.innerText()
    assert.match(returnUnallocText, /Please Do Not Pay Again/i)
    assert.match(returnUnallocText, /support@custom365d\.com/i)
    assert.match(returnUnallocText, new RegExp(RETURN_REF_UNALLOCATED))
  })

  it('keeps /pay/inv_... manual invoice checkout, return confirmation, and /payit/* 302 redirect intact with zero regressions', async () => {
    // 1. /payit/:number/:key -> 302 to /pay/inv_...
    const req = request({
      host: HOST,
      port,
      method: 'GET',
      path: `/payit/200005/${LEGACY_INVOICE_KEY}?utm=regression`,
      headers: {
        Host: SHOP_HOST,
        'X-Forwarded-Host': SHOP_HOST,
        'X-Forwarded-Proto': 'https',
      },
    })
    req.end()
    const [redirectRes] = await once(req, 'response')
    redirectRes.resume()
    assert.equal(redirectRes.statusCode, 302)
    assert.equal(redirectRes.headers.location, INVOICE_PATH)

    // 2. /pay/inv_... unpaid checkout view renders item and amount cleanly
    await page.goto(INVOICE_PATH)
    await page.getByTestId('invoice-pay-button').waitFor()
    const unpaidText = await page.locator('main').innerText()
    assert.match(unpaidText, /Custom Engraving Adjustment/)
    assert.match(unpaidText, /\$120\.50/)

    // 3. /pay/inv_...?payment_return=1 triggers completion check and shows paid receipt
    state.invoiceStatus = 'paid'
    await page.goto(`${INVOICE_PATH}?payment_return=1`)
    await page.getByTestId('invoice-paid-receipt').waitFor()
    assert.ok(state.invoiceCalls.some((c) => c.path === '/complete'))
  })
})
