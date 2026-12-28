'use client'

import { createContext, useContext } from 'react'
import type { OrderKind } from '@/lib/order-center-api'

export type PreviewOrderRouteTarget =
  | { kind: 'all' }
  | { kind: 'products' }
  | { kind: 'unified-detail'; orderId: string }
  | { kind: 'studio-detail'; orderNo: string }
  | { kind: 'custom-list' }
  | { kind: 'custom-detail'; customOrderId: string }
  | { kind: 'chat-history' }

export interface OrderReadContextValue {
  readOnlyPreview: boolean
  fetchImpl?: typeof fetch
  authorizedOrderKinds?: readonly OrderKind[]
  allowedStudioOrders?: boolean
  allowedChatHistory?: boolean
  buildOrderHref?: (target: PreviewOrderRouteTarget) => string
  buildChatMediaUrl?: (key: string) => string | null
  onChatMediaError?: (key: string) => void
  navigateToCustomOrder?: (customOrderId: string) => void
  onPreviewAuthError?: (status: 401 | 403, code?: string) => void
}

const DEFAULT_ORDER_READ_CONTEXT: OrderReadContextValue = Object.freeze({
  readOnlyPreview: false,
})

export const OrderReadContext = createContext<OrderReadContextValue>(
  DEFAULT_ORDER_READ_CONTEXT
)

export function useOrderReadContext(): OrderReadContextValue {
  return useContext(OrderReadContext)
}
