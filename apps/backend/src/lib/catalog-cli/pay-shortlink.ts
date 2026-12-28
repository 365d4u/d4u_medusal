import type { MedusaRequest } from '@medusajs/framework/http'
import type { AdminShortLink, AdminShortLinkCreateResponse, AdminShortLinkListResponse } from '../../shared/contracts'
import { createShortLink, listShortLinks } from '../short-links'
import { persistPayAudit, type AuditQueryable } from './pay-audit'

export interface PayShortLinkDeps {
  createShortLink?: (raw: unknown, createdBy: string) => Promise<AdminShortLinkCreateResponse>
  listShortLinks?: (raw: unknown) => Promise<AdminShortLinkListResponse>
  auditDb?: AuditQueryable
  now?: () => number
}

export type PayShortLinkResult =
  | { ok: true; short_url: string; expires_at: string; reused: boolean }
  | { ok: false; code: 'SHORT_LINK_INACTIVE' | 'SHORT_UNAVAILABLE'; message: string }

function isVerifiedActiveLink(
  link: AdminShortLink | undefined,
  expectedTarget: string,
  nowMs: number,
  expectedCode?: string,
  expectedEntityRef?: string,
): link is AdminShortLink {
  if (!link) return false
  if (link.namespace !== 'pay') return false
  if (expectedCode && link.code !== expectedCode) return false
  if (expectedEntityRef && (link.entity_type !== 'invoice' || link.entity_ref !== expectedEntityRef)) return false
  if (link.target_url !== expectedTarget) return false
  if (link.status !== 'active') return false
  if (link.revoked_at !== null) return false
  const expiresMs = Date.parse(link.expires_at)
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) return false
  return typeof link.short_url === 'string' && link.short_url.startsWith('https://')
}

export async function issueAndVerifyPayShortLink(params: {
  req: MedusaRequest
  requestId: string
  start: number
  actorUserId: string
  invoiceNumber: string
  paymentUrl: string
  title?: string
  deps?: PayShortLinkDeps
}): Promise<PayShortLinkResult> {
  const { req, requestId, start, actorUserId, invoiceNumber, paymentUrl, title, deps } = params
  const billNo = 'INV-' + invoiceNumber
  const createFn = deps?.createShortLink ?? createShortLink
  const listFn = deps?.listShortLinks ?? listShortLinks
  const nowMs = (deps?.now ?? Date.now)()

  // Record intent synchronously BEFORE calling shortlink service (fail-closed).
  await persistPayAudit(
    req,
    requestId,
    start,
    {
      status_code: 200,
      outcome: 'success',
      resource_id: billNo,
      action: 'POST /admin/catalog-cli/pay/invoices/:id/short-link#intent',
      summary: {
        pay_phase: 'short_intent',
        bill_no: billNo,
        short_requested: true,
      },
    },
    deps?.auditDb,
  )

  let created: AdminShortLinkCreateResponse | null = null
  let createFailed = false
  try {
    created = await createFn(
      {
        namespace: 'pay',
        entity_type: 'invoice',
        entity_ref: billNo,
        target_url: paymentUrl,
        ...(title ? { title: title.slice(0, 120) } : {}),
      },
      actorUserId,
    )
  } catch {
    createFailed = true
  }

  let verified: AdminShortLink | undefined
  let inactiveFound = false

  if (created) {
    try {
      const listed = await listFn({ namespace: 'pay', q: created.code, limit: '20' })
      const exact = listed.links.find(l => l.namespace === 'pay' && l.code === created!.code)
      if (exact && exact.target_url === paymentUrl && (exact.status !== 'active' || exact.revoked_at !== null || Date.parse(exact.expires_at) <= nowMs)) {
        inactiveFound = true
      } else if (isVerifiedActiveLink(exact, paymentUrl, nowMs, created.code)) {
        verified = exact
      }
    } catch {
      verified = undefined
    }
  } else if (createFailed) {
    // On timeout / transient shortlink failure, look up by the exact entity_ref without rotating keys.
    try {
      const listed = await listFn({ namespace: 'pay', q: billNo, limit: '20' })
      const exact = listed.links.find(
        l => l.namespace === 'pay' && l.entity_type === 'invoice' && l.entity_ref === billNo && l.target_url === paymentUrl,
      )
      if (exact) {
        if (isVerifiedActiveLink(exact, paymentUrl, nowMs, undefined, billNo)) {
          verified = exact
        } else {
          inactiveFound = true
        }
      }
    } catch {
      verified = undefined
    }
  }

  if (verified) {
    // Record short_result audit synchronously BEFORE revealing short_url (fail-closed).
    await persistPayAudit(
      req,
      requestId,
      start,
      {
        status_code: 200,
        outcome: 'success',
        resource_id: billNo,
        action: 'POST /admin/catalog-cli/pay/invoices/:id/short-link#result',
        summary: {
          pay_phase: 'short_result',
          bill_no: billNo,
          short_requested: true,
          short_status: createFailed ? 'reused' : 'issued',
          link_shared: true,
        },
      },
      deps?.auditDb,
    )
    return {
      ok: true,
      short_url: verified.short_url,
      expires_at: verified.expires_at,
      reused: createFailed,
    }
  }

  const code = inactiveFound ? 'SHORT_LINK_INACTIVE' : 'SHORT_UNAVAILABLE'
  const message = inactiveFound
    ? 'Existing short link for this invoice is revoked or expired. Use the payment URL directly.'
    : 'Short link service is unavailable or could not verify an active link. Use the payment URL directly.'

  await persistPayAudit(
    req,
    requestId,
    start,
    {
      status_code: inactiveFound ? 409 : 502,
      outcome: 'error',
      resource_id: billNo,
      action: 'POST /admin/catalog-cli/pay/invoices/:id/short-link#result',
      summary: {
        pay_phase: 'short_result',
        bill_no: billNo,
        short_requested: true,
        short_status: 'unavailable',
        error_code: code,
      },
    },
    deps?.auditDb,
  )

  return { ok: false, code, message }
}
