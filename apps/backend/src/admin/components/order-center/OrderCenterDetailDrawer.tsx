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
import {
  FULFILLMENT_STATUS_META,
  ORDER_ACTION_META,
  ORDER_ALIAS_SOURCE_LABELS,
  ORDER_KIND_META,
  ORDER_SOURCE_LABELS,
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
  getReviewReasonLabel,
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
    order.custom?.artifacts.find(a => a.review_status === 'pending_review')?.id ??
    ''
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
    product_major: order.custom
      ? formatMinorInputDefault(order.custom.product_minor, digits)
      : '',
    shipping_major: order.custom
      ? formatMinorInputDefault(order.custom.shipping_minor, digits)
      : '0.00',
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

  const isCurrent = useCallback((seq: number) =>
    currentIdRef.current === orderId && reqSeqRef.current === seq, [orderId])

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

  const denyAccess = useCallback((err: unknown) => {
    snapshotRef.current = null
    commands.delete(orderId)
    setPending(undefined)
    setDetail(null)
    setLastExecution(null)
    setLoadError(mapOrderCenterErrorMessage(err))
    clearForm()
    onOrderMutated()
  }, [clearForm, commands, onOrderMutated, orderId])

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
        setLoadError('订单版本仍然过期，请稍后刷新并重新核对。')
        return
      }
      conflictVersionRef.current = null
      snapshotRef.current = order
      setDetail(order)
      setVersionConflict(false)
    } catch (err) {
      if (!isCurrent(seq)) return
      if (isOrderAccessError(err)) denyAccess(err)
      else setLoadError(mapOrderCenterErrorMessage(err, '无法加载权威订单详情'))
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
    !actionsLocked && !inFlightRef.current && currentIdRef.current === orderId &&
    detail?.order_id === orderId && detail === snapshotRef.current &&
    !commands.has(orderId) && detail.allowed_actions.includes(action)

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
        ? formatOrderAmountsSummary(detail.amounts, detail.currency_code, detail.minor_digits)
        : null,
    [detail]
  )

  const handleCopy = async (label: string, value: string) => {
    const ok = await copyText(value)
    if (ok) toast.success(`已复制 ${label}`)
    else toast.error('复制失败，请手动复制')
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
        setActionError(err instanceof OrderCenterApiError && err.isActionPending
          ? '原操作仍在处理中（409），操作结果待核对。'
          : '操作结果待核对，请使用原幂等键核对，避免重复执行。')
      } else {
        commands.delete(orderId)
        setPending(undefined)
        if (err.isVersionConflict) {
          snapshotRef.current = null
          conflictVersionRef.current = command.version
          setVersionConflict(true)
        }
        setActionError(mapOrderCenterErrorMessage(err, '执行订单动作失败'))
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
    const built = buildOrderCommandPayload(detail, buildDraftFromForm(activeAction, formState))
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
    <Drawer open onOpenChange={open => {
      if (!open) {
        invalidate()
        onClose()
      }
    }}>
      <Drawer.Content className="max-w-3xl">
        <Drawer.Header>
          <div className="flex w-full items-start justify-between gap-3 pr-6">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Drawer.Title className="text-lg font-semibold text-ui-fg-base">
                  {detail ? detail.order_no : '权威订单详情'}
                </Drawer.Title>
                {detail && (
                  <>
                    <Badge color={ORDER_KIND_META[detail.order_kind].color} size="2xsmall">
                      {ORDER_KIND_META[detail.order_kind].label}
                    </Badge>
                    <Badge color={RISK_STATUS_META[detail.risk_status].color} size="2xsmall">
                      {RISK_STATUS_META[detail.risk_status].label}
                    </Badge>
                  </>
                )}
              </div>
              {detail && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-ui-fg-subtle">
                  <span className="font-mono">{detail.order_id}</span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('原生订单 ID', detail.order_id)}
                    className="inline-flex items-center gap-1 text-ui-fg-interactive hover:underline"
                  >
                    <SquareTwoStack className="h-3.5 w-3.5" />
                    复制 ID
                  </button>
                  <span>·</span>
                  <span>来源：{ORDER_SOURCE_LABELS[detail.source]}</span>
                  <span>·</span>
                  <span className="font-mono" title={`权威快照版本：${detail.version}`}>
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
                  刷新快照
                </Button>
              </div>
            )}
          </div>
        </Drawer.Header>

        <Drawer.Body className="space-y-5 overflow-y-auto p-5">
          {pending && (
            <Alert variant="warning">
              <div className="space-y-2 text-xs">
                <div>原操作「{ORDER_ACTION_META[pending.action].label}」结果待核对。仅重送原请求，清除记录不会撤销操作。</div>
                <div className="font-mono">idempotency_key: {pending.idempotencyKey}</div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="small"
                    disabled={loading || submitting}
                    onClick={() => {
                      if (commands.get(orderId) === pending) void sendCommand(pending)
                    }}
                  >
                    核对原操作（同幂等键重查）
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
                    清除待核对记录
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
                    ? `操作已受理等待最终确认（HTTP ${lastExecution.httpStatus} · status: pending）`
                    : `操作已生效（HTTP ${lastExecution.httpStatus} · status: applied）`}
                </div>
                <div className="font-mono">
                  action: {lastExecution.receipt.action} · action_id: {lastExecution.receipt.action_id}
                  {lastExecution.receipt.resource_id
                    ? ` · resource_id: ${lastExecution.receipt.resource_id}`
                    : ''}
                </div>
                <div className="font-mono text-ui-fg-subtle">
                  idempotency_key: {lastExecution.idempotencyKey}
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
                {lastExecution && '动作已提交成功，但最新快照刷新失败，请手动刷新。'}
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
                  重试加载
                </Button>
              )}
            </div>
          ) : detail && formattedAmounts ? (
            <>
              {/* Primary Order Info & Aliases */}
              <section className="space-y-3 rounded-lg border border-ui-border-base p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                    主单号与关联别名
                  </Heading>
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <a
                      href={`/app/orders/${encodeURIComponent(detail.order_id)}`}
                      className="text-ui-fg-interactive hover:underline"
                    >
                      查看原生订单详情页 →
                    </a>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <div className="inline-flex items-center gap-1.5 rounded-md border border-ui-border-strong bg-ui-bg-subtle px-2.5 py-1 text-xs">
                    <Badge color="blue" size="2xsmall">
                      主单号
                    </Badge>
                    <span className="font-mono font-semibold text-ui-fg-base">{detail.order_no}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopy('主单号', detail.order_no)}
                      className="text-ui-fg-muted hover:text-ui-fg-base"
                      aria-label="复制主单号"
                    >
                      <SquareTwoStack className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {detail.aliases.map((alias, idx) => (
                    <div
                      key={`${alias.source}-${alias.value}-${idx}`}
                      className="inline-flex items-center gap-1.5 rounded-md border border-ui-border-base bg-ui-bg-base px-2.5 py-1 text-xs"
                    >
                      <Badge color="grey" size="2xsmall">
                        {ORDER_ALIAS_SOURCE_LABELS[alias.source]}
                      </Badge>
                      <span className="font-mono text-ui-fg-base">{alias.value}</span>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy(ORDER_ALIAS_SOURCE_LABELS[alias.source], alias.value)
                        }
                        className="text-ui-fg-muted hover:text-ui-fg-base"
                        aria-label={`复制 ${ORDER_ALIAS_SOURCE_LABELS[alias.source]}`}
                      >
                        <SquareTwoStack className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1 text-xs text-ui-fg-subtle sm:grid-cols-3">
                  <div>创建时间：{formatOrderDateTime(detail.created_at)}</div>
                  <div>最近变更：{formatOrderDateTime(detail.updated_at)}</div>
                  <div>
                    币种与精度：{detail.currency_code.toUpperCase()} /{' '}
                    {detail.minor_digits === null ? '未知' : `${detail.minor_digits} 位小数`}
                  </div>
                </div>
              </section>

              {/* Four Independent Status Dimensions + Review Reasons */}
              <section className="space-y-3 rounded-lg border border-ui-border-base p-4">
                <div className="flex items-center justify-between gap-2">
                  <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                    独立四态与风险核对
                  </Heading>
                  {detail.custom_stage !== null && (
                    <Badge color="purple" size="2xsmall">
                      定制当前阶段：{detail.custom_stage === 0 ? '待启动（第 0 阶）' : `第 ${detail.custom_stage} 阶`}
                    </Badge>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle/30 p-2.5">
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      订单态
                    </Text>
                    <div className="mt-1">
                      <StatusBadge color={ORDER_STATUS_META[detail.order_status].color}>
                        {ORDER_STATUS_META[detail.order_status].label}
                      </StatusBadge>
                    </div>
                  </div>
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle/30 p-2.5">
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      支付态
                    </Text>
                    <div className="mt-1">
                      <StatusBadge color={PAYMENT_STATUS_META[detail.payment_status].color}>
                        {PAYMENT_STATUS_META[detail.payment_status].label}
                      </StatusBadge>
                    </div>
                  </div>
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle/30 p-2.5">
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      退款态
                    </Text>
                    <div className="mt-1">
                      <StatusBadge color={REFUND_STATUS_META[detail.refund_status].color}>
                        {REFUND_STATUS_META[detail.refund_status].label}
                      </StatusBadge>
                    </div>
                  </div>
                  <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle/30 p-2.5">
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      履约态
                    </Text>
                    <div className="mt-1">
                      <StatusBadge color={FULFILLMENT_STATUS_META[detail.fulfillment_status].color}>
                        {FULFILLMENT_STATUS_META[detail.fulfillment_status].label}
                      </StatusBadge>
                    </div>
                  </div>
                </div>

                {detail.review_reasons.length > 0 ? (
                  <Alert variant="warning">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <ExclamationCircleSolid className="h-4 w-4 shrink-0" />
                        待核风险原因（{detail.review_reasons.length} 项）
                      </div>
                      <ul className="list-disc space-y-1 pl-5 text-xs">
                        {detail.review_reasons.map((reason, idx) => (
                          <li key={`${reason}-${idx}`}>
                            <span className="font-mono font-medium">{reason}</span>：
                            {getReviewReasonLabel(reason)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </Alert>
                ) : (
                  <div className="flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs text-emerald-800">
                    <CheckCircleSolid className="h-4 w-4 shrink-0 text-emerald-600" />
                    当前无待核风险（risk_status: clear）
                  </div>
                )}
              </section>

              {/* Amounts & Authorized Finance Section */}
              <section className="space-y-3 rounded-lg border border-ui-border-base p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                    权威金额与财务分摊
                  </Heading>
                  {detail.finance ? (
                    <Badge color="green" size="2xsmall">
                      财务权限已解锁
                    </Badge>
                  ) : (
                    <Badge color="grey" size="2xsmall">
                      仅展示基础账目（无财务分摊或金额待核）
                    </Badge>
                  )}
                </div>

                {!formattedAmounts.priced ? (
                  <Alert variant="error">
                    当前订单金额待核（amounts = null），不可作为 0 元处理或发起收款/退款，请依据上方待核原因完成人工核对。
                  </Alert>
                ) : (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        有效应收
                      </Text>
                      <Text size="small" weight="plus" className="mt-0.5 tabular-nums">
                        {formattedAmounts.total}
                      </Text>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        净实收（已收 - 实退）
                      </Text>
                      <Text size="small" weight="plus" className="mt-0.5 tabular-nums">
                        {formattedAmounts.net}
                      </Text>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        待收余额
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
                        累计已收
                      </Text>
                      <Text size="small" className="mt-0.5 tabular-nums">
                        {formattedAmounts.captured}
                      </Text>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        累计实退
                      </Text>
                      <Text size="small" className="mt-0.5 tabular-nums">
                        {formattedAmounts.refunded}
                      </Text>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        超收金额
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
                          整单可退上限 (refundable_minor)
                        </Text>
                        <Text size="small" weight="plus" className="mt-0.5 text-ui-fg-base tabular-nums">
                          {formatMinorAmount(
                            detail.finance.refundable_minor,
                            detail.currency_code,
                            detail.minor_digits
                          )}
                        </Text>
                      </div>
                      <div className="rounded-md border border-ui-border-base p-2.5">
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          在途/保留退款额 (reserved_minor)
                        </Text>
                        <Text size="small" weight="plus" className="mt-0.5 text-amber-700 tabular-nums">
                          {formatMinorAmount(
                            detail.finance.reserved_minor,
                            detail.currency_code,
                            detail.minor_digits
                          )}
                        </Text>
                      </div>
                      {typeof detail.finance.approved_difference_minor === 'number' && (
                        <div className="rounded-md border border-ui-border-base p-2.5">
                          <Text size="xsmall" className="text-ui-fg-subtle">
                            批准退差/取消可退上限
                          </Text>
                          <Text size="small" weight="plus" className="mt-0.5 text-purple-700 tabular-nums">
                            {formatMinorAmount(
                              detail.finance.approved_difference_minor,
                              detail.currency_code,
                              detail.minor_digits
                            )}
                          </Text>
                        </div>
                      )}
                    </div>

                    <Text size="xsmall" className="text-ui-fg-muted">
                      注意：单笔可退上限同时受原分摊余额与整单审批上限约束，多笔分摊上限不可相加突破整单限额。原生 payment 仅显示整笔扣款级上限（capture_refundable_minor 始终为 null）。
                    </Text>

                    {detail.finance.allocations.length === 0 ? (
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        暂无已过账的收款分摊记录。
                      </Text>
                    ) : (
                      <div className="overflow-x-auto rounded-md border border-ui-border-base">
                        <Table>
                          <Table.Header>
                            <Table.Row>
                              <Table.HeaderCell>分摊 / 支付 ID</Table.HeaderCell>
                              <Table.HeaderCell>口径</Table.HeaderCell>
                              <Table.HeaderCell>已收</Table.HeaderCell>
                              <Table.HeaderCell>实退</Table.HeaderCell>
                              <Table.HeaderCell>保留</Table.HeaderCell>
                              <Table.HeaderCell>可退上限</Table.HeaderCell>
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
                                    {alloc.basis === 'custom_tranche' ? '定制分摊' : '原生支付'}
                                  </Badge>
                                </Table.Cell>
                                <Table.Cell className="tabular-nums text-xs">
                                  {formatMinorAmount(
                                    alloc.captured_minor,
                                    detail.currency_code,
                                    detail.minor_digits
                                  )}
                                </Table.Cell>
                                <Table.Cell className="tabular-nums text-xs">
                                  {formatMinorAmount(
                                    alloc.refunded_minor,
                                    detail.currency_code,
                                    detail.minor_digits
                                  )}
                                </Table.Cell>
                                <Table.Cell className="tabular-nums text-xs">
                                  {formatMinorAmount(
                                    alloc.reserved_minor,
                                    detail.currency_code,
                                    detail.minor_digits
                                  )}
                                </Table.Cell>
                                <Table.Cell className="font-semibold tabular-nums text-xs">
                                  {formatMinorAmount(
                                    alloc.refundable_minor,
                                    detail.currency_code,
                                    detail.minor_digits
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
                      定制单报价与履约阶段
                    </Heading>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ui-fg-subtle">
                      <span className="font-mono">{detail.custom.custom_order_id}</span>
                      <span>·</span>
                      <span>报价版本 Rev.{detail.custom.quote_revision}</span>
                      <span>·</span>
                      <span>定制账本 v{detail.custom.version}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <span className="text-ui-fg-subtle">有效商品价：</span>
                      <span className="font-semibold tabular-nums">
                        {formatMinorAmount(
                          detail.custom.product_minor,
                          detail.currency_code,
                          detail.minor_digits
                        )}
                      </span>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <span className="text-ui-fg-subtle">有效运费：</span>
                      <span className="font-semibold tabular-nums">
                        {formatMinorAmount(
                          detail.custom.shipping_minor,
                          detail.currency_code,
                          detail.minor_digits
                        )}
                      </span>
                    </div>
                    <div className="rounded-md bg-ui-bg-subtle/40 p-2.5">
                      <span className="text-ui-fg-subtle">交付物数：</span>
                      <span className="font-semibold tabular-nums">
                        {detail.custom.artifacts.length} 份
                      </span>
                    </div>
                  </div>

                  {detail.custom.pending_quote && (
                    <Alert variant="warning">
                      <div className="text-xs">
                        存在待确认报价提案 Rev.{detail.custom.pending_quote.revision}：拟调整商品价为{' '}
                        <span className="font-semibold tabular-nums">
                          {formatMinorAmount(
                            detail.custom.pending_quote.product_minor,
                            detail.currency_code,
                            detail.minor_digits
                          )}
                        </span>
                        ，运费为{' '}
                        <span className="font-semibold tabular-nums">
                          {formatMinorAmount(
                            detail.custom.pending_quote.shipping_minor,
                            detail.currency_code,
                            detail.minor_digits
                          )}
                        </span>
                        （确认前不改变当前有效应收）。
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
                            <span className="font-semibold">第 {stage.stage} 阶</span>
                            <Badge color={stage.previous_approved ? 'green' : 'orange'} size="2xsmall">
                              {stage.previous_approved ? '前置已批' : '待前序批准'}
                            </Badge>
                          </div>
                          <div className="mt-1 text-ui-fg-subtle tabular-nums">
                            门槛：
                            {formatMinorAmount(
                              stage.threshold_minor,
                              detail.currency_code,
                              detail.minor_digits
                            )}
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
                      服务端驱动动作栏
                    </Heading>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      可执行动作及受阻原因来自当前订单快照。请在提交前核对订单号和金额。
                    </Text>
                  </div>
                  <Badge color={allowedStaffActions.length > 0 ? 'green' : 'grey'} size="2xsmall">
                    可执行 {allowedStaffActions.length} 项
                  </Badge>
                </div>

                {/* Allowed Action Buttons */}
                {allowedStaffActions.length === 0 ? (
                  <div className="rounded-md border border-dashed border-ui-border-base px-3 py-2.5 text-xs text-ui-fg-subtle">
                    当前账号在此订单状态下暂无可执行的统一订单中心动作（请查看下方服务端受阻原因）。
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
                          {meta.label}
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
                          {ORDER_ACTION_META[activeAction].label}（{activeAction}）
                        </Text>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {ORDER_ACTION_META[activeAction].description}
                        </Text>
                      </div>
                      <Button
                        type="button"
                        size="small"
                        variant="transparent"
                        disabled={submitting || versionConflict}
                        onClick={clearForm}
                      >
                        收起
                      </Button>
                    </div>

                    {activeAction === 'verify_address' && (
                      <Alert variant="info">
                        将基于当前快照版本 <span className="font-mono">{detail.version.slice(0, 12)}</span> 对该单当前收货地址摘要记录员工审核通过。提交前会生成 UUID 幂等键，提交后会请求最新快照。
                      </Alert>
                    )}

                    {activeAction === 'set_address' && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <Label htmlFor="oc-addr-first">名 (first_name) *</Label>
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
                          <Label htmlFor="oc-addr-last">姓 (last_name) *</Label>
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
                          <Label htmlFor="oc-addr-1">详细地址 1 (address_1) *</Label>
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
                          <Label htmlFor="oc-addr-2">详细地址 2 (address_2，可选)</Label>
                          <Input
                            id="oc-addr-2"
                            value={formState.address_2}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, address_2: e.target.value })
                            }
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-addr-city">城市 (city) *</Label>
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
                          <Label htmlFor="oc-addr-prov">省/州 (province，可选)</Label>
                          <Input
                            id="oc-addr-prov"
                            value={formState.province}
                            onChange={e =>
                              setFormState(prev => prev && { ...prev, province: e.target.value })
                            }
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-addr-country">国家代码 (2 位 ISO，如 us) *</Label>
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
                          <Label htmlFor="oc-addr-postal">邮编 (postal_code) *</Label>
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
                          <Label htmlFor="oc-addr-phone">联系电话 (phone) *</Label>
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
                          商品价、运费及合计上限均为 {formatMinorAmount(MAX_ORDER_CENTS, detail.currency_code, detail.minor_digits)}。
                        </Text>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="oc-quote-prod">
                              新商品价（{detail.currency_code.toUpperCase()}）*
                            </Label>
                            <Input
                              id="oc-quote-prod"
                              placeholder="例如：1500.00"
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
                              新运费（{detail.currency_code.toUpperCase()}，可为 0）*
                            </Label>
                            <Input
                              id="oc-quote-ship"
                              placeholder="例如：0.00"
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
                          <Label htmlFor="oc-quote-reason">改价原因 (reason) *</Label>
                          <Textarea
                            id="oc-quote-reason"
                            rows={2}
                            placeholder="说明调整商品价或运费的业务原因"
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
                        <Alert variant="warning">
                          员工代确认报价必须填写明确的客户确认凭据（如聊天记录编号、邮件确认主题/时间或工单号），空白凭据将被拒绝。
                        </Alert>
                        <div className="space-y-1">
                          <Label htmlFor="oc-confirm-rev">待确认修订号 (revision) *</Label>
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
                          <Label htmlFor="oc-confirm-evidence">客户确认凭据 (evidence) *</Label>
                          <Textarea
                            id="oc-confirm-evidence"
                            rows={2}
                            placeholder="例如：WhatsApp 2026-12-14 10:30 客户回复同意 Rev.2 新报价"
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
                          <Label htmlFor="oc-void-rev">待作废修订号 (revision) *</Label>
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
                          <Label htmlFor="oc-void-reason">作废原因 (reason) *</Label>
                          <Textarea
                            id="oc-void-reason"
                            rows={2}
                            placeholder="说明撤销该待确认报价提案的原因"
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
                              实收金额（{detail.currency_code.toUpperCase()}）*
                            </Label>
                            <Input
                              id="oc-pay-amount"
                              placeholder="例如：500.00"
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
                                当前待收上限：
                                {formatMinorAmount(
                                  detail.amounts.due_minor,
                                  detail.currency_code,
                                  detail.minor_digits
                                )}
                              </Text>
                            )}
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="oc-pay-ref">收款凭据 / 流水号 (reference) *</Label>
                            <Input
                              id="oc-pay-ref"
                              placeholder="银行回单号或交易流水号"
                              value={formState.reference}
                              onChange={e =>
                                setFormState(prev => prev && { ...prev, reference: e.target.value })
                              }
                              required
                            />
                          </div>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-pay-reason">收款说明 (reason) *</Label>
                          <Textarea
                            id="oc-pay-reason"
                            rows={2}
                            placeholder="记录人工收款渠道与核对说明"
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
                            <Label htmlFor="oc-refund-alloc">选择原收款分摊 / 支付记录 *</Label>
                            <Select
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
                                <Select.Value placeholder="请选择分摊记录" />
                              </Select.Trigger>
                              <Select.Content>
                                {detail.finance.allocations.map(alloc => (
                                  <Select.Item key={alloc.allocation_id} value={alloc.allocation_id}>
                                    {alloc.allocation_id} ·{' '}
                                    {alloc.basis === 'custom_tranche' ? '定制分摊' : '原生支付'} ·
                                    可退上限{' '}
                                    {formatMinorAmount(
                                      alloc.refundable_minor,
                                      detail.currency_code,
                                      detail.minor_digits
                                    )}
                                  </Select.Item>
                                ))}
                              </Select.Content>
                            </Select>
                          </div>
                        ) : (
                          <Alert variant="warning">暂无可选的退款分摊，请刷新或核对财务权限。</Alert>
                        )}

                        {customRefund && (
                          <fieldset className="space-y-2 text-sm">
                            <legend>请核对原收款渠道并选择退款方式 *</legend>
                            <label className="flex items-center gap-2">
                              <input
                                type="radio"
                                name="refund-mode"
                                value="gateway"
                                checked={formState.refund_mode === 'gateway'}
                                onChange={() => setFormState(prev =>
                                  prev && { ...prev, refund_mode: 'gateway', offline_reference: '' }
                                )}
                                required
                              />
                              通过原网关原路退款（仅适用于通过网关收款的分摊）
                            </label>
                            <label className="flex items-center gap-2">
                              <input
                                type="radio"
                                name="refund-mode"
                                value="offline"
                                checked={formState.refund_mode === 'offline'}
                                onChange={() => setFormState(prev => prev && { ...prev, refund_mode: 'offline' })}
                                required
                              />
                              已完成线下退款（补录凭据，仅适用于人工线下收款的分摊）
                            </label>
                          </fieldset>
                        )}

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="oc-refund-amount">
                              退款金额（{detail.currency_code.toUpperCase()}）*
                            </Label>
                            <Input
                              id="oc-refund-amount"
                              placeholder="例如：100.00"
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
                                当前所选记录有效可退上限：
                                {formatMinorAmount(
                                  selectedRefundCap,
                                  detail.currency_code,
                                  detail.minor_digits
                                )}
                              </Text>
                            )}
                          </div>

                          {customRefund && formState.refund_mode === 'offline' && (
                            <div className="space-y-1">
                              <Label htmlFor="oc-refund-offline">
                                线下实退凭据 (offline_reference) *
                              </Label>
                              <Input
                                id="oc-refund-offline"
                                placeholder="线下退款流水号"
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
                          <Label htmlFor="oc-refund-reason">退款原因 (reason) *</Label>
                          <Textarea
                            id="oc-refund-reason"
                            rows={2}
                            placeholder="说明本次退差或取消退款的原因"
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
                            <Label htmlFor="oc-artifact-id">待审交付物 *</Label>
                            {pendingArtifacts.length > 0 ? (
                              <Select
                                value={formState.artifact_id}
                                onValueChange={value =>
                                  setFormState(prev => prev && { ...prev, artifact_id: value })
                                }
                              >
                                <Select.Trigger id="oc-artifact-id">
                                  <Select.Value placeholder="选择交付物" />
                                </Select.Trigger>
                                <Select.Content>
                                  {pendingArtifacts.map(art => (
                                    <Select.Item key={art.id} value={art.id}>
                                      第 {art.stage} 阶 · {art.kind} · {art.review_status} ({art.id})
                                    </Select.Item>
                                  ))}
                                </Select.Content>
                              </Select>
                            ) : (
                              <Alert variant="warning">当前没有待审交付物，无法提交代审。</Alert>
                            )}
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="oc-artifact-decision">评审结论 *</Label>
                            <Select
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
                                <Select.Item value="approved">批准通过 (approved)</Select.Item>
                                <Select.Item value="revision_requested">
                                  要求修改 (revision_requested)
                                </Select.Item>
                              </Select.Content>
                            </Select>
                          </div>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="oc-artifact-evidence">代审凭据 (evidence) *</Label>
                          <Textarea
                            id="oc-artifact-evidence"
                            required
                            rows={2}
                            placeholder="记录客户沟通确认截图/消息时间或修改意见"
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
                        <Label htmlFor="oc-cancel-reason">取消原因 (reason) *</Label>
                        <Textarea
                          id="oc-cancel-reason"
                          rows={2}
                          placeholder="说明取消该订单的业务原因与客户沟通情况"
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
                            <Label htmlFor="oc-fulfill-pkg">包裹编号 (package_id) *</Label>
                            <Input
                              id="oc-fulfill-pkg"
                              placeholder="例如：pkg_001"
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
                            <Label htmlFor="oc-fulfill-loc">库存点 ID (location_id) *</Label>
                            <Input
                              id="oc-fulfill-loc"
                              placeholder="例如：sloc_01..."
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
                            <Label>履约商品行 (items) *</Label>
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
                              添加行
                            </Button>
                          </div>
                          {formState.fulfill_items.map((item, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                              <Input
                                placeholder="订单行 ID（ordli_...）"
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
                                placeholder="数量"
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
                                  aria-label="移除该行"
                                  onClick={() =>
                                    setFormState(prev =>
                                      prev
                                        ? {
                                            ...prev,
                                            fulfill_items: prev.fulfill_items.filter(
                                              (_, i) => i !== idx
                                            ),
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
                            <Label htmlFor="oc-ship-carrier">承运商 (carrier){detail.order_kind === 'custom' && '，最多 80 字符'} *</Label>
                            <Input
                              id="oc-ship-carrier"
                              maxLength={detail.order_kind === 'custom' ? 80 : undefined}
                              placeholder="例如：DHL / FedEx / UPS"
                              value={formState.carrier}
                              onChange={e =>
                                setFormState(prev => prev && { ...prev, carrier: e.target.value })
                              }
                              required
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="oc-ship-tracking">运单号 (tracking_number){detail.order_kind === 'custom' && '，最多 120 字符'} *</Label>
                            <Input
                              id="oc-ship-tracking"
                              maxLength={detail.order_kind === 'custom' ? 120 : undefined}
                              placeholder="请输入快递运单号"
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
                              原生履约包裹 ID (fulfillment_id) *
                            </Label>
                            <Input
                              id="oc-ship-fulfillment"
                              placeholder="例如：ful_01..."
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
                              原生履约包裹 ID (fulfillment_id) *
                            </Label>
                            <Input
                              id="oc-complete-fulfillment"
                              placeholder="例如：ful_01..."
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
                          <Alert variant="info">
                            确认客户已签收该定制单，提交后状态将推进为已完成并自动刷新最新权威快照。
                          </Alert>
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
                              立即刷新最新快照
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
                        取消
                      </Button>
                      <Button
                        type="submit"
                        size="small"
                        variant={ORDER_ACTION_META[activeAction].destructive ? 'danger' : 'primary'}
                        disabled={actionsLocked ||
                          (activeAction === 'review_artifact' && (!pendingArtifacts.length || !formState.evidence.trim())) ||
                          (activeAction === 'refund' && (!selectedAllocation || (customRefund && !formState.refund_mode)))}
                        isLoading={submitting}
                      >
                        确认执行：{ORDER_ACTION_META[activeAction].label}
                      </Button>
                    </div>
                  </form>
                )}

                {/* Blocked Actions & Server Reasons */}
                {blockedStaffActions.length > 0 && (
                  <div className="space-y-2 border-t border-ui-border-base pt-3">
                    <div className="flex items-center justify-between">
                      <Text size="xsmall" weight="plus" className="text-ui-fg-subtle">
                        当前受阻动作与服务端原因（{blockedStaffActions.length} 项）
                      </Text>
                      <button
                        type="button"
                        onClick={() => setShowBlockedList(prev => !prev)}
                        className="text-xs text-ui-fg-interactive hover:underline"
                      >
                        {showBlockedList ? '折叠' : '展开'}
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
                                <span>{ORDER_ACTION_META[action].label}</span>
                              </div>
                              <div className="mt-0.5 text-[11px] text-ui-fg-subtle">
                                {getBlockReasonLabel(reason)}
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
