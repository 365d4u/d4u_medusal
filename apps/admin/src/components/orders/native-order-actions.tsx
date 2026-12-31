'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Loader2,
  Lock,
  MapPin,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Truck,
} from 'lucide-react'
import { AdminApiError } from '@/lib/api-client'
import type { UnpaidShippingBillWarning } from '@/lib/admin-types'
import { extractUnpaidShippingBillWarning } from '@/lib/shipping-bills-helpers'
import { UnpaidShippingBillOverrideDialog } from './unpaid-shipping-bill-override-dialog'
import {
  areShipmentItemSnapshotsEqual,
  canPerformNativeStandardWrite,
  classifyFulfillmentState,
  clearPendingNativeRefundIntent,
  COMMON_SHIPPING_CARRIERS,
  completeNativeOrderWrite,
  CREATE_NEW_SHIP_TARGET_ID,
  doesPaymentBelongToOrder,
  evaluateNativeActionGates,
  extractCarrierFromFulfillment,
  extractExactFulfillmentItems,
  extractRefundablePayments,
  formatMinorToInput,
  formatPhase4OrderError,
  getNativeOrderCoordinationState,
  getOrCreatePendingNativeRefundIntent,
  isTerminalRefundRejectionStatus,
  isUncertainFulfillmentMutationError,
  listPendingNativeRefundIntentsForOrder,
  markPendingNativeRefundIntentStatus,
  MAX_NATIVE_REFUND_NOTE_LENGTH,
  NativeOrderPartialFulfillError,
  NativeRefundStorageError,
  phase4OrdersApi,
  POST_MUTATION_VERIFY_TARGET_ID,
  reconcilePendingFulfillmentIntentsForOrder,
  resolveDefaultFulfillmentLocationId,
  resolveShipmentDraftTargetTransition,
  subscribeNativeOrderWriteLocks,
  tryAcquireNativeOrderWriteLock,
  validateExactFulfillmentItems,
  validateFulfillItemsSelection,
  validateNativeRefundInput,
  validateShipmentInput,
  type NativeMedusaOrderDetail,
  type NativeShipmentRequestSnapshot,
  type OrderCenterDetailWithFinance,
  type PersistedNativeRefundIntent,
  type RefundableNativePayment,
  type StockLocationSummary,
} from '@/lib/phase4-orders-api'
import { formatDateTime, formatMinorAmount } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { StatusDotPill } from './order-visuals'

interface NativeOrderActionsProps {
  orderNo: string
  nativeOrder: NativeMedusaOrderDetail
  orderCenterDetail: OrderCenterDetailWithFinance
  sheetSeq: number
  sheetSessionId: number
  writeLocked: boolean
  onRequestReload: () => void
  onRetryReloadInPlace?: () => void
}

export function NativeOrderActions({
  orderNo,
  nativeOrder,
  orderCenterDetail,
  sheetSeq,
  sheetSessionId,
  writeLocked,
  onRequestReload,
  onRetryReloadInPlace,
}: NativeOrderActionsProps) {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  // P1-3 Hard Guard: rely strictly on authoritative orderCenterDetail.order_kind === 'standard'
  const isAuthoritativeStandard =
    orderCenterDetail.order_kind === 'standard' &&
    !orderCenterDetail.custom &&
    nativeOrder.id === orderCenterDetail.order_id
  const canWrite = canPerformNativeStandardWrite(
    isAuthoritativeStandard ? orderCenterDetail.order_kind : null,
    permissions.canAccessNativeOrders
  )
  const canRefund = canWrite && permissions.isSuperAdmin

  const fulfillmentState = React.useMemo(
    () => classifyFulfillmentState(nativeOrder, orderCenterDetail),
    [nativeOrder, orderCenterDetail]
  )

  const actionGates = React.useMemo(
    () => evaluateNativeActionGates(nativeOrder, orderCenterDetail, locale),
    [nativeOrder, orderCenterDetail, locale]
  )

  const payments = React.useMemo(
    () => extractRefundablePayments(nativeOrder, orderCenterDetail, locale),
    [nativeOrder, orderCenterDetail, locale]
  )

  const eligibleRefundPayments = React.useMemo(
    () => payments.filter(p => p.canNativeRefund),
    [payments]
  )

  // Track active mounted order + sheet session + sequence for stale-response rejection (P0-1)
  const mountedContextRef = React.useRef({
    mounted: true,
    orderId: nativeOrder.id,
    sheetSeq,
    sheetSessionId,
  })
  mountedContextRef.current.orderId = nativeOrder.id
  mountedContextRef.current.sheetSeq = sheetSeq
  mountedContextRef.current.sheetSessionId = sheetSessionId
  React.useEffect(() => {
    mountedContextRef.current.mounted = true
    return () => {
      mountedContextRef.current.mounted = false
    }
  }, [])

  const isStillCurrent = React.useCallback((expectedOrderId: string, expectedSeq: number) => {
    const ctx = mountedContextRef.current
    return ctx.mounted && ctx.orderId === expectedOrderId && ctx.sheetSeq === expectedSeq
  }, [])

  const isSameSession = React.useCallback((expectedOrderId: string, expectedSessionId: number) => {
    const ctx = mountedContextRef.current
    return (
      ctx.mounted &&
      ctx.orderId === expectedOrderId &&
      ctx.sheetSessionId === expectedSessionId
    )
  }, [])

  // Stock locations for creating new fulfillments (P1-2)
  const [locations, setLocations] = React.useState<StockLocationSummary[]>([])
  const [locationsLoading, setLocationsLoading] = React.useState(false)
  const [locationsError, setLocationsError] = React.useState<string | null>(null)
  const [locationReloadNonce, setLocationReloadNonce] = React.useState(0)
  const [selectedLocationId, setSelectedLocationId] = React.useState<string>('')

  // Per-item quantity selection for partial fulfillment (P1-2)
  const [itemQuantities, setItemQuantities] = React.useState<Record<string, string>>({})

  // Shipment form state
  const [selectedFulfillmentId, setSelectedFulfillmentId] = React.useState<string>('')
  const [carrier, setCarrier] = React.useState<string>('DHL')
  const [trackingNumber, setTrackingNumber] = React.useState('')
  const [trackingUrl, setTrackingUrl] = React.useState('')
  const [noNotification, setNoNotification] = React.useState(false)
  const [shipError, setShipError] = React.useState<string | null>(null)
  const [draftResetNotice, setDraftResetNotice] = React.useState<string | null>(null)
  const [shipSubmitting, setShipSubmitting] = React.useState(false)

  // Unpaid shipping bill 409 soft-guard override dialog state (P1-1 & R2 P1-2: step-isolated exact snapshot)
  type PendingShippingOverride =
    | {
        stage: 'create_fulfillment'
        orderId: string
        shipParams: Parameters<typeof phase4OrdersApi.fulfillAndShipNativeOrder>[0]
      }
    | {
        stage: 'ship_existing'
        orderId: string
        shipmentSnapshot: NativeShipmentRequestSnapshot
      }
  const [unpaidWarning, setUnpaidWarning] = React.useState<UnpaidShippingBillWarning | null>(null)
  const [unpaidOverrideOpen, setUnpaidOverrideOpen] = React.useState(false)
  const [unpaidOverrideError, setUnpaidOverrideError] = React.useState<string | null>(null)
  const pendingOverrideRef = React.useRef<PendingShippingOverride | null>(null)

  // R4 P1-1: Bind tracking draft strictly to a specific target fulfillment ID
  const draftFulfillmentIdRef = React.useRef<string>('')
  const trackingNumberRef = React.useRef<string>('')
  const trackingUrlRef = React.useRef<string>('')
  trackingNumberRef.current = trackingNumber
  trackingUrlRef.current = trackingUrl

  // Cancel dialog state
  const [cancelDialogOpen, setCancelDialogOpen] = React.useState(false)
  const [cancelError, setCancelError] = React.useState<string | null>(null)
  const [cancelSubmitting, setCancelSubmitting] = React.useState(false)

  // Refund dialog state
  const [refundDialogOpen, setRefundDialogOpen] = React.useState(false)
  const [refundPaymentId, setRefundPaymentId] = React.useState<string>('')
  const [refundAmountInput, setRefundAmountInput] = React.useState<string>('')
  const [refundNote, setRefundNote] = React.useState<string>('')
  const [refundError, setRefundError] = React.useState<string | null>(null)
  const [refundSubmitting, setRefundSubmitting] = React.useState(false)
  const [pendingIntents, setPendingIntents] = React.useState<PersistedNativeRefundIntent[]>([])

  // R3 P0-1 & P1-1: Subscribe to module-level per-orderId coordination state machine
  // (covers Submit -> Reload across close/navigate/reopen with ZERO unlocked gap!)
  const coord = React.useSyncExternalStore(
    subscribeNativeOrderWriteLocks,
    () => getNativeOrderCoordinationState(nativeOrder.id),
    () => getNativeOrderCoordinationState(null)
  )
  const controlsLocked = writeLocked || coord.inFlight || coord.pendingReload

  // Sync persisted pending/uncertain refund intents for this order (P0-2)
  const refreshPendingIntents = React.useCallback((orderId: string) => {
    setPendingIntents(listPendingNativeRefundIntentsForOrder(orderId))
  }, [])

  React.useEffect(() => {
    setCarrier('DHL')
    setTrackingNumber('')
    setTrackingUrl('')
    trackingNumberRef.current = ''
    trackingUrlRef.current = ''
    draftFulfillmentIdRef.current = ''
    setDraftResetNotice(null)
    setNoNotification(false)
    setShipError(null)
    setUnpaidWarning(null)
    setUnpaidOverrideOpen(false)
    setUnpaidOverrideError(null)
    pendingOverrideRef.current = null
    setCancelDialogOpen(false)
    setCancelError(null)
    setRefundDialogOpen(false)
    setRefundError(null)
    setRefundNote('')
    refreshPendingIntents(nativeOrder.id)
  }, [nativeOrder.id, refreshPendingIntents])

  // Keep pending refund banner in sync when a background write completes on this order
  React.useEffect(() => {
    refreshPendingIntents(nativeOrder.id)
  }, [nativeOrder.id, coord.mutationEpoch, coord.inFlight, refreshPendingIntents])

  // Initialize default fulfillment item quantities whenever unfulfilled items change
  React.useEffect(() => {
    const next: Record<string, string> = {}
    for (const item of fulfillmentState.unfulfilledItems) {
      next[item.id] = String(item.quantity)
    }
    setItemQuantities(next)
  }, [fulfillmentState.unfulfilledItems])

  // Sync default unshipped fulfillment selection
  React.useEffect(() => {
    const firstUnshipped = fulfillmentState.unshippedFulfillments[0]?.id ?? ''
    setSelectedFulfillmentId(prev =>
      prev && fulfillmentState.unshippedFulfillments.some(f => f.id === prev)
        ? prev
        : firstUnshipped
    )
  }, [fulfillmentState.unshippedFulfillments])

  // Fetch stock locations only when staff can actually create a new fulfillment (P1-2)
  React.useEffect(() => {
    if (!canWrite || fulfillmentState.mode !== 'create_and_ship' || !actionGates.fulfill.allowed) {
      return
    }
    const controller = new AbortController()
    setLocationsLoading(true)
    setLocationsError(null)

    const run = async () => {
      const res = await phase4OrdersApi.listFulfillmentLocations(controller.signal)
      if (controller.signal.aborted) return
      setLocations(res.locations)
      const resolvedDefault = resolveDefaultFulfillmentLocationId(
        nativeOrder,
        res.locations,
        res.defaultLocationId
      )
      setSelectedLocationId(prev =>
        prev && res.locations.some(loc => loc.id === prev) ? prev : resolvedDefault
      )
      if (res.error) {
        setLocationsError(formatPhase4OrderError(res.error, locale))
      } else {
        setLocationsError(null)
      }
      setLocationsLoading(false)
    }

    void run()
    return () => controller.abort()
  }, [
    canWrite,
    fulfillmentState.mode,
    actionGates.fulfill.allowed,
    nativeOrder,
    locationReloadNonce,
    locale,
  ])

  // Keep selected refund payment valid & bound to this order
  const selectedRefundPayment: RefundableNativePayment | null = React.useMemo(() => {
    if (eligibleRefundPayments.length === 0) return null
    return eligibleRefundPayments.find(p => p.id === refundPaymentId) ?? eligibleRefundPayments[0]
  }, [eligibleRefundPayments, refundPaymentId])

  const openRefundDialog = (preferredPaymentId?: string) => {
    if (controlsLocked || !canRefund || !actionGates.refund.allowed) return
    const target =
      (preferredPaymentId && eligibleRefundPayments.find(p => p.id === preferredPaymentId)) ||
      eligibleRefundPayments[0] ||
      null
    if (!target) return
    setRefundPaymentId(target.id)
    setRefundAmountInput(formatMinorToInput(target.refundableMinor, target.minorDigits))
    setRefundNote('')
    setRefundError(null)
    setRefundDialogOpen(true)
  }

  const handleSelectRefundPayment = (nextId: string) => {
    setRefundPaymentId(nextId)
    const found = eligibleRefundPayments.find(p => p.id === nextId)
    if (found) {
      setRefundAmountInput(formatMinorToInput(found.refundableMinor, found.minorDigits))
    }
    setRefundError(null)
  }

  const selectedUnshippedFulfillment = React.useMemo(() => {
    if (fulfillmentState.mode !== 'ship_existing') return null
    return (
      fulfillmentState.unshippedFulfillments.find(f => f.id === selectedFulfillmentId) ??
      fulfillmentState.unshippedFulfillments[0] ??
      null
    )
  }, [fulfillmentState, selectedFulfillmentId])

  const activeShipTargetId =
    fulfillmentState.mode === 'ship_existing'
      ? selectedUnshippedFulfillment?.id ?? ''
      : fulfillmentState.mode === 'create_and_ship'
        ? CREATE_NEW_SHIP_TARGET_ID
        : ''

  const shippedOrCanceledFulfillmentIds = React.useMemo(() => {
    const ids = new Set<string>()
    for (const f of nativeOrder.fulfillments || []) {
      if (f.shipped_at || f.canceled_at) {
        ids.add(f.id)
      }
    }
    return ids
  }, [nativeOrder.fulfillments])

  // R4 P1-1 & P1-2: Reconcile pending fulfillment intents and clear tracking draft whenever
  // the settled target fulfillment changes, is already shipped/canceled, or post-mutation reload completes.
  React.useEffect(() => {
    if (coord.inFlight || coord.pendingReload) return
    reconcilePendingFulfillmentIntentsForOrder(nativeOrder)
    const transition = resolveShipmentDraftTargetTransition({
      previousDraftTargetId: draftFulfillmentIdRef.current,
      nextActiveTargetId: activeShipTargetId,
      hasDraftInput: Boolean(trackingNumberRef.current.trim() || trackingUrlRef.current.trim()),
      shippedOrCanceledIds: shippedOrCanceledFulfillmentIds,
    })
    draftFulfillmentIdRef.current = transition.nextDraftTargetId
    if (transition.shouldClearDraft) {
      setTrackingNumber('')
      setTrackingUrl('')
      trackingNumberRef.current = ''
      trackingUrlRef.current = ''
      if (transition.reason === 'target_shipped_or_removed') {
        setDraftResetNotice(
          t(
            '原目标包裹已发货或状态已变更，已清空快递单号与追踪链接，请核对当前目标包裹后重新填写。',
            'Previous target package was already shipped or changed. Tracking number and URL were cleared—verify the current target package before re-entering.'
          )
        )
      } else if (transition.reason === 'post_mutation_verify') {
        setDraftResetNotice(
          t(
            '已重新核实包裹状态，为避免错绑运单已清空快递单号与追踪链接，请核对目标包裹后重新填写。',
            'Package status has been reloaded. Tracking number and URL were cleared to prevent misbinding—verify the target package before re-entering.'
          )
        )
      } else {
        setDraftResetNotice(
          t(
            '目标发货单已切换，已清空快递单号与追踪链接，请重新填写该包裹的运单信息。',
            'Target fulfillment changed. Tracking number and URL were cleared—enter tracking details for the selected package.'
          )
        )
      }
    }
  }, [
    nativeOrder,
    activeShipTargetId,
    shippedOrCanceledFulfillmentIds,
    coord.inFlight,
    coord.pendingReload,
    coord.mutationEpoch,
    t,
  ])

  const existingPackageCarrier = selectedUnshippedFulfillment
    ? extractCarrierFromFulfillment(selectedUnshippedFulfillment)
    : null

  const currentFulfillGate =
    fulfillmentState.mode === 'ship_existing' ? actionGates.ship : actionGates.fulfill

  const handleFulfillAndShip = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWrite || controlsLocked || !currentFulfillGate.allowed) return

    const targetOrderId = nativeOrder.id
    const originSeq = sheetSeq
    const originSessionId = sheetSessionId
    if (targetOrderId !== orderCenterDetail.order_id) return

    // R4 P1-1 hard guard: refuse to submit if tracking draft is bound to a different target package!
    if (draftFulfillmentIdRef.current && draftFulfillmentIdRef.current !== activeShipTargetId) {
      setTrackingNumber('')
      setTrackingUrl('')
      trackingNumberRef.current = ''
      trackingUrlRef.current = ''
      draftFulfillmentIdRef.current = activeShipTargetId
      setDraftResetNotice(
        t(
          '目标发货单已变更，已清空原快递单号与追踪链接，请核对后重新填写。',
          'Target fulfillment changed. Tracking number and URL were cleared—verify the target package before re-entering.'
        )
      )
      return
    }

    const isCreatingNew = fulfillmentState.mode === 'create_and_ship'
    let selectedItems: Array<{ id: string; quantity: number }> | undefined

    if (isCreatingNew) {
      const itemsCheck = validateFulfillItemsSelection(
        fulfillmentState.unfulfilledItems,
        itemQuantities,
        locale
      )
      if (!itemsCheck.ok) {
        setShipError(itemsCheck.error)
        return
      }
      selectedItems = itemsCheck.items
    }

    const validation = validateShipmentInput({
      carrier: isCreatingNew ? carrier : '',
      trackingNumber,
      trackingUrl,
      locationId: isCreatingNew ? selectedLocationId : '',
      requireLocationId: isCreatingNew,
      locale,
    })
    if (!validation.ok) {
      setShipError(validation.error)
      return
    }

    const existingFulfillment = isCreatingNew ? null : selectedUnshippedFulfillment
    if (existingFulfillment) {
      // R3 P1-3: Block normal Add Shipment too when existing fulfillment items are empty or incomplete!
      const pkgCheck = validateExactFulfillmentItems(existingFulfillment)
      if (!pkgCheck.ok) {
        setShipError(
          t(
            '当前包裹商品明细缺失或不完整（存在空商品 ID 或无效数量），已阻止发货，请先重新加载并核对包裹明细。',
            'Package item details are missing or incomplete (missing line item ID or invalid quantity). Shipment blocked — please reload and verify.'
          )
        )
        return
      }
    }

    const shipParams: Parameters<typeof phase4OrdersApi.fulfillAndShipNativeOrder>[0] = {
      order: nativeOrder,
      existingFulfillment,
      selectedItems,
      carrier: isCreatingNew ? validation.carrier : undefined,
      trackingNumber: validation.trackingNumber,
      trackingUrl: validation.trackingUrl,
      locationId: isCreatingNew ? validation.locationId : undefined,
      noNotification,
    }

    await executeFulfillAndShip(shipParams, targetOrderId, originSeq, originSessionId, false)
  }

  const executeFulfillAndShip = async (
    shipParams: Parameters<typeof phase4OrdersApi.fulfillAndShipNativeOrder>[0],
    targetOrderId: string,
    originSeq: number,
    originSessionId: number,
    isOverrideRetry: boolean
  ) => {
    if (!tryAcquireNativeOrderWriteLock(targetOrderId, 'ship')) return
    setShipSubmitting(true)
    setShipError(null)
    setUnpaidOverrideError(null)
    let finalized = false
    try {
      const result = await phase4OrdersApi.fulfillAndShipNativeOrder(shipParams)
      completeNativeOrderWrite(targetOrderId, {
        bumpEpoch: true,
        pendingReload: true,
        pendingError: null,
      })
      finalized = true
      if (isStillCurrent(targetOrderId, originSeq)) {
        setTrackingNumber('')
        setTrackingUrl('')
        trackingNumberRef.current = ''
        trackingUrlRef.current = ''
        draftFulfillmentIdRef.current = ''
        setDraftResetNotice(null)
        setUnpaidOverrideOpen(false)
        setUnpaidWarning(null)
        pendingOverrideRef.current = null
        toast.success(
          result.createdNewFulfillment
            ? t('已创建发货单并标记已发货', 'Fulfillment created and marked shipped')
            : t('已补填单号并标记已发货', 'Tracking saved and marked shipped')
        )
      }
    } catch (err) {
      // P1-2 & R2 P1-2: Step-2 shipment returned 409 UNPAID_SHIPPING_BILL_WARNING!
      // Preserve exact original shipment snapshot (fulfillmentId, exact item quantities, labels).
      // If step-1 created a new fulfillment, keep reload lock; if direct existing fulfillment, no reload needed.
      if (
        err instanceof NativeOrderPartialFulfillError &&
        err.reason === 'shipment_unpaid_bill_warning' &&
        err.unpaidShippingBillWarning &&
        err.createdFulfillmentId &&
        err.shipmentRequestSnapshot
      ) {
        if (err.createdNewFulfillment) {
          draftFulfillmentIdRef.current = err.createdFulfillmentId
          completeNativeOrderWrite(targetOrderId, {
            bumpEpoch: true,
            pendingReload: true,
            pendingError: null,
          })
        } else {
          completeNativeOrderWrite(targetOrderId, { bumpEpoch: false })
        }
        finalized = true
        if (isSameSession(targetOrderId, originSessionId)) {
          pendingOverrideRef.current = {
            stage: 'ship_existing',
            orderId: targetOrderId,
            shipmentSnapshot: err.shipmentRequestSnapshot,
          }
          setUnpaidWarning(err.unpaidShippingBillWarning)
          setUnpaidOverrideOpen(true)
          setUnpaidOverrideError(isOverrideRetry ? formatPhase4OrderError(err, locale) : null)
        }
        return
      }

      const shippingWarning = extractUnpaidShippingBillWarning(err)
      if (shippingWarning) {
        completeNativeOrderWrite(targetOrderId, { bumpEpoch: false })
        finalized = true
        if (isSameSession(targetOrderId, originSessionId)) {
          if (shipParams.existingFulfillment) {
            const exactItems =
              shipParams.explicitShipmentItems && shipParams.explicitShipmentItems.length > 0
                ? shipParams.explicitShipmentItems
                : extractExactFulfillmentItems(shipParams.existingFulfillment)
            pendingOverrideRef.current = {
              stage: 'ship_existing',
              orderId: targetOrderId,
              shipmentSnapshot: {
                fulfillmentId: shipParams.existingFulfillment.id,
                items: exactItems,
                labels: shipParams.explicitLabels || [
                  {
                    tracking_number: shipParams.trackingNumber.trim(),
                    tracking_url: (shipParams.trackingUrl || '').trim(),
                    label_url: '',
                  },
                ],
                noNotification: shipParams.noNotification,
              },
            }
          } else {
            pendingOverrideRef.current = {
              stage: 'create_fulfillment',
              orderId: targetOrderId,
              shipParams,
            }
          }
          setUnpaidWarning(shippingWarning)
          setUnpaidOverrideOpen(true)
          if (isOverrideRetry) {
            setUnpaidOverrideError(formatPhase4OrderError(err, locale))
          }
        }
        return
      }

      // P1-1: On ANY partial success, uncertain 503, or non-warning error, discard old override retry snapshot
      // and close override dialog so user recovers strictly from authoritative reloaded server state!
      if (err instanceof NativeOrderPartialFulfillError) {
        draftFulfillmentIdRef.current =
          err.reason === 'create_uncertain' || !err.createdFulfillmentId
            ? POST_MUTATION_VERIFY_TARGET_ID
            : err.createdFulfillmentId
        completeNativeOrderWrite(targetOrderId, {
          bumpEpoch: true,
          pendingReload: true,
          pendingError: err.requiresHardWriteLock ? err : null,
        })
        finalized = true
        if (isSameSession(targetOrderId, originSessionId)) {
          pendingOverrideRef.current = null
          setUnpaidOverrideOpen(false)
          setUnpaidWarning(null)
          setUnpaidOverrideError(null)
          const msg =
            err.requiresHardWriteLock ||
            err.reason === 'create_uncertain' ||
            err.reason === 'shipment_uncertain'
              ? formatPhase4OrderError(err, locale)
              : t(
                  `发货单 ${err.createdFulfillmentId || ''} 已创建，但标记发货失败：${formatPhase4OrderError(err, locale)}`,
                  `Fulfillment ${err.createdFulfillmentId || ''} was created, but marking shipped failed: ${formatPhase4OrderError(err, locale)}`
                )
          setShipError(msg)
        }
      } else if (isUncertainFulfillmentMutationError(err)) {
        draftFulfillmentIdRef.current =
          shipParams.existingFulfillment?.id || POST_MUTATION_VERIFY_TARGET_ID
        completeNativeOrderWrite(targetOrderId, {
          bumpEpoch: true,
          pendingReload: true,
          pendingError: null,
        })
        finalized = true
        if (isSameSession(targetOrderId, originSessionId)) {
          pendingOverrideRef.current = null
          setUnpaidOverrideOpen(false)
          setUnpaidWarning(null)
          setUnpaidOverrideError(null)
          setShipError(formatPhase4OrderError(err, locale))
        }
      } else {
        completeNativeOrderWrite(targetOrderId, { bumpEpoch: false })
        finalized = true
        if (isSameSession(targetOrderId, originSessionId)) {
          const msg = formatPhase4OrderError(err, locale)
          setShipError(msg)
          if (isOverrideRetry) setUnpaidOverrideError(msg)
        }
      }
    } finally {
      if (!finalized) {
        completeNativeOrderWrite(targetOrderId, { bumpEpoch: false })
      }
      if (isSameSession(targetOrderId, originSessionId)) {
        setShipSubmitting(false)
      }
    }
  }

  const handleConfirmForceShip = async (reason: string) => {
    const pending = pendingOverrideRef.current
    if (!pending || pending.orderId !== nativeOrder.id || !canWrite || controlsLocked) return

    if (pending.stage === 'create_fulfillment') {
      if (fulfillmentState.mode !== 'create_and_ship' || !actionGates.fulfill.allowed) {
        pendingOverrideRef.current = null
        setUnpaidOverrideOpen(false)
        setUnpaidWarning(null)
        setShipError(
          t(
            '订单履约状态已变更，已放弃旧建单重试，请按当前最新包裹状态操作。',
            'Order fulfillment state changed; discarded stale retry.'
          )
        )
        return
      }
      await executeFulfillAndShip(
        {
          ...pending.shipParams,
          order: nativeOrder,
          forceFulfillWithUnpaidShippingBill: true,
          forceFulfillReason: reason,
          forceShipWithUnpaidShippingBill: false,
          forceShipReason: undefined,
        },
        nativeOrder.id,
        sheetSeq,
        sheetSessionId,
        true
      )
      return
    }

    // stage === 'ship_existing': strictly verify refreshed package items match the original step-2 snapshot!
    // NEVER fall back to recomputing whole-order quantities when package items are missing or diverged (R2 P1-2).
    const snapshot = pending.shipmentSnapshot
    const freshFulfillment = (nativeOrder.fulfillments || []).find(
      f => f.id === snapshot.fulfillmentId && !f.shipped_at && !f.canceled_at
    )
    if (!freshFulfillment || !actionGates.ship.allowed) {
      pendingOverrideRef.current = null
      setUnpaidOverrideOpen(false)
      setUnpaidWarning(null)
      setUnpaidOverrideError(null)
      setShipError(
        t(
          '目标发货单已发货、作废或不再可发，已停止重试，请核对当前包裹状态。',
          'Target fulfillment is no longer shippable; retry cancelled.'
        )
      )
      return
    }

    const freshCheck = validateExactFulfillmentItems(freshFulfillment)
    if (
      !freshCheck.ok ||
      !areShipmentItemSnapshotsEqual(freshCheck.items, snapshot.items)
    ) {
      pendingOverrideRef.current = null
      setUnpaidOverrideOpen(false)
      setUnpaidWarning(null)
      setUnpaidOverrideError(null)
      setShipError(
        t(
          '刷新后的包裹商品明细缺失、不完整或已变更，为防止错误扩大发货数量已停止强行放行，请重新加载并人工核对包裹后再操作。',
          'Refreshed package items are missing, incomplete, or changed since the warning; force-ship stopped to prevent shipping wrong quantities. Please reload and review manually.'
        )
      )
      return
    }

    const primaryLabel = snapshot.labels[0] || { tracking_number: '', tracking_url: '', label_url: '' }
    await executeFulfillAndShip(
      {
        order: nativeOrder,
        existingFulfillment: freshFulfillment,
        explicitShipmentItems: snapshot.items,
        explicitLabels: snapshot.labels,
        trackingNumber: primaryLabel.tracking_number,
        trackingUrl: primaryLabel.tracking_url,
        noNotification: snapshot.noNotification,
        forceFulfillWithUnpaidShippingBill: false,
        forceFulfillReason: undefined,
        forceShipWithUnpaidShippingBill: true,
        forceShipReason: reason,
      },
      nativeOrder.id,
      sheetSeq,
      sheetSessionId,
      true
    )
  }

  const handleConfirmCancel = async () => {
    if (!canWrite || controlsLocked || !actionGates.cancel.allowed) return
    const targetOrderId = nativeOrder.id
    const originSeq = sheetSeq
    const originSessionId = sheetSessionId
    if (targetOrderId !== orderCenterDetail.order_id) return

    if (!tryAcquireNativeOrderWriteLock(targetOrderId, 'cancel')) return
    setCancelSubmitting(true)
    setCancelError(null)
    let finalized = false
    try {
      await phase4OrdersApi.cancelNativeOrder(targetOrderId)
      completeNativeOrderWrite(targetOrderId, {
        bumpEpoch: true,
        pendingReload: true,
        pendingError: null,
      })
      finalized = true
      if (isStillCurrent(targetOrderId, originSeq)) {
        setCancelDialogOpen(false)
        toast.success(t('订单已取消', 'Order cancelled'))
      }
    } catch (err) {
      completeNativeOrderWrite(targetOrderId, { bumpEpoch: false })
      finalized = true
      if (isSameSession(targetOrderId, originSessionId)) {
        setCancelError(formatPhase4OrderError(err, locale))
      }
    } finally {
      if (!finalized) {
        completeNativeOrderWrite(targetOrderId, { bumpEpoch: false })
      }
      if (isSameSession(targetOrderId, originSessionId)) {
        setCancelSubmitting(false)
      }
    }
  }

  const handleConfirmRefund = async () => {
    if (!canRefund || controlsLocked || !actionGates.refund.allowed) return

    const targetOrderId = nativeOrder.id
    const originSessionId = sheetSessionId
    const lockedPayment = selectedRefundPayment

    // P0-1 strict ownership verification: order & payment must belong together
    if (
      targetOrderId !== orderCenterDetail.order_id ||
      !lockedPayment ||
      !doesPaymentBelongToOrder(nativeOrder, lockedPayment.id)
    ) {
      setRefundError(
        t(
          '当前支付单与订单归属校验不一致，已阻止提交，请刷新后重试。',
          'Payment ownership mismatch with current order; submission blocked. Please reload.'
        )
      )
      return
    }

    const validation = validateNativeRefundInput({
      payment: lockedPayment,
      rawAmount: refundAmountInput,
      note: refundNote,
      locale,
    })
    if (!validation.ok) {
      setRefundError(validation.error)
      return
    }

    // P0-2 Persist idempotency key in sessionStorage BEFORE firing network call.
    // If sessionStorage is unavailable or throws QuotaExceededError, HARD-BLOCK submission!
    let intent: PersistedNativeRefundIntent
    try {
      intent = getOrCreatePendingNativeRefundIntent({
        orderId: targetOrderId,
        paymentId: lockedPayment.id,
        amountMinor: validation.amountMinor,
        amountMajor: validation.amountMajor,
        currencyCode: lockedPayment.currencyCode,
        note: validation.note,
      })
    } catch (storageErr) {
      setRefundError(
        storageErr instanceof NativeRefundStorageError
          ? formatPhase4OrderError(storageErr, locale)
          : t(
              '无法保存防重复退款记录，已阻止本次退款提交。',
              'Failed to save duplicate-refund protection; submission blocked.'
            )
      )
      return
    }

    if (!tryAcquireNativeOrderWriteLock(targetOrderId, 'refund')) return
    refreshPendingIntents(targetOrderId)
    setRefundSubmitting(true)
    setRefundError(null)
    let finalized = false
    try {
      const res = await phase4OrdersApi.refundNativePayment(lockedPayment.id, {
        amount: validation.amountMajor,
        note: validation.note || undefined,
        idempotency_key: intent.idempotencyKey,
      })

      if (res.httpStatus === 202 || res.status === 'pending') {
        // P0-2: HTTP 202 Accepted = pending confirmation; KEEP key and trigger reload!
        markPendingNativeRefundIntentStatus(intent.signature, 'pending_confirmation')
        completeNativeOrderWrite(targetOrderId, {
          bumpEpoch: true,
          pendingReload: true,
          pendingError: null,
        })
        finalized = true
        if (isSameSession(targetOrderId, originSessionId)) {
          refreshPendingIntents(targetOrderId)
          setRefundDialogOpen(false)
          toast.info(
            t(
              '退款已提交，等待渠道确认，已防重锁定，请刷新核账。',
              'Refund submitted and awaiting provider confirmation. Retries are deduplicated; refresh to reconcile.'
            )
          )
        }
        return
      }

      // Confirmed HTTP 200 completion: clear key, bump epoch & require reload BEFORE unlocking!
      clearPendingNativeRefundIntent(intent.signature)
      completeNativeOrderWrite(targetOrderId, {
        bumpEpoch: true,
        pendingReload: true,
        pendingError: null,
      })
      finalized = true
      if (isSameSession(targetOrderId, originSessionId)) {
        refreshPendingIntents(targetOrderId)
        setRefundDialogOpen(false)
        toast.success(
          t(
            `已原路退回 ${formatMinorAmount(validation.amountMinor, lockedPayment.currencyCode, lockedPayment.minorDigits)}`,
            `Refunded ${formatMinorAmount(validation.amountMinor, lockedPayment.currencyCode, lockedPayment.minorDigits)}`
          )
        )
      }
    } catch (err) {
      if (err instanceof AdminApiError && isTerminalRefundRejectionStatus(err.status)) {
        clearPendingNativeRefundIntent(intent.signature)
      } else {
        // Ambiguous 409, 503, 5xx, or network error: KEEP key in sessionStorage!
        markPendingNativeRefundIntentStatus(intent.signature, 'uncertain')
      }
      completeNativeOrderWrite(targetOrderId, { bumpEpoch: false })
      finalized = true
      if (isSameSession(targetOrderId, originSessionId)) {
        refreshPendingIntents(targetOrderId)
        if (err instanceof AdminApiError && err.status === 409) {
          setRefundError(
            t(
              '原退款可能仍在处理中或订单状态冲突（409），已保留防重记录，请刷新核账后再决定是否重试。',
              'The original refund may still be processing or conflicted (409). Deduplication record preserved; refresh to reconcile before retrying.'
            )
          )
        } else {
          setRefundError(formatPhase4OrderError(err, locale))
        }
      }
    } finally {
      if (!finalized) {
        completeNativeOrderWrite(targetOrderId, { bumpEpoch: false })
      }
      if (isSameSession(targetOrderId, originSessionId)) {
        setRefundSubmitting(false)
      }
    }
  }

  if (!isAuthoritativeStandard) return null

  const refundPreviewValidation = validateNativeRefundInput({
    payment: selectedRefundPayment,
    rawAmount: refundAmountInput,
    note: refundNote,
    locale,
  })

  return (
    <div className="space-y-4" data-testid="native-order-actions">
      <Separator />

      {/* Compact read-only notice for staff without order access */}
      {!canWrite && (
        <div
          className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground flex items-center gap-2"
          data-testid="native-actions-readonly-notice"
        >
          <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span>
            {t(
              '发货及取消现货订单需产品订单权限。',
              'Standard order access required for shipment and cancellation.'
            )}
          </span>
        </div>
      )}

      {/* 1. Fulfillment & Shipment Tracking Section */}
      <div className="space-y-2.5" data-testid="native-fulfillment-section">
        <div className="flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Truck className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{t('发货与物流单号', 'Fulfillment & Tracking')}</span>
          </h4>
          {fulfillmentState.mode === 'all_shipped' && (
            <StatusDotPill tone="emerald" label={t('已全部发货', 'All Shipped')} />
          )}
          {fulfillmentState.mode === 'ship_existing' && (
            <StatusDotPill tone="amber" label={t('已配货待发', 'Packed · Unshipped')} />
          )}
          {fulfillmentState.mode === 'create_and_ship' && (
            <StatusDotPill tone="blue" label={t('待发货', 'Ready to Ship')} />
          )}
          {fulfillmentState.mode === 'canceled' && (
            <StatusDotPill tone="red" label={t('已取消', 'Cancelled')} />
          )}
        </div>

        {/* Existing Shipped / Tracking Records */}
        {fulfillmentState.trackingRecords.length > 0 && (
          <div
            className="rounded-lg border border-border bg-card divide-y divide-border text-xs"
            data-testid="native-tracking-list"
          >
            {fulfillmentState.trackingRecords.map((rec, idx) => (
              <div
                key={`${rec.fulfillmentId}-${rec.trackingNumber || idx}`}
                className="px-3.5 py-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    {rec.carrier && (
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                        {rec.carrier}
                      </Badge>
                    )}
                    <span className="font-mono font-medium text-foreground break-all">
                      {rec.trackingNumber || t('已标记发货（无单号）', 'Shipped (No Tracking No.)')}
                    </span>
                  </div>
                  <div className="text-[11px] text-muted-foreground tabular-nums">
                    {rec.deliveredAt
                      ? `${t('已送达', 'Delivered')}: ${formatDateTime(rec.deliveredAt, locale)}`
                      : rec.shippedAt
                        ? `${t('发货时间', 'Shipped')}: ${formatDateTime(rec.shippedAt, locale)}`
                        : t('已配货', 'Packed')}
                  </div>
                </div>
                {rec.trackingUrl && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-[11px] shrink-0"
                    asChild
                  >
                    <a href={rec.trackingUrl} target="_blank" rel="noreferrer">
                      <span>{t('查询物流', 'Track')}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Existing Unshipped Fulfillments summary */}
        {fulfillmentState.unshippedFulfillments.length > 0 && (
          <div
            className="rounded-lg border border-amber-200 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs space-y-1"
            data-testid="native-unshipped-fulfillments"
          >
            <div className="flex items-center justify-between gap-2 font-medium text-amber-950 dark:text-amber-200">
              <span className="flex items-center gap-1.5">
                <PackageCheck className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400" />
                {t(
                  `已有 ${fulfillmentState.unshippedFulfillments.length} 笔待发配货单`,
                  `${fulfillmentState.unshippedFulfillments.length} packed fulfillment(s) awaiting shipment`
                )}
              </span>
            </div>
            <div className="text-[11px] text-amber-900 dark:text-amber-300 font-mono">
              {fulfillmentState.unshippedFulfillments.map(f => f.id).join(', ')}
            </div>
          </div>
        )}

        {/* Ship Form (Super Admin only, when ship_existing or create_and_ship) */}
        {canWrite &&
          (fulfillmentState.mode === 'create_and_ship' ||
            fulfillmentState.mode === 'ship_existing') && (
            <form
              onSubmit={handleFulfillAndShip}
              className="rounded-xl border border-border bg-muted/40 p-3.5 space-y-3"
              data-testid="native-ship-form"
            >
              {/* Action-level gate block notice aligned with order-center allowed_actions */}
              {!currentFulfillGate.allowed && currentFulfillGate.reason && (
                <div
                  className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 flex items-start gap-2"
                  data-testid="native-fulfill-blocked-reason"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-700 dark:text-amber-400" />
                  <span>{currentFulfillGate.reason}</span>
                </div>
              )}

              {/* Existing unshipped fulfillment selector + honest read-only carrier info */}
              {fulfillmentState.mode === 'ship_existing' && (
                <div className="space-y-2">
                  {fulfillmentState.unshippedFulfillments.length > 1 ? (
                    <div className="space-y-1">
                      <Label htmlFor="native-fulfillment-select" className="text-xs">
                        {t('目标发货单', 'Target Fulfillment')}
                      </Label>
                      <Select
                        value={selectedFulfillmentId}
                        onValueChange={setSelectedFulfillmentId}
                        disabled={shipSubmitting || controlsLocked}
                      >
                        <SelectTrigger
                          id="native-fulfillment-select"
                          data-testid="native-fulfillment-select"
                          className="h-8 bg-background text-xs font-mono"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {fulfillmentState.unshippedFulfillments.map(f => (
                            <SelectItem key={f.id} value={f.id} className="text-xs font-mono">
                              {f.id}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : selectedUnshippedFulfillment ? (
                    <div
                      className="text-[11px] text-muted-foreground"
                      data-testid="native-ship-target-fulfillment"
                    >
                      {t('目标发货单', 'Target Fulfillment')}:{' '}
                      <span className="font-mono font-medium text-foreground">
                        {selectedUnshippedFulfillment.id}
                      </span>
                    </div>
                  ) : null}
                  {existingPackageCarrier && (
                    <div
                      className="text-[11px] text-muted-foreground"
                      data-testid="native-existing-package-carrier"
                    >
                      {t('已记录承运商', 'Recorded Carrier')}:{' '}
                      <span className="font-medium text-foreground">{existingPackageCarrier}</span>
                    </div>
                  )}
                </div>
              )}

              {draftResetNotice && (
                <div
                  className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 flex items-start gap-2"
                  data-testid="native-ship-target-changed-notice"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-700 dark:text-amber-400" />
                  <span>{draftResetNotice}</span>
                </div>
              )}

              {/* Create-and-ship: mandatory stock location selector + per-item quantity selection (P1-2) */}
              {fulfillmentState.mode === 'create_and_ship' && (
                <div className="space-y-3">
                  {/* Mandatory Stock Location (location_id) */}
                  {currentFulfillGate.allowed && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <Label
                          htmlFor="native-ship-location-select"
                          className="text-xs flex items-center gap-1"
                        >
                          <MapPin className="h-3 w-3 text-muted-foreground" />
                          <span>{t('出库仓库', 'Stock Location')} *</span>
                        </Label>
                        {locationsError && (
                          <button
                            type="button"
                            onClick={() => setLocationReloadNonce(n => n + 1)}
                            className="text-[11px] underline text-foreground hover:text-muted-foreground cursor-pointer"
                            data-testid="native-locations-retry-btn"
                          >
                            {t('重试加载仓库', 'Retry locations')}
                          </button>
                        )}
                      </div>
                      {locationsLoading ? (
                        <div className="h-8 rounded-md border border-border bg-background px-2.5 flex items-center gap-2 text-xs text-muted-foreground">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>{t('加载仓库列表…', 'Loading stock locations…')}</span>
                        </div>
                      ) : locations.length > 0 ? (
                        <Select
                          value={selectedLocationId}
                          onValueChange={val => {
                            setSelectedLocationId(val)
                            setShipError(null)
                          }}
                          disabled={shipSubmitting || controlsLocked}
                        >
                          <SelectTrigger
                            id="native-ship-location-select"
                            data-testid="native-ship-location-select"
                            className="h-8 bg-background text-xs"
                          >
                            <SelectValue placeholder={t('选择出库仓库', 'Select stock location')} />
                          </SelectTrigger>
                          <SelectContent>
                            {locations.map(loc => (
                              <SelectItem key={loc.id} value={loc.id} className="text-xs">
                                {loc.name} ({loc.id})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <div
                          className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                          data-testid="native-locations-empty-error"
                        >
                          {locationsError ||
                            t(
                              '未获取到可用仓库（location_id），无法新建发货单。',
                              'No stock locations available; cannot create fulfillment.'
                            )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Per-item partial fulfillment quantity selection */}
                  <div className="space-y-1.5" data-testid="native-fulfill-items-selector">
                    <div className="text-xs font-medium text-foreground">
                      {t('发货商品与数量', 'Items & Quantities')}
                    </div>
                    <div className="rounded-lg border border-border bg-card divide-y divide-border">
                      {fulfillmentState.unfulfilledItems.map(item => (
                        <div
                          key={item.id}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                          data-testid={`native-fulfill-item-${item.id}`}
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{item.title}</div>
                            <div className="text-[11px] text-muted-foreground tabular-nums">
                              {t(`剩余未发 ${item.quantity} 件`, `Remaining: ${item.quantity}`)}
                              {item.variant_sku ? ` · ${item.variant_sku}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <Label
                              htmlFor={`native-fulfill-qty-${item.id}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              {t('本次发', 'Qty')}
                            </Label>
                            <Input
                              id={`native-fulfill-qty-${item.id}`}
                              data-testid={`native-fulfill-qty-${item.id}`}
                              type="number"
                              min={0}
                              max={item.quantity}
                              step={1}
                              value={itemQuantities[item.id] ?? String(item.quantity)}
                              onChange={e => {
                                setItemQuantities(prev => ({ ...prev, [item.id]: e.target.value }))
                                setShipError(null)
                              }}
                              disabled={shipSubmitting || controlsLocked || !currentFulfillGate.allowed}
                              className="h-7 w-16 bg-background text-xs text-right font-mono tabular-nums"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Carrier (only when creating a new fulfillment) + Tracking Number */}
              <div
                className={
                  fulfillmentState.mode === 'create_and_ship'
                    ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
                    : 'space-y-2.5'
                }
              >
                {fulfillmentState.mode === 'create_and_ship' && (
                  <div className="space-y-1">
                    <Label htmlFor="native-ship-carrier" className="text-xs">
                      {t('承运商', 'Carrier')}
                    </Label>
                    <Select
                      value={
                        (COMMON_SHIPPING_CARRIERS as readonly string[]).includes(carrier)
                          ? carrier
                          : 'DHL'
                      }
                      onValueChange={val => {
                        setCarrier(val)
                        setShipError(null)
                      }}
                      disabled={shipSubmitting || controlsLocked || !currentFulfillGate.allowed}
                    >
                      <SelectTrigger
                        id="native-ship-carrier"
                        data-testid="native-ship-carrier"
                        className="h-8 bg-background text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {COMMON_SHIPPING_CARRIERS.map(c => (
                          <SelectItem key={c} value={c} className="text-xs">
                            {c}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <div className="space-y-1">
                  <Label htmlFor="native-ship-tracking-number" className="text-xs">
                    {t('快递单号', 'Tracking Number')} *
                  </Label>
                  <Input
                    id="native-ship-tracking-number"
                    data-testid="native-ship-tracking-number"
                    value={trackingNumber}
                    onChange={e => {
                      draftFulfillmentIdRef.current = activeShipTargetId
                      setTrackingNumber(e.target.value)
                      trackingNumberRef.current = e.target.value
                      setDraftResetNotice(null)
                      setShipError(null)
                    }}
                    placeholder="DHL123456789"
                    className="h-8 bg-background text-xs font-mono"
                    disabled={shipSubmitting || controlsLocked || !currentFulfillGate.allowed}
                    maxLength={120}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="native-ship-tracking-url" className="text-xs">
                  {t('追踪链接（选填，http/https）', 'Tracking URL (Optional, http/https)')}
                </Label>
                <Input
                  id="native-ship-tracking-url"
                  data-testid="native-ship-tracking-url"
                  value={trackingUrl}
                  onChange={e => {
                    draftFulfillmentIdRef.current = activeShipTargetId
                    setTrackingUrl(e.target.value)
                    trackingUrlRef.current = e.target.value
                    setDraftResetNotice(null)
                    setShipError(null)
                  }}
                  placeholder="https://track.example.com/..."
                  className="h-8 bg-background text-xs"
                  disabled={shipSubmitting || controlsLocked || !currentFulfillGate.allowed}
                />
              </div>

              <div className="flex items-center gap-2">
                <Checkbox
                  id="native-ship-no-notification"
                  checked={noNotification}
                  onCheckedChange={checked => setNoNotification(checked === true)}
                  disabled={shipSubmitting || controlsLocked || !currentFulfillGate.allowed}
                />
                <Label
                  htmlFor="native-ship-no-notification"
                  className="text-[11px] font-normal text-muted-foreground cursor-pointer"
                >
                  {t('不发送客户发货邮件通知', 'Do not send shipment notification email')}
                </Label>
              </div>

              {fulfillmentState.mode === 'ship_existing' &&
                selectedUnshippedFulfillment &&
                !validateExactFulfillmentItems(selectedUnshippedFulfillment).ok && (
                  <div
                    className="rounded-md border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 flex items-center justify-between gap-2"
                    data-testid="native-ship-incomplete-package-error"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>
                        {t(
                          '当前包裹商品明细缺失或不完整，无法提交发货，请先重新加载核对。',
                          'Package item details are missing or incomplete. Reload and verify before shipping.'
                        )}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs bg-background shrink-0"
                      onClick={onRetryReloadInPlace ?? onRequestReload}
                      data-testid="native-ship-incomplete-reload-btn"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>{t('重新加载', 'Reload')}</span>
                    </Button>
                  </div>
                )}

              {shipError && (
                <div
                  className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300 flex items-start gap-2"
                  data-testid="native-ship-error"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>{shipError}</span>
                </div>
              )}

              <div className="flex justify-end">
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    shipSubmitting ||
                    controlsLocked ||
                    !currentFulfillGate.allowed ||
                    (fulfillmentState.mode === 'create_and_ship' &&
                      (locationsLoading || !selectedLocationId)) ||
                    (fulfillmentState.mode === 'ship_existing' &&
                      Boolean(selectedUnshippedFulfillment) &&
                      !validateExactFulfillmentItems(selectedUnshippedFulfillment!).ok)
                  }
                  className="bg-primary hover:bg-primary/90 text-primary-foreground"
                  data-testid="native-ship-submit-btn"
                >
                  {shipSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>
                    {fulfillmentState.mode === 'ship_existing'
                      ? t('填单号并标记已发货', 'Mark Shipped')
                      : t('一键发货并填单号', 'Fulfill & Ship')}
                  </span>
                </Button>
              </div>
            </form>
          )}
      </div>

      <Separator />

      {/* 2. Native Payments & Original-Route Refund Section */}
      <div className="space-y-2.5" data-testid="native-payments-section">
        <div className="flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <CreditCard className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{t('支付流水与原路退款', 'Payments & Refunds')}</span>
          </h4>
          {canRefund && eligibleRefundPayments.length > 0 && actionGates.refund.allowed && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={controlsLocked}
              onClick={() => openRefundDialog()}
              data-testid="native-refund-open-btn"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{t('发起原路退款', 'Issue Refund')}</span>
            </Button>
          )}
        </div>

        {/* Pending / Uncertain Refund Intent Banner (P0-2) */}
        {pendingIntents.length > 0 && (
          <div
            className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 space-y-2"
            data-testid="native-refund-pending-banner"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                <Clock className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-semibold">
                    {pendingIntents.some(i => i.status === 'pending_confirmation')
                      ? t(
                          '退款已提交，等待渠道确认',
                          'Refund submitted, awaiting provider confirmation'
                        )
                      : t(
                          '存在待确认结果的退款请求',
                          'Unconfirmed refund attempt detected'
                        )}
                  </div>
                  <div className="text-[11px] text-amber-900 dark:text-amber-300">
                    {t(
                      '请先刷新核账确认渠道是否已处理；若仍需重试，使用相同参数提交会自动去重，防止重复退款。',
                      'Refresh to reconcile first. Retrying with identical parameters is automatically deduplicated to prevent double refunds.'
                    )}
                  </div>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px] bg-background shrink-0"
                onClick={onRequestReload}
                data-testid="native-refund-reconcile-btn"
              >
                <RefreshCw className="h-3 w-3" />
                <span>{t('刷新核账', 'Reconcile')}</span>
              </Button>
            </div>
          </div>
        )}

        {/* Order-center refund block notice when payments exist but refund gate is blocked */}
        {canRefund &&
          payments.length > 0 &&
          !actionGates.refund.allowed &&
          actionGates.refund.reason && (
            <div
              className="rounded-md border border-border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground"
              data-testid="native-refund-blocked-reason"
            >
              {actionGates.refund.reason}
            </div>
          )}

        {payments.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            {t('暂无支付流水记录', 'No payment records found')}
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-card divide-y divide-border text-xs">
            {payments.map(payment => (
              <div
                key={payment.id}
                className="p-3 space-y-2"
                data-testid={`native-payment-row-${payment.id}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge variant="secondary" className="text-[11px]">
                      {payment.providerLabel}
                    </Badge>
                    <span className="font-mono text-[11px] text-muted-foreground truncate">
                      {payment.id}
                    </span>
                  </div>
                  {payment.isUnsupportedNativeRefund ? (
                    <Badge variant="outline" className="text-[11px]">
                      {t('不支持自动退款', 'Manual Portal Refund')}
                    </Badge>
                  ) : !payment.hasCompleteEvidence ? (
                    <Badge variant="outline" className="text-[11px]">
                      {t('凭据待核对', 'Audit Required')}
                    </Badge>
                  ) : payment.refundableMinor > 0 ? (
                    <Badge variant="outline" className="tabular-nums text-[11px]">
                      {t('可退', 'Refundable')}{' '}
                      {formatMinorAmount(
                        payment.refundableMinor,
                        payment.currencyCode,
                        payment.minorDigits
                      )}
                    </Badge>
                  ) : payment.capturedMinor > 0 ? (
                    <Badge variant="secondary" className="text-[11px]">
                      {t('已全额退清', 'Fully Refunded')}
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[11px]">
                      {t('未入账', 'Uncaptured')}
                    </Badge>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2 text-[11px] tabular-nums text-muted-foreground">
                  <div>
                    {t('已收', 'Captured')}:{' '}
                    <span className="text-foreground font-medium">
                      {formatMinorAmount(
                        payment.capturedMinor,
                        payment.currencyCode,
                        payment.minorDigits
                      )}
                    </span>
                  </div>
                  <div>
                    {t('已退', 'Refunded')}:{' '}
                    <span className="text-foreground font-medium">
                      {payment.hasCompleteEvidence
                        ? formatMinorAmount(
                            payment.refundedMinor,
                            payment.currencyCode,
                            payment.minorDigits
                          )
                        : '—'}
                    </span>
                  </div>
                  <div>
                    {t('可退余额', 'Balance')}:{' '}
                    <span className="text-foreground font-medium">
                      {payment.hasCompleteEvidence
                        ? formatMinorAmount(
                            payment.refundableMinor,
                            payment.currencyCode,
                            payment.minorDigits
                          )
                        : '—'}
                    </span>
                  </div>
                </div>

                {payment.reservedMinor > 0 && (
                  <div className="text-[11px] text-amber-800 dark:text-amber-300 tabular-nums">
                    {t('处理中预留', 'Reserved Pending')}:{' '}
                    {formatMinorAmount(
                      payment.reservedMinor,
                      payment.currencyCode,
                      payment.minorDigits
                    )}
                  </div>
                )}

                {payment.unsupportedRefundReason && (
                  <div
                    className="text-[11px] text-amber-800 dark:text-amber-300"
                    data-testid={`native-payment-unsupported-${payment.id}`}
                  >
                    {payment.unsupportedRefundReason}
                  </div>
                )}

                {!payment.unsupportedRefundReason && payment.evidenceBlockReason && (
                  <div
                    className="text-[11px] text-amber-800 dark:text-amber-300"
                    data-testid={`native-payment-evidence-${payment.id}`}
                  >
                    {payment.evidenceBlockReason}
                  </div>
                )}

                {payment.refunds.length > 0 && (
                  <div className="rounded-md bg-muted/40 border border-border/70 px-2.5 py-1.5 space-y-1">
                    {payment.refunds.map(rf => (
                      <div
                        key={rf.id}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="text-muted-foreground truncate">
                          {t('退款', 'Refund')} · <span className="font-mono">{rf.id}</span>
                          {rf.note ? ` · ${rf.note}` : ''}
                        </span>
                        <span className="tabular-nums font-medium text-foreground shrink-0">
                          -
                          {formatMinorAmount(
                            rf.amountMinor,
                            payment.currencyCode,
                            payment.minorDigits
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Cancel Order Section */}
      {canWrite && (
        <>
          <Separator />
          <div
            className="rounded-xl border border-border bg-muted/40 p-3.5 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between"
            data-testid="native-cancel-section"
          >
            <div className="space-y-0.5 min-w-0">
              <div className="text-xs font-semibold text-foreground">
                {t('取消现货订单', 'Cancel Standard Order')}
              </div>
              {!actionGates.cancel.allowed && actionGates.cancel.reason && (
                <div
                  className="text-[11px] text-amber-800 dark:text-amber-300"
                  data-testid="native-cancel-disabled-reason"
                >
                  {actionGates.cancel.reason}
                </div>
              )}
            </div>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={!actionGates.cancel.allowed || controlsLocked}
              onClick={() => {
                if (controlsLocked) return
                setCancelError(null)
                setCancelDialogOpen(true)
              }}
              className="shrink-0"
              data-testid="native-cancel-open-btn"
            >
              <Ban className="h-3.5 w-3.5" />
              <span>{t('取消订单', 'Cancel Order')}</span>
            </Button>
          </div>
        </>
      )}

      {/* High-Risk Cancel Order Confirmation Dialog */}
      <Dialog
        open={cancelDialogOpen}
        onOpenChange={open => !cancelSubmitting && setCancelDialogOpen(open)}
      >
        <DialogContent className="sm:max-w-md bg-card" data-testid="native-cancel-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-700 dark:text-red-400">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{t('高危操作：确认取消订单', 'High-Risk Action: Cancel Order')}</span>
            </DialogTitle>
            <DialogDescription>
              {t(
                `订单 ${orderNo} 取消后不可恢复，系统将释放库存预占并作废未入账支付单。`,
                `Cancelling order ${orderNo} cannot be undone. Stock reservations will be released and uncaptured payments cancelled.`
              )}
            </DialogDescription>
          </DialogHeader>

          {cancelError && (
            <div
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300 flex items-start gap-2"
              data-testid="native-cancel-error"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>{cancelError}</span>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={cancelSubmitting}
              onClick={() => setCancelDialogOpen(false)}
            >
              {t('返回', 'Back')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={cancelSubmitting || controlsLocked}
              onClick={handleConfirmCancel}
              data-testid="native-cancel-confirm-btn"
            >
              {cancelSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t('确认取消订单', 'Confirm Cancel Order')}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* High-Risk Original-Route Refund Confirmation Dialog */}
      <Dialog
        open={refundDialogOpen}
        onOpenChange={open => !refundSubmitting && setRefundDialogOpen(open)}
      >
        <DialogContent className="sm:max-w-md bg-card" data-testid="native-refund-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <RotateCcw className="h-4 w-4 shrink-0 text-red-600" />
              <span>{t('高危操作：标品原路退款', 'High-Risk Action: Original-Route Refund')}</span>
            </DialogTitle>
            <DialogDescription>
              {t(
                `订单 ${orderNo} · 退款将原路退回原支付通道，提交后不可撤销。`,
                `Order ${orderNo} · Refunds return directly via the original payment provider and cannot be undone.`
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            {/* Payment selector */}
            <div className="space-y-1">
              <Label htmlFor="native-refund-payment-select" className="text-xs">
                {t('目标支付单', 'Target Payment')}
              </Label>
              <Select
                value={selectedRefundPayment?.id ?? ''}
                onValueChange={handleSelectRefundPayment}
                disabled={refundSubmitting || eligibleRefundPayments.length <= 1}
              >
                <SelectTrigger
                  id="native-refund-payment-select"
                  data-testid="native-refund-payment-select"
                  className="h-9 bg-background text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {eligibleRefundPayments.map(p => (
                    <SelectItem key={p.id} value={p.id} className="text-xs">
                      {p.providerLabel} · {p.id} ({t('可退', 'Max')}{' '}
                      {formatMinorAmount(p.refundableMinor, p.currencyCode, p.minorDigits)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {selectedRefundPayment && (
              <div className="grid grid-cols-3 gap-2 rounded-lg border border-border bg-muted/40 p-2.5 text-[11px] tabular-nums">
                <div>
                  <div className="text-muted-foreground">{t('已收', 'Captured')}</div>
                  <div className="font-semibold text-foreground">
                    {formatMinorAmount(
                      selectedRefundPayment.capturedMinor,
                      selectedRefundPayment.currencyCode,
                      selectedRefundPayment.minorDigits
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">{t('已退', 'Refunded')}</div>
                  <div className="font-semibold text-foreground">
                    {formatMinorAmount(
                      selectedRefundPayment.refundedMinor,
                      selectedRefundPayment.currencyCode,
                      selectedRefundPayment.minorDigits
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">{t('可退余额', 'Refundable')}</div>
                  <div className="font-semibold text-foreground">
                    {formatMinorAmount(
                      selectedRefundPayment.refundableMinor,
                      selectedRefundPayment.currencyCode,
                      selectedRefundPayment.minorDigits
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Amount input */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="native-refund-amount-input" className="text-xs">
                  {t(
                    `退款金额（${(selectedRefundPayment?.currencyCode || 'usd').toUpperCase()}）`,
                    `Refund Amount (${(selectedRefundPayment?.currencyCode || 'usd').toUpperCase()})`
                  )}{' '}
                  *
                </Label>
                {selectedRefundPayment && (
                  <button
                    type="button"
                    className="text-[11px] font-medium underline text-foreground hover:text-muted-foreground cursor-pointer"
                    onClick={() => {
                      setRefundAmountInput(
                        formatMinorToInput(
                          selectedRefundPayment.refundableMinor,
                          selectedRefundPayment.minorDigits
                        )
                      )
                      setRefundError(null)
                    }}
                    disabled={refundSubmitting}
                  >
                    {t('填入全部可退余额', 'Fill full balance')}
                  </button>
                )}
              </div>
              <Input
                id="native-refund-amount-input"
                data-testid="native-refund-amount-input"
                inputMode="decimal"
                value={refundAmountInput}
                onChange={e => {
                  setRefundAmountInput(e.target.value)
                  setRefundError(null)
                }}
                placeholder="0.00"
                className="h-9 bg-background text-xs font-mono tabular-nums"
                disabled={refundSubmitting}
              />
            </div>

            {/* Single-line note input strictly <= 256 chars, no newlines/control chars (P1-4) */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="native-refund-note-input" className="text-xs">
                  {t('退款原因 / 备注（选填，单行 ≤256 字）', 'Refund Note (Optional, single-line ≤256)')}
                </Label>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {refundNote.trim().length}/{MAX_NATIVE_REFUND_NOTE_LENGTH}
                </span>
              </div>
              <Input
                id="native-refund-note-input"
                data-testid="native-refund-note-input"
                value={refundNote}
                onChange={e => {
                  setRefundNote(e.target.value)
                  setRefundError(null)
                }}
                maxLength={MAX_NATIVE_REFUND_NOTE_LENGTH}
                className="h-9 bg-background text-xs"
                disabled={refundSubmitting}
              />
            </div>

            {/* High-risk exact amount warning */}
            {selectedRefundPayment && refundPreviewValidation.ok && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                {t(
                  `即将通过 ${selectedRefundPayment.providerLabel} 原路退回 ${formatMinorAmount(
                    refundPreviewValidation.amountMinor,
                    selectedRefundPayment.currencyCode,
                    selectedRefundPayment.minorDigits
                  )}。`,
                  `Will refund ${formatMinorAmount(
                    refundPreviewValidation.amountMinor,
                    selectedRefundPayment.currencyCode,
                    selectedRefundPayment.minorDigits
                  )} via ${selectedRefundPayment.providerLabel}.`
                )}
              </div>
            )}

            {/* Inline validation or server error */}
            {(refundError ||
              (!refundPreviewValidation.ok &&
                (refundAmountInput.trim() !== '' || refundNote !== ''))) && (
              <div
                className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300 flex items-start gap-2"
                data-testid="native-refund-error"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>
                  {refundError || (!refundPreviewValidation.ok ? refundPreviewValidation.error : '')}
                </span>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={refundSubmitting}
              onClick={() => setRefundDialogOpen(false)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={refundSubmitting || controlsLocked || !refundPreviewValidation.ok}
              onClick={handleConfirmRefund}
              data-testid="native-refund-confirm-btn"
            >
              {refundSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t('确认原路退款', 'Confirm Refund')}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <UnpaidShippingBillOverrideDialog
        warning={unpaidWarning}
        open={unpaidOverrideOpen}
        submitting={shipSubmitting}
        confirmDisabled={controlsLocked}
        reloadPending={controlsLocked && !shipSubmitting}
        onRetryReload={onRetryReloadInPlace ?? onRequestReload}
        error={unpaidOverrideError}
        onOpenChange={open => {
          if (!open && !shipSubmitting) {
            pendingOverrideRef.current = null
            setUnpaidOverrideOpen(false)
            setUnpaidWarning(null)
            setUnpaidOverrideError(null)
          }
        }}
        onConfirm={handleConfirmForceShip}
      />
    </div>
  )
}
