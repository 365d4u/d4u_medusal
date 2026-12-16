import type {
  AdminCustomerSummary,
  AdminPaymentCard,
  AdminProductSummary,
  ArtifactKind,
  ArtifactReviewDecision,
  CustomOrderDbStatus,
  CustomOrderDetailResponse,
  CustomOrderRecord,
  CustomOrderSpecs,
  CustomOutboxEventRecord,
  CustomRefundRecord,
  FulfillmentStageNo,
  LegacyInvoiceRecord,
  LegacyWpOrderRecord,
  OrderCenterDetail,
  OrderCenterSummary,
  OutboxDeliveryChannel,
  OutboxStatus,
  PaymentAnomalyRecord,
  PaymentCardItemKind,
  ProductPricingSpecResponse,
  RefundStatus,
  StaffIamPublicConfig,
  StaffSession,
  WorkbenchContext,
} from './admin-types'

export class AdminApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'AdminApiError'
    this.status = status
    this.code = code
  }
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

async function requestJson<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
    body?: Record<string, unknown>
    headers?: Record<string, string>
  } = {}
): Promise<T> {
  const { method = 'GET', body, headers = {} } = options
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { message: text }
    }
  }
  if (!res.ok) {
    throw new AdminApiError(
      res.status,
      typeof parsed.message === 'string' && parsed.message
        ? parsed.message
        : `Request failed (${res.status})`,
      typeof parsed.code === 'string' ? parsed.code : undefined
    )
  }
  return parsed as T
}

export const adminApi = {
  // Auth BFF
  getSession(): Promise<StaffSession> {
    return requestJson<StaffSession>('/api/auth/session')
  },
  getIamConfig(): Promise<StaffIamPublicConfig> {
    return requestJson<StaffIamPublicConfig>('/api/auth/iam-config')
  },
  login(email: string, password: string): Promise<StaffSession> {
    return requestJson<StaffSession>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    })
  },
  logout(): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
  },

  // Custom Orders & Workbench
  getCustomContext(): Promise<WorkbenchContext> {
    return requestJson<WorkbenchContext>('/api/admin/custom-orders/context')
  },
  listCustomOrders(params: {
    customer_id?: string
    customer_email?: string
    status?: CustomOrderDbStatus
    limit?: number
    offset?: number
  } = {}): Promise<{ orders: CustomOrderRecord[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/custom-orders${qs(params)}`)
  },
  getCustomOrderDetail(id: string): Promise<CustomOrderDetailResponse> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}`)
  },
  createCustomDraft(body: {
    customer_email: string
    customer_id?: string
    title: string
    estimated_product_total_cents: number
    shipping_fee_cents?: number
    intended_deposit_cents?: number
    sku?: string
    specs?: CustomOrderSpecs
    note?: string
  }): Promise<CustomOrderRecord & { intended_deposit_cents?: number | null }> {
    return requestJson('/api/admin/custom-orders', { method: 'POST', body })
  },
  updateCustomOrderSpecs(
    id: string,
    body: {
      expected_version: number
      specs: CustomOrderSpecs
      note?: string | null
    }
  ): Promise<CustomOrderRecord> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
    })
  },
  advanceCustomStage(
    id: string,
    body: {
      expected_version: number
      target_stage_no: FulfillmentStageNo
      override_reason?: string
      approval_ref?: string
    }
  ): Promise<Record<string, unknown>> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/advance-stage`, {
      method: 'POST',
      body,
    })
  },
  addCustomArtifact(
    id: string,
    body: {
      expected_version: number
      stage_no: FulfillmentStageNo
      kind: ArtifactKind
      title: string
      media_urls: string[]
      notes?: string
      review?: {
        decision: ArtifactReviewDecision
        evidence_note?: string
        crm_message_ref?: string
      }
    }
  ): Promise<Record<string, unknown>> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/artifacts`, {
      method: 'POST',
      body,
    })
  },
  reviewCustomArtifact(
    id: string,
    artifactId: string,
    body: { decision: ArtifactReviewDecision; review_note: string }
  ): Promise<CustomOrderDetailResponse> {
    return requestJson(
      `/api/admin/custom-orders/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}/review`,
      { method: 'POST', body }
    )
  },
  reviseCustomQuote(
    id: string,
    body: {
      expected_version: number
      new_product_total_cents: number
      new_shipping_fee_cents?: number
      revision_reason: string
      customer_acknowledged: boolean
      crm_message_ref?: string
    }
  ): Promise<Record<string, unknown>> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/quote-revisions`, {
      method: 'POST',
      body,
    })
  },
  shipCustomOrder(
    id: string,
    body: {
      expected_version?: number
      shipping_carrier: string
      tracking_number: string
      tracking_url?: string | null
      shipping_note?: string
    }
  ): Promise<{ order: CustomOrderRecord }> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/ship`, {
      method: 'POST',
      body,
    })
  },
  completeCustomOrder(
    id: string,
    body: { expected_version?: number; completion_note?: string } = {}
  ): Promise<{ order: CustomOrderRecord }> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/complete`, {
      method: 'POST',
      body,
    })
  },

  // Order Center (Unified Standard + Custom)
  listOrderCenterOrders(params: {
    order_kind?: 'standard' | 'custom' | 'invoice'
    order_status?: string
    payment_status?: string
    fulfillment_status?: string
    q?: string
    limit?: number
    offset?: number
  } = {}): Promise<{ orders: OrderCenterSummary[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/order-center/orders${qs(params)}`)
  },
  getOrderCenterDetail(id: string): Promise<OrderCenterDetail> {
    return requestJson(`/api/admin/order-center/orders/${encodeURIComponent(id)}`)
  },

  // Payment Cards
  listPaymentCards(params: {
    customer_id?: string
    customer_email?: string
    status?: 'open' | 'paid' | 'cancelled' | 'expired'
    limit?: number
    offset?: number
  } = {}): Promise<{ payment_cards: AdminPaymentCard[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/payment-cards${qs(params)}`)
  },
  createPaymentCard(body: {
    customer_email: string
    customer_id?: string
    currency_code?: string
    expires_at?: string
    request_ocean_limit_exemption?: boolean
    items: Array<{
      target_type?: 'custom_draft' | 'custom_order'
      custom_order_id: string
      suggested_amount_cents: number
      item_kind: PaymentCardItemKind
      allow_customer_deselect: boolean
      label?: string
    }>
  }): Promise<AdminPaymentCard> {
    return requestJson('/api/admin/payment-cards', { method: 'POST', body })
  },
  cancelPaymentCard(id: string): Promise<AdminPaymentCard> {
    return requestJson(`/api/admin/payment-cards/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: {},
    })
  },

  // Customers & Products (reference lookups for payment cards / drafts)
  listCustomers(params: { q?: string; limit?: number } = {}): Promise<{
    customers: AdminCustomerSummary[]
    count?: number
  }> {
    return requestJson(`/api/admin/customers${qs({ q: params.q, limit: params.limit ?? 15 })}`)
  },
  listProducts(params: { q?: string; limit?: number } = {}): Promise<{
    products: AdminProductSummary[]
    count?: number
  }> {
    return requestJson(
      `/api/admin/products${qs({
        q: params.q,
        limit: params.limit ?? 20,
        fields: 'id,title,handle,status,thumbnail',
      })}`
    )
  },
  getProductPricingSpec(productId: string): Promise<ProductPricingSpecResponse> {
    return requestJson(`/api/admin/custom-orders/product-specs/${encodeURIComponent(productId)}`)
  },

  // Legacy Read-Only Archive
  listLegacyOrders(params: { id?: string; limit?: number; offset?: number } = {}): Promise<{
    orders: LegacyWpOrderRecord[]
    count: number
    limit: number
    offset: number
  }> {
    return requestJson(`/api/admin/legacy-orders${qs(params)}`)
  },
  listLegacyInvoices(params: { search?: string; limit?: number; offset?: number } = {}): Promise<{
    invoices: LegacyInvoiceRecord[]
    count: number
    limit: number
    offset: number
  }> {
    return requestJson(`/api/admin/invoices${qs(params)}`)
  },
  getLegacyInvoiceDetail(number: string | number): Promise<Record<string, unknown>> {
    return requestJson(`/api/admin/invoices/${encodeURIComponent(String(number))}`)
  },

  // Finance Reconciliation, Refunds, Outbox
  listPaymentAnomalies(params: { limit?: number; offset?: number } = {}): Promise<{
    anomalies: PaymentAnomalyRecord[]
    limit: number
    offset: number
  }> {
    return requestJson(`/api/admin/payment-reconciliation/anomalies${qs(params)}`)
  },
  listRefunds(params: {
    status?: RefundStatus
    custom_order_id?: string
    limit?: number
    offset?: number
  } = {}): Promise<{ refunds: CustomRefundRecord[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/custom-orders/refunds${qs(params)}`)
  },
  refundCustomOrder(
    orderId: string,
    body: {
      idempotency_key: string
      tranche_id: string
      amount_cents: number
      reason: string
      offline_reference?: string
    }
  ): Promise<Record<string, unknown>> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(orderId)}/refunds`, {
      method: 'POST',
      body,
    })
  },
  closePendingRefund(id: string, body: { reason: string }): Promise<Record<string, unknown>> {
    return requestJson(`/api/admin/custom-orders/refunds/${encodeURIComponent(id)}/close`, {
      method: 'POST',
      body,
    })
  },
  listOutboxEvents(params: {
    status?: OutboxStatus
    delivery_channel?: OutboxDeliveryChannel
    limit?: number
    offset?: number
  } = {}): Promise<{ events: CustomOutboxEventRecord[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/custom-orders/outbox${qs(params)}`)
  },
  replayOutboxEvent(id: string): Promise<{ id: string; status: string; next_retry_at: string }> {
    return requestJson(`/api/admin/custom-orders/outbox/${encodeURIComponent(id)}/replay`, {
      method: 'POST',
      body: {},
    })
  },
}
