'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitMerge,
  Loader2,
  Mail,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react'
import {
  customerProfilesApi,
  evaluateCustomerMergePrecheck,
  formatCustomerProfileError,
  getCustomerMergeTransitionDeniedMessage,
  isCustomerMergeTransitionDenied,
  isCustomerProfileVersionConflict,
  resolveCustomerMergeAccess,
  resolveStableMergeRequestId,
  translateCustomerIdentityStatus,
  translateCustomerProfileStatus,
  type AdminCustomerMergePreviewResponse,
  type AdminCustomerMergeResponse,
  type AdminCustomerProfileDetail,
  type AdminCustomerProfileSummary,
  type StableMergeRequestState,
} from '@/lib/customer-profiles-api'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { Textarea } from '@/components/ui/textarea'

export type MergeDirection = 'absorb_other' | 'merge_into_other'

interface CustomerProfileMergeDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentProfile: AdminCustomerProfileDetail
  initialDirection?: MergeDirection
  onMerged: (result: AdminCustomerMergeResponse) => void
  onRefreshCurrentProfile: () => Promise<AdminCustomerProfileDetail | null>
  onTransitionDenied?: (message: string) => void
}

function identityStatusBadgeVariant(
  status: string
): 'success' | 'warning' | 'destructive' | 'muted' | 'info' {
  switch (status) {
    case 'active':
      return 'success'
    case 'pending':
      return 'info'
    case 'hold':
      return 'warning'
    case 'conflict':
    case 'revoked':
      return 'destructive'
    default:
      return 'muted'
  }
}

export function CustomerProfileMergeDialog({
  open,
  onOpenChange,
  currentProfile,
  initialDirection = 'absorb_other',
  onMerged,
  onRefreshCurrentProfile,
  onTransitionDenied,
}: CustomerProfileMergeDialogProps) {
  const { locale, t } = useAdminI18n()
  const {
    session,
    permissions,
    transitionCapabilities,
    loading: sessionLoading,
    pendingAccess,
    error: sessionError,
  } = useStaffSession()
  const canMergeCustomers = React.useMemo(
    () =>
      resolveCustomerMergeAccess({
        session,
        permissions,
        transitionCapabilities,
        loading: sessionLoading,
        pendingAccess,
        error: sessionError,
        profileStatus: currentProfile.status,
      }).canMerge,
    [
      session,
      permissions,
      transitionCapabilities,
      sessionLoading,
      pendingAccess,
      sessionError,
      currentProfile.status,
    ]
  )

  const [direction, setDirection] = React.useState<MergeDirection>(initialDirection)
  const [searchTerm, setSearchTerm] = React.useState('')
  const [searching, setSearching] = React.useState(false)
  const [searchError, setSearchError] = React.useState<string | null>(null)
  const [candidates, setCandidates] = React.useState<AdminCustomerProfileSummary[]>([])

  const [counterpartNo, setCounterpartNo] = React.useState<string | null>(null)
  const [counterpartLoading, setCounterpartLoading] = React.useState(false)
  const [counterpartError, setCounterpartError] = React.useState<string | null>(null)
  const [counterpartDetail, setCounterpartDetail] =
    React.useState<AdminCustomerProfileDetail | null>(null)

  const [serverPreview, setServerPreview] =
    React.useState<AdminCustomerMergePreviewResponse | null>(null)
  const [previewLoading, setPreviewLoading] = React.useState(false)
  const [previewError, setPreviewError] = React.useState<string | null>(null)
  const [previewVersionConflict, setPreviewVersionConflict] = React.useState(false)

  const [reason, setReason] = React.useState('')
  const [evidenceRef, setEvidenceRef] = React.useState('')
  const [confirmed, setConfirmed] = React.useState(false)

  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [versionConflict, setVersionConflict] = React.useState(false)
  const [refreshingVersions, setRefreshingVersions] = React.useState(false)
  const [mergeResult, setMergeResult] = React.useState<AdminCustomerMergeResponse | null>(null)

  const attemptRef = React.useRef<StableMergeRequestState | null>(null)
  const searchAbortRef = React.useRef<AbortController | null>(null)
  const detailAbortRef = React.useRef<AbortController | null>(null)
  const previewAbortRef = React.useRef<AbortController | null>(null)

  React.useEffect(() => {
    if (!open) return
    setDirection(initialDirection)
  }, [open, initialDirection])

  React.useEffect(() => {
    if (!open || !canMergeCustomers) {
      searchAbortRef.current?.abort()
      detailAbortRef.current?.abort()
      previewAbortRef.current?.abort()
      return
    }
    const controller = new AbortController()
    searchAbortRef.current?.abort()
    searchAbortRef.current = controller

    const timer = window.setTimeout(async () => {
      setSearching(true)
      setSearchError(null)
      try {
        const res = await customerProfilesApi.list(
          {
            q: searchTerm.trim() || undefined,
            status: 'active',
            limit: 12,
            offset: 0,
          },
          controller.signal
        )
        if (controller.signal.aborted) return
        setCandidates(
          (res.profiles || []).filter(item => item.customer_no !== currentProfile.customer_no)
        )
      } catch (err) {
        if (controller.signal.aborted) return
        setCandidates([])
        setSearchError(formatCustomerProfileError(err, locale))
      } finally {
        if (!controller.signal.aborted) setSearching(false)
      }
    }, 240)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [open, canMergeCustomers, searchTerm, currentProfile.customer_no, locale])

  const loadCounterpartDetail = React.useCallback(
    async (customerNo: string) => {
      detailAbortRef.current?.abort()
      const controller = new AbortController()
      detailAbortRef.current = controller
      setCounterpartNo(customerNo)
      setCounterpartLoading(true)
      setCounterpartError(null)
      setSubmitError(null)
      setVersionConflict(false)
      setServerPreview(null)
      setPreviewError(null)
      setPreviewVersionConflict(false)
      try {
        const res = await customerProfilesApi.getDetail(customerNo, controller.signal)
        if (controller.signal.aborted) return
        setCounterpartDetail(res.profile)
      } catch (err) {
        if (controller.signal.aborted) return
        setCounterpartDetail(null)
        setCounterpartError(formatCustomerProfileError(err, locale))
      } finally {
        if (!controller.signal.aborted) setCounterpartLoading(false)
      }
    },
    [locale]
  )

  const sourceProfile = direction === 'absorb_other' ? counterpartDetail : currentProfile
  const targetProfile = direction === 'absorb_other' ? currentProfile : counterpartDetail

  const precheck = React.useMemo(
    () => evaluateCustomerMergePrecheck(sourceProfile, targetProfile, locale),
    [sourceProfile, targetProfile, locale]
  )

  // Server-side read-only merge preview (POST /admin/customer-profiles/merge/preview)
  React.useEffect(() => {
    previewAbortRef.current?.abort()
    if (
      !open ||
      !canMergeCustomers ||
      mergeResult ||
      !sourceProfile ||
      !targetProfile ||
      !precheck.canSubmit
    ) {
      setServerPreview(null)
      setPreviewLoading(false)
      setPreviewError(null)
      setPreviewVersionConflict(false)
      return
    }

    const controller = new AbortController()
    previewAbortRef.current = controller
    setPreviewLoading(true)
    setPreviewError(null)
    setPreviewVersionConflict(false)
    setServerPreview(null)

    void customerProfilesApi
      .previewMerge(
        {
          from_customer_no: sourceProfile.customer_no,
          to_customer_no: targetProfile.customer_no,
          from_version: sourceProfile.version,
          to_version: targetProfile.version,
        },
        controller.signal
      )
      .then(res => {
        if (controller.signal.aborted) return
        setServerPreview(res)
      })
      .catch(err => {
        if (controller.signal.aborted) return
        setServerPreview(null)
        setPreviewError(formatCustomerProfileError(err, locale))
        setPreviewVersionConflict(isCustomerProfileVersionConflict(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setPreviewLoading(false)
      })

    return () => {
      controller.abort()
    }
  }, [
    open,
    canMergeCustomers,
    mergeResult,
    sourceProfile,
    targetProfile,
    precheck.canSubmit,
    locale,
  ])

  const previewMatchesCurrent = Boolean(
    serverPreview &&
      sourceProfile &&
      targetProfile &&
      serverPreview.from_customer_no === sourceProfile.customer_no &&
      serverPreview.to_customer_no === targetProfile.customer_no &&
      serverPreview.from_version === sourceProfile.version &&
      serverPreview.to_version === targetProfile.version
  )

  const canSubmit =
    canMergeCustomers &&
    Boolean(sourceProfile && targetProfile) &&
    precheck.canSubmit &&
    previewMatchesCurrent &&
    !previewLoading &&
    !previewError &&
    reason.trim().length > 0 &&
    confirmed &&
    !submitting &&
    !counterpartLoading &&
    !mergeResult

  const handleRefreshBothVersions = async () => {
    setRefreshingVersions(true)
    setSubmitError(null)
    setVersionConflict(false)
    setPreviewError(null)
    setPreviewVersionConflict(false)
    try {
      await onRefreshCurrentProfile()
      if (counterpartNo) {
        await loadCounterpartDetail(counterpartNo)
      }
      toast.success(t('已刷新双方最新资料', 'Refreshed latest profiles'))
    } catch (err) {
      setSubmitError(formatCustomerProfileError(err, locale))
    } finally {
      setRefreshingVersions(false)
    }
  }

  const handleSubmitMerge = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canMergeCustomers) {
      const deniedMessage = getCustomerMergeTransitionDeniedMessage(locale)
      setSubmitError(deniedMessage)
      return
    }
    if (!sourceProfile || !targetProfile || !canSubmit) return

    setSubmitting(true)
    setSubmitError(null)
    setVersionConflict(false)

    try {
      const attempt = resolveStableMergeRequestId(attemptRef.current, {
        from_customer_no: sourceProfile.customer_no,
        to_customer_no: targetProfile.customer_no,
        from_version: sourceProfile.version,
        to_version: targetProfile.version,
        reason: reason.trim(),
        evidence_ref: evidenceRef.trim() || null,
      })
      attemptRef.current = attempt

      const result = await customerProfilesApi.merge({
        request_id: attempt.request_id,
        from_customer_no: sourceProfile.customer_no,
        to_customer_no: targetProfile.customer_no,
        from_version: sourceProfile.version,
        to_version: targetProfile.version,
        reason: reason.trim(),
        evidence_ref: evidenceRef.trim() || null,
      })

      attemptRef.current = null
      setMergeResult(result)
      toast.success(
        t(
          `已合并客户：${result.from_customer_no} → ${result.to_customer_no}（迁移 ${result.moved_identities_count} 个邮箱）`,
          `Merged ${result.from_customer_no} → ${result.to_customer_no} (${result.moved_identities_count} email(s) moved)`
        )
      )
      onMerged(result)
    } catch (err) {
      const message = formatCustomerProfileError(err, locale)
      setSubmitError(message)
      setVersionConflict(isCustomerProfileVersionConflict(err))
      if (isCustomerMergeTransitionDenied(err)) {
        toast.warning(message)
        onTransitionDenied?.(message)
      }
    } finally {
      setSubmitting(false)
    }
  }

  const renderProfilePreviewCard = (
    role: 'source' | 'target',
    profile: AdminCustomerProfileDetail | null
  ) => {
    const isSource = role === 'source'
    const directIdentities = profile
      ? profile.identities.filter(i => i.customer_no === profile.customer_no)
      : []

    return (
      <div
        className={
          isSource
            ? 'rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 dark:border-border dark:bg-muted/30'
            : 'rounded-xl border border-[#0B0B0B]/25 bg-background p-4 dark:border-foreground/30 dark:bg-card'
        }
        data-testid={isSource ? 'merge-preview-source' : 'merge-preview-target'}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-border">
          <div className="flex items-center gap-2 min-w-0">
            <Badge
              variant={isSource ? 'warning' : 'default'}
              className={
                isSource
                  ? ''
                  : 'bg-[#0B0B0B] text-white dark:bg-primary dark:text-primary-foreground'
              }
            >
              {isSource
                ? t('源客户（将被合并）', 'Source (Merged Away)')
                : t('目标客户（最终保留）', 'Target (Surviving)')}
            </Badge>
          </div>
          {profile ? (
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              v{profile.version}
            </span>
          ) : null}
        </div>

        {!profile ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            {counterpartLoading
              ? t('正在加载客户资料...', 'Loading customer...')
              : t('请在上方搜索并选择另一位活跃客户', 'Search and pick another active customer above')}
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-[#0B0B0B] px-2 py-0.5 font-mono text-xs font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                {profile.customer_no}
              </span>
              <Badge variant={profile.status === 'active' ? 'success' : 'muted'}>
                {translateCustomerProfileStatus(profile.status, locale)}
              </Badge>
              {profile.customer_no === currentProfile.customer_no ? (
                <Badge variant="outline">{t('当前客户', 'Current')}</Badge>
              ) : null}
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <div className="text-[11px] text-muted-foreground">{t('客户姓名', 'Name')}</div>
                <div className="font-medium text-foreground truncate">
                  {profile.display_name || '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-muted-foreground">CRM ID</div>
                <div
                  className={
                    precheck.blockingCode === 'CRM_ID_CONFLICT'
                      ? 'font-mono font-semibold text-red-600 dark:text-red-400'
                      : 'font-mono text-foreground'
                  }
                >
                  {profile.crm_id || '—'}
                </div>
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Mail className="h-3 w-3" />
                  {t(`邮箱清单（${directIdentities.length}）`, `Emails (${directIdentities.length})`)}
                </span>
                {isSource ? (
                  <span className="tabular-nums">
                    {t(
                      `将迁移 ${precheck.movableIdentities.length} 个`,
                      `${precheck.movableIdentities.length} will move`
                    )}
                  </span>
                ) : null}
              </div>

              {directIdentities.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                  {t('暂无绑定邮箱', 'No emails bound')}
                </div>
              ) : (
                <ul className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {directIdentities.map(identity => {
                    const willMove =
                      isSource &&
                      ['active', 'pending', 'hold'].includes(identity.status)
                    return (
                      <li
                        key={identity.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[11px] text-foreground">
                            {identity.email_normalized}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1">
                            {identity.is_primary ? (
                              <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                {t('主邮箱', 'Primary')}
                              </Badge>
                            ) : null}
                            <Badge
                              variant={identityStatusBadgeVariant(identity.status)}
                              className="px-1.5 py-0 text-[10px]"
                            >
                              {translateCustomerIdentityStatus(identity.status, locale)}
                            </Badge>
                          </div>
                        </div>
                        {isSource ? (
                          <span
                            className={
                              willMove
                                ? 'shrink-0 text-[10px] font-medium text-emerald-700 dark:text-emerald-400'
                                : 'shrink-0 text-[10px] text-muted-foreground'
                            }
                          >
                            {willMove ? t('迁移 →', 'Moves →') : t('保留记录', 'Archived')}
                          </span>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    )
  }

  if (!canMergeCustomers) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-4xl max-h-[90vh] overflow-y-auto bg-background border-[#E5E2DC] dark:border-border"
        data-testid="customer-merge-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <GitMerge className="h-4 w-4" />
            {t('合并客户', 'Merge Customers')}
          </DialogTitle>
          <DialogDescription>
            {t(
              '源客户将永久归并至目标客户，合并后双方账号需重新登录，操作不可撤销。',
              'The source customer will be permanently merged into the target and both accounts will need to sign in again. This cannot be undone.'
            )}
          </DialogDescription>
        </DialogHeader>

        {mergeResult ? (
          <div className="space-y-4 py-2" data-testid="customer-merge-success">
            <Alert variant="success">
              <CheckCircle2 className="h-4 w-4" />
              <AlertTitle>{t('客户合并完成', 'Customers Merged')}</AlertTitle>
              <AlertDescription className="mt-2 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-2 font-mono">
                  <span className="rounded bg-background px-2 py-0.5 border border-border">
                    {mergeResult.from_customer_no}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span className="rounded bg-[#0B0B0B] px-2 py-0.5 text-white dark:bg-primary dark:text-primary-foreground">
                    {mergeResult.to_customer_no}
                  </span>
                </div>
                <div>
                  {t(
                    `本次共迁移 ${mergeResult.moved_identities_count} 个邮箱，双方账号需重新登录。`,
                    `Migrated ${mergeResult.moved_identities_count} email(s). Both accounts must sign in again.`
                  )}
                </div>
              </AlertDescription>
            </Alert>
            <DialogFooter>
              <Button
                type="button"
                onClick={() => onOpenChange(false)}
                data-testid="merge-success-close-btn"
              >
                {t(
                  `查看保留客户 (${mergeResult.to_customer_no})`,
                  `View Surviving (${mergeResult.to_customer_no})`
                )}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmitMerge} className="space-y-5">
            {/* Merge Direction Selector */}
            <div className="space-y-2">
              <Label className="text-xs font-medium text-muted-foreground">
                {t('合并方向', 'Merge Direction')}
              </Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDirection('absorb_other')
                    setSubmitError(null)
                    setVersionConflict(false)
                  }}
                  data-testid="merge-dir-absorb"
                  className={
                    direction === 'absorb_other'
                      ? 'rounded-lg border border-[#0B0B0B] bg-[#0B0B0B] px-3.5 py-2.5 text-left text-xs text-white transition-colors cursor-pointer dark:border-primary dark:bg-primary dark:text-primary-foreground'
                      : 'rounded-lg border border-border bg-[#F7F6F3] px-3.5 py-2.5 text-left text-xs text-foreground hover:bg-accent transition-colors cursor-pointer dark:bg-muted/40'
                  }
                >
                  <div className="font-semibold">
                    {t('将另一客户合并进来', 'Merge another customer into current')}
                  </div>
                  <div
                    className={
                      direction === 'absorb_other'
                        ? 'mt-0.5 text-[11px] opacity-80'
                        : 'mt-0.5 text-[11px] text-muted-foreground'
                    }
                  >
                    {t(
                      `保留当前编号 ${currentProfile.customer_no}`,
                      `Keep ${currentProfile.customer_no} as surviving target`
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDirection('merge_into_other')
                    setSubmitError(null)
                    setVersionConflict(false)
                  }}
                  data-testid="merge-dir-into"
                  className={
                    direction === 'merge_into_other'
                      ? 'rounded-lg border border-[#0B0B0B] bg-[#0B0B0B] px-3.5 py-2.5 text-left text-xs text-white transition-colors cursor-pointer dark:border-primary dark:bg-primary dark:text-primary-foreground'
                      : 'rounded-lg border border-border bg-[#F7F6F3] px-3.5 py-2.5 text-left text-xs text-foreground hover:bg-accent transition-colors cursor-pointer dark:bg-muted/40'
                  }
                >
                  <div className="font-semibold">
                    {t('将当前客户合并到目标客户', 'Merge current customer into target')}
                  </div>
                  <div
                    className={
                      direction === 'merge_into_other'
                        ? 'mt-0.5 text-[11px] opacity-80'
                        : 'mt-0.5 text-[11px] text-muted-foreground'
                    }
                  >
                    {t(
                      `当前编号 ${currentProfile.customer_no} 将标记为已合并`,
                      `${currentProfile.customer_no} will become merged`
                    )}
                  </div>
                </button>
              </div>
            </div>

            {/* Counterpart Search Picker */}
            <div className="space-y-2">
              <Label className="text-xs font-medium text-muted-foreground">
                {direction === 'absorb_other'
                  ? t('选择要并入的活跃客户（源客户）', 'Select active source customer to merge in')
                  : t('选择最终保留的活跃客户（目标客户）', 'Select surviving active target customer')}
              </Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder={t(
                    '搜索客户号、CRM ID、邮箱、姓名或电话',
                    'Search customer no, CRM ID, email, name, or phone'
                  )}
                  className="pl-8 pr-8"
                  data-testid="merge-counterpart-search"
                />
                {searchTerm ? (
                  <button
                    type="button"
                    aria-label={t('清空搜索', 'Clear')}
                    onClick={() => setSearchTerm('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>

              {searchError ? (
                <div className="text-xs text-red-600 dark:text-red-400">{searchError}</div>
              ) : (
                <div className="max-h-40 overflow-y-auto rounded-lg border border-border bg-card divide-y divide-border">
                  {searching ? (
                    <div className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t('正在检索活跃客户...', 'Searching active customers...')}
                    </div>
                  ) : candidates.length === 0 ? (
                    <div className="px-3 py-3 text-xs text-muted-foreground">
                      {t('未找到其他可选活跃客户', 'No other active customers found')}
                    </div>
                  ) : (
                    candidates.map(item => {
                      const selected = counterpartNo === item.customer_no
                      return (
                        <button
                          key={item.customer_no}
                          type="button"
                          onClick={() => void loadCounterpartDetail(item.customer_no)}
                          data-testid={`merge-candidate-${item.customer_no}`}
                          className={
                            selected
                              ? 'flex w-full items-center justify-between gap-3 bg-[#F7F6F3] px-3 py-2 text-left text-xs dark:bg-muted/70 cursor-pointer'
                              : 'flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs hover:bg-muted/50 cursor-pointer'
                          }
                        >
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="font-mono font-semibold text-foreground">
                              {item.customer_no}
                            </span>
                            {item.crm_id ? (
                              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                                CRM: {item.crm_id}
                              </span>
                            ) : null}
                            {item.display_name ? (
                              <span className="truncate text-foreground">{item.display_name}</span>
                            ) : null}
                            {item.primary_email ? (
                              <span className="truncate font-mono text-[11px] text-muted-foreground">
                                {item.primary_email}
                              </span>
                            ) : null}
                          </div>
                          {selected ? (
                            <Badge variant="default" className="shrink-0">
                              {t('已选定', 'Selected')}
                            </Badge>
                          ) : (
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {t('选择', 'Select')}
                            </span>
                          )}
                        </button>
                      )
                    })
                  )}
                </div>
              )}

              {counterpartError ? (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="text-xs">{counterpartError}</AlertDescription>
                </Alert>
              ) : null}
            </div>

            {/* Side-by-Side Preview */}
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] items-stretch gap-3">
                {renderProfilePreviewCard('source', sourceProfile)}
                <div className="flex items-center justify-center py-1 md:py-0">
                  <div className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-[#F7F6F3] text-foreground dark:bg-muted">
                    <ArrowRight className="h-4 w-4 rotate-90 md:rotate-0" />
                  </div>
                </div>
                {renderProfilePreviewCard('target', targetProfile)}
              </div>

              {/* Server-Verified Merge Impact Summary */}
              {sourceProfile && targetProfile && precheck.canSubmit ? (
                previewLoading ? (
                  <div
                    className="flex items-center gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2 text-xs text-muted-foreground dark:border-border dark:bg-muted/40"
                    data-testid="merge-preview-loading"
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{t('正在核验合并影响...', 'Checking merge impact...')}</span>
                  </div>
                ) : previewError ? (
                  <Alert variant="destructive" data-testid="merge-preview-error">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>{t('合并预览未通过', 'Merge Preview Failed')}</AlertTitle>
                    <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span>{previewError}</span>
                      {previewVersionConflict ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={refreshingVersions}
                          onClick={() => void handleRefreshBothVersions()}
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${refreshingVersions ? 'animate-spin' : ''}`}
                          />
                          {t('刷新双方最新资料', 'Refresh Latest Profiles')}
                        </Button>
                      ) : null}
                    </AlertDescription>
                  </Alert>
                ) : serverPreview ? (
                  <div
                    className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 text-xs text-foreground tabular-nums dark:border-border dark:bg-muted/40"
                    data-testid="merge-preview-summary"
                  >
                    {t(
                      `保留 ${targetProfile.customer_no} · 将迁移 ${serverPreview.moved_identities_count} 个邮箱 · 影响 ${serverPreview.affected_accounts_count} 个登录账号 · CRM ID：${precheck.resultingCrmId || '—'}`,
                      `Keep ${targetProfile.customer_no} · Move ${serverPreview.moved_identities_count} email(s) · Affect ${serverPreview.affected_accounts_count} account(s) · CRM ID: ${precheck.resultingCrmId || '—'}`
                    )}
                  </div>
                ) : null
              ) : null}

              {/* Blocking Pre-check Error (CRM ID Conflict, Self Merge, Not Active) */}
              {precheck.blockingMessage ? (
                <Alert variant="destructive" data-testid="merge-precheck-blocking">
                  <ShieldAlert className="h-4 w-4" />
                  <AlertTitle>
                    {precheck.blockingCode === 'CRM_ID_CONFLICT'
                      ? t('CRM 编号冲突，禁止合并', 'CRM ID Conflict — Merge Blocked')
                      : t('当前条件无法执行合并', 'Merge Blocked')}
                  </AlertTitle>
                  <AlertDescription className="text-xs">
                    {precheck.blockingMessage}
                    {precheck.blockingCode === 'CRM_ID_CONFLICT' && sourceProfile && targetProfile ? (
                      <div className="mt-1 font-mono text-[11px]">
                        {sourceProfile.customer_no}: {sourceProfile.crm_id} ≠{' '}
                        {targetProfile.customer_no}: {targetProfile.crm_id}
                      </div>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}

              {/* Non-blocking Warnings */}
              {precheck.warnings.length > 0 ? (
                <Alert variant="warning" data-testid="merge-precheck-warnings">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('合并注意事项', 'Merge Notes')}</AlertTitle>
                  <AlertDescription className="mt-1 space-y-1 text-xs">
                    {precheck.warnings.map((msg, idx) => (
                      <div key={idx}>• {msg}</div>
                    ))}
                  </AlertDescription>
                </Alert>
              ) : null}
            </div>

            {/* Reason & Evidence */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="merge-reason" className="text-xs font-medium">
                  {t('合并原因', 'Merge Reason')} <span className="text-red-600">*</span>
                </Label>
                <Textarea
                  id="merge-reason"
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  maxLength={1000}
                  rows={2}
                  placeholder={t('填写合并原因', 'Enter merge reason')}
                  data-testid="merge-reason-input"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="merge-evidence" className="text-xs font-medium">
                  {t('凭证备注（可选）', 'Reference (Optional)')}
                </Label>
                <Input
                  id="merge-evidence"
                  value={evidenceRef}
                  onChange={e => setEvidenceRef(e.target.value)}
                  maxLength={500}
                  placeholder={t('工单号或备注', 'Ticket number or note')}
                  data-testid="merge-evidence-input"
                />
              </div>
            </div>

            {/* High-risk Confirmation Checkbox */}
            <label className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50/70 p-3 text-xs text-red-900 cursor-pointer dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
              <Checkbox
                checked={confirmed}
                onCheckedChange={checked => setConfirmed(checked === true)}
                className="mt-0.5"
                data-testid="merge-confirm-checkbox"
              />
              <span className="leading-relaxed">
                {t(
                  '确认合并后源客户编号将永久标记为已合并，双方账号需重新登录',
                  'I confirm that the source customer number will be permanently marked as merged and both accounts will need to sign in again.'
                )}
              </span>
            </label>

            {/* Server Submit Error */}
            {submitError ? (
              <Alert variant="destructive" data-testid="merge-submit-error">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{t('合并未完成', 'Merge Failed')}</AlertTitle>
                <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>{submitError}</span>
                  {versionConflict ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={refreshingVersions}
                      onClick={() => void handleRefreshBothVersions()}
                      data-testid="merge-refresh-versions-btn"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${refreshingVersions ? 'animate-spin' : ''}`}
                      />
                      {t('刷新双方最新资料', 'Refresh Latest Profiles')}
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={() => onOpenChange(false)}
              >
                {t('取消', 'Cancel')}
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={!canSubmit}
                data-testid="merge-submit-btn"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('正在合并...', 'Merging...')}
                  </>
                ) : (
                  <>
                    <GitMerge className="h-3.5 w-3.5" />
                    {t('确认合并', 'Confirm Merge')}
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
