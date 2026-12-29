import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  formatPayCliUsdFromCents,
  normalizePayCliCreateInput,
  normalizePayCliInvoiceNumber,
  normalizePayCliUuid,
  parsePayCliListQuery,
  type PayCliCreateData,
  type PayCliDetailData,
  type PayCliErrorEnvelope,
  type PayCliLinkData,
  type PayCliListData,
  type PayCliMailState,
  type PayCliResendData,
  type PayCliSuccessEnvelope,
  type PayCliVoidData,
  type PayCliWarning,
} from '../../contracts/src/pay-cli'
import { api, ApiError, asJson, output, payShortDefault, sanitizeDiagnostic } from './runtime'
import { UpgradeRequired } from './version'

export const payFlags: Record<string, string[]> = {
  'pay create': [
    'title',
    'amount',
    'file',
    'email',
    'note',
    'short',
    'no-short',
    'dry-run',
    'yes',
    'confirm',
    'idempotency-key',
  ],
  'pay list': ['status', 'email', 'q', 'limit', 'offset'],
  'pay get': [],
  'pay link': ['short', 'no-short'],
  'pay resend': ['idempotency-key'],
  'pay void': ['yes', 'confirm'],
}

export class PayCommandError extends Error {
  readonly request_id: string
  readonly retryable: boolean
  readonly next_action: string
  readonly bill_no?: string
  readonly idempotency_key?: string
  readonly amount?: string
  readonly gross_cents?: number
  readonly summary?: string
  readonly payment_url?: string
  readonly permission?: string

  constructor(
    readonly code: string,
    message: string,
    options: {
      request_id?: string
      retryable?: boolean
      next_action?: string
      bill_no?: string
      idempotency_key?: string
      amount?: string
      gross_cents?: number
      summary?: string
      payment_url?: string
      permission?: string
    } = {},
  ) {
    super(message)
    this.name = 'PayCommandError'
    this.request_id = options.request_id ?? randomUUID()
    this.retryable = options.retryable ?? false
    this.next_action = options.next_action ?? 'Fix the command arguments and retry.'
    this.bill_no = options.bill_no
    this.idempotency_key = options.idempotency_key
    this.amount = options.amount
    this.gross_cents = options.gross_cents
    this.summary = options.summary
    this.payment_url = options.payment_url
    this.permission = options.permission
  }

  toEnvelope(): PayCliErrorEnvelope {
    return {
      ok: false,
      request_id: this.request_id,
      code: this.code as PayCliErrorEnvelope['code'],
      message: sanitizeDiagnostic(this.message),
      retryable: this.retryable,
      next_action: this.next_action,
      ...(this.bill_no ? { bill_no: this.bill_no } : {}),
      ...(this.idempotency_key ? { idempotency_key: this.idempotency_key } : {}),
      ...(this.amount ? { amount: this.amount } : {}),
      ...(this.gross_cents !== undefined ? { gross_cents: this.gross_cents } : {}),
      ...(this.summary ? { summary: this.summary } : {}),
      ...(this.payment_url ? { payment_url: this.payment_url } : {}),
      ...(this.permission ? { permission: this.permission } : {}),
    }
  }
}

const STATUS_LABELS: Record<string, string> = {
  preview: '预演',
  unpaid: '待付款',
  paid: '已付款',
  approved: '已授权待结算',
  partially_refunded: '部分退款',
  refunded: '已退款',
  failed: '付款失败',
  on_hold: '处理中/待核对',
  canceled: '已作废',
  pending_review: '待人工核对',
}

const MAIL_LABELS: Record<PayCliMailState, string> = {
  not_requested: '未填写邮箱，未发邀请',
  disabled: '邮件开关已关闭，未发邀请',
  pending_confirm: '待确认（正式创建后将尝试入队发送邀请）',
  queued: '邮件邀请已入队（不代表已送达，受 Comms 模板开关与投递状态约束）',
}

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status
}

function resolveShortFlag(values: Record<string, unknown>): boolean {
  if (values.short === true && values['no-short'] === true) {
    throw new PayCommandError('INVALID_INPUT', '--short and --no-short are mutually exclusive.', {
      next_action: 'Pass either --short or --no-short, not both.',
    })
  }
  if (values.short === true) return true
  if (values['no-short'] === true) return false
  return payShortDefault()
}

function requireBillNumber(args: string[], subcommand: string): { number: string; bill_no: string } {
  if (args.length !== 1) {
    throw new PayCommandError('INVALID_INVOICE_NUMBER', `d4u pay ${subcommand} requires exactly one invoice number.`, {
      next_action: `Run: d4u pay ${subcommand} INV-<digits>`,
    })
  }
  const normalized = normalizePayCliInvoiceNumber(args[0])
  if (!normalized) {
    throw new PayCommandError(
      'INVALID_INVOICE_NUMBER',
      'Invoice number must be a positive integer or INV-<digits> (fuzzy matching is not allowed).',
      { next_action: `Provide an exact invoice number, e.g. d4u pay ${subcommand} INV-123456` },
    )
  }
  return normalized
}

function readItemsFile(filePath: string): unknown {
  let text: string
  try {
    text = readFileSync(filePath, 'utf8')
  } catch {
    throw new PayCommandError('INVALID_INPUT', 'Cannot read items file: ' + filePath, {
      next_action: 'Check the --file path and permissions, then retry.',
    })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new PayCommandError('INVALID_INPUT', 'Items file is not valid JSON: ' + filePath, {
      next_action: 'Provide a valid JSON array of [{"title","unit_price","quantity"}].',
    })
  }
  if (!Array.isArray(parsed)) {
    throw new PayCommandError(
      'INVALID_INPUT',
      'items.json must be a JSON array of items: [{"title":"...","unit_price":"80.00","quantity":1}].',
      { next_action: 'Pass email and note via --email / --note flags, and keep items.json as an item array only.' },
    )
  }
  return parsed
}

function isNetworkFailure(error: unknown): boolean {
  if (error instanceof ApiError || error instanceof UpgradeRequired || error instanceof PayCommandError) return false
  return error instanceof Error
}

async function requestWithIdempotentRetry<T>(
  fn: () => Promise<T>,
  meta: { action: 'create' | 'resend'; idempotencyKey: string; billNo?: string },
): Promise<T> {
  const maxRetries = Number.isInteger(Number(process.env.D4U_PAY_NETWORK_RETRIES))
    ? Math.max(0, Math.min(3, Number(process.env.D4U_PAY_NETWORK_RETRIES)))
    : 1
  let lastError: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (error) {
      if (!isNetworkFailure(error)) throw error
      lastError = error
      if (attempt < maxRetries) {
        await new Promise(resolve => setTimeout(resolve, 150))
      }
    }
  }
  const retryHint =
    meta.action === 'create'
      ? `Retry with the exact same parameters and --idempotency-key ${meta.idempotencyKey} (do not generate a new key).`
      : `Retry with: d4u pay resend ${meta.billNo} --idempotency-key ${meta.idempotencyKey}`
  const detail = lastError instanceof Error ? sanitizeDiagnostic(lastError.message) : 'Network failure'
  throw new PayCommandError('NETWORK_ERROR', `Request failed or timed out (${detail}).`, {
    retryable: true,
    bill_no: meta.billNo,
    idempotency_key: meta.idempotencyKey,
    next_action: retryHint,
  })
}

function asPayApiError(error: unknown, fallbackContext: { billNo?: string; idempotencyKey?: string } = {}): never {
  if (error instanceof UpgradeRequired || error instanceof PayCommandError) throw error
  if (error instanceof ApiError) {
    const d = error.details ?? {}
    if (d.ok === false && typeof d.code === 'string') {
      throw new PayCommandError(d.code, String(d.message || error.message), {
        request_id: typeof d.request_id === 'string' ? d.request_id : undefined,
        retryable: typeof d.retryable === 'boolean' ? d.retryable : error.status >= 500,
        next_action: typeof d.next_action === 'string' ? d.next_action : 'Inspect the error and retry.',
        bill_no: typeof d.bill_no === 'string' ? d.bill_no : fallbackContext.billNo,
        idempotency_key: typeof d.idempotency_key === 'string' ? d.idempotency_key : fallbackContext.idempotencyKey,
        amount: typeof d.amount === 'string' ? d.amount : undefined,
        gross_cents: typeof d.gross_cents === 'number' ? d.gross_cents : undefined,
        summary: typeof d.summary === 'string' ? d.summary : undefined,
        payment_url: typeof d.payment_url === 'string' ? d.payment_url : undefined,
        permission: typeof d.permission === 'string' ? d.permission : undefined,
      })
    }
    const code =
      error.status === 401
        ? 'AUTH_REQUIRED'
        : error.status === 403
          ? 'FORBIDDEN'
          : error.status === 404
            ? 'NOT_FOUND'
            : error.status === 409
              ? 'INVOICE_CONFLICT'
              : error.status === 503
                ? 'PAY_CLI_DISABLED'
                : 'INTERNAL_ERROR'
    const nextAction =
      error.status === 401
        ? 'Run d4u login and retry.'
        : error.status === 403
          ? 'Contact an administrator to grant the required pay-cli-* permission.'
          : 'Check status with d4u pay get before retrying.'
    throw new PayCommandError(code, sanitizeDiagnostic(error.message), {
      retryable: error.status >= 500,
      next_action: nextAction,
      bill_no: fallbackContext.billNo,
      idempotency_key: fallbackContext.idempotencyKey,
      permission: typeof d.permission === 'string' ? d.permission : undefined,
    })
  }
  throw error
}

function whitelistCreateResponse(raw: PayCliSuccessEnvelope<PayCliCreateData>): PayCliSuccessEnvelope<PayCliCreateData> {
  const d = raw.data
  const warnings = Array.isArray(raw.warnings)
    ? (raw.warnings.filter((w): w is PayCliWarning => typeof w === 'string') as PayCliWarning[])
    : undefined
  return {
    ok: true,
    request_id: String(raw.request_id),
    ...(raw.idempotency_key ? { idempotency_key: String(raw.idempotency_key) } : {}),
    data: {
      dry_run: Boolean(d.dry_run),
      bill_no: d.bill_no ?? null,
      invoice_number: d.invoice_number ?? null,
      currency_code: 'usd',
      amount: String(d.amount),
      gross_cents: Number(d.gross_cents),
      captured_cents: Number(d.captured_cents ?? 0),
      status: d.status,
      ...(d.confirm_required !== undefined ? { confirm_required: Boolean(d.confirm_required) } : {}),
      payment_url: d.payment_url ?? null,
      short_url: d.short_url ?? null,
      mail: d.mail,
      items: Array.isArray(d.items)
        ? d.items.map(i => ({
            title: String(i.title),
            quantity: Number(i.quantity),
            unit_price: String(i.unit_price),
            unit_price_cents: Number(i.unit_price_cents),
            total_cents: Number(i.total_cents),
          }))
        : [],
    },
    ...(warnings?.length ? { warnings } : {}),
  }
}

function whitelistListResponse(raw: PayCliSuccessEnvelope<PayCliListData>): PayCliSuccessEnvelope<PayCliListData> {
  const d = raw.data
  return {
    ok: true,
    request_id: String(raw.request_id),
    data: {
      rows: (Array.isArray(d.rows) ? d.rows : []).map(r => ({
        bill_no: String(r.bill_no),
        invoice_number: String(r.invoice_number),
        title: String(r.title),
        currency_code: String(r.currency_code),
        amount: String(r.amount),
        gross_cents: Number(r.gross_cents),
        captured_cents: Number(r.captured_cents),
        refunded_cents: Number(r.refunded_cents),
        net_cents: Number(r.net_cents),
        payment_status: r.payment_status,
        risk_status: r.risk_status,
        gateway: r.gateway ?? null,
        recipient_email_masked: r.recipient_email_masked ?? null,
        created_at: r.created_at ?? null,
        paid_at: r.paid_at ?? null,
      })),
      total: Number(d.total ?? 0),
      limit: Number(d.limit ?? 20),
      offset: Number(d.offset ?? 0),
    },
  }
}

function whitelistDetailResponse(raw: PayCliSuccessEnvelope<PayCliDetailData>): PayCliSuccessEnvelope<PayCliDetailData> {
  const d = raw.data
  return {
    ok: true,
    request_id: String(raw.request_id),
    data: {
      bill_no: String(d.bill_no),
      invoice_number: String(d.invoice_number),
      title: String(d.title),
      items: (Array.isArray(d.items) ? d.items : []).map(i => ({
        title: String(i.title),
        quantity: Number(i.quantity),
        unit_price: i.unit_price ?? null,
        unit_price_cents: i.unit_price_cents ?? null,
        total_cents: i.total_cents ?? null,
      })),
      note: d.note ?? null,
      recipient_email: d.recipient_email ?? null,
      contact_version: Number(d.contact_version ?? 0),
      currency_code: String(d.currency_code),
      amount: String(d.amount),
      gross_cents: Number(d.gross_cents),
      captured_cents: Number(d.captured_cents),
      refunded_cents: Number(d.refunded_cents),
      net_cents: Number(d.net_cents),
      payment_status: d.payment_status,
      risk_status: d.risk_status,
      risk_reasons: Array.isArray(d.risk_reasons) ? d.risk_reasons.map(String) : [],
      order_status: d.order_status ?? null,
      gateway: d.gateway ?? null,
      transaction_summary: d.transaction_summary ?? null,
      created_at: d.created_at ?? null,
      paid_at: d.paid_at ?? null,
      payment_url: d.payment_url ?? null,
      can_share_link: Boolean(d.can_share_link),
      can_resend: Boolean(d.can_resend),
      can_void: Boolean(d.can_void),
      unified_active: Boolean(d.unified_active),
    },
  }
}

function whitelistLinkResponse(raw: PayCliSuccessEnvelope<PayCliLinkData>): PayCliSuccessEnvelope<PayCliLinkData> {
  const d = raw.data
  return {
    ok: true,
    request_id: String(raw.request_id),
    data: {
      bill_no: String(d.bill_no),
      invoice_number: String(d.invoice_number),
      payment_url: String(d.payment_url),
      short_url: d.short_url ?? null,
      short_expires_at: d.short_expires_at ?? null,
    },
  }
}

function whitelistResendResponse(raw: PayCliSuccessEnvelope<PayCliResendData>): PayCliSuccessEnvelope<PayCliResendData> {
  const d = raw.data
  return {
    ok: true,
    request_id: String(raw.request_id),
    ...(raw.idempotency_key ? { idempotency_key: String(raw.idempotency_key) } : {}),
    data: {
      bill_no: String(d.bill_no),
      invoice_number: String(d.invoice_number),
      queued: true,
      mail: 'queued',
      contact_version: Number(d.contact_version ?? 0),
    },
  }
}

function whitelistVoidResponse(raw: PayCliSuccessEnvelope<PayCliVoidData>): PayCliSuccessEnvelope<PayCliVoidData> {
  const d = raw.data
  return {
    ok: true,
    request_id: String(raw.request_id),
    data: {
      bill_no: String(d.bill_no),
      invoice_number: String(d.invoice_number),
      status: d.status,
      order_status: d.order_status ?? null,
      payment_url: null,
    },
  }
}

async function handleCreate(args: string[], values: Record<string, unknown>) {
  if (args.length > 0) {
    throw new PayCommandError('INVALID_INPUT', 'd4u pay create does not accept positional arguments.', {
      next_action: 'Use --title and --amount, or --file <items.json>.',
    })
  }
  const hasFile = values.file !== undefined
  const hasTitle = values.title !== undefined
  const hasAmount = values.amount !== undefined
  if (hasFile && (hasTitle || hasAmount)) {
    throw new PayCommandError('INVALID_INPUT', '--file cannot be combined with --title or --amount.', {
      next_action: 'Use either --title <t> --amount <usd> or --file <items.json>.',
    })
  }
  if (!hasFile && (!hasTitle || !hasAmount)) {
    throw new PayCommandError('INVALID_INPUT', 'Provide --title and --amount, or --file <items.json>.', {
      next_action: 'Example: d4u pay create --title "Custom Pendant Deposit" --amount 100.00',
    })
  }

  const rawItems = hasFile
    ? readItemsFile(String(values.file))
    : [{ title: String(values.title), unit_price: String(values.amount), quantity: 1 }]
  const wantShort = resolveShortFlag(values)
  const dryRun = values['dry-run'] === true
  const confirmed = values.yes === true || values.confirm === true

  const candidate: Record<string, unknown> = {
    items: rawItems,
    ...(values.email !== undefined ? { email: String(values.email) } : {}),
    ...(values.note !== undefined ? { note: String(values.note) } : {}),
    ...(wantShort ? { short: true } : {}),
    ...(dryRun ? { dry_run: true } : {}),
    ...(confirmed ? { confirmed: true } : {}),
  }
  const normalized = normalizePayCliCreateInput(candidate)
  if (!normalized.ok) {
    throw new PayCommandError(normalized.code, normalized.message, {
      next_action: 'Fix the invoice items or parameters and retry.',
    })
  }

  let idempotencyKey: string | undefined
  if (values['idempotency-key'] !== undefined) {
    const valid = normalizePayCliUuid(values['idempotency-key'])
    if (!valid) {
      throw new PayCommandError('INVALID_IDEMPOTENCY_KEY', '--idempotency-key must be a valid RFC UUID.', {
        next_action: 'Provide a valid UUID (e.g. 123e4567-e89b-42d3-a456-426614174000) or omit it to auto-generate.',
      })
    }
    idempotencyKey = valid
  } else if (!dryRun) {
    idempotencyKey = randomUUID()
  }

  const body: Record<string, unknown> = {
    items: normalized.data.items.map(i => ({
      title: i.title,
      unit_price: i.unit_price,
      quantity: i.quantity,
    })),
    ...(normalized.data.email ? { email: normalized.data.email } : {}),
    ...(normalized.data.note ? { note: normalized.data.note } : {}),
    ...(wantShort ? { short: true } : {}),
    ...(dryRun ? { dry_run: true } : {}),
    ...(confirmed ? { confirmed: true } : {}),
  }

  const client = api()
  let raw: PayCliSuccessEnvelope<PayCliCreateData>
  try {
    if (dryRun) {
      raw = await client.request<PayCliSuccessEnvelope<PayCliCreateData>>('pay/invoices', body, 'POST')
    } else {
      raw = await requestWithIdempotentRetry(
        () => client.request<PayCliSuccessEnvelope<PayCliCreateData>>('pay/invoices', body, 'POST', { idempotencyKey }),
        { action: 'create', idempotencyKey: idempotencyKey! },
      )
    }
  } catch (error) {
    asPayApiError(error, { idempotencyKey })
  }

  const clean = whitelistCreateResponse(raw)
  const d = clean.data
  output(clean, () => {
    if (d.dry_run) {
      console.log(`预演  USD ${d.amount}  (${d.items.length} 项)`)
      if (d.confirm_required) console.log('提示  总额超过 USD 2,000.00，正式开单需显式加 --yes')
      if (wantShort) console.log('短链  正式创建时将签发收款短链')
      console.log(MAIL_LABELS[d.mail])
      return
    }
    console.log(`${d.bill_no}  ${statusLabel(d.status)}  USD ${d.amount}`)
    if (d.payment_url) console.log(`付款链接  ${d.payment_url}`)
    if (d.short_url) console.log(`短链      ${d.short_url}`)
    console.log(MAIL_LABELS[d.mail])
    if (clean.warnings?.includes('SHORT_UNAVAILABLE')) {
      console.error(`警告: 短链暂不可用，账单 ${d.bill_no} 已创建成功，请勿换键重开；可补跑: d4u pay link ${d.bill_no} --short`)
    }
    if (clean.warnings?.includes('DETAIL_PENDING_RECHECK')) {
      console.error(`提示: 账单 ${d.bill_no} 已创建但详情暂未就绪，请运行: d4u pay get ${d.bill_no}`)
    }
    if (clean.warnings?.includes('EMAIL_QUEUE_PENDING_RECONCILE')) {
      console.error(`提示: 账单 ${d.bill_no} 邮件出箱待后台补偿，请勿换键重开。`)
    }
  })
}

async function handleList(args: string[], values: Record<string, unknown>) {
  if (args.length > 0) {
    throw new PayCommandError('INVALID_QUERY', 'd4u pay list does not accept positional arguments.', {
      next_action: 'Use --status, --email, --q, --limit, or --offset.',
    })
  }
  const rawQuery: Record<string, unknown> = {}
  for (const key of ['status', 'email', 'q', 'limit', 'offset']) {
    if (values[key] !== undefined) rawQuery[key] = String(values[key])
  }
  const parsed = parsePayCliListQuery(rawQuery)
  if (!parsed.ok) {
    throw new PayCommandError(parsed.code, parsed.message, {
      next_action: 'Example: d4u pay list --status unpaid --limit 20',
    })
  }
  const params = new URLSearchParams()
  if (parsed.data.status) params.set('status', parsed.data.status)
  if (parsed.data.email) params.set('email', parsed.data.email)
  if (parsed.data.q) params.set('q', parsed.data.q)
  params.set('limit', String(parsed.data.limit))
  params.set('offset', String(parsed.data.offset))

  const client = api()
  let raw: PayCliSuccessEnvelope<PayCliListData>
  try {
    raw = await client.request<PayCliSuccessEnvelope<PayCliListData>>('pay/invoices?' + params.toString(), undefined, 'GET')
  } catch (error) {
    asPayApiError(error)
  }

  const clean = whitelistListResponse(raw)
  output(clean, () => {
    const { rows, total, limit, offset } = clean.data
    if (!rows.length) {
      console.log(`共 0 条账单 (limit=${limit}, offset=${offset})`)
      return
    }
    for (const r of rows) {
      const emailPart = r.recipient_email_masked ? `  ${r.recipient_email_masked}` : ''
      const paidPart = r.captured_cents > 0 ? `  实收 USD ${formatPayCliUsdFromCents(r.captured_cents)}` : ''
      const refundPart = r.refunded_cents > 0 ? `  已退 USD ${formatPayCliUsdFromCents(r.refunded_cents)}  净收 USD ${formatPayCliUsdFromCents(r.net_cents)}` : ''
      const riskPart = r.risk_status === 'review' ? '  [需核对]' : ''
      console.log(`${r.bill_no}  ${statusLabel(r.payment_status)}${riskPart}  USD ${r.amount}${paidPart}${refundPart}${emailPart}  ${r.title}`)
    }
    console.log(`共 ${total} 条 (本页 ${rows.length} 条, limit=${limit}, offset=${offset})`)
  })
}

async function handleGet(args: string[]) {
  const { number, bill_no } = requireBillNumber(args, 'get')
  const client = api()
  let raw: PayCliSuccessEnvelope<PayCliDetailData>
  try {
    raw = await client.request<PayCliSuccessEnvelope<PayCliDetailData>>(`pay/invoices/${number}`, undefined, 'GET')
  } catch (error) {
    asPayApiError(error, { billNo: bill_no })
  }

  const clean = whitelistDetailResponse(raw)
  const d = clean.data
  output(clean, () => {
    console.log(`${d.bill_no}  ${statusLabel(d.payment_status)}  USD ${d.amount}`)
    console.log(`标题      ${d.title}`)
    for (const item of d.items) {
      const price = item.unit_price !== null ? `USD ${item.unit_price}` : '-'
      console.log(`  - ${item.title} × ${item.quantity} (${price})`)
    }
    console.log(
      `金额      应收 USD ${formatPayCliUsdFromCents(d.gross_cents)} | 实收 USD ${formatPayCliUsdFromCents(d.captured_cents)} | 已退 USD ${formatPayCliUsdFromCents(d.refunded_cents)} | 净收 USD ${formatPayCliUsdFromCents(d.net_cents)}`,
    )
    if (d.risk_status === 'review') console.log(`风险      需核对 (${d.risk_reasons.join(', ')})`)
    if (d.recipient_email) console.log(`联系邮箱  ${d.recipient_email}`)
    if (d.note) console.log(`客户备注  ${d.note}`)
    if (d.gateway || d.transaction_summary) {
      console.log(`渠道/交易 ${d.gateway ?? '-'}  ${d.transaction_summary ?? '-'}`)
    }
    if (d.paid_at) console.log(`实付时间  ${d.paid_at}`)
    if (d.payment_url) console.log(`付款链接  ${d.payment_url}`)
    else console.log('付款链接  不可分发')
  })
}

async function handleLink(args: string[], values: Record<string, unknown>) {
  const { number, bill_no } = requireBillNumber(args, 'link')
  const wantShort = resolveShortFlag(values)
  const client = api()
  let raw: PayCliSuccessEnvelope<PayCliLinkData>
  try {
    raw = wantShort
      ? await client.request<PayCliSuccessEnvelope<PayCliLinkData>>(`pay/invoices/${number}/link`, { short: true }, 'POST')
      : await client.request<PayCliSuccessEnvelope<PayCliLinkData>>(`pay/invoices/${number}/link`, undefined, 'GET')
  } catch (error) {
    asPayApiError(error, { billNo: bill_no })
  }

  const clean = whitelistLinkResponse(raw)
  const d = clean.data
  output(clean, () => {
    console.log(d.bill_no)
    console.log(`付款链接  ${d.payment_url}`)
    if (d.short_url) console.log(`短链      ${d.short_url}`)
  })
}

async function handleResend(args: string[], values: Record<string, unknown>) {
  const { number, bill_no } = requireBillNumber(args, 'resend')
  let idempotencyKey: string
  if (values['idempotency-key'] !== undefined) {
    const valid = normalizePayCliUuid(values['idempotency-key'])
    if (!valid) {
      throw new PayCommandError('INVALID_IDEMPOTENCY_KEY', '--idempotency-key must be a valid RFC UUID.', {
        bill_no,
        next_action: 'Provide a valid UUID or omit --idempotency-key to auto-generate.',
      })
    }
    idempotencyKey = valid
  } else {
    idempotencyKey = randomUUID()
  }

  const client = api()
  let raw: PayCliSuccessEnvelope<PayCliResendData>
  try {
    raw = await requestWithIdempotentRetry(
      () => client.request<PayCliSuccessEnvelope<PayCliResendData>>(`pay/invoices/${number}/resend`, {}, 'POST', { idempotencyKey }),
      { action: 'resend', idempotencyKey, billNo: bill_no },
    )
  } catch (error) {
    asPayApiError(error, { billNo: bill_no, idempotencyKey })
  }

  const clean = whitelistResendResponse(raw)
  output(clean, () => {
    console.log(`${clean.data.bill_no}  ${MAIL_LABELS.queued}`)
  })
}

async function handleVoid(args: string[], values: Record<string, unknown>) {
  const { number, bill_no } = requireBillNumber(args, 'void')
  const confirmed = values.yes === true || values.confirm === true
  const client = api()
  let raw: PayCliSuccessEnvelope<PayCliVoidData>
  try {
    // Void MUST NEVER auto-retry on network error or timeout.
    raw = await client.request<PayCliSuccessEnvelope<PayCliVoidData>>(
      `pay/invoices/${number}/void`,
      confirmed ? { confirmed: true } : {},
      'POST',
    )
  } catch (error) {
    if (isNetworkFailure(error)) {
      const detail = error instanceof Error ? sanitizeDiagnostic(error.message) : 'Network failure'
      throw new PayCommandError('VOID_RESULT_UNKNOWN', `Network error or timeout while voiding ${bill_no} (${detail}).`, {
        retryable: false,
        bill_no,
        next_action: `Do not blindly retry void. Run d4u pay get ${bill_no} to verify status first.`,
      })
    }
    asPayApiError(error, { billNo: bill_no })
  }

  const clean = whitelistVoidResponse(raw)
  output(clean, () => {
    console.log(`${clean.data.bill_no}  ${statusLabel(clean.data.status)}`)
  })
}

export async function payCommand(subcommand: string, args: string[], values: Record<string, unknown>) {
  switch (subcommand) {
    case 'create':
      return handleCreate(args, values)
    case 'list':
      return handleList(args, values)
    case 'get':
      return handleGet(args)
    case 'link':
      return handleLink(args, values)
    case 'resend':
      return handleResend(args, values)
    case 'void':
      return handleVoid(args, values)
    default:
      throw new PayCommandError('INVALID_INPUT', 'Unknown pay subcommand. Run d4u --help', {
        next_action: 'Use one of: create, list, get, link, resend, void.',
      })
  }
}

export function handlePayModeError(error: unknown) {
  if (error instanceof UpgradeRequired) {
    process.exitCode = 42
    if (asJson) {
      console.log(
        JSON.stringify({
          ok: false,
          request_id: randomUUID(),
          retryable: false,
          next_action: 'Run d4u upgrade and retry.',
          ...error.details,
        }),
      )
    } else {
      console.error(error.message)
    }
    return
  }

  process.exitCode = 1
  const payErr =
    error instanceof PayCommandError
      ? error
      : new PayCommandError(
          'INVALID_INPUT',
          error instanceof Error ? sanitizeDiagnostic(error.message) : 'Pay command failed.',
          { next_action: 'Run d4u --help to check d4u pay usage.' },
        )

  const envelope = payErr.toEnvelope()
  if (asJson) {
    console.log(JSON.stringify(envelope))
    return
  }

  console.error(`[${envelope.code}] ${envelope.message}`)
  if (envelope.summary) console.error(`摘要      ${envelope.summary}`)
  if (envelope.bill_no) console.error(`账单号    ${envelope.bill_no}`)
  if (envelope.idempotency_key) console.error(`幂等键    ${envelope.idempotency_key}`)
  if (envelope.payment_url) console.error(`付款链接  ${envelope.payment_url}`)
  console.error(`下一步    ${envelope.next_action}`)
}
