import { adminApi } from './api-client'
import type { OrderCenterDetail } from './admin-types'

/**
 * Extracts the true customization primary key (`custom_order_id`, e.g. `co_01`)
 * from an Order Center detail projection, keeping it strictly separate from the
 * native Medusa `order_id` (e.g. `order_9188`).
 */
export function extractCustomOrderIdFromCenterDetail(
  detail: Pick<OrderCenterDetail, 'custom' | 'aliases'>
): string | null {
  if (detail.custom?.custom_order_id && detail.custom.custom_order_id.trim()) {
    return detail.custom.custom_order_id.trim()
  }
  const alias = detail.aliases?.find(a => a.source === 'custom_id' && a.value?.trim())
  if (alias) return alias.value.trim()
  return null
}

/**
 * Resolves the authoritative `custom_order_id` for a custom order listed in
 * `/admin/order-center/orders` (where `order_id` is the native Medusa order ID).
 */
export async function resolveCustomOrderId(
  params: {
    nativeOrderId: string
    knownCustomOrderId?: string | null
    orderNo?: string | null
  },
  signal?: AbortSignal
): Promise<string | null> {
  if (params.knownCustomOrderId && params.knownCustomOrderId.trim()) {
    return params.knownCustomOrderId.trim()
  }
  // 1. Prefer authoritative Order Center detail projection
  try {
    const oc = await adminApi.getOrderCenterDetail(params.nativeOrderId, signal)
    const fromDetail = extractCustomOrderIdFromCenterDetail(oc)
    if (fromDetail) return fromDetail
  } catch {
    // Fall back to direct lookup by business order_no if order-center detail fails
  }
  // 2. Fallback: lookup by business order_no (backend customization store accepts order_no)
  if (params.orderNo && /^CO[-_]/i.test(params.orderNo.trim())) {
    try {
      const detail = await adminApi.getCustomOrderDetail(params.orderNo.trim(), signal)
      if (detail?.order?.id) return detail.order.id
    } catch {
      return null
    }
  }
  return null
}

/**
 * Extracts the exact query value accepted by `/admin/invoices?search=` (`display_id` digits or `order_id`).
 * Backend `listInvoiceReport` strips leading `#` only, NOT `INV-`.
 */
export function buildLegacyInvoiceSearchParam(orderNo: string, nativeOrderId: string): string {
  const digitsMatch = /^(?:#|INV[-_#]?)(\d+)$/i.exec(orderNo.trim())
  if (digitsMatch) return String(Number(digitsMatch[1]))
  if (/^\d+$/.test(orderNo.trim())) return String(Number(orderNo.trim()))
  return nativeOrderId.trim()
}
