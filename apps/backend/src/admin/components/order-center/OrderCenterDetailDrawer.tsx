import { useCallback, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Heading,
  Input,
  Label,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  Text,
  Textarea,
  clx,
  toast,
} from '@medusajs/ui'
import {
  ArrowPath,
  CheckCircleSolid,
  ExclamationCircleSolid,
  LockClosedSolid,
  Plus,
  SquareTwoStack,
  Trash,
} from '@medusajs/icons'
import { translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
import {
  FULFILLMENT_STATUS_META,
  ORDER_ACTION_META,
  ORDER_KIND_META,
  ORDER_STATUS_META,
  PAYMENT_STATUS_META,
  REFUND_STATUS_META,
  RISK_STATUS_META,
  STAFF_ACTION_ORDER,
  MAX_ORDER_CENTS,
  OrderCenterApiError,
  buildOrderCommandPayload,
  formatMinorAmount,
  formatMinorInputDefault,
  formatOrderAmountsSummary,
  formatOrderDateTime,
  getBlockReasonLabel,
  getEffectiveRefundCapMinor,
  getFulfillmentStatusLabel,
  getOrderActionDescription,
  getOrderActionLabel,
  getOrderAliasSourceLabel,
  getOrderKindLabel,
  getOrderSourceLabel,
  getOrderStatusLabel,
  getPaymentStatusLabel,
  getRefundStatusLabel,
  getReviewReasonLabel,
  getRiskStatusLabel,
  isOrderAccessError,
  prepareOrderAction,
  type PreparedOrderAction,
  mapOrderCenterErrorMessage,
  orderCenterApi,
  sanitizeSingleLineText,
  type OrderActionExecutionResult,
  type OrderBlock,
  type OrderCommandDraft,
  type StaffOrderAction,
  type StaffOrderDetail,
} from '../../lib/order-center-api'

interface OrderCenterDetailDrawerProps {
  orderId: string | null
  onClose: () => void
  onOrderMutated: () => void
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below
  }
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.focus()
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch {
    return false
  }
}

interface ActionFormState {
  // set_address
  first_name: string
  last_name: string
  address_1: string
  address_2: string
  city: string
  province: string
  country_code: string
  postal_code: string
  phone: string
  // propose_quote
  product_major: string
  shipping_major: string
  // confirm_quote / void_quote
  revision: string
  evidence: string
  // record_payment / refund
  amount_major: string
  reference: string
  allocation_id: string
  refund_mode?: 'gateway' | 'offline'
  offline_reference: string
  // review_artifact
  artifact_id: string
  decision: 'approved' | 'revision_requested'
  // fulfill
  package_id: string
  location_id: string
  fulfill_items: Array<{ id: string; quantity: string }>
  // ship / complete
  carrier: string
  tracking_number: string
  fulfillment_id: string
  // shared reason
  reason: string
}

function createInitialFormState(order: StaffOrderDetail): ActionFormState {
  const digits = order.minor_digits ?? 2
  const firstRefundableAlloc =
    order.finance?.allocations.find(a => a.refundable_minor > 0)?.allocation_id ??
    order.finance?.allocations[0]?.allocation_id ??
    ''
  const firstPendingArtifact =
    order.custom?.artifacts.find(a => a.review_status === 'pending_review')?.id ?? ''
  const defaultRefundCap = getEffectiveRefundCapMinor(order, firstRefundableAlloc)

  return {
    first_name: '',
    last_name: '',
    address_1: '',
    address_2: '',
    city: '',
    province: '',
    country_code: 'us',
    postal_code: '',
    phone: '',
    product_major: order.custom ? formatMinorInputDefault(order.custom.product_minor, digits) : '',
    shipping_major: order.custom ? formatMinorInputDefault(order.custom.shipping_minor, digits) : '0.00',
    revision: order.custom?.pending_quote
      ? String(order.custom.pending_quote.revision)
      : order.custom
        ? String(order.custom.quote_revision + 1)
        : '1',
    evidence: '',
    amount_major:
      order.amounts && order.amounts.due_minor > 0
        ? formatMinorInputDefault(order.amounts.due_minor, digits)
        : defaultRefundCap && defaultRefundCap > 0
          ? formatMinorInputDefault(defaultRefundCap, digits)
          : '',
    reference: '',
    allocation_id: firstRefundableAlloc,
    offline_reference: '',
    artifact_id: firstPendingArtifact,
    decision: 'approved',
    package_id: '',
    location_id: '',
    fulfill_items: [{ id: '', quantity: '1' }],
    carrier: '',
    tracking_number: '',
    fulfillment_id: '',
    reason: '',
  }
}

export function OrderCenterDetailDrawer(props: OrderCenterDetailDrawerProps) {
  // Only unresolved commands survive closing or switching orders. A grant change
  // unmounts the workbench and drops this in-memory map, including any PII.
  const [commands] = useState(() => new Map<string, PreparedOrderAction>())
  if (!props.orderId) return null
  return <OpenOrderDrawer key={props.orderId} {...props} orderId={props.orderId} commands={commands} />
}

function OpenOrderDrawer({
  commands,
  orderId,
  onClose,
  onOrderMutated,
}: OrderCenterDetailDrawerProps & {
  orderId: string
  commands: Map<string, PreparedOrderAction>
}) {
  const { t, locale } = useAdminI18n()
  const [detail, setDetail] = useState<StaffOrderDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeAction, setActiveAction] = useState<StaffOrderAction | null>(null)
  const [formState, setFormState] = useState<ActionFormState | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [versionConflict, setVersionConflict] = useState(false)
  const [lastExecution, setLastExecution] = useState<OrderActionExecutionResult | null>(null)
  const [showBlockedList, setShowBlockedList] = useState(true)
  const [pending, setPending] = useState(() => commands.get(orderId))
  const conflictVersionRef = useRef<string | null>(null)
  const snapshotRef = useRef<StaffOrderDetail | null>(null)
  const inFlightRef = useRef(false)
  const currentIdRef = useRef<string | null>(null)
  const reqSeqRef = useRef(0)

  const isCurrent = useCallback(
    (seq: number) => currentIdRef.current === orderId && reqSeqRef.current === seq,
    [orderId]
  )

  const invalidate = useCallback(() => {
    currentIdRef.current = null
    reqSeqRef.current++
    snapshotRef.current = null
    inFlightRef.current = false
  }, [])

  const clearForm = useCallback(() => {
    setActiveAction(null)
    setFormState(null)
    setActionError(null)
  }, [])

  const denyAccess = useCallback(
    (err: unknown) => {
      snapshotRef.current = null
      commands.delete(orderId)
      setPending(undefined)
      setDetail(null)
      setLastExecution(null)
      setLoadError(mapOrderCenterErrorMessage(err))
      clearForm()
      onOrderMutated()
    },
    [clearForm, commands, onOrderMutated, orderId]
  )

  const loadDetail = useCallback(async () => {
    if (currentIdRef.current !== orderId || inFlightRef.current) return
    const seq = ++reqSeqRef.current
    inFlightRef.current = true
    snapshotRef.current = null
    setLoading(true)
    setLoadError(null)
    setDetail(null)
    clearForm()
    try {
      const order = await orderCenterApi.getOrderDetail(orderId)
      if (!isCurrent(seq)) return
      if (order.version === conflictVersionRef.current) {
        setLoadError(translateAdmin('d4u.orderCenter.drawer.versionStillStale'))
        return
      }
      conflictVersionRef.current = null
      snapshotRef.current = order
      setDetail(order)
      setVersionConflict(false)
    } catch (err) {
      if (!isCurrent(seq)) return
      if (isOrderAccessError(err)) denyAccess(err)
      else setLoadError(mapOrderCenterErrorMessage(err, translateAdmin('d4u.orderCenter.errors.detailLoadFailed')))
    } finally {
      if (isCurrent(seq)) {
        inFlightRef.current = false
        setLoading(false)
      }
    }
  }, [clearForm, denyAccess, isCurrent, orderId])

  useLayoutEffect(() => {
    currentIdRef.current = orderId
    void loadDetail()
    return invalidate
  }, [invalidate, loadDetail, orderId])

  const actionsLocked = loading || submitting || !!loadError || !!pending || versionConflict
  const canStart = (action: StaffOrderAction) =>
    !actionsLocked &&
    !inFlightRef.current &&
    currentIdRef.current === orderId &&
    detail?.order_id === orderId &&
    detail === snapshotRef.current &&
    !commands.has(orderId) &&
    detail.allowed_actions.includes(action)

  const openActionPanel = (action: StaffOrderAction) => {
    if (!detail || !canStart(action)) return
    const nextState = createInitialFormState(detail)
    if (action === 'refund') {
      const cap = getEffectiveRefundCapMinor(detail, nextState.allocation_id)
      nextState.amount_major =
        cap && cap > 0 && detail.minor_digits !== null
          ? formatMinorInputDefault(cap, detail.minor_digits)
          : ''
    } else if (action === 'record_payment') {
      nextState.amount_major =
        detail.amounts && detail.amounts.due_minor > 0 && detail.minor_digits !== null
          ? formatMinorInputDefault(detail.amounts.due_minor, detail.minor_digits)
          : ''
    }
    setFormState(nextState)
    setActiveAction(action)
    setActionError(null)
    setLastExecution(null)
  }

  const allowedStaffActions = useMemo(() => {
    if (!detail) return []
    const allowedSet = new Set(detail.allowed_actions)
    return STAFF_ACTION_ORDER.filter(action => allowedSet.has(action))
  }, [detail])

  const blockedStaffActions = useMemo(() => {
    if (!detail) return []
    const allowedSet = new Set(detail.allowed_actions)
    const entries: Array<{ action: StaffOrderAction; reason: OrderBlock }> = []
    for (const action of STAFF_ACTION_ORDER) {
      if (allowedSet.has(action)) continue
      const reason = detail.blocked_actions[action]
      if (reason) {
        entries.push({ action, reason })
      }
    }
    return entries
  }, [detail])

  const formattedAmounts = useMemo(
    () =>
      detail
        ? formatOrderAmountsSummary(detail.amounts, detail.currency_code, detail.minor_digits, locale)
        : null,
    [detail, locale]
  )

  const handleCopy = async (label: string, value: string) => {
    const ok = await copyText(value)
    if (ok) toast.success(t('d4u.orderCenter.drawer.copiedToast', { label }))
    else toast.error(t('d4u.orderCenter.drawer.copyFailedToast'))
  }

  const buildDraftFromForm = (action: StaffOrderAction, form: ActionFormState): OrderCommandDraft => {
    switch (action) {
      case 'verify_address':
        return { action: 'verify_address' }
      case 'set_address':
        return {
          action: 'set_address',
          address: {
            first_name: sanitizeSingleLineText(form.first_name),
            last_name: sanitizeSingleLineText(form.last_name),
            address_1: sanitizeSingleLineText(form.address_1),
            address_2: sanitizeSingleLineText(form.address_2),
            city: sanitizeSingleLineText(form.city),
            province: sanitizeSingleLineText(form.province),
            country_code: sanitizeSingleLineText(form.country_code),
            postal_code: sanitizeSingleLineText(form.postal_code),
            phone: sanitizeSingleLineText(form.phone),
          },
        }
      case 'propose_quote':
        return {
          action: 'propose_quote',
          product_major: form.product_major,
          shipping_major: form.shipping_major,
          reason: sanitizeSingleLineText(form.reason),
        }
      case 'confirm_quote':
        return {
          action: 'confirm_quote',
          revision: form.revision,
          evidence: sanitizeSingleLineText(form.evidence),
        }
      case 'void_quote':
        return {
          action: 'void_quote',
          revision: form.revision,
          reason: sanitizeSingleLineText(form.reason),
        }
      case 'record_payment':
        return {
          action: 'record_payment',
          amount_major: form.amount_major,
          reference: sanitizeSingleLineText(form.reference),
          reason: sanitizeSingleLineText(form.reason),
        }
      case 'refund':
        return {
          action: 'refund',
          allocation_id: sanitizeSingleLineText(form.allocation_id),
          amount_major: form.amount_major,
          reason: sanitizeSingleLineText(form.reason),
          refund_mode: form.refund_mode,
          offline_reference: sanitizeSingleLineText(form.offline_reference),
        }
      case 'review_artifact':
        return {
          action: 'review_artifact',
          artifact_id: sanitizeSingleLineText(form.artifact_id),
          decision: form.decision,
          evidence: sanitizeSingleLineText(form.evidence),
        }
      case 'cancel':
        return {
          action: 'cancel',
          reason: sanitizeSingleLineText(form.reason),
        }
      case 'fulfill':
        return {
          action: 'fulfill',
          package_id: sanitizeSingleLineText(form.package_id),
          location_id: sanitizeSingleLineText(form.location_id),
          items: form.fulfill_items.map(item => ({
            id: sanitizeSingleLineText(item.id),
            quantity: item.quantity,
          })),
        }
      case 'ship':
        return {
          action: 'ship',
          carrier: sanitizeSingleLineText(form.carrier),
          tracking_number: sanitizeSingleLineText(form.tracking_number),
          fulfillment_id: sanitizeSingleLineText(form.fulfillment_id),
        }
      case 'complete':
        return {
          action: 'complete',
          fulfillment_id: sanitizeSingleLineText(form.fulfillment_id),
        }
    }
  }

  const sendCommand = async (command: PreparedOrderAction) => {
    if (currentIdRef.current !== orderId || command.orderId !== orderId || inFlightRef.current) return
    const seq = ++reqSeqRef.current
    inFlightRef.current = true
    commands.set(orderId, command)
    setSubmitting(true)
    setActionError(null)
    setLastExecution(null)
    let refresh = false
    try {
      const execution = await command.execute()
      if (!isCurrent(seq)) return
      if (execution.receipt.status === 'applied') commands.delete(orderId)
      setPending(commands.get(orderId))
      setLastExecution(execution)
      clearForm()
      refresh = true
      onOrderMutated()
    } catch (err) {
      if (!isCurrent(seq)) return
      if (isOrderAccessError(err)) {
        denyAccess(err)
        return
      }
      if (!(err instanceof OrderCenterApiError) || err.isActionPending || err.status >= 500 || err.status === 408) {
        // Missing or uncertain outcome. Never issue a fresh key for this operation.
        clearForm()
        setPending(command)
        setActionError(
          err instanceof OrderCenterApiError && err.isActionPending
            ? translateAdmin('d4u.orderCenter.drawer.pendingStillProcessing')
            : translateAdmin('d4u.orderCenter.drawer.pendingNeedsCheck')
        )
      } else {
        commands.delete(orderId)
        setPending(undefined)
        if (err.isVersionConflict) {
          snapshotRef.current = null
          conflictVersionRef.current = command.version
          setVersionConflict(true)
        }
        setActionError(mapOrderCenterErrorMessage(err, translateAdmin('d4u.orderCenter.errors.actionFailed')))
      }
    } finally {
      if (isCurrent(seq)) {
        inFlightRef.current = false
        setSubmitting(false)
        if (refresh) void loadDetail()
      }
    }
  }

  const handleActionSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!detail || !activeAction || !formState || !canStart(activeAction)) return
    const built = buildOrderCommandPayload(detail, buildDraftFromForm(activeAction, formState), locale)
    if (!built.ok) {
      setActionError(built.error)
      return
    }
    void sendCommand(prepareOrderAction(orderId, built.payload))
  }

  const pendingArtifacts = detail?.custom?.artifacts.filter(a => a.review_status === 'pending_review') ?? []
  const selectedAllocation = detail?.finance?.allocations.find(a => a.allocation_id === formState?.allocation_id)
  const customRefund = detail?.order_kind === 'custom' && selectedAllocation?.basis === 'custom_tranche'
  const selectedRefundCap = useMemo(() => {
    if (!detail || !formState) return null
    return getEffectiveRefundCapMinor(detail, formState.allocation_id)
  }, [detail, formState])

  return (
    <Drawer
      open
      onOpenChange={open => {
        if (!open) {
          invalidate()
          onClose()
        }
      }}
    >
      <Drawer.Content className="max-w-3xl">
        <Drawer.Header>
          <div className="flex w-full items-start justify-between gap-3 pr-6">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Drawer.Title className="text-lg font-semibold text-ui-fg-base">
                  {detail ? detail.order_no : t('d4u.orderCenter.drawer.titleFallback')}
                </Drawer.Title>
                {detail && (
                  <>
                    <Badge color={ORDER_KIND_META[detail.order_kind].color} size="2xsmall">
                      {getOrderKindLabel(detail.order_kind, locale)}
                    </Badge>
                    <Badge color={RISK_STATUS_META[detail.risk_status].color} size="2xsmall">
                      {getRiskStatusLabel(detail.risk_status, locale)}
                    </Badge>
                  </>
                )}
              </div>
              {detail && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-ui-fg-subtle">
                  <span className="font-mono">{detail.order_id}</span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(t('d4u.orderCenter.drawer.copyIdLabel'), detail.order_id)}
                    className="inline-flex items-center gap-1 text-ui-fg-interactive hover:underline"
                  >
                    <SquareTwoStack className="h-3.5 w-3.5" />
                    {t('d4u.orderCenter.drawer.copyId')}
                  </button>
                  <span>·</span>
                  <span>
                    {t('d4u.orderCenter.drawer.sourceLabel', {
                      source: getOrderSourceLabel(detail.source, locale),
                    })}
                  </span>
                  <span>·</span>
                  <span className="font-mono" title={t('d4u.orderCenter.drawer.versionTitle', { version: detail.version })}>
                    v:{detail.version.slice(0, 12)}
                  </span>
                </div>
              )}
            </div>

            {orderId && (
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  disabled={loading || submitting}
                  onClick={() => void loadDetail()}
                >
                  <ArrowPath />
                  {t('d4u.orderCenter.drawer.refreshSnapshot')}
                </Button>
              </div>
            )}
          </div>
        </Drawer.Header>

        <Drawer.Body className="space-y-5 overflow-y-auto p-5">
          {pending && (
            <Alert variant="warning">
              <div className="space-y-2 text-xs">
                <div>
                  {t('d4u.orderCenter.drawer.pendingBanner', {
                    action: getOrderActionLabel(pending.action, locale),
                  })}
                </div>
                <div className="font-mono">{t('d4u.orderCenter.drawer.idempotencyKey', { key: pending.idempotencyKey })}</div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="small"
                    disabled={loading || submitting}
                    onClick={() => {
                      if (commands.get(orderId) === pending) void sendCommand(pending)
                    }}
                  >
                    {t('d4u.orderCenter.drawer.reconcileAction')}
                  </Button>
                  <Button
                    type="button"
                    size="small"
                    variant="secondary"
                    disabled={loading || submitting}
                    onClick={() => {
                      if (inFlightRef.current || currentIdRef.current !== orderId || commands.get(orderId) !== pending) return
                      commands.delete(orderId)
                      setPending(undefined)
                      setLastExecution(null)
                      void loadDetail()
                    }}
                  >
                    {t('d4u.orderCenter.drawer.clearPending')}
                  </Button>
                </div>
              </div>
            </Alert>
          )}
          {/* Execution Receipt Banner */}
          {lastExecution && (
            <Alert
              variant={
                lastExecution.httpStatus === 202 || lastExecution.receipt.status === 'pending'
                  ? 'warning'
                  : 'success'
              }
            >
              <div className="space-y-1 text-xs">
                <div className="font-semibold">
                  {lastExecution.httpStatus === 202 || lastExecution.receipt.status === 'pending'
                    ? t('d4u.orderCenter.drawer.receiptPending', { status: lastExecution.httpStatus })
                    : t('d4u.orderCenter.drawer.receiptApplied', { status: lastExecution.httpStatus })}
                </div>
                <div className="font-mono">
                  {t('d4u.orderCenter.drawer.actionInfo', { action: lastExecution.receipt.action, id: lastExecution.receipt.action_id })}
                  {lastExecution.receipt.resource_id
                    ? t('d4u.orderCenter.drawer.resourceId', { id: lastExecution.receipt.resource_id })
                    : ''}
                </div>
                <div className="font-mono text-ui-fg-subtle">
                  {t('d4u.orderCenter.drawer.idempotencyKey', { key: lastExecution.idempotencyKey })}
                </div>
              </div>
            </Alert>
          )}
          {actionError && !activeAction && <Alert variant="warning">{actionError}</Alert>}
          {loading && !detail ? (
            <div className="space-y-4">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-44 w-full" />
            </div>
          ) : loadError && !detail ? (
            <div className="space-y-3">
              <Alert variant="error">
                {lastExecution && t('d4u.orderCenter.drawer.refreshAfterExecFailed')}
                {loadError}
              </Alert>
              {orderId && (
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  onClick={() => void loadDetail()}
                >
                  <ArrowPath />
                  {t('d4u.orderCenter.drawer.retryLoad')}
                </Button>
              )}
            </div>
          ) : detail && formattedAmounts ? (
            <>
              {/* Primary Order Info & Aliases */}
              <section className="space-y-3 rounded-lg border border-ui-border-base p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                    {t('d4u.orderCenter.drawer.sectionAliases')}
                  </Heading>
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <a
                      href={`/app/orders/${encodeURIComponent(detail.order_id)}`}
                      className="text-ui-fg-interactive hover:underline"
                    >
                      {t('d4u.orderCenter.drawer.viewNativeOrder')}
                    </a>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <div className="inline-flex items-center gap-1.5 rounded-md border border-ui-border-strong bg-ui-bg-subtle px-2.5 py-1 text-xs">
                    <Badge color="blue" size="2xsmall">
                      {t('d4u.orderCenter.drawer.primaryOrderNo')}
                    </Badge>
                    <span className="font-mono font-semibold text-ui-fg-base">{detail.order_no}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(t('d4u.orderCenter.drawer.primaryOrderNo'), detail.order_no)}
                      className="text-ui-fg-muted hover:text-ui-fg-base"
                      aria-label={t('d4u.orderCenter.drawer.copyPrimaryNoAria')}
                    >
                      <SquareTwoStack className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {detail.aliases.map((alias, idx) => {
                    const aliasLabel = getOrderAliasSourceLabel(alias.source, locale)
                    return (
                      <div
                        key={`${alias.source}-${alias.value}-${idx}`}
                        className="inline-flex items-center gap-1.5 rounded-md border border-ui-border-base bg-ui-bg-base px-2.5 py-1 text-xs"
                      >
                        <Badge color="grey" size="2xsmall">
                          {aliasLabel}
                        </Badge>
                        <span className="font-mono text-ui-fg-base">{alias.value}</span>
                        <button
                          type="button"
                          onClick={() => void handleCopy(aliasLabel, alias.value)}
                          className="text-ui-fg-muted hover:text-ui-fg-base"
                          aria-label={t('d4u.orderCenter.drawer.copyAliasAria', { label: aliasLabel })}
                        >
                          <SquareTwoStack className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )
                  })}
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1 text-xs text-ui-fg-subtle sm:grid-cols-3">
                  <div>{t('d4u.orderCenter.drawer.createdAt', { value: formatOrderDateTime(detail.created_at, locale) })}</div>
                  <div>{t('d4u.orderCenter.drawer.updatedAt', { value: formatOrderDateTime(detail.updated_at, locale) })}</div>
                  <div>
                    {t('d4u.orderCenter.drawer.currencyPrecision', {
                      currency: detail.currency_code.toUpperCase(),
                      precision:
                        detail.minor_digits === null
                          ? t('d4u.orderCenter.drawer.unknownPrecision')
                          : t('d4u.orderCenter.summary.minorDigits', { digits: detail.minor_digits }),
                    })}
                  </div>
                </div>
              </section>

              {/* Four Independent Status Dimensions + Review Reasons */}
              <section className="space-y-3 rounded-lg border border-ui-border-base p-4">
                <div className="flex items-center justify-between gap-2">
                  <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                    {t('d4u.orderCenter.drawer.sectionStates')}
                  </Heading>
                  {detail.custom_stage !== null && (
                    <Badge color="purple" size="2xsmall">
                      {t('d4u.orderCenter.drawer.customStageBadge', {
                        stage:
                          detail.custom_stage === 0
                            ? t('d4u.orderCenter.drawer.customStage0')
                            : t('d4u.orderCenter.drawer.customStageN', { stage: detail.custom_stage }),
                      })}
                    </Badge>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle/30 p-2.5">
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.orderCenter.drawer.stateOrder')}
                    </Text>
                    <div className="mt-1">
                      <StatusBadge color={ORDER_STATUS_META[detail.order_status].color}>
                        {getOrderStatusLabel(detail.order_status, locale)}
                      </StatusBadge>
                    </div>
                  </div>
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle/30 p-2.5">
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.orderCenter.drawer.statePayment')}
                    </Text>
                    <div className="mt-1">
                      <StatusBadge color={PAYMENT_STATUS_META[detail.payment_status].color}>
                        {getPaymentStatusLabel(detail.payment_status, locale)}
                      </StatusBadge>
                    </div>
                  </div>
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle/30 p-2.5">
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.orderCenter.drawer.stateRefund')}
                    </Text>
                    <div className="mt-1">
                      <StatusBadge color={REFUND_STATUS_META[detail.refund_status].color}>
                        {getRefundStatusLabel(detail.refund_status, locale)}
                      </StatusBadge>
                    </div>
                  </div>
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle/30 p-2.5">
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.orderCenter.drawer.stateFulfillment')}
                    </Text>
                    <div className="mt-1">
                      <StatusBadge color={FULFILLMENT_STATUS_META[detail.fulfillment_status].color}>
                        {getFulfillmentStatusLabel(detail.fulfillment_status, locale)}
                      </StatusBadge>
                    </div>
                  </div>
                </div>

                {detail.review_reasons.length > 0 ? (
                  <Alert variant="warning">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <ExclamationCircleSolid className="h-4 w-4 shrink-0" />
                        {t('d4u.orderCenter.drawer.reviewReasonsTitle', { count: detail.review_reasons.length })}
                      </div>
                      <ul className="list-disc space-y-1 pl-5 text-xs">
                        {detail.review_reasons.map((reason, idx) => (
                          <li key={`${reason}-${idx}`}>
                            <span className="font-mono font-medium">{reason}</span>:{' '}
                            {getReviewReasonLabel(reason, locale)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </Alert>
                ) : (
                  <div className="flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs text-emerald-800">
                    <CheckCircleSolid className="h-4 w-4 shrink-0 text-emerald-600" />
                    {t('d4u.orderCenter.drawer.riskClearNotice')}
                  </div>
                )}
              </section>

              {/* Amounts & Authorized Finance Section */}
              <section className="space-y-3 rounded-lg border border-ui-border-base p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                    {t('d4u.orderCenter.drawer.sectionFinance')}
                  </Heading>
                  {detail.finance ? (
                    <Badge color="green" size="2xsmall">
                      {t('d4u.orderCenter.drawer.financeUnlocked')}
                    </Badge>
                  ) : (
                    <Badge color="grey" size="2xsmall">
                      {t('d4u.orderCenter.drawer.financeBasicOnly')}
                    </Badge>
                  )}
                </div>

                {!formattedAmounts.priced ? (
                  <Alert variant="error">{t('d4u.orderCenter.drawer.unpricedAlert')}</Alert>
                ) : (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.orderCenter.drawer.effectiveReceivable')}
                      </Text>
                      <Text size="small" weight="plus" className="mt-0.5 tabular-nums">
                        {formattedAmounts.total}
                      </Text>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.orderCenter.drawer.netCollected')}
                      </Text>
                      <Text size="small" weight="plus" className="mt-0.5 tabular-nums">
                        {formattedAmounts.net}
                      </Text>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.orderCenter.drawer.dueBalance')}
                      </Text>
                      <Text
                        size="small"
                        weight="plus"
                        className={clx(
                          'mt-0.5 tabular-nums',
                          (detail.amounts?.due_minor ?? 0) > 0 ? 'text-amber-700' : 'text-ui-fg-muted'
                        )}
                      >
                        {formattedAmounts.due}
                      </Text>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.orderCenter.drawer.totalCaptured')}
                      </Text>
                      <Text size="small" className="mt-0.5 tabular-nums">
                        {formattedAmounts.captured}
                      </Text>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.orderCenter.drawer.totalRefunded')}
                      </Text>
                      <Text size="small" className="mt-0.5 tabular-nums">
                        {formattedAmounts.refunded}
                      </Text>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.orderCenter.drawer.overpaidAmount')}
                      </Text>
                      <Text
                        size="small"
                        weight="plus"
                        className={clx(
                          'mt-0.5 tabular-nums',
                          (detail.amounts?.overpaid_minor ?? 0) > 0
                            ? 'text-purple-700'
                            : 'text-ui-fg-muted'
                        )}
                      >
                        {formattedAmounts.overpaid}
                      </Text>
                    </div>
                  </div>
                )}

                {detail.finance && detail.minor_digits !== null && (
                  <div className="space-y-3 border-t border-ui-border-base pt-3">
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <div className="rounded-md border border-ui-border-base p-2.5">
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {t('d4u.orderCenter.drawer.orderRefundCap')}
                        </Text>
                        <Text size="small" weight="plus" className="mt-0.5 text-ui-fg-base tabular-nums">
                          {formatMinorAmount(
                            detail.finance.refundable_minor,
                            detail.currency_code,
                            detail.minor_digits,
                            undefined,
                            locale
                          )}
                        </Text>
                      </div>
                      <div className="rounded-md border border-ui-border-base p-2.5">
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {t('d4u.orderCenter.drawer.reservedRefund')}
                        </Text>
                        <Text size="small" weight="plus" className="mt-0.5 text-amber-700 tabular-nums">
                          {formatMinorAmount(
                            detail.finance.reserved_minor,
                            detail.currency_code,
                            detail.minor_digits,
                            undefined,
                            locale
                          )}
                        </Text>
                      </div>
                      {typeof detail.finance.approved_difference_minor === 'number' && (
                        <div className="rounded-md border border-ui-border-base p-2.5">
                          <Text size="xsmall" className="text-ui-fg-subtle">
                            {t('d4u.orderCenter.drawer.approvedDiffCap')}
                          </Text>
                          <Text size="small" weight="plus" className="mt-0.5 text-purple-700 tabular-nums">
                            {formatMinorAmount(
                              detail.finance.approved_difference_minor,
                              detail.currency_code,
                              detail.minor_digits,
                              undefined,
                              locale
                            )}
                          </Text>
                        </div>
                      )}
                    </div>

                    <Text size="xsmall" className="text-ui-fg-muted">
                      {t('d4u.orderCenter.drawer.allocCapNote')}
                    </Text>

                    {detail.finance.allocations.length === 0 ? (
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.orderCenter.drawer.noAllocations')}
                      </Text>
                    ) : (
                      <div className="overflow-x-auto rounded-md border border-ui-border-base">
                        <Table>
                          <Table.Header>
                            <Table.Row>
                              <Table.HeaderCell>{t('d4u.orderCenter.drawer.colAllocId')}</Table.HeaderCell>
                              <Table.HeaderCell>{t('d4u.orderCenter.drawer.colBasis')}</Table.HeaderCell>
                              <Table.HeaderCell>{t('d4u.orderCenter.drawer.colCaptured')}</Table.HeaderCell>
                              <Table.HeaderCell>{t('d4u.orderCenter.drawer.colRefunded')}</Table.HeaderCell>
                              <Table.HeaderCell>{t('d4u.orderCenter.drawer.colReserved')}</Table.HeaderCell>
                              <Table.HeaderCell>{t('d4u.orderCenter.drawer.colRefundable')}</Table.HeaderCell>
                            </Table.Row>
                          </Table.Header>
                          <Table.Body>
                            {detail.finance.allocations.map(alloc => (
                              <Table.Row key={alloc.allocation_id}>
                                <Table.Cell className="font-mono text-xs">
                                  {alloc.allocation_id}
                                </Table.Cell>
                                <Table.Cell>
                                  <Badge color={alloc.basis === 'custom_tranche' ? 'purple' : 'blue'} size="2xsmall">
                                    {alloc.basis === 'custom_tranche'
                                      ? t('d4u.orderCenter.drawer.basisCustom')
                                      : t('d4u.orderCenter.drawer.basisNative')}
                                  </Badge>
                                </Table.Cell>
                                <Table.Cell className="tabular-nums text-xs">
                                  {formatMinorAmount(
                                    alloc.captured_minor,
                                    detail.currency_code,
                                    detail.minor_digits,
                                    undefined,
                                    locale
                                  )}
                                </Table.Cell>
                                <Table.Cell className="tabular-nums text-xs">
                                  {formatMinorAmount(
                                    alloc.refunded_minor,
                                    detail.currency_code,
                                    detail.minor_digits,
                                    undefined,
                                    locale
                                  )}
                                </Table.Cell>
                                <Table.Cell className="tabular-nums text-xs">
                                  {formatMinorAmount(
                                    alloc.reserved_minor,
                                    detail.currency_code,
                                    detail.minor_digits,
                                    undefined,
                                    locale
                                  )}
                                </Table.Cell>
                                <Table.Cell className="font-semibold tabular-nums text-xs">
                                  {formatMinorAmount(
                                    alloc.refundable_minor,
                                    detail.currency_code,
                                    detail.minor_digits,
                                    undefined,
                                    locale
                                  )}
                                </Table.Cell>
                              </Table.Row>
                            ))}
                          </Table.Body>
                        </Table>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Custom Detail Summary (when present) */}
              {detail.custom && detail.minor_digits !== null && (
                <section className="space-y-3 rounded-lg border border-ui-border-base p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                      {t('d4u.orderCenter.drawer.sectionCustom')}
                    </Heading>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ui-fg-subtle">
                      <span className="font-mono">{detail.custom.custom_order_id}</span>
                      <span>·</span>
                      <span>{t('d4u.orderCenter.drawer.quoteRev', { rev: detail.custom.quote_revision })}</span>
                      <span>·</span>
                      <span>{t('d4u.orderCenter.drawer.customLedgerVer', { ver: detail.custom.version })}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <span className="text-ui-fg-subtle">{t('d4u.orderCenter.drawer.effectiveProductPrice')}</span>
                      <span className="font-semibold tabular-nums">
                        {formatMinorAmount(
                          detail.custom.product_minor,
                          detail.currency_code,
                          detail.minor_digits,
                          undefined,
                          locale
                        )}
                      </span>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <span className="text-ui-fg-subtle">{t('d4u.orderCenter.drawer.effectiveShippingFee')}</span>
                      <span className="font-semibold tabular-nums">
                        {formatMinorAmount(
                          detail.custom.shipping_minor,
                          detail.currency_code,
                          detail.minor_digits,
                          undefined,
                          locale
                        )}
                      </span>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <span className="text-ui-fg-subtle">{t('d4u.orderCenter.drawer.deliverablesCount')}</span>
                      <span className="font-semibold tabular-nums">
                        {t('d4u.orderCenter.drawer.deliverablesUnit', { count: detail.custom.artifacts.length })}
                      </span>
                    </div>
                  </div>

                  {detail.custom.pending_quote && (
                    <Alert variant="warning">
                      <div className="text-xs">
                        {t('d4u.orderCenter.drawer.pendingQuoteBanner', {
                          rev: detail.custom.pending_quote.revision,
                          product: formatMinorAmount(
                            detail.custom.pending_quote.product_minor,
                            detail.currency_code,
                            detail.minor_digits,
                            undefined,
                            locale
                          ),
                          shipping: formatMinorAmount(
                            detail.custom.pending_quote.shipping_minor,
                            detail.currency_code,
                            detail.minor_digits,
                            undefined,
                            locale
                          ),
                        })}
                      </div>
                    </Alert>
                  )}

                  {detail.custom.stages.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {detail.custom.stages.map(stage => (
                        <div
                          key={stage.stage}
                          className="rounded-md border border-ui-border-base p-2 text-xs"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold">
                              {t('d4u.orderCenter.drawer.stageLabel', { stage: stage.stage })}
                            </span>
                            <Badge color={stage.previous_approved ? 'green' : 'orange'} size="2xsmall">
                              {stage.previous_approved
                                ? t('d4u.orderCenter.drawer.priorApproved')
                                : t('d4u.orderCenter.drawer.awaitingPrior')}
                            </Badge>
                          </div>
                          <div className="mt-1 text-ui-fg-subtle tabular-nums">
                            {t('d4u.orderCenter.drawer.stageThreshold', {
                              amount: formatMinorAmount(
                                stage.threshold_minor,
                                detail.currency_code,
                                detail.minor_digits,
                                undefined,
                                locale
                              ),
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {/* Server-Driven Action Bar */}
              <section className="space-y-4 rounded-lg border border-ui-border-strong bg-ui-bg-base p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                      {t('d4u.orderCenter.drawer.sectionActions')}
                    </Heading>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.orderCenter.drawer.actionsSubtitle')}
                    </Text>
                  </div>
                  <Badge color={allowedStaffActions.length > 0 ? 'green' : 'grey'} size="2xsmall">
                    {t('d4u.orderCenter.drawer.actionsCount', { count: allowedStaffActions.length })}
                  </Badge>
                </div>

                {/* Allowed Action Buttons */}
                {allowedStaffActions.length === 0 ? (
                  <div className="rounded-md border border-dashed border-ui-border-base px-3 py-2.5 text-xs text-ui-fg-subtle">
                    {t('d4u.orderCenter.drawer.noAllowedActions')}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {allowedStaffActions.map(action => {
                      const meta = ORDER_ACTION_META[action]
                      const selected = activeAction === action
                      return (
                        <Button
                          key={action}
                          type="button"
                          size="small"
                          variant={
                            selected
                              ? 'primary'
                              : meta.destructive
                                ? 'danger'
                                : 'secondary'
                          }
                          disabled={actionsLocked}
                          onClick={() => openActionPanel(action)}
                        >
                          {getOrderActionLabel(action, locale)}
                        </Button>
                      )
                    })}
                  </div>
                )}

                {/* Inline Active Action Form */}
                {activeAction && formState && detail.allowed_actions.includes(activeAction) && (
                  <form
                    onSubmit={handleActionSubmit}
                    className="space-y-4 rounded-lg border border-ui-border-interactive bg-ui-bg-subtle/30 p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <Text size="small" weight="plus" className="text-ui-fg-base">
                          {getOrderActionLabel(activeAction, locale)} ({activeAction})
                        </Text>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {getOrderActionDescription(activeAction, locale)}
                        </Text>
                      </div>
                      <Button
                        type="button"
                        size="small"
                        variant="transparent"
                        disabled={submitting || versionConflict}
                        onClick={clearForm}
                      >
                        {t('d4u.orderCenter.drawer.collapseForm')}
                      </Button>
                    </div>

                    {activeAction === 'verify_address' && (
                      <Alert variant="info">
                        {t('d4u.orderCenter.drawer.verifyAddressHint', { version: detail.version.slice(0, 12) })}
                      </Alert>
                    )}

                    {activeAction === 'set_address' && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <Label htmlFor="oc-addr-first">{t('d4u.orderCenter.drawer.addrFirst')}</Label>
                          <Input
                            id="oc-addr-first"
                            value={formState.first_name}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, first_name: e.target.value })
                            }
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-addr-last">{t('d4u.orderCenter.drawer.addrLast')}</Label>
                          <Input
                            id="oc-addr-last"
                            value={formState.last_name}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, last_name: e.target.value })
                            }
                            required
                          />
                        </div>
                        <div className="space-y-1 sm:col-span-2">
                          <Label htmlFor="oc-addr-1">{t('d4u.orderCenter.drawer.addr1')}</Label>
                          <Input
                            id="oc-addr-1"
                            value={formState.address_1}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, address_1: e.target.value })
                            }
                            required
                          />
                        </div>
                        <div className="space-y-1 sm:col-span-2">
                          <Label htmlFor="oc-addr-2">{t('d4u.orderCenter.drawer.addr2')}</Label>
                          <Input
                            id="oc-addr-2"
                            value={formState.address_2}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, address_2: e.target.value })
                            }
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-addr-city">{t('d4u.orderCenter.drawer.addrCity')}</Label>
                          <Input
                            id="oc-addr-city"
                            value={formState.city}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, city: e.target.value })
                            }
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-addr-prov">{t('d4u.orderCenter.drawer.addrProvince')}</Label>
                          <Input
                            id="oc-addr-prov"
                            value={formState.province}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, province: e.target.value })
                            }
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-addr-country">{t('d4u.orderCenter.drawer.addrCountry')}</Label>
                          <Input
                            id="oc-addr-country"
                            maxLength={2}
                            placeholder="us"
                            value={formState.country_code}
                            onChange={e =>
                              setFormState(
                                prev => prev && { ...prev, country_code: e.target.value }
                              )
                            }
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-addr-postal">{t('d4u.orderCenter.drawer.addrPostal')}</Label>
                          <Input
                            id="oc-addr-postal"
                            value={formState.postal_code}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, postal_code: e.target.value })
                            }
                            required
                          />
                        </div>
                        <div className="space-y-1 sm:col-span-2">
                          <Label htmlFor="oc-addr-phone">{t('d4u.orderCenter.drawer.addrPhone')}</Label>
                          <Input
                            id="oc-addr-phone"
                            value={formState.phone}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, phone: e.target.value })
                            }
                            required
                          />
                        </div>
                      </div>
                    )}

                    {activeAction === 'propose_quote' && (
                      <div className="space-y-3">
                        <Text size="xsmall" className="text-ui-fg-muted">
                          {t('d4u.orderCenter.drawer.quoteCapHint', {
                            max: formatMinorAmount(MAX_ORDER_CENTS, detail.currency_code, detail.minor_digits, undefined, locale),
                          })}
                        </Text>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="oc-quote-prod">
                              {t('d4u.orderCenter.drawer.quoteProdLabel', { currency: detail.currency_code.toUpperCase() })}
                            </Label>
                            <Input
                              id="oc-quote-prod"
                              placeholder={t('d4u.orderCenter.drawer.quoteProdPlaceholder')}
                              value={formState.product_major}
                              onChange={e =>
                                setFormState(
                                  prev => prev && { ...prev, product_major: e.target.value }
                                )
                              }
                              required
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="oc-quote-ship">
                              {t('d4u.orderCenter.drawer.quoteShipLabel', { currency: detail.currency_code.toUpperCase() })}
                            </Label>
                            <Input
                              id="oc-quote-ship"
                              placeholder={t('d4u.orderCenter.drawer.quoteShipPlaceholder')}
                              value={formState.shipping_major}
                              onChange={e =>
                                setFormState(
                                  prev => prev && { ...prev, shipping_major: e.target.value }
                                )
                              }
                              required
                            />
                          </div>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-quote-reason">{t('d4u.orderCenter.drawer.quoteReasonLabel')}</Label>
                          <Textarea
                            id="oc-quote-reason"
                            rows={2}
                            placeholder={t('d4u.orderCenter.drawer.quoteReasonPlaceholder')}
                            value={formState.reason}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, reason: e.target.value })
                            }
                            required
                          />
                        </div>
                      </div>
                    )}

                    {activeAction === 'confirm_quote' && (
                      <div className="space-y-3">
                        <Alert variant="warning">{t('d4u.orderCenter.drawer.confirmQuoteWarning')}</Alert>
                        <div className="space-y-1">
                          <Label htmlFor="oc-confirm-rev">{t('d4u.orderCenter.drawer.confirmRevLabel')}</Label>
                          <Input
                            id="oc-confirm-rev"
                            type="number"
                            min={1}
                            step={1}
                            value={formState.revision}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, revision: e.target.value })
                            }
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-confirm-evidence">{t('d4u.orderCenter.drawer.confirmEvidenceLabel')}</Label>
                          <Textarea
                            id="oc-confirm-evidence"
                            rows={2}
                            placeholder={t('d4u.orderCenter.drawer.confirmEvidencePlaceholder')}
                            value={formState.evidence}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, evidence: e.target.value })
                            }
                            required
                          />
                        </div>
                      </div>
                    )}

                    {activeAction === 'void_quote' && (
                      <div className="space-y-3">
                        <div className="space-y-1">
                          <Label htmlFor="oc-void-rev">{t('d4u.orderCenter.drawer.voidRevLabel')}</Label>
                          <Input
                            id="oc-void-rev"
                            type="number"
                            min={1}
                            step={1}
                            value={formState.revision}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, revision: e.target.value })
                            }
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-void-reason">{t('d4u.orderCenter.drawer.voidReasonLabel')}</Label>
                          <Textarea
                            id="oc-void-reason"
                            rows={2}
                            placeholder={t('d4u.orderCenter.drawer.voidReasonPlaceholder')}
                            value={formState.reason}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, reason: e.target.value })
                            }
                            required
                          />
                        </div>
                      </div>
                    )}

                    {activeAction === 'record_payment' && (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="oc-pay-amount">
                              {t('d4u.orderCenter.drawer.payAmountLabel', { currency: detail.currency_code.toUpperCase() })}
                            </Label>
                            <Input
                              id="oc-pay-amount"
                              placeholder={t('d4u.orderCenter.drawer.payAmountPlaceholder')}
                              value={formState.amount_major}
                              onChange={e =>
                                setFormState(
                                  prev => prev && { ...prev, amount_major: e.target.value }
                                )
                              }
                              required
                            />
                            {detail.amounts && detail.minor_digits !== null && (
                              <Text size="xsmall" className="text-ui-fg-muted tabular-nums">
                                {t('d4u.orderCenter.drawer.payDueCap', {
                                  amount: formatMinorAmount(
                                    detail.amounts.due_minor,
                                    detail.currency_code,
                                    detail.minor_digits,
                                    undefined,
                                    locale
                                  ),
                                })}
                              </Text>
                            )}
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="oc-pay-ref">{t('d4u.orderCenter.drawer.payRefLabel')}</Label>
                            <Input
                              id="oc-pay-ref"
                              placeholder={t('d4u.orderCenter.drawer.payRefPlaceholder')}
                              value={formState.reference}
                              onChange={e =>
                                setFormState(prev => prev && { ...prev, reference: e.target.value })
                              }
                              required
                            />
                          </div>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-pay-reason">{t('d4u.orderCenter.drawer.payReasonLabel')}</Label>
                          <Textarea
                            id="oc-pay-reason"
                            rows={2}
                            placeholder={t('d4u.orderCenter.drawer.payReasonPlaceholder')}
                            value={formState.reason}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, reason: e.target.value })
                            }
                            required
                          />
                        </div>
                      </div>
                    )}

                    {activeAction === 'refund' && (
                      <div className="space-y-3">
                        {detail.finance && detail.finance.allocations.length > 0 ? (
                          <div className="space-y-1">
                            <Label htmlFor="oc-refund-alloc">{t('d4u.orderCenter.drawer.refundAllocLabel')}</Label>
                            <Select
                              key={'allocation_id-' + locale}
                              value={formState.allocation_id}
                              onValueChange={value => {
                                const cap = getEffectiveRefundCapMinor(detail, value)
                                setFormState(prev =>
                                  prev
                                    ? {
                                        ...prev,
                                        allocation_id: value,
                                        refund_mode: undefined,
                                        offline_reference: '',
                                        amount_major:
                                          cap !== null && cap > 0 && detail.minor_digits !== null
                                            ? formatMinorInputDefault(cap, detail.minor_digits)
                                            : prev.amount_major,
                                      }
                                    : prev
                                )
                              }}
                            >
                              <Select.Trigger id="oc-refund-alloc">
                                <Select.Value placeholder={t('d4u.orderCenter.drawer.refundAllocPlaceholder')} />
                              </Select.Trigger>
                              <Select.Content>
                                {detail.finance.allocations.map(alloc => (
                                  <Select.Item key={alloc.allocation_id} value={alloc.allocation_id}>
                                    {alloc.allocation_id} ·{' '}
                                    {alloc.basis === 'custom_tranche'
                                      ? t('d4u.orderCenter.drawer.basisCustom')
                                      : t('d4u.orderCenter.drawer.basisNative')}{' '}
                                    · {t('d4u.orderCenter.drawer.refundAllocOptionCap')}{' '}
                                    {formatMinorAmount(
                                      alloc.refundable_minor,
                                      detail.currency_code,
                                      detail.minor_digits,
                                      undefined,
                                      locale
                                    )}
                                  </Select.Item>
                                ))}
                              </Select.Content>
                            </Select>
                          </div>
                        ) : (
                          <Alert variant="warning">{t('d4u.orderCenter.drawer.refundNoAllocations')}</Alert>
                        )}

                        {customRefund && (
                          <fieldset className="space-y-2 text-sm">
                            <legend>{t('d4u.orderCenter.drawer.refundModeLegend')}</legend>
                            <label className="flex items-center gap-2">
                              <input
                                type="radio"
                                name="refund-mode"
                                value="gateway"
                                checked={formState.refund_mode === 'gateway'}
                                onChange={() =>
                                  setFormState(prev =>
                                    prev && { ...prev, refund_mode: 'gateway', offline_reference: '' }
                                  )
                                }
                                required
                              />
                              {t('d4u.orderCenter.drawer.refundModeGateway')}
                            </label>
                            <label className="flex items-center gap-2">
                              <input
                                type="radio"
                                name="refund-mode"
                                value="offline"
                                checked={formState.refund_mode === 'offline'}
                                onChange={() =>
                                  setFormState(prev => prev && { ...prev, refund_mode: 'offline' })
                                }
                                required
                              />
                              {t('d4u.orderCenter.drawer.refundModeOffline')}
                            </label>
                          </fieldset>
                        )}

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="oc-refund-amount">
                              {t('d4u.orderCenter.drawer.refundAmountLabel', { currency: detail.currency_code.toUpperCase() })}
                            </Label>
                            <Input
                              id="oc-refund-amount"
                              placeholder={t('d4u.orderCenter.drawer.refundAmountPlaceholder')}
                              value={formState.amount_major}
                              onChange={e =>
                                setFormState(
                                  prev => prev && { ...prev, amount_major: e.target.value }
                                )
                              }
                              required
                            />
                            {selectedRefundCap !== null && detail.minor_digits !== null && (
                              <Text size="xsmall" className="text-ui-fg-muted tabular-nums">
                                {t('d4u.orderCenter.drawer.refundSelectedCap', {
                                  amount: formatMinorAmount(
                                    selectedRefundCap,
                                    detail.currency_code,
                                    detail.minor_digits,
                                    undefined,
                                    locale
                                  ),
                                })}
                              </Text>
                            )}
                          </div>

                          {customRefund && formState.refund_mode === 'offline' && (
                            <div className="space-y-1">
                              <Label htmlFor="oc-refund-offline">
                                {t('d4u.orderCenter.drawer.refundOfflineRefLabel')}
                              </Label>
                              <Input
                                id="oc-refund-offline"
                                placeholder={t('d4u.orderCenter.drawer.refundOfflineRefPlaceholder')}
                                required
                                value={formState.offline_reference}
                                onChange={e =>
                                  setFormState(
                                    prev => prev && { ...prev, offline_reference: e.target.value }
                                  )
                                }
                              />
                            </div>
                          )}
                        </div>

                        <div className="space-y-1">
                          <Label htmlFor="oc-refund-reason">{t('d4u.orderCenter.drawer.refundReasonLabel')}</Label>
                          <Textarea
                            id="oc-refund-reason"
                            rows={2}
                            placeholder={t('d4u.orderCenter.drawer.refundReasonPlaceholder')}
                            value={formState.reason}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, reason: e.target.value })
                            }
                            required
                          />
                        </div>
                      </div>
                    )}

                    {activeAction === 'review_artifact' && (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="oc-artifact-id">{t('d4u.orderCenter.drawer.artifactLabel')}</Label>
                            {pendingArtifacts.length > 0 ? (
                              <Select
                                key={'artifact_id-' + locale}
                                value={formState.artifact_id}
                                onValueChange={value =>
                                  setFormState(prev => prev && { ...prev, artifact_id: value })
                                }
                              >
                                <Select.Trigger id="oc-artifact-id">
                                  <Select.Value placeholder={t('d4u.orderCenter.drawer.artifactPlaceholder')} />
                                </Select.Trigger>
                                <Select.Content>
                                  {pendingArtifacts.map(art => (
                                    <Select.Item key={art.id} value={art.id}>
                                      {t('d4u.orderCenter.drawer.artifactOption', {
                                        stage: art.stage,
                                        kind: art.kind,
                                        status: art.review_status,
                                        id: art.id,
                                      })}
                                    </Select.Item>
                                  ))}
                                </Select.Content>
                              </Select>
                            ) : (
                              <Alert variant="warning">{t('d4u.orderCenter.drawer.noPendingArtifacts')}</Alert>
                            )}
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="oc-artifact-decision">{t('d4u.orderCenter.drawer.decisionLabel')}</Label>
                            <Select
                              key={'decision-' + locale}
                              value={formState.decision}
                              onValueChange={value =>
                                setFormState(
                                  prev =>
                                    prev && {
                                      ...prev,
                                      decision: value as 'approved' | 'revision_requested',
                                    }
                                )
                              }
                            >
                              <Select.Trigger id="oc-artifact-decision">
                                <Select.Value />
                              </Select.Trigger>
                              <Select.Content>
                                <Select.Item value="approved">{t('d4u.orderCenter.drawer.decisionApproved')}</Select.Item>
                                <Select.Item value="revision_requested">
                                  {t('d4u.orderCenter.drawer.decisionRevision')}
                                </Select.Item>
                              </Select.Content>
                            </Select>
                          </div>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-artifact-evidence">{t('d4u.orderCenter.drawer.artifactEvidenceLabel')}</Label>
                          <Textarea
                            id="oc-artifact-evidence"
                            required
                            rows={2}
                            placeholder={t('d4u.orderCenter.drawer.artifactEvidencePlaceholder')}
                            value={formState.evidence}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, evidence: e.target.value })
                            }
                          />
                        </div>
                      </div>
                    )}

                    {activeAction === 'cancel' && (
                      <div className="space-y-1">
                        <Label htmlFor="oc-cancel-reason">{t('d4u.orderCenter.drawer.cancelReasonLabel')}</Label>
                        <Textarea
                          id="oc-cancel-reason"
                          rows={2}
                          placeholder={t('d4u.orderCenter.drawer.cancelReasonPlaceholder')}
                          value={formState.reason}
                          onChange={e =>
                            setFormState(prev => prev && { ...prev, reason: e.target.value })
                          }
                          required
                        />
                      </div>
                    )}

                    {activeAction === 'fulfill' && (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="oc-fulfill-pkg">{t('d4u.orderCenter.drawer.fulfillPkgLabel')}</Label>
                            <Input
                              id="oc-fulfill-pkg"
                              placeholder={t('d4u.orderCenter.drawer.fulfillPkgPlaceholder')}
                              value={formState.package_id}
                              onChange={e =>
                                setFormState(
                                  prev => prev && { ...prev, package_id: e.target.value }
                                )
                              }
                              required
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="oc-fulfill-loc">{t('d4u.orderCenter.drawer.fulfillLocLabel')}</Label>
                            <Input
                              id="oc-fulfill-loc"
                              placeholder={t('d4u.orderCenter.drawer.fulfillLocPlaceholder')}
                              value={formState.location_id}
                              onChange={e =>
                                setFormState(
                                  prev => prev && { ...prev, location_id: e.target.value }
                                )
                              }
                              required
                            />
                          </div>
                        </div>

                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <Label>{t('d4u.orderCenter.drawer.fulfillItemsLabel')}</Label>
                            <Button
                              type="button"
                              size="small"
                              variant="secondary"
                              onClick={() =>
                                setFormState(prev =>
                                  prev
                                    ? {
                                        ...prev,
                                        fulfill_items: [
                                          ...prev.fulfill_items,
                                          { id: '', quantity: '1' },
                                        ],
                                      }
                                    : prev
                                )
                              }
                            >
                              <Plus />
                              {t('d4u.orderCenter.drawer.addLine')}
                            </Button>
                          </div>
                          {formState.fulfill_items.map((item, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                              <Input
                                placeholder={t('d4u.orderCenter.drawer.lineIdPlaceholder')}
                                value={item.id}
                                onChange={e =>
                                  setFormState(prev => {
                                    if (!prev) return prev
                                    const next = [...prev.fulfill_items]
                                    next[idx] = { ...next[idx], id: e.target.value }
                                    return { ...prev, fulfill_items: next }
                                  })
                                }
                                required
                              />
                              <Input
                                type="number"
                                min={1}
                                step={1}
                                className="w-24"
                                placeholder={t('d4u.orderCenter.drawer.lineQtyPlaceholder')}
                                value={item.quantity}
                                onChange={e =>
                                  setFormState(prev => {
                                    if (!prev) return prev
                                    const next = [...prev.fulfill_items]
                                    next[idx] = { ...next[idx], quantity: e.target.value }
                                    return { ...prev, fulfill_items: next }
                                  })
                                }
                                required
                              />
                              {formState.fulfill_items.length > 1 && (
                                <Button
                                  type="button"
                                  size="small"
                                  variant="transparent"
                                  aria-label={t('d4u.orderCenter.drawer.removeLineAria')}
                                  onClick={() =>
                                    setFormState(prev =>
                                      prev
                                        ? {
                                            ...prev,
                                            fulfill_items: prev.fulfill_items.filter((_, i) => i !== idx),
                                          }
                                        : prev
                                    )
                                  }
                                >
                                  <Trash />
                                </Button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeAction === 'ship' && (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="oc-ship-carrier">
                              {t('d4u.orderCenter.drawer.shipCarrierLabel', {
                                limitHint:
                                  detail.order_kind === 'custom'
                                    ? t('d4u.orderCenter.drawer.maxCharsHint', { count: 80 })
                                    : '',
                              })}
                            </Label>
                            <Input
                              id="oc-ship-carrier"
                              maxLength={detail.order_kind === 'custom' ? 80 : undefined}
                              placeholder={t('d4u.orderCenter.drawer.shipCarrierPlaceholder')}
                              value={formState.carrier}
                              onChange={e =>
                                setFormState(prev => prev && { ...prev, carrier: e.target.value })
                              }
                              required
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="oc-ship-tracking">
                              {t('d4u.orderCenter.drawer.shipTrackingLabel', {
                                limitHint:
                                  detail.order_kind === 'custom'
                                    ? t('d4u.orderCenter.drawer.maxCharsHint', { count: 120 })
                                    : '',
                              })}
                            </Label>
                            <Input
                              id="oc-ship-tracking"
                              maxLength={detail.order_kind === 'custom' ? 120 : undefined}
                              placeholder={t('d4u.orderCenter.drawer.shipTrackingPlaceholder')}
                              value={formState.tracking_number}
                              onChange={e =>
                                setFormState(
                                  prev => prev && { ...prev, tracking_number: e.target.value }
                                )
                              }
                              required
                            />
                          </div>
                        </div>
                        {detail.order_kind !== 'custom' && (
                          <div className="space-y-1">
                            <Label htmlFor="oc-ship-fulfillment">
                              {t('d4u.orderCenter.drawer.fulfillmentIdLabel')}
                            </Label>
                            <Input
                              id="oc-ship-fulfillment"
                              placeholder={t('d4u.orderCenter.drawer.fulfillmentIdPlaceholder')}
                              value={formState.fulfillment_id}
                              onChange={e =>
                                setFormState(
                                  prev => prev && { ...prev, fulfillment_id: e.target.value }
                                )
                              }
                              required
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {activeAction === 'complete' && (
                      <div className="space-y-3">
                        {detail.order_kind !== 'custom' ? (
                          <div className="space-y-1">
                            <Label htmlFor="oc-complete-fulfillment">
                              {t('d4u.orderCenter.drawer.fulfillmentIdLabel')}
                            </Label>
                            <Input
                              id="oc-complete-fulfillment"
                              placeholder={t('d4u.orderCenter.drawer.fulfillmentIdPlaceholder')}
                              value={formState.fulfillment_id}
                              onChange={e =>
                                setFormState(
                                  prev => prev && { ...prev, fulfillment_id: e.target.value }
                                )
                              }
                              required
                            />
                          </div>
                        ) : (
                          <Alert variant="info">{t('d4u.orderCenter.drawer.completeCustomHint')}</Alert>
                        )}
                      </div>
                    )}

                    {actionError && (
                      <Alert variant={versionConflict ? 'warning' : 'error'}>
                        <div className="space-y-2">
                          <div>{actionError}</div>
                          {versionConflict && orderId && (
                            <Button
                              type="button"
                              size="small"
                              variant="secondary"
                              onClick={() => void loadDetail()}
                            >
                              <ArrowPath />
                              {t('d4u.orderCenter.drawer.refreshLatestNow')}
                            </Button>
                          )}
                        </div>
                      </Alert>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      <Button
                        type="button"
                        size="small"
                        variant="secondary"
                        disabled={submitting || versionConflict}
                        onClick={clearForm}
                      >
                        {t('d4u.common.cancel')}
                      </Button>
                      <Button
                        type="submit"
                        size="small"
                        variant={ORDER_ACTION_META[activeAction].destructive ? 'danger' : 'primary'}
                        disabled={
                          actionsLocked ||
                          (activeAction === 'review_artifact' &&
                            (!pendingArtifacts.length || !formState.evidence.trim())) ||
                          (activeAction === 'refund' &&
                            (!selectedAllocation || (customRefund && !formState.refund_mode)))
                        }
                        isLoading={submitting}
                      >
                        {t('d4u.orderCenter.drawer.confirmExecute', {
                          label: getOrderActionLabel(activeAction, locale),
                        })}
                      </Button>
                    </div>
                  </form>
                )}

                {/* Blocked Actions & Server Reasons */}
                {blockedStaffActions.length > 0 && (
                  <div className="space-y-2 border-t border-ui-border-base pt-3">
                    <div className="flex items-center justify-between">
                      <Text size="xsmall" weight="plus" className="text-ui-fg-subtle">
                        {t('d4u.orderCenter.drawer.blockedTitle', { count: blockedStaffActions.length })}
                      </Text>
                      <button
                        type="button"
                        onClick={() => setShowBlockedList(prev => !prev)}
                        className="text-xs text-ui-fg-interactive hover:underline"
                      >
                        {showBlockedList
                          ? t('d4u.orderCenter.drawer.collapseBlocked')
                          : t('d4u.orderCenter.drawer.expandBlocked')}
                      </button>
                    </div>

                    {showBlockedList && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {blockedStaffActions.map(({ action, reason }) => (
                          <div
                            key={action}
                            className="flex items-start justify-between gap-2 rounded-md border border-ui-border-base bg-ui-bg-subtle/40 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-medium text-ui-fg-muted">
                                <LockClosedSolid className="h-3.5 w-3.5 shrink-0" />
                                <span>{getOrderActionLabel(action, locale)}</span>
                              </div>
                              <div className="mt-0.5 text-[11px] text-ui-fg-subtle">
                                {getBlockReasonLabel(reason, locale)}
                              </div>
                            </div>
                            <Badge color="grey" size="2xsmall" className="shrink-0 font-mono">
                              {reason}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </Drawer.Body>
      </Drawer.Content>
    </Drawer>
  )
}
