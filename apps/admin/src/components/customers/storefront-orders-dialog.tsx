'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ExternalLink,
  Eye,
  Monitor,
  RefreshCw,
  Smartphone,
  X,
} from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type { CustomerSearchItem, OrderKind } from '@/lib/admin-types'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  formatAuthorizedOrderKindsScope,
  parseStorefrontPreviewAckMessage,
  parseStorefrontPreviewExpiredMessage,
  parseStorefrontPreviewReadyMessage,
  resolveStorefrontPreviewTarget,
  STOREFRONT_PREVIEW_MESSAGE_TYPES,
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
        '打开预览过于频繁，请稍后再试。',
        'Too many preview requests. Please wait a moment and try again.'
      )
    }
    if (err.code === 'READ_ONLY_PREVIEW_FORBIDDEN' || err.status === 403) {
      return t(
        '当前账号无权预览该客户的前台订单。',
        'Your account does not have permission to preview storefront orders.'
      )
    }
    if (err.code === 'CUSTOMER_NOT_FOUND' || err.status === 404) {
      return t('未找到该客户记录。', 'Customer record not found.')
    }
    if (err.status === 503 || err.code === 'PREVIEW_UNAVAILABLE') {
      return t(
        '前台订单预览暂时不可用，请稍后重试。',
        'Storefront order preview is temporarily unavailable. Please try again shortly.'
      )
    }
  }
  return t(
    '无法启动前台订单预览，请稍后重试。',
    'Could not open the storefront order preview. Please try again.'
  )
}

export function StorefrontOrdersDialog({
  customer,
  authorizedOrderKinds,
  open,
  onOpenChange,
}: StorefrontOrdersDialogProps) {
  const { locale, t } = useAdminI18n()
  const { publicStorefrontUrl } = useStaffSession()

  const previewTarget = React.useMemo(
    () => resolveStorefrontPreviewTarget(publicStorefrontUrl),
    [publicStorefrontUrl]
  )

  const [viewport, setViewport] = React.useState<ViewportMode>('desktop')
  const [phase, setPhase] = React.useState<DialogPhase>('idle')
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const [attemptId, setAttemptId] = React.useState(0)
  const [effectiveKinds, setEffectiveKinds] = React.useState<readonly OrderKind[]>(
    authorizedOrderKinds
  )
  const [openingNewTab, setOpeningNewTab] = React.useState(false)

  const iframeRef = React.useRef<HTMLIFrameElement | null>(null)
  const abortRef = React.useRef<AbortController | null>(null)
  const attemptSeqRef = React.useRef(0)
  const activeCustomerIdRef = React.useRef<string | null>(customer?.id ?? null)
  const pendingIframeCodeRef = React.useRef<string | null>(null)
  const iframeDeliveredRef = React.useRef(false)
  const iframeNonceRef = React.useRef<string | null>(null)
  const activePopupCleanupsRef = React.useRef<Set<() => void>>(new Set())

  activeCustomerIdRef.current = customer?.id ?? null

  const clearIframeHandshakeState = React.useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    pendingIframeCodeRef.current = null
    iframeDeliveredRef.current = false
    iframeNonceRef.current = null
  }, [])

  const startFreshIframePreview = React.useCallback(
    async (targetCustomer: CustomerSearchItem) => {
      clearIframeHandshakeState()
      const seq = ++attemptSeqRef.current
      const controller = new AbortController()
      abortRef.current = controller

      setPhase('issuing')
      setErrorMessage(null)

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

        pendingIframeCodeRef.current = res.code
        iframeDeliveredRef.current = false
        iframeNonceRef.current = null
        setEffectiveKinds(
          Array.isArray(res.authorized_order_kinds) && res.authorized_order_kinds.length > 0
            ? res.authorized_order_kinds
            : authorizedOrderKinds
        )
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
    [authorizedOrderKinds, clearIframeHandshakeState, t]
  )

  React.useEffect(() => {
    setEffectiveKinds(authorizedOrderKinds)
  }, [authorizedOrderKinds])

  React.useEffect(() => {
    if (!open || !customer) {
      attemptSeqRef.current += 1
      clearIframeHandshakeState()
      setPhase('idle')
      setErrorMessage(null)
      return
    }
    void startFreshIframePreview(customer)
    return () => {
      attemptSeqRef.current += 1
      clearIframeHandshakeState()
    }
  }, [open, customer, startFreshIframePreview, clearIframeHandshakeState])

  React.useEffect(() => {
    const cleanups = activePopupCleanupsRef.current
    return () => {
      for (const cleanup of Array.from(cleanups)) {
        cleanup()
      }
      cleanups.clear()
    }
  }, [])

  // Origin-locked & source-locked iframe handshake + expiry notification listener.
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

  const handleOpenInNewTab = () => {
    if (!customer || openingNewTab) return
    const targetCustomerId = customer.id

    // Open synchronously in user gesture to avoid popup blockers.
    const popup = window.open(previewTarget.entryUrl, '_blank')
    if (!popup) {
      toast.error(
        t(
          '浏览器拦截了新窗口，请允许弹窗后重试。',
          'Your browser blocked the new tab. Please allow pop-ups and try again.'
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        data-testid="storefront-orders-preview-dialog"
        className="w-[min(96vw,1400px)] max-w-[min(96vw,1400px)] h-[min(92vh,900px)] p-0 gap-0 flex flex-col overflow-hidden bg-[#FFFFFF] border border-[#E5E2DC] rounded-xl shadow-xl"
      >
        {/* Header Bar */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E2DC] bg-[#FFFFFF] px-5 py-3.5">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle
                data-testid="preview-dialog-customer-name"
                className="text-sm font-semibold text-[#0B0B0B] truncate"
              >
                {displayName}
              </DialogTitle>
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
            <DialogDescription
              data-testid="preview-dialog-customer-email"
              className="font-mono text-xs text-[#595959] truncate"
            >
              {displayEmail}
            </DialogDescription>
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
              aria-label={t('关闭预览', 'Close preview')}
              onClick={() => onOpenChange(false)}
              data-testid="preview-close-btn"
              className="h-8 w-8 p-0 text-[#595959] hover:bg-[#F7F6F3] hover:text-[#0B0B0B]"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Preview Stage Canvas */}
        <div className="flex-1 min-h-0 overflow-auto bg-[#F7F6F3] p-4 sm:p-6">
          {phase === 'issuing' ? (
            <div
              data-testid="preview-loading-state"
              className="flex h-full flex-col items-center justify-center gap-3 text-sm text-[#595959]"
            >
              <div className="h-7 w-7 rounded-full border-2 border-[#E5E2DC] border-t-[#0B0B0B] animate-spin" />
              <span>{t('正在准备只读预览…', 'Preparing read-only preview…')}</span>
            </div>
          ) : phase === 'expired' ? (
            <div
              data-testid="preview-expired-state"
              className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-4 text-center"
            >
              <div className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-6 space-y-4 w-full">
                <p className="text-sm font-semibold text-[#0B0B0B]">
                  {t('预览已超时，请重新打开', 'Preview session expired — please reopen')}
                </p>
                <p className="text-xs text-[#595959]">
                  {t(
                    '为保障客户订单信息安全，每次只读预览均有固定时效限制。',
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
                    {t('重新打开', 'Reopen Preview')}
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
                <AlertTitle>{t('无法打开前台订单视角', 'Preview Unavailable')}</AlertTitle>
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
              className="mx-auto flex h-full flex-col overflow-hidden rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] shadow-sm transition-[width] duration-200"
            >
              <div className="shrink-0 flex items-center justify-between border-b border-[#E5E2DC] bg-[#F7F6F3] px-3 py-1.5 text-[11px] text-[#595959]">
                <span className="font-medium text-[#0B0B0B]">
                  {viewport === 'mobile'
                    ? t('手机视图', 'Mobile View')
                    : t('桌面视图', 'Desktop View')}
                </span>
                <span className="tabular-nums font-mono">{frameWidthPx}px</span>
              </div>
              <iframe
                key={`preview-${customer?.id ?? 'none'}-${attemptId}`}
                ref={iframeRef}
                src={previewTarget.entryUrl}
                sandbox="allow-scripts allow-same-origin"
                referrerPolicy="no-referrer"
                title={t('客户前台订单只读预览', 'Customer Storefront Orders Read-Only Preview')}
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
