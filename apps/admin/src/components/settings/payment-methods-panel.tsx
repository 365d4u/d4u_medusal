'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  PAYMENT_METHOD_DISPLAY_META,
  formatPhase3Error,
  phase3Api,
  validateStorePaymentSettings,
  type KnownPaymentMethodId,
  type StorePaymentMethodAvailabilityMap,
  type StorePaymentSettings,
} from '@/lib/phase3-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error'

export function PaymentMethodsPanel() {
  const { locale, t } = useAdminI18n()
  const localeRef = React.useRef(locale)
  localeRef.current = locale
  const { permissions } = useStaffSession()

  const canWritePayments = permissions.isSuperAdmin || permissions.canAccessFinance

  const [paymentsStatus, setPaymentsStatus] = React.useState<LoadStatus>('idle')
  const [paymentsLoadErrorObj, setPaymentsLoadErrorObj] = React.useState<unknown>(null)
  const [paymentsActionError, setPaymentsActionError] = React.useState<string | null>(null)
  const [payments, setPayments] = React.useState<StorePaymentSettings | null>(null)
  const [paymentsSaved, setPaymentsSaved] = React.useState<StorePaymentSettings | null>(null)
  const [paymentsAvailability, setPaymentsAvailability] =
    React.useState<StorePaymentMethodAvailabilityMap | null>(null)
  const [paymentsEnv, setPaymentsEnv] = React.useState<string | undefined>()
  const [paymentsDirty, setPaymentsDirty] = React.useState(false)
  const [paymentsSaving, setPaymentsSaving] = React.useState(false)

  const paymentsSeqRef = React.useRef(0)

  const loadPayments = React.useCallback(async () => {
    const seq = ++paymentsSeqRef.current
    setPaymentsStatus('loading')
    setPaymentsLoadErrorObj(null)
    setPaymentsActionError(null)
    try {
      const res = await phase3Api.getPaymentSettings()
      if (seq !== paymentsSeqRef.current) return
      setPayments(structuredClone(res.settings))
      setPaymentsSaved(structuredClone(res.settings))
      setPaymentsAvailability(res.availability ?? null)
      setPaymentsEnv(res.environment)
      setPaymentsDirty(false)
      setPaymentsStatus('loaded')
    } catch (err) {
      if (seq !== paymentsSeqRef.current) return
      setPaymentsLoadErrorObj(err)
      setPaymentsStatus('error')
    }
  }, [])

  React.useEffect(() => {
    if (paymentsStatus === 'idle') {
      void loadPayments()
    }
  }, [paymentsStatus, loadPayments])

  const handleSavePayments = async () => {
    if (!canWritePayments || paymentsStatus !== 'loaded' || !payments || paymentsSaving) return
    setPaymentsActionError(null)
    const check = validateStorePaymentSettings(payments, localeRef.current)
    if (!check.ok) {
      setPaymentsActionError(check.error)
      return
    }
    const normalizedPayments = check.normalized
    setPaymentsSaving(true)
    try {
      const res = await phase3Api.savePaymentSettings(normalizedPayments)
      setPayments(structuredClone(res.settings))
      setPaymentsSaved(structuredClone(res.settings))
      if (res.availability) {
        setPaymentsAvailability(res.availability)
      }
      setPaymentsDirty(false)
      toast.success(t('支付方式配置已保存', 'Payment settings saved'))
    } catch (err) {
      setPaymentsActionError(formatPhase3Error(err, localeRef.current))
    } finally {
      setPaymentsSaving(false)
    }
  }

  return (
    <div className="space-y-4" data-testid="store-section-payments">
      {!canWritePayments && (
        <Alert variant="warning" data-testid="store-payments-readonly-alert">
          <Shield className="h-4 w-4" />
          <AlertDescription>
            {t('仅只读查看，修改需财务或超管权限。', 'Read-only; requires Finance or Superadmin.')}
          </AlertDescription>
        </Alert>
      )}

      {paymentsStatus === 'error' && (
        <Alert variant="destructive" data-testid="store-payments-load-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>{t('支付配置加载失败', 'Failed to load payment settings')}</AlertTitle>
              <AlertDescription>
                {paymentsLoadErrorObj ? formatPhase3Error(paymentsLoadErrorObj, locale) : ''}
              </AlertDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="bg-background shrink-0"
              onClick={() => void loadPayments()}
              data-testid="store-payments-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </div>
        </Alert>
      )}

      {paymentsActionError && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{paymentsActionError}</AlertDescription>
        </Alert>
      )}

      {paymentsStatus === 'loading' || paymentsStatus === 'idle' ? (
        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="space-y-3 pt-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-24 w-full" />
          </CardContent>
        </Card>
      ) : paymentsStatus === 'loaded' && payments ? (
        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">{t('结账支付方式列表', 'Checkout Payment Methods')}</CardTitle>
              {paymentsEnv && <Badge variant="outline">{paymentsEnv}</Badge>}
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="rounded-lg border border-[#E5E2DC] overflow-hidden dark:border-zinc-800">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[128px]">{t('启用开关', 'Status')}</TableHead>
                    <TableHead className="min-w-[260px]">
                      {t('支付方式与通道状态', 'Payment Method & Readiness')}
                    </TableHead>
                    <TableHead>{t('客户侧展示名称（英文）', 'Customer Display Name (EN)')}</TableHead>
                    <TableHead className="text-right w-[112px]">{t('排序', 'Order')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {payments.methods.map((m, idx) => {
                    const meta = PAYMENT_METHOD_DISPLAY_META[m.id as KnownPaymentMethodId]
                    const readiness = paymentsAvailability?.[m.id]
                    return (
                      <TableRow key={m.id} data-testid={`store-payment-row-${idx}`}>
                        <TableCell>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <Checkbox
                              checked={m.enabled}
                              disabled={!canWritePayments || paymentsSaving}
                              onCheckedChange={checked => {
                                setPayments(prev =>
                                  prev
                                    ? {
                                        ...prev,
                                        methods: prev.methods.map((item, j) =>
                                          j === idx ? { ...item, enabled: checked === true } : item
                                        ),
                                      }
                                    : prev
                                )
                                setPaymentsDirty(true)
                              }}
                            />
                            <Badge variant={m.enabled ? 'success' : 'muted'}>
                              {m.enabled ? t('启用', 'On') : t('关闭', 'Off')}
                            </Badge>
                          </label>
                        </TableCell>
                        <TableCell>
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-foreground">
                                {meta ? t(meta.nameZh, meta.nameEn) : m.label}
                              </span>
                              {readiness && (
                                <Badge
                                  variant={readiness.gateway_ready ? 'success' : 'outline'}
                                  className={
                                    readiness.gateway_ready
                                      ? undefined
                                      : 'text-muted-foreground border-border bg-muted/40'
                                  }
                                >
                                  {locale === 'en' ? readiness.reason_en : readiness.reason_zh}
                                </Badge>
                              )}
                            </div>
                            {meta && (
                              <div className="text-xs text-muted-foreground">
                                {t(meta.scopeZh, meta.scopeEn)}
                              </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="max-w-md">
                            <Input
                              value={m.label}
                              aria-label={
                                meta
                                  ? t(`${meta.nameZh} 客户侧展示名称`, `${meta.nameEn} display name`)
                                  : t('客户侧展示名称', 'Display name')
                              }
                              disabled={!canWritePayments || paymentsSaving}
                              onChange={e => {
                                const val = e.target.value
                                setPayments(prev =>
                                  prev
                                    ? {
                                        ...prev,
                                        methods: prev.methods.map((item, j) =>
                                          j === idx ? { ...item, label: val } : item
                                        ),
                                      }
                                    : prev
                                )
                                setPaymentsDirty(true)
                              }}
                            />
                          </div>
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              aria-label={t('上移', 'Move up')}
                              disabled={!canWritePayments || idx === 0 || paymentsSaving}
                              onClick={() => {
                                setPayments(prev => {
                                  if (!prev) return prev
                                  const methods = [...prev.methods]
                                  ;[methods[idx - 1], methods[idx]] = [methods[idx], methods[idx - 1]]
                                  return { ...prev, methods }
                                })
                                setPaymentsDirty(true)
                              }}
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              aria-label={t('下移', 'Move down')}
                              disabled={
                                !canWritePayments ||
                                idx === payments.methods.length - 1 ||
                                paymentsSaving
                              }
                              onClick={() => {
                                setPayments(prev => {
                                  if (!prev) return prev
                                  const methods = [...prev.methods]
                                  ;[methods[idx + 1], methods[idx]] = [methods[idx], methods[idx + 1]]
                                  return { ...prev, methods }
                                })
                                setPaymentsDirty(true)
                              }}
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2DC] pt-4 dark:border-zinc-800">
              <div>
                {paymentsDirty && (
                  <Badge variant="warning">{t('有未保存修改', 'Unsaved changes')}</Badge>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canWritePayments || !paymentsDirty || paymentsSaving}
                  onClick={() => {
                    if (paymentsSaved) setPayments(structuredClone(paymentsSaved))
                    setPaymentsDirty(false)
                    setPaymentsActionError(null)
                  }}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('重置', 'Reset')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!canWritePayments || paymentsSaving}
                  onClick={() => void handleSavePayments()}
                  data-testid="store-payments-save-btn"
                >
                  <Save className="h-3.5 w-3.5" />
                  {paymentsSaving
                    ? t('保存中...', 'Saving...')
                    : t('保存支付配置', 'Save Payment Settings')}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
