import { randomUUID } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { MedusaError } from '@medusajs/framework/utils'
import {
  formatPayCliUsdFromCents,
  normalizePayCliCreateInput,
  normalizePayCliInvoiceNumber,
  normalizePayCliUuid,
  parsePayCliListQuery,
  PayCliLinkRequestSchema,
  PayCliResendRequestSchema,
  PayCliVoidRequestSchema,
  PAY_CLI_CONFIRM_THRESHOLD_CENTS,
  PAY_CLI_FORBIDDEN_FIELDS,
  requiresPayCliCreateConfirmation,
  type PayCliCreateData,
  type PayCliErrorCode,
  type PayCliErrorEnvelope,
  type PayCliLinkData,
  type PayCliMailState,
  type PayCliResendData,
  type PayCliSuccessEnvelope,
  type PayCliVoidData,
  type PayCliWarning,
} from '../../shared/contracts'
import { sha256 } from '../../modules/payment-shared/security'
import { createInvoice, validateInvoice } from '../invoices'
import { invoiceAction, type InvoiceActionHooks } from '../invoice-actions'
import { markAuditCommitted, payCliAuditRow } from '../staff-audit'
import { cliActor } from './auth'
import { PayAuditError, persistPayAudit, safePayLog, writePayAudit, type AuditQueryable } from './pay-audit'
import {
  getCliPayInvoiceRow,
  isOwnedManualUnallocatedRecord,
  listCliPayInvoices,
  shareableCliPaymentUrl,
  toPayCliDetail,
} from './pay-query'
import { issueAndVerifyPayShortLink, type PayShortLinkDeps } from './pay-shortlink'

export type PayCliAction = 'create' | 'list' | 'get' | 'link' | 'resend' | 'void'

export interface PayCliRouteDeps {
  createInvoice?: typeof createInvoice
  invoiceAction?: typeof invoiceAction
  listInvoices?: typeof listCliPayInvoices
  getInvoiceRow?: typeof getCliPayInvoiceRow
  shortLink?: PayShortLinkDeps
  auditDb?: AuditQueryable
}

function sendOk<T>(
  res: MedusaResponse,
  status: number,
  requestId: string,
  data: T,
  extra?: { idempotency_key?: string; warnings?: PayCliWarning[] },
) {
  const body: PayCliSuccessEnvelope<T> = {
    ok: true,
    request_id: requestId,
    ...(extra?.idempotency_key ? { idempotency_key: extra.idempotency_key } : {}),
    data,
    ...(extra?.warnings?.length ? { warnings: extra.warnings } : {}),
  }
  return res.status(status).json(body)
}

function sendError(
  res: MedusaResponse,
  status: number,
  requestId: string,
  code: PayCliErrorCode,
  message: string,
  options: {
    retryable?: boolean
    next_action: string
    bill_no?: string
    idempotency_key?: string
    amount?: string
    gross_cents?: number
    summary?: string
    payment_url?: string
  },
) {
  const body: PayCliErrorEnvelope = {
    ok: false,
    request_id: requestId,
    code,
    message,
    retryable: options.retryable ?? false,
    next_action: options.next_action,
    ...(options.bill_no ? { bill_no: options.bill_no } : {}),
    ...(options.idempotency_key ? { idempotency_key: options.idempotency_key } : {}),
    ...(options.amount ? { amount: options.amount } : {}),
    ...(options.gross_cents !== undefined ? { gross_cents: options.gross_cents } : {}),
    ...(options.summary ? { summary: options.summary } : {}),
    ...(options.payment_url ? { payment_url: options.payment_url } : {}),
  }
  return res.status(status).json(body)
}

function detectStrictObjectError(raw: unknown, schema: { safeParse: (v: unknown) => any }):
  | { ok: true; data: any }
  | { ok: false; code: 'INVALID_INPUT' | 'FORBIDDEN_FIELD'; message: string } {
  const input = raw === undefined ? {} : raw
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Request body must be a JSON object.' }
  }
  for (const key of Object.keys(input as Record<string, unknown>)) {
    if ((PAY_CLI_FORBIDDEN_FIELDS as readonly string[]).includes(key)) {
      return { ok: false, code: 'FORBIDDEN_FIELD', message: `Field '${key}' is not allowed in d4u pay.` }
    }
  }
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    if (issue?.code === 'unrecognized_keys' && 'keys' in issue && Array.isArray(issue.keys)) {
      return { ok: false, code: 'INVALID_INPUT', message: `Unknown field(s): ${issue.keys.join(', ')}.` }
    }
    return { ok: false, code: 'INVALID_INPUT', message: issue?.message || 'Invalid request payload.' }
  }
  return { ok: true, data: parsed.data }
}

function mapInvoiceConflictCode(code?: string): PayCliErrorCode {
  switch (code) {
    case 'INVOICE_PAID':
    case 'INVOICE_APPROVED':
    case 'INVOICE_ON_HOLD':
    case 'INVOICE_REFUNDED':
    case 'INVOICE_CANCELED':
    case 'IDEMPOTENCY_CONFLICT':
    case 'CONTACT_VERSION_CONFLICT':
      return code
    default:
      return 'INVOICE_CONFLICT'
  }
}

async function recordErrorAuditBestEffort(
  req: MedusaRequest,
  requestId: string,
  start: number,
  status: number,
  code: PayCliErrorCode,
  billNo?: string | null,
  auditDb?: AuditQueryable,
) {
  try {
    await persistPayAudit(
      req,
      requestId,
      start,
      {
        status_code: status,
        outcome: status === 401 || status === 403 ? 'denied' : 'error',
        resource_id: billNo ?? null,
        summary: {
          pay_phase: status === 403 ? 'denied' : 'error',
          ...(billNo ? { bill_no: billNo } : {}),
          error_code: code,
        },
      },
      auditDb,
    )
    markAuditCommitted(req)
  } catch {
    // Preserve the domain error response; middleware audit still captures if not committed.
  }
}

export function payRoute(action: PayCliAction, deps: PayCliRouteDeps = {}) {
  const createInvoiceFn = deps.createInvoice ?? createInvoice
  const invoiceActionFn = deps.invoiceAction ?? invoiceAction
  const listInvoicesFn = deps.listInvoices ?? listCliPayInvoices
  const getInvoiceRowFn = deps.getInvoiceRow ?? getCliPayInvoiceRow

  return async (req: MedusaRequest, res: MedusaResponse) => {
    const start = performance.now()
    const requestId = randomUUID()
    const actor = cliActor(req)
    if (!actor) {
      return sendError(res, 401, requestId, 'AUTH_REQUIRED', 'CLI authentication required.', {
        next_action: 'Run d4u login and retry.',
      })
    }

    try {
      if (action === 'list') {
        const parsed = parsePayCliListQuery(req.query)
        if (!parsed.ok) {
          await recordErrorAuditBestEffort(req, requestId, start, 400, parsed.code, null, deps.auditDb)
          return sendError(res, 400, requestId, parsed.code, parsed.message, {
            next_action: 'Fix the list query options and retry.',
          })
        }
        const data = await listInvoicesFn(actor.user_id, parsed.data)
        await persistPayAudit(
          req,
          requestId,
          start,
          {
            status_code: 200,
            outcome: 'success',
            resource_id: null,
            summary: {
              pay_phase: 'read',
              row_count: data.rows.length,
              count: data.total,
              link_shared: false,
            },
          },
          deps.auditDb,
        )
        markAuditCommitted(req)
        return sendOk(res, 200, requestId, data)
      }

      if (action === 'create') {
        const parsed = normalizePayCliCreateInput(req.body)
        if (!parsed.ok) {
          await recordErrorAuditBestEffort(req, requestId, start, 400, parsed.code, null, deps.auditDb)
          return sendError(res, 400, requestId, parsed.code, parsed.message, {
            next_action: 'Remove disallowed fields and provide valid USD invoice items.',
          })
        }
        const input = parsed.data
        const emailEnabled = process.env.INVOICE_EMAIL_ENABLED === 'true'
        const needsConfirm = requiresPayCliCreateConfirmation(input.total_cents)

        // Separate domain fields and run validateInvoice before any side effect.
        const domainInput = {
          items: input.items.map(i => ({
            title: i.title,
            quantity: i.quantity,
            unit_price: i.unit_price,
          })),
          email: input.email,
          note: input.note,
          currency_code: 'usd' as const,
        }
        validateInvoice(domainInput)

        if (input.dry_run) {
          const mail: PayCliMailState = !input.email ? 'not_requested' : emailEnabled ? 'pending_confirm' : 'disabled'
          await persistPayAudit(
            req,
            requestId,
            start,
            {
              status_code: 200,
              outcome: 'success',
              resource_id: null,
              summary: {
                pay_phase: 'dry_run',
                gross_cents: input.total_cents,
                item_count: input.items.length,
                short_requested: input.short,
                mail_status: mail,
                confirm_required: needsConfirm,
                link_shared: false,
              },
            },
            deps.auditDb,
          )
          markAuditCommitted(req)
          const preview: PayCliCreateData = {
            dry_run: true,
            bill_no: null,
            invoice_number: null,
            currency_code: 'usd',
            amount: input.amount,
            gross_cents: input.total_cents,
            captured_cents: 0,
            status: 'preview',
            confirm_required: needsConfirm,
            payment_url: null,
            short_url: null,
            mail,
            items: input.items,
          }
          return sendOk(res, 200, requestId, preview)
        }

        const idempotencyKey = normalizePayCliUuid(req.get?.('idempotency-key'))
        if (!idempotencyKey) {
          await recordErrorAuditBestEffort(req, requestId, start, 400, 'INVALID_IDEMPOTENCY_KEY', null, deps.auditDb)
          return sendError(
            res,
            400,
            requestId,
            'INVALID_IDEMPOTENCY_KEY',
            'A valid UUID Idempotency-Key header is required when creating an invoice.',
            { next_action: 'Generate a UUID Idempotency-Key and retry.' },
          )
        }

        if (needsConfirm && !input.confirmed) {
          await recordErrorAuditBestEffort(req, requestId, start, 409, 'CONFIRM_REQUIRED', null, deps.auditDb)
          return sendError(
            res,
            409,
            requestId,
            'CONFIRM_REQUIRED',
            `Creating an invoice above USD ${formatPayCliUsdFromCents(PAY_CLI_CONFIRM_THRESHOLD_CENTS)} requires explicit confirmation.`,
            {
              idempotency_key: idempotencyKey,
              amount: input.amount,
              gross_cents: input.total_cents,
              summary: `Create USD ${input.amount} invoice (${input.items.length} item${input.items.length === 1 ? '' : 's'})`,
              next_action: 'Re-run with --yes (confirmed: true) using the same Idempotency-Key.',
            },
          )
        }

        const keyHash = sha256(actor.user_id + ':' + idempotencyKey)
        // 1. Pre-write intent audit (fail-closed: abort if audit cannot be written).
        await persistPayAudit(
          req,
          requestId,
          start,
          {
            status_code: 201,
            outcome: 'success',
            resource_id: null,
            action: 'POST /admin/catalog-cli/pay/invoices#intent',
            summary: {
              pay_phase: 'intent',
              idempotency_key_hash: keyHash,
              gross_cents: input.total_cents,
              item_count: input.items.length,
              short_requested: input.short,
            },
          },
          deps.auditDb,
        )

        const emailStatus: { queued: boolean; error?: unknown } = { queued: false }
        let createdView: any
        try {
          createdView = await createInvoiceFn(req.scope, domainInput, actor.user_id, idempotencyKey, {
            writeChannel: 'cli',
            onRecordTx: async (tx, info) => {
              const billNo = 'INV-' + info.displayId
              const row = payCliAuditRow(req, requestId, start, {
                status_code: 201,
                outcome: 'success',
                resource_id: billNo,
                action: info.replayed
                  ? 'POST /admin/catalog-cli/pay/invoices#replayed'
                  : 'POST /admin/catalog-cli/pay/invoices#committed',
                summary: {
                  pay_phase: info.replayed ? 'replayed' : 'committed',
                  bill_no: billNo,
                  idempotency_key_hash: keyHash,
                  gross_cents: input.total_cents,
                  item_count: input.items.length,
                  short_requested: input.short,
                },
              })
              await writePayAudit(deps.auditDb ?? tx, row)
            },
            onEmailTx: async (tx, info) => {
              const billNo = 'INV-' + info.displayId
              const row = payCliAuditRow(req, requestId, start, {
                status_code: 201,
                outcome: 'success',
                resource_id: billNo,
                action: 'POST /admin/catalog-cli/pay/invoices#email',
                summary: {
                  pay_phase: 'committed',
                  bill_no: billNo,
                  idempotency_key_hash: keyHash,
                  mail_status: 'queued',
                },
              })
              await writePayAudit(deps.auditDb ?? tx, row)
            },
            onEmailResult: result => {
              emailStatus.queued = result.queued
              emailStatus.error = result.error
            },
          })
        } catch (error) {
          if (error instanceof PayAuditError) throw error
          if (
            error instanceof MedusaError &&
            error.type === MedusaError.Types.INVALID_DATA &&
            error.message === 'This request ID was already used for a different invoice.'
          ) {
            await recordErrorAuditBestEffort(req, requestId, start, 409, 'IDEMPOTENCY_CONFLICT', null, deps.auditDb)
            return sendError(
              res,
              409,
              requestId,
              'IDEMPOTENCY_CONFLICT',
              'This Idempotency-Key was already used for a different invoice payload.',
              {
                idempotency_key: idempotencyKey,
                next_action: 'Use a new UUID Idempotency-Key for a new invoice, or retry with the original parameters.',
              },
            )
          }
          throw error
        }

        const invoiceNumber = String(createdView.display_id)
        const billNo = 'INV-' + invoiceNumber
        const warnings: PayCliWarning[] = []
        let mail: PayCliMailState = 'not_requested'
        if (input.email) {
          if (!emailEnabled) {
            mail = 'disabled'
          } else if (emailStatus.error) {
            mail = 'pending_confirm'
            warnings.push('EMAIL_QUEUE_PENDING_RECONCILE')
          } else {
            mail = 'queued'
          }
        }

        // Re-read authoritative detail (never fall back to invoiceView().payment_url /payit/...).
        const authRow = await getInvoiceRowFn(actor.user_id, invoiceNumber)
        if (!authRow) {
          warnings.push('DETAIL_PENDING_RECHECK')
          await persistPayAudit(
            req,
            requestId,
            start,
            {
              status_code: 201,
              outcome: 'success',
              resource_id: billNo,
              summary: {
                pay_phase: 'read',
                bill_no: billNo,
                idempotency_key_hash: keyHash,
                link_shared: false,
                mail_status: mail,
              },
            },
            deps.auditDb,
          )
          markAuditCommitted(req)
          const pendingData: PayCliCreateData = {
            dry_run: false,
            bill_no: billNo,
            invoice_number: invoiceNumber,
            currency_code: 'usd',
            amount: input.amount,
            gross_cents: input.total_cents,
            captured_cents: 0,
            status: 'unpaid',
            payment_url: null,
            short_url: null,
            mail,
            items: input.items,
          }
          return sendOk(res, 201, requestId, pendingData, { idempotency_key: idempotencyKey, warnings })
        }

        const detail = toPayCliDetail(authRow)
        let shortUrl: string | null = null
        if (input.short) {
          if (detail.payment_url) {
            const shortRes = await issueAndVerifyPayShortLink({
              req,
              requestId,
              start,
              actorUserId: actor.user_id,
              invoiceNumber,
              paymentUrl: detail.payment_url,
              title: detail.title,
              deps: { ...deps.shortLink, auditDb: deps.shortLink?.auditDb ?? deps.auditDb },
            })
            if (shortRes.ok) {
              shortUrl = shortRes.short_url
            } else {
              warnings.push('SHORT_UNAVAILABLE')
            }
          } else {
            warnings.push('SHORT_UNAVAILABLE')
          }
        } else if (detail.payment_url) {
          // Ensure link reveal is explicitly audited synchronously before returning payment_url.
          await persistPayAudit(
            req,
            requestId,
            start,
            {
              status_code: 201,
              outcome: 'success',
              resource_id: billNo,
              action: 'POST /admin/catalog-cli/pay/invoices#link',
              summary: {
                pay_phase: 'link',
                bill_no: billNo,
                idempotency_key_hash: keyHash,
                link_shared: true,
                mail_status: mail,
              },
            },
            deps.auditDb,
          )
        }

        markAuditCommitted(req)
        const createData: PayCliCreateData = {
          dry_run: false,
          bill_no: detail.bill_no,
          invoice_number: detail.invoice_number,
          currency_code: 'usd',
          amount: detail.amount,
          gross_cents: detail.gross_cents,
          captured_cents: detail.captured_cents,
          status: detail.payment_status,
          payment_url: detail.payment_url,
          short_url: shortUrl,
          mail,
          items: input.items,
        }
        return sendOk(res, 201, requestId, createData, {
          idempotency_key: idempotencyKey,
          warnings: warnings.length ? warnings : undefined,
        })
      }

      // Routes with :number parameter
      const normalized = normalizePayCliInvoiceNumber(req.params?.number)
      if (!normalized) {
        await recordErrorAuditBestEffort(req, requestId, start, 400, 'INVALID_INVOICE_NUMBER', null, deps.auditDb)
        return sendError(
          res,
          400,
          requestId,
          'INVALID_INVOICE_NUMBER',
          'Invoice number must be a positive integer or INV-<digits>.',
          { next_action: 'Provide a valid invoice number (e.g. INV-123456 or 123456).' },
        )
      }
      const { number: invoiceNumber, bill_no: billNo } = normalized

      if (action === 'get') {
        const row = await getInvoiceRowFn(actor.user_id, invoiceNumber)
        if (!row) {
          await recordErrorAuditBestEffort(req, requestId, start, 404, 'NOT_FOUND', billNo, deps.auditDb)
          return sendError(res, 404, requestId, 'NOT_FOUND', `Invoice ${billNo} was not found.`, {
            bill_no: billNo,
            next_action: 'Verify the invoice number with d4u pay list.',
          })
        }
        const detail = toPayCliDetail(row)
        // Fail-closed: audit synchronously BEFORE revealing email or payment_url.
        await persistPayAudit(
          req,
          requestId,
          start,
          {
            status_code: 200,
            outcome: 'success',
            resource_id: billNo,
            summary: {
              pay_phase: 'read',
              bill_no: billNo,
              payment_status: detail.payment_status,
              order_status: detail.order_status,
              link_shared: detail.payment_url !== null,
            },
          },
          deps.auditDb,
        )
        markAuditCommitted(req)
        return sendOk(res, 200, requestId, detail)
      }

      if (action === 'link') {
        let wantShort = false
        if (req.method === 'POST') {
          const parsedBody = detectStrictObjectError(req.body, PayCliLinkRequestSchema)
          if (!parsedBody.ok) {
            await recordErrorAuditBestEffort(req, requestId, start, 400, parsedBody.code, billNo, deps.auditDb)
            return sendError(res, 400, requestId, parsedBody.code, parsedBody.message, {
              bill_no: billNo,
              next_action: 'Only { short?: boolean } is accepted for link requests.',
            })
          }
          wantShort = parsedBody.data.short === true
        }
        const row = await getInvoiceRowFn(actor.user_id, invoiceNumber)
        if (!row) {
          await recordErrorAuditBestEffort(req, requestId, start, 404, 'NOT_FOUND', billNo, deps.auditDb)
          return sendError(res, 404, requestId, 'NOT_FOUND', `Invoice ${billNo} was not found.`, {
            bill_no: billNo,
            next_action: 'Verify the invoice number with d4u pay list.',
          })
        }
        const url = shareableCliPaymentUrl(row)
        if (!url) {
          await recordErrorAuditBestEffort(req, requestId, start, 409, 'INVOICE_NOT_PAYABLE', billNo, deps.auditDb)
          return sendError(
            res,
            409,
            requestId,
            'INVOICE_NOT_PAYABLE',
            `Invoice ${billNo} is not currently eligible for a payment link (status: ${row.status}${row.info?.unified_active ? ', payment in progress' : ''}).`,
            {
              bill_no: billNo,
              next_action: `Inspect ${billNo} with d4u pay get ${billNo}.`,
            },
          )
        }
        if (wantShort) {
          const detail = toPayCliDetail(row)
          const shortRes = await issueAndVerifyPayShortLink({
            req,
            requestId,
            start,
            actorUserId: actor.user_id,
            invoiceNumber,
            paymentUrl: url,
            title: detail.title,
            deps: { ...deps.shortLink, auditDb: deps.shortLink?.auditDb ?? deps.auditDb },
          })
          if (!shortRes.ok) {
            // Audit the long link reveal before returning it in the error payload.
            await persistPayAudit(
              req,
              requestId,
              start,
              {
                status_code: shortRes.code === 'SHORT_LINK_INACTIVE' ? 409 : 502,
                outcome: 'error',
                resource_id: billNo,
                action: 'POST /admin/catalog-cli/pay/invoices/:id/link#fallback-long',
                summary: {
                  pay_phase: 'link',
                  bill_no: billNo,
                  short_requested: true,
                  short_status: 'unavailable',
                  link_shared: true,
                  error_code: shortRes.code,
                },
              },
              deps.auditDb,
            )
            markAuditCommitted(req)
            return sendError(
              res,
              shortRes.code === 'SHORT_LINK_INACTIVE' ? 409 : 502,
              requestId,
              shortRes.code,
              shortRes.message,
              {
                retryable: shortRes.code === 'SHORT_UNAVAILABLE',
                bill_no: billNo,
                payment_url: url,
                next_action: 'Share the returned payment_url directly or retry short link generation later.',
              },
            )
          }
          markAuditCommitted(req)
          const linkData: PayCliLinkData = {
            bill_no: billNo,
            invoice_number: invoiceNumber,
            payment_url: url,
            short_url: shortRes.short_url,
            short_expires_at: shortRes.expires_at,
          }
          return sendOk(res, 200, requestId, linkData)
        }

        // Long link only: audit synchronously BEFORE revealing payment_url.
        await persistPayAudit(
          req,
          requestId,
          start,
          {
            status_code: 200,
            outcome: 'success',
            resource_id: billNo,
            summary: {
              pay_phase: 'link',
              bill_no: billNo,
              short_requested: false,
              short_status: 'not_requested',
              link_shared: true,
            },
          },
          deps.auditDb,
        )
        markAuditCommitted(req)
        const linkData: PayCliLinkData = {
          bill_no: billNo,
          invoice_number: invoiceNumber,
          payment_url: url,
          short_url: null,
          short_expires_at: null,
        }
        return sendOk(res, 200, requestId, linkData)
      }

      if (action === 'resend') {
        const parsedBody = detectStrictObjectError(req.body, PayCliResendRequestSchema)
        if (!parsedBody.ok) {
          await recordErrorAuditBestEffort(req, requestId, start, 400, parsedBody.code, billNo, deps.auditDb)
          return sendError(res, 400, requestId, parsedBody.code, parsedBody.message, {
            bill_no: billNo,
            next_action: 'Resend uses the invoice recipient on file and does not accept body overrides.',
          })
        }
        const idempotencyKey = normalizePayCliUuid(req.get?.('idempotency-key'))
        if (!idempotencyKey) {
          await recordErrorAuditBestEffort(req, requestId, start, 400, 'INVALID_IDEMPOTENCY_KEY', billNo, deps.auditDb)
          return sendError(
            res,
            400,
            requestId,
            'INVALID_IDEMPOTENCY_KEY',
            'A valid UUID Idempotency-Key header is required when resending an invoice email.',
            {
              bill_no: billNo,
              next_action: 'Generate a UUID Idempotency-Key and retry.',
            },
          )
        }
        const preRow = await getInvoiceRowFn(actor.user_id, invoiceNumber)
        if (!preRow) {
          await recordErrorAuditBestEffort(req, requestId, start, 404, 'NOT_FOUND', billNo, deps.auditDb)
          return sendError(res, 404, requestId, 'NOT_FOUND', `Invoice ${billNo} was not found.`, {
            bill_no: billNo,
            idempotency_key: idempotencyKey,
            next_action: 'Verify the invoice number with d4u pay list.',
          })
        }

        const keyHash = sha256(actor.user_id + ':' + idempotencyKey)
        // Pre-write intent audit (fail-closed).
        await persistPayAudit(
          req,
          requestId,
          start,
          {
            status_code: 202,
            outcome: 'success',
            resource_id: billNo,
            action: 'POST /admin/catalog-cli/pay/invoices/:id/resend#intent',
            summary: {
              pay_phase: 'intent',
              bill_no: billNo,
              idempotency_key_hash: keyHash,
              contact_version: Number(preRow.payload?.contact_version ?? 0),
            },
          },
          deps.auditDb,
        )

        const resendHooks: InvoiceActionHooks = {
          assertRecord: record => {
            if (!isOwnedManualUnallocatedRecord(record, actor.user_id)) {
              throw new MedusaError(MedusaError.Types.NOT_FOUND, 'Invoice not found.')
            }
          },
          onResendBeforeTx: async (tx, record, resendHash) => {
            const resendKey = 'pay-cli-resend:' + resendHash
            const expectedVersion = Number(record.contact_version ?? 0)
            const expectedNumber = String(record.display_id)
            const binding = {
              actor: actor.user_id,
              invoice_number: expectedNumber,
              order_id: record.order_id,
              contact_version: expectedVersion,
            }
            const inserted = await tx.query(
              `INSERT INTO d4u_content_record(id, key, payload, created_at, updated_at)
               VALUES($1, $2, $3, now(), now())
               ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING
               RETURNING payload`,
              ['paycli_resend_' + randomUUID(), resendKey, JSON.stringify(binding)],
            )
            if (!inserted.rows.length) {
              const existing = (
                await tx.query(
                  'SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL FOR UPDATE',
                  [resendKey],
                )
              ).rows[0]?.payload
              if (!existing || existing.invoice_number !== expectedNumber || existing.order_id !== record.order_id) {
                throw new MedusaError(
                  MedusaError.Types.CONFLICT,
                  'This Idempotency-Key was already used for another invoice.',
                  'IDEMPOTENCY_CONFLICT',
                )
              }
              if (Number(existing.contact_version ?? 0) !== expectedVersion) {
                throw new MedusaError(
                  MedusaError.Types.CONFLICT,
                  'Invoice contact version changed since this Idempotency-Key was first used.',
                  'CONTACT_VERSION_CONFLICT',
                )
              }
            }
          },
          onResendAfterTx: async (tx, record) => {
            const row = payCliAuditRow(req, requestId, start, {
              status_code: 202,
              outcome: 'success',
              resource_id: billNo,
              action: 'POST /admin/catalog-cli/pay/invoices/:id/resend#committed',
              summary: {
                pay_phase: 'committed',
                bill_no: billNo,
                idempotency_key_hash: keyHash,
                contact_version: Number(record.contact_version ?? 0),
                mail_status: 'queued',
              },
            })
            await writePayAudit(deps.auditDb ?? tx, row)
          },
        }

        try {
          const result = await invoiceActionFn(
            req.scope,
            invoiceNumber,
            actor.user_id,
            'resend',
            idempotencyKey,
            resendHooks,
          )
          markAuditCommitted(req)
          const resendData: PayCliResendData = {
            bill_no: billNo,
            invoice_number: invoiceNumber,
            queued: true,
            mail: 'queued',
            contact_version: Number(result.invoice?.contact_version ?? preRow.payload?.contact_version ?? 0),
          }
          return sendOk(res, 202, requestId, resendData, { idempotency_key: idempotencyKey })
        } catch (error) {
          if (error instanceof PayAuditError) throw error
          if (error instanceof MedusaError && error.type === MedusaError.Types.NOT_FOUND) {
            await recordErrorAuditBestEffort(req, requestId, start, 404, 'NOT_FOUND', billNo, deps.auditDb)
            return sendError(res, 404, requestId, 'NOT_FOUND', `Invoice ${billNo} was not found.`, {
              bill_no: billNo,
              idempotency_key: idempotencyKey,
              next_action: 'Verify the invoice number with d4u pay list.',
            })
          }
          if (error instanceof MedusaError && error.type === MedusaError.Types.CONFLICT) {
            const code = mapInvoiceConflictCode(error.code)
            await recordErrorAuditBestEffort(req, requestId, start, 409, code, billNo, deps.auditDb)
            return sendError(res, 409, requestId, code, error.message, {
              bill_no: billNo,
              idempotency_key: idempotencyKey,
              next_action:
                code === 'CONTACT_VERSION_CONFLICT' || code === 'IDEMPOTENCY_CONFLICT'
                  ? `Inspect ${billNo} with d4u pay get ${billNo} and retry with a new Idempotency-Key.`
                  : `Inspect ${billNo} with d4u pay get ${billNo}.`,
            })
          }
          if (error instanceof MedusaError && error.type === MedusaError.Types.INVALID_DATA) {
            await recordErrorAuditBestEffort(req, requestId, start, 409, 'RESEND_UNAVAILABLE', billNo, deps.auditDb)
            return sendError(res, 409, requestId, 'RESEND_UNAVAILABLE', error.message, {
              bill_no: billNo,
              idempotency_key: idempotencyKey,
              next_action: `Verify email settings and recipient on ${billNo}.`,
            })
          }
          throw error
        }
      }

      if (action === 'void') {
        const parsedBody = detectStrictObjectError(req.body, PayCliVoidRequestSchema)
        if (!parsedBody.ok) {
          await recordErrorAuditBestEffort(req, requestId, start, 400, parsedBody.code, billNo, deps.auditDb)
          return sendError(res, 400, requestId, parsedBody.code, parsedBody.message, {
            bill_no: billNo,
            next_action: 'Provide { confirmed: true } to void an invoice.',
          })
        }
        const preRow = await getInvoiceRowFn(actor.user_id, invoiceNumber)
        if (!preRow) {
          await recordErrorAuditBestEffort(req, requestId, start, 404, 'NOT_FOUND', billNo, deps.auditDb)
          return sendError(res, 404, requestId, 'NOT_FOUND', `Invoice ${billNo} was not found.`, {
            bill_no: billNo,
            next_action: 'Verify the invoice number with d4u pay list.',
          })
        }
        if (parsedBody.data.confirmed !== true) {
          const detail = toPayCliDetail(preRow)
          await recordErrorAuditBestEffort(req, requestId, start, 409, 'CONFIRM_REQUIRED', billNo, deps.auditDb)
          return sendError(
            res,
            409,
            requestId,
            'CONFIRM_REQUIRED',
            `Voiding invoice ${billNo} (USD ${detail.amount}) requires explicit confirmation.`,
            {
              bill_no: billNo,
              amount: detail.amount,
              gross_cents: detail.gross_cents,
              summary: `Void ${billNo} (USD ${detail.amount})`,
              next_action: `Re-run with --yes (confirmed: true) to void ${billNo}.`,
            },
          )
        }

        // Pre-write intent audit (fail-closed).
        await persistPayAudit(
          req,
          requestId,
          start,
          {
            status_code: 200,
            outcome: 'success',
            resource_id: billNo,
            action: 'POST /admin/catalog-cli/pay/invoices/:id/void#intent',
            summary: {
              pay_phase: 'intent',
              bill_no: billNo,
            },
          },
          deps.auditDb,
        )

        let voidUncertain = false
        const voidHooks: InvoiceActionHooks = {
          assertRecord: record => {
            if (!isOwnedManualUnallocatedRecord(record, actor.user_id)) {
              throw new MedusaError(MedusaError.Types.NOT_FOUND, 'Invoice not found.')
            }
          },
          onVoidClaimTx: async (tx, _record, claimId) => {
            const row = payCliAuditRow(req, requestId, start, {
              status_code: 200,
              outcome: 'success',
              resource_id: billNo,
              action: 'POST /admin/catalog-cli/pay/invoices/:id/void#claim',
              summary: {
                pay_phase: 'intent',
                bill_no: billNo,
                idempotency_key_hash: sha256(claimId),
              },
            })
            await writePayAudit(deps.auditDb ?? tx, row)
          },
          onVoidUncertainTx: async (tx, _record, claimId) => {
            voidUncertain = true
            const row = payCliAuditRow(req, requestId, start, {
              status_code: 502,
              outcome: 'error',
              resource_id: billNo,
              action: 'POST /admin/catalog-cli/pay/invoices/:id/void#uncertain',
              summary: {
                pay_phase: 'uncertain',
                bill_no: billNo,
                idempotency_key_hash: sha256(claimId),
                error_code: 'VOID_UNCERTAIN',
              },
            })
            await writePayAudit(deps.auditDb ?? tx, row)
          },
          onVoidAppliedTx: async (tx, _record, claimId) => {
            const row = payCliAuditRow(req, requestId, start, {
              status_code: 200,
              outcome: 'success',
              resource_id: billNo,
              action: 'POST /admin/catalog-cli/pay/invoices/:id/void#applied',
              summary: {
                pay_phase: 'committed',
                bill_no: billNo,
                idempotency_key_hash: sha256(claimId),
                payment_status: 'canceled',
                order_status: 'canceled',
                link_shared: false,
              },
            })
            await writePayAudit(deps.auditDb ?? tx, row)
          },
        }

        try {
          const result = await invoiceActionFn(req.scope, invoiceNumber, actor.user_id, 'void', undefined, voidHooks)
          const postRow = await getInvoiceRowFn(actor.user_id, invoiceNumber)
          const postDetail = postRow ? toPayCliDetail(postRow) : null
          markAuditCommitted(req)
          const voidData: PayCliVoidData = {
            bill_no: billNo,
            invoice_number: invoiceNumber,
            status: postDetail?.payment_status ?? result.invoice?.status ?? 'canceled',
            order_status: postDetail?.order_status ?? 'canceled',
            payment_url: null,
          }
          return sendOk(res, 200, requestId, voidData)
        } catch (error) {
          if (error instanceof PayAuditError) throw error
          if (voidUncertain) {
            markAuditCommitted(req)
            return sendError(
              res,
              502,
              requestId,
              'VOID_UNCERTAIN',
              `Voiding ${billNo} did not finish cleanly and its terminal state is uncertain.`,
              {
                retryable: false,
                bill_no: billNo,
                next_action: `Do not blindly retry void. Run d4u pay get ${billNo} to verify status.`,
              },
            )
          }
          if (error instanceof MedusaError && error.type === MedusaError.Types.NOT_FOUND) {
            await recordErrorAuditBestEffort(req, requestId, start, 404, 'NOT_FOUND', billNo, deps.auditDb)
            return sendError(res, 404, requestId, 'NOT_FOUND', `Invoice ${billNo} was not found.`, {
              bill_no: billNo,
              next_action: 'Verify the invoice number with d4u pay list.',
            })
          }
          if (error instanceof MedusaError && error.type === MedusaError.Types.CONFLICT) {
            const code = mapInvoiceConflictCode(error.code)
            await recordErrorAuditBestEffort(req, requestId, start, 409, code, billNo, deps.auditDb)
            return sendError(res, 409, requestId, code, error.message, {
              bill_no: billNo,
              next_action: `Inspect ${billNo} with d4u pay get ${billNo}.`,
            })
          }
          if (error instanceof MedusaError && error.type === MedusaError.Types.INVALID_DATA) {
            await recordErrorAuditBestEffort(req, requestId, start, 409, 'INVOICE_CONFLICT', billNo, deps.auditDb)
            return sendError(res, 409, requestId, 'INVOICE_CONFLICT', error.message, {
              bill_no: billNo,
              next_action: `Inspect ${billNo} with d4u pay get ${billNo} before changing it.`,
            })
          }
          throw error
        }
      }

      return sendError(res, 404, requestId, 'NOT_FOUND', 'Unsupported pay action.', {
        next_action: 'Use a supported d4u pay command.',
      })
    } catch (error) {
      if (error instanceof PayAuditError) {
        return sendError(
          res,
          503,
          requestId,
          'AUDIT_UNAVAILABLE',
          'Audit logging is temporarily unavailable; operation was aborted without disclosing payment links.',
          {
            retryable: true,
            next_action: 'Retry once audit logging is healthy.',
          },
        )
      }
      safePayLog(
        req.scope?.resolve?.('logger'),
        `[pay-cli] ${action} failed: ${error instanceof Error ? error.message : 'unknown_error'}`,
      )
      await recordErrorAuditBestEffort(req, requestId, start, 500, 'INTERNAL_ERROR', null, deps.auditDb)
      return sendError(res, 500, requestId, 'INTERNAL_ERROR', 'Pay CLI operation failed.', {
        retryable: true,
        next_action: 'Check status with d4u pay get before retrying.',
      })
    }
  }
}
