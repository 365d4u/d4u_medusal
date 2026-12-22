'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ExternalLink,
  Eye,
  Lock,
  MessagesSquare,
  Monitor,
  Package,
  ReceiptText,
  RefreshCw,
  Smartphone,
  X,
} from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type { CustomerSearchItem, OrderKind } from '@/lib/admin-types'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  buildStorefrontPreviewNavigateMessage,
  defaultPreviewRouteForAccess,
  formatAuthorizedOrderKindsScope,
  formatStorefrontPreviewRouteLabel,
  parseStorefrontPreviewAckMessage,
  parseStorefrontPreviewExpiredMessage,
  parseStorefrontPreviewReadyMessage,
  parseStorefrontPreviewRouteMessage,
  resolveStorefrontDisplayOrigin,
  resolveStorefrontPreviewTarget,
  STOREFRONT_PREVIEW_MESSAGE_TYPES,
  type StorefrontPreviewNavigateTarget,
  type StorefrontPreviewRouteKind,
} from '@/lib/storefront-preview-handshake'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'

type ViewportMode = 'mobile' | 'desktop'
type DialogPhase = 'idle' | 'issuing' | 'mounting' | 'active' | 'expired' | 'error'

const MOBILE_VIEWPORT_WIDTH_PX = 393
const DESKTOP_VIEWPORT_WIDTH_PX = 1280
const POPUP_HANDSHAKE_TIMEOUT_MS = 20_000

export interface StorefrontOrdersDialogProps {
  customer: CustomerSearchItem | null
  authorizedOrderKinds: readonly OrderKind[]
  allowedStudioOrders?: boolean
  allowedChatHistory?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}

function describePreviewError(
  err: unknown,
  t: (zh: string, en: string) => string
): string {
  if (err instanceof AdminApiError) {
    if (err.code === 'PREVIEW_RATE_LIMITED' || err.status === 429) {
      return t(
        '打开前台客户视角过于频繁，请稍后再试。',
        'Too many preview requests. Please wait a moment and try again.'
      )
    }
    if (err.code === 'READ_ONLY_PREVIEW_FORBIDDEN' || err.status === 403) {
      return t(
        '当前账号无权打开该客户的前台客户视角。',
        'Your account does not have permission to open Storefront Customer View.'
      )
    }
    if (err.code === 'CUSTOMER_NOT_FOUND' || err.status === 404) {
      return t('未找到该客户记录。', 'Customer record not found.')
    }
    if (err.status === 503 || err.code === 'PREVIEW_UNAVAILABLE') {
      return t(
        '前台客户视角暂时不可用，请稍后重试。',
        'Storefront Customer View is temporarily unavailable. Please try again shortly.'
      )
    }
  }
  return t(
    '无法启动前台客户视角，请稍后重试。',
    'Could not open Storefront Customer View. Please try again.'
  )
}

export function StorefrontOrdersDialog({
  customer,
  authorizedOrderKinds,
  allowedStudioOrders = false,
  allowedChatHistory = false,
  open,
  onOpenChange,
}: StorefrontOrdersDialogProps) {
  const { locale, t } = useAdminI18n()
  const { publicStorefrontUrl } = useStaffSession()

  const previewTarget = React.useMemo(
    () => resolveStorefrontPreviewTarget(publicStorefrontUrl),
    [publicStorefrontUrl]
  )
  const displayOrigin = React.useMemo(
    () => resolveStorefrontDisplayOrigin(previewTarget.origin),
    [previewTarget.origin]
  )

  const [viewport, setViewport] = React.useState<ViewportMode>('desktop')
  const [phase, setPhase] = React.useState<DialogPhase>('idle')
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const [attemptId, setAttemptId] = React.useState(0)
  const [effectiveKinds, setEffectiveKinds] = React.useState<readonly OrderKind[]>(
    authorizedOrderKinds
  )
  const [effectiveAllowedStudio, setEffectiveAllowedStudio] = React.useState<boolean>(
    allowedStudioOrders === true
  )
  const [effectiveAllowedChat, setEffectiveAllowedChat] = React.useState<boolean>(
    allowedChatHistory === true
  )
  const [activeRoute, setActiveRoute] = React.useState<{
    routeKind: StorefrontPreviewRouteKind
    storefrontPath: string
  }>(() => defaultPreviewRouteForAccess(allowedStudioOrders === true))
  const [iframeSynced, setIframeSynced] = React.useState(false)
  const [openingNewTab, setOpeningNewTab] = React.useState(false)

  const iframeRef = React.useRef<HTMLIFrameElement | null>(null)
  const abortRef = React.useRef<AbortController | null>(null)
  const attemptSeqRef = React.useRef(0)
  const activeCustomerIdRef = React.useRef<string | null>(customer?.id ?? null)
  const pendingIframeCodeRef = React.useRef<string | null>(null)
  const iframeDeliveredRef = React.useRef(false)
  const iframeNonceRef = React.useRef<string | null>(null)
  const iframeViewIdRef = React.useRef<string | null>(null)
  const activePopupCleanupsRef = React.useRef<Set<() => void>>(new Set())

  activeCustomerIdRef.current = customer?.id ?? null

  const clearIframeHandshakeState = React.useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    pendingIframeCodeRef.current = null
    iframeDeliveredRef.current = false
    iframeNonceRef.current = null
    iframeViewIdRef.current = null
    setIframeSynced(false)
  }, [])

  const startFreshIframePreview = React.useCallback(
    async (targetCustomer: CustomerSearchItem) => {
      clearIframeHandshakeState()
      const seq = ++attemptSeqRef.current
      const controller = new AbortController()
      abortRef.current = controller

      setPhase('issuing')
      setErrorMessage(null)
      setEffectiveKinds(authorizedOrderKinds)
      setEffectiveAllowedStudio(false)
      setEffectiveAllowedChat(false)
      setActiveRoute(defaultPreviewRouteForAccess(allowedStudioOrders === true))

      try {
        const res = await adminApi.createStorefrontPreviewCode(
          targetCustomer.id,
          controller.signal
        )
        if (
          controller.signal.aborted ||
          seq !== attemptSeqRef.current ||
          activeCustomerIdRef.current !== targetCustomer.id
        ) {
          return
        }
        if (res.customer_summary?.id !== targetCustomer.id) {
          setPhase('error')
          setErrorMessage(
            t('预览目标校验失败，请重新打开。', 'Preview target mismatch. Please reopen.')
          )
          return
        }

        const nextAllowedStudio = res.allowed_studio_orders === true
        const nextAllowedChat = res.allowed_chat_history === true
        pendingIframeCodeRef.current = res.code
        iframeDeliveredRef.current = false
        iframeNonceRef.current = null
        iframeViewIdRef.current = null
        setEffectiveKinds(
          Array.isArray(res.authorized_order_kinds)
            ? res.authorized_order_kinds
            : []
        )
        setEffectiveAllowedStudio(nextAllowedStudio)
        setEffectiveAllowedChat(nextAllowedChat)
        setActiveRoute(defaultPreviewRouteForAccess(nextAllowedStudio))
        setAttemptId(prev => prev + 1)
        setPhase('mounting')
      } catch (err) {
        if (
          controller.signal.aborted ||
          seq !== attemptSeqRef.current ||
          activeCustomerIdRef.current !== targetCustomer.id
        ) {
          return
        }
        setPhase('error')
        setErrorMessage(describePreviewError(err, t))
      }
    },
    [allowedStudioOrders, authorizedOrderKinds, clearIframeHandshakeState, t]
  )

  React.useEffect(() => {
    setEffectiveKinds(authorizedOrderKinds)
  }, [authorizedOrderKinds])

  React.useEffect(() => {
    const nextStudio = allowedStudioOrders === true
    const nextChat = allowedChatHistory === true
    if (!open) {
      setEffectiveAllowedStudio(nextStudio)
      setEffectiveAllowedChat(nextChat)
      setActiveRoute(defaultPreviewRouteForAccess(nextStudio))
    }
  }, [allowedStudioOrders, allowedChatHistory, open])

  React.useEffect(() => {
    if (!open || !customer) {
      attemptSeqRef.current += 1
      clearIframeHandshakeState()
      setEffectiveKinds(authorizedOrderKinds)
      setEffectiveAllowedStudio(allowedStudioOrders === true)
      setEffectiveAllowedChat(allowedChatHistory === true)
      setActiveRoute(defaultPreviewRouteForAccess(allowedStudioOrders === true))
      setPhase('idle')
      setErrorMessage(null)
      return
    }
    void startFreshIframePreview(customer)
    return () => {
      attemptSeqRef.current += 1
      clearIframeHandshakeState()
    }
  }, [
    open,
    customer,
    allowedChatHistory,
    allowedStudioOrders,
    authorizedOrderKinds,
    startFreshIframePreview,
    clearIframeHandshakeState,
  ])

  React.useEffect(() => {
    const cleanups = activePopupCleanupsRef.current
    return () => {
      for (const cleanup of Array.from(cleanups)) {
        cleanup()
      }
      cleanups.clear()
    }
  }, [])

  // Origin-locked & source-locked iframe handshake, route sync, and expiry listener.
  React.useEffect(() => {
    if (!open || !customer) return

    const handleMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow ?? null
      if (!frameWindow) return

      const ready = parseStorefrontPreviewReadyMessage(
        event,
        previewTarget.origin,
        frameWindow
      )
      if (ready && !iframeDeliveredRef.current && pendingIframeCodeRef.current) {
        const codeToDeliver = pendingIframeCodeRef.current
        pendingIframeCodeRef.current = null
        iframeDeliveredRef.current = true
        iframeNonceRef.current = ready.nonce
        frameWindow.postMessage(
          {
            type: STOREFRONT_PREVIEW_MESSAGE_TYPES.CODE,
            nonce: ready.nonce,
            code: codeToDeliver,
          },
          previewTarget.origin
        )
        setPhase('active')
        return
      }

      if (
        parseStorefrontPreviewAckMessage(
          event,
          previewTarget.origin,
          frameWindow,
          iframeNonceRef.current
        )
      ) {
        setPhase('active')
        return
      }

      const routeUpdate = parseStorefrontPreviewRouteMessage(
        event,
        previewTarget.origin,
        frameWindow,
        iframeNonceRef.current,
        iframeViewIdRef.current
      )
      if (routeUpdate) {
        if (!iframeViewIdRef.current) {
          iframeViewIdRef.current = routeUpdate.viewId
        }
        setIframeSynced(true)
        setPhase('active')
        if (typeof routeUpdate.allowedStudioOrders === 'boolean') {
          setEffectiveAllowedStudio(routeUpdate.allowedStudioOrders)
        }
        setEffectiveAllowedChat(routeUpdate.allowedChatHistory === true)
        setActiveRoute({
          routeKind: routeUpdate.routeKind,
          storefrontPath: routeUpdate.storefrontPath,
        })
        return
      }

      const expired = parseStorefrontPreviewExpiredMessage(
        event,
        previewTarget.origin,
        frameWindow
      )
      if (expired) {
        clearIframeHandshakeState()
        setPhase('expired')
      }
    }

    window.addEventListener('message', handleMessage)
    return () => {
      window.removeEventListener('message', handleMessage)
    }
  }, [open, customer, previewTarget.origin, clearIframeHandshakeState])

  const handleNavigateSection = (target: StorefrontPreviewNavigateTarget) => {
    if (phase !== 'active' || !iframeSynced) return
    if (target === 'products' && !effectiveAllowedStudio) return
    if (target === 'orders' && effectiveKinds.length === 0) return
    if (target === 'chat-history' && !effectiveAllowedChat) return
    const frameWindow = iframeRef.current?.contentWindow ?? null
    const nonce = iframeNonceRef.current
    const viewId = iframeViewIdRef.current
    if (!frameWindow || !nonce || !viewId) return
    frameWindow.postMessage(
      buildStorefrontPreviewNavigateMessage({ nonce, viewId, target }),
      previewTarget.origin
    )
  }

  const handleOpenInNewTab = () => {
    if (!customer || openingNewTab) return
    const targetCustomerId = customer.id

    // Open synchronously in user gesture to avoid popup blockers.
    const popup = window.open(previewTarget.entryUrl, '_blank')
    if (!popup) {
      toast.error(
        t(
          '浏览器拦截了前台客户视角新窗口，请允许弹窗后重试。',
          'Your browser blocked the new Customer View tab. Please allow pop-ups and try again.'
        )
      )
      return
    }

    setOpeningNewTab(true)
    let popupCode: string | null = null
    let pendingNonce: string | null = null
    let delivered = false
    let settled = false
    let timerId: number | null = null

    const cleanup = () => {
      if (settled) return
      settled = true
      popupCode = null
      pendingNonce = null
      if (timerId !== null) {
        window.clearTimeout(timerId)
        timerId = null
      }
      window.removeEventListener('message', onPopupMessage)
      activePopupCleanupsRef.current.delete(cleanup)
    }

    const tryDeliverToPopup = () => {
      if (settled || delivered || !popupCode || !pendingNonce) return
      if (popup.closed) {
        cleanup()
        return
      }
      const code = popupCode
      const nonce = pendingNonce
      popupCode = null
      delivered = true
      popup.postMessage(
        {
          type: STOREFRONT_PREVIEW_MESSAGE_TYPES.CODE,
          nonce,
          code,
        },
        previewTarget.origin
      )
    }

    const onPopupMessage = (event: MessageEvent) => {
      const ready = parseStorefrontPreviewReadyMessage(
        event,
        previewTarget.origin,
        popup
      )
      if (ready && !delivered) {
        pendingNonce = ready.nonce
        tryDeliverToPopup()
        return
      }
      if (
        parseStorefrontPreviewAckMessage(
          event,
          previewTarget.origin,
          popup,
          pendingNonce
        )
      ) {
        cleanup()
      }
    }

    window.addEventListener('message', onPopupMessage)
    activePopupCleanupsRef.current.add(cleanup)
    timerId = window.setTimeout(() => {
      cleanup()
    }, POPUP_HANDSHAKE_TIMEOUT_MS)

    void adminApi
      .createStorefrontPreviewCode(targetCustomerId)
      .then(res => {
        if (settled || popup.closed) {
          cleanup()
          return
        }
        if (res.customer_summary?.id !== targetCustomerId) {
          cleanup()
          try {
            popup.close()
          } catch {
            // Ignore cross-origin close restrictions.
          }
          toast.error(
            t('预览目标校验失败，请重试。', 'Preview target mismatch. Please try again.')
          )
          return
        }
        popupCode = res.code
        tryDeliverToPopup()
      })
      .catch(err => {
        cleanup()
        try {
          popup.close()
        } catch {
          // Ignore cross-origin close restrictions.
        }
        toast.error(describePreviewError(err, t))
      })
      .finally(() => {
        setOpeningNewTab(false)
      })
  }

  const displayName =
    [customer?.first_name, customer?.last_name].filter(Boolean).join(' ').trim() ||
    t('未填写姓名', 'Unnamed Customer')
  const displayEmail = customer?.email || '—'
  const scopeText = formatAuthorizedOrderKindsScope(effectiveKinds, locale)
  const frameWidthPx =
    viewport === 'mobile' ? MOBILE_VIEWPORT_WIDTH_PX : DESKTOP_VIEWPORT_WIDTH_PX
  const showIframe = open && Boolean(customer) && (phase === 'mounting' || phase === 'active')

  const isProductsSectionActive =
    activeRoute.routeKind === 'products' || activeRoute.routeKind === 'studio-detail'
  const isChatHistorySectionActive = activeRoute.routeKind === 'chat-history'
  const isOrdersSectionActive = !isProductsSectionActive && !isChatHistorySectionActive
  const fullStorefrontDisplayUrl = `${displayOrigin}${activeRoute.storefrontPath}`
  const activeRouteLabel = formatStorefrontPreviewRouteLabel(activeRoute.routeKind, locale)
  const canSwitchSection = phase === 'active' && iframeSynced
  const hasVisibleOrderTab = effectiveKinds.length > 0
  const hasAnySectionButton =
    effectiveAllowedStudio || hasVisibleOrderTab || effectiveAllowedChat

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        data-testid="storefront-orders-preview-dialog"
        className="w-[min(97vw,1360px)] max-w-[min(97vw,1360px)] h-[min(95vh,940px)] p-0 gap-0 flex flex-col overflow-hidden bg-[#FFFFFF] border border-[#E5E2DC] rounded-xl shadow-xl"
      >
        {/* Row 1: Customer View Header + Viewport & Window Controls */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2.5 border-b border-[#E5E2DC] bg-[#FFFFFF] px-4 py-2.5">
          <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <DialogTitle className="flex items-center gap-2 text-sm font-semibold text-[#0B0B0B] truncate">
              <span data-testid="preview-dialog-title" className="shrink-0">
                {t('前台客户视角', 'Storefront Customer View')}
              </span>
              <span className="text-[#C4BFB5]" aria-hidden="true">
                ·
              </span>
              <span data-testid="preview-dialog-customer-name" className="truncate">
                {displayName}
              </span>
            </DialogTitle>
            <DialogDescription
              data-testid="preview-dialog-customer-email"
              className="font-mono text-xs text-[#595959] truncate"
            >
              {displayEmail}
            </DialogDescription>
            <Badge
              variant="outline"
              data-testid="preview-readonly-badge"
              className="border-[#0B0B0B] bg-[#F7F6F3] text-[#0B0B0B] text-[11px] font-medium"
            >
              <Eye className="mr-1 h-3 w-3" />
              {t('只读预览', 'Read-Only Preview')}
            </Badge>
            {scopeText ? (
              <span
                data-testid="preview-scope-hint"
                className="text-xs text-[#595959] whitespace-nowrap"
              >
                {t(`可见范围：${scopeText}`, `Scope: ${scopeText}`)}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Dual-Viewport Segmented Control */}
            <div
              role="group"
              aria-label={t('预览屏幕宽度', 'Preview viewport width')}
              className="inline-flex items-center rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewport === 'mobile'}
                data-testid="preview-viewport-mobile"
                onClick={() => setViewport('mobile')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  viewport === 'mobile'
                    ? 'bg-[#0B0B0B] text-[#FFFFFF]'
                    : 'text-[#595959] hover:text-[#0B0B0B]'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                {t('手机 (393px)', 'Mobile (393px)')}
              </button>
              <button
                type="button"
                aria-pressed={viewport === 'desktop'}
                data-testid="preview-viewport-desktop"
                onClick={() => setViewport('desktop')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  viewport === 'desktop'
                    ? 'bg-[#0B0B0B] text-[#FFFFFF]'
                    : 'text-[#595959] hover:text-[#0B0B0B]'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
                {t('桌面 (1280px)', 'Desktop (1280px)')}
              </button>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!customer || openingNewTab}
              onClick={handleOpenInNewTab}
              title={t('在新标签页打开前台客户视角', 'Open Storefront Customer View in New Tab')}
              data-testid="preview-open-new-tab"
              className="border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#F7F6F3]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t('新窗口打开', 'Open in New Tab')}
            </Button>

            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={t('关闭前台客户视角', 'Close Storefront Customer View')}
              onClick={() => onOpenChange(false)}
              data-testid="preview-close-btn"
              className="h-8 w-8 p-0 text-[#595959] hover:bg-[#F7F6F3] hover:text-[#0B0B0B]"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Row 2: Browser-Style Storefront Page Locator + 3-Way Section Switcher */}
        <div
          data-testid="preview-locator-bar"
          className="shrink-0 flex flex-wrap items-center justify-between gap-2.5 border-b border-[#E5E2DC] bg-[#F7F6F3] px-4 py-2"
        >
          {/* Left: Read-Only Live Storefront Address & Page Label */}
          <div
            data-testid="preview-storefront-address"
            className="min-w-0 flex-1 flex items-center gap-2 rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-3 py-1.5"
          >
            <Lock className="h-3.5 w-3.5 shrink-0 text-[#737373]" aria-hidden="true" />
            <span
              data-testid="preview-storefront-url"
              title={fullStorefrontDisplayUrl}
              className="font-mono text-xs font-medium text-[#0B0B0B] truncate"
            >
              {fullStorefrontDisplayUrl}
            </span>
            <span className="shrink-0 text-[#C4BFB5]" aria-hidden="true">
              ·
            </span>
            <span
              data-testid="preview-page-label"
              className="shrink-0 text-xs font-medium text-[#595959] whitespace-nowrap"
            >
              {activeRouteLabel}
            </span>
          </div>

          {/* Right: 1-Click Products / All Orders / Chat History Segmented Switcher (strictly gated by grants) */}
          {hasAnySectionButton ? (
            <div className="flex items-center gap-2 shrink-0">
              <div
                role="group"
                aria-label={t('前台客户视角页面切换', 'Storefront Customer View switcher')}
                data-testid="preview-section-switcher"
                className="inline-flex items-center rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] p-0.5"
              >
                {effectiveAllowedStudio ? (
                  <button
                    type="button"
                    aria-pressed={isProductsSectionActive}
                    disabled={!canSwitchSection}
                    title="/account/products"
                    data-testid="preview-switch-products"
                    onClick={() => handleNavigateSection('products')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      isProductsSectionActive
                        ? 'bg-[#0B0B0B] text-[#FFFFFF] cursor-pointer'
                        : 'text-[#595959] hover:text-[#0B0B0B] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
                    }`}
                  >
                    <Package className="h-3.5 w-3.5" />
                    Products
                  </button>
                ) : null}
                {hasVisibleOrderTab ? (
                  <button
                    type="button"
                    aria-pressed={isOrdersSectionActive}
                    disabled={!canSwitchSection}
                    title="/account/orders"
                    data-testid="preview-switch-orders"
                    onClick={() => handleNavigateSection('orders')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      isOrdersSectionActive
                        ? 'bg-[#0B0B0B] text-[#FFFFFF] cursor-pointer'
                        : 'text-[#595959] hover:text-[#0B0B0B] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
                    }`}
                  >
                    <ReceiptText className="h-3.5 w-3.5" />
                    All Orders
                  </button>
                ) : null}
                {effectiveAllowedChat ? (
                  <button
                    type="button"
                    aria-pressed={isChatHistorySectionActive}
                    disabled={!canSwitchSection}
                    title="/account/chat-history"
                    data-testid="preview-switch-chat-history"
                    onClick={() => handleNavigateSection('chat-history')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      isChatHistorySectionActive
                        ? 'bg-[#0B0B0B] text-[#FFFFFF] cursor-pointer'
                        : 'text-[#595959] hover:text-[#0B0B0B] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
                    }`}
                  >
                    <MessagesSquare className="h-3.5 w-3.5" />
                    Chat History
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {/* Preview Stage Canvas */}
        <div className="flex-1 min-h-0 overflow-auto bg-[#F7F6F3] p-2.5 sm:p-3">
          {phase === 'issuing' ? (
            <div
              data-testid="preview-loading-state"
              className="flex h-full flex-col items-center justify-center gap-3 text-sm text-[#595959]"
            >
              <div className="h-7 w-7 rounded-full border-2 border-[#E5E2DC] border-t-[#0B0B0B] animate-spin" />
              <span>{t('正在准备前台客户视角…', 'Preparing Storefront Customer View…')}</span>
            </div>
          ) : phase === 'expired' ? (
            <div
              data-testid="preview-expired-state"
              className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-4 text-center"
            >
              <div className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-6 space-y-4 w-full">
                <p className="text-sm font-semibold text-[#0B0B0B]">
                  {t('前台客户视角预览已超时，请重新打开', 'Customer View session expired — please reopen')}
                </p>
                <p className="text-xs text-[#595959]">
                  {t(
                    '为保障客户信息安全，每次只读预览均有固定时效限制。',
                    'For customer data protection, each read-only preview session has a short time limit.'
                  )}
                </p>
                {customer ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void startFreshIframePreview(customer)}
                    data-testid="preview-reopen-btn"
                    className="bg-[#0B0B0B] text-[#FFFFFF] hover:bg-[#262626]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('重新打开', 'Reopen Customer View')}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : phase === 'error' ? (
            <div
              data-testid="preview-error-state"
              className="mx-auto flex h-full max-w-lg items-center justify-center"
            >
              <Alert variant="destructive" className="bg-[#FFFFFF]">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{t('无法打开前台客户视角', 'Customer View Unavailable')}</AlertTitle>
                <AlertDescription className="mt-2 flex flex-wrap items-center justify-between gap-3">
                  <span>{errorMessage}</span>
                  {customer ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void startFreshIframePreview(customer)}
                      data-testid="preview-retry-btn"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {t('重试', 'Retry')}
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            </div>
          ) : showIframe ? (
            <div
              data-testid="preview-viewport-frame"
              data-viewport-mode={viewport}
              style={{ width: `${frameWidthPx}px`, minWidth: `${frameWidthPx}px` }}
              className={`mx-auto flex h-full flex-col overflow-hidden border border-[#E5E2DC] bg-[#FFFFFF] shadow-sm transition-[width] duration-200 ${
                viewport === 'mobile' ? 'rounded-[24px] ring-1 ring-[#0B0B0B]/10' : 'rounded-lg'
              }`}
            >
              <iframe
                key={`preview-${customer?.id ?? 'none'}-${attemptId}`}
                ref={iframeRef}
                src={previewTarget.entryUrl}
                sandbox="allow-scripts allow-same-origin"
                referrerPolicy="no-referrer"
                title={t('前台客户视角只读预览', 'Storefront Customer View Read-Only Preview')}
                data-testid="storefront-preview-frame"
                className="h-full w-full flex-1 border-0 bg-[#FFFFFF]"
              />
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
