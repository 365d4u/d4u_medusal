'use client'

import Link from 'next/link'
import { buildCustomerOrdersHref } from '@/lib/unified-orders-api'
import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  GitMerge,
  History,
  Loader2,
  Mail,
  MonitorSmartphone,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShoppingBag,
  Sparkles,
} from 'lucide-react'
import {
  customerProfilesApi,
  formatCustomerProfileError,
  isCustomerProfileVersionConflict,
  resolveCustomerMergeAccess,
  resolveCustomerProfilePreviewCustomerId,
  resolveStorefrontPreviewAccess,
  toStorefrontPreviewCustomerItem,
  translateCustomerProfileSource,
  translateCustomerProfileStatus,
  type AdminCustomerIdentity,
  type AdminCustomerMergeResponse,
  type AdminCustomerProfileDetail,
} from '@/lib/customer-profiles-api'
import { formatDateTime } from '@/lib/format'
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
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  CustomerProfileMergeDialog,
  type MergeDirection,
} from './customer-profile-merge-dialog'
import { identityStatusLabel } from './identity-status-label'
import { StorefrontOrdersDialog } from './storefront-orders-dialog'

interface CustomerProfileDetailSheetProps {
  customerNo: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelectCustomerNo: (customerNo: string) => void
  onProfileChanged: (detail?: AdminCustomerProfileDetail) => void
}

function profileStatusBadgeVariant(
  status: string
): 'success' | 'warning' | 'muted' {
  if (status === 'active') return 'success'
  if (status === 'hold') return 'warning'
  return 'muted'
}

function identityStatusBadgeVariant(
  status: string
): 'success' | 'info' | 'warning' | 'destructive' | 'muted' {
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

export function CustomerProfileDetailSheet({
  customerNo,
  open,
  onOpenChange,
  onSelectCustomerNo,
  onProfileChanged,
}: CustomerProfileDetailSheetProps) {
  const { locale, t } = useAdminI18n()
  const {
    session,
    permissions,
    transitionCapabilities,
    loading: sessionLoading,
    pendingAccess,
    error: sessionError,
  } = useStaffSession()

  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [profile, setProfile] = React.useState<AdminCustomerProfileDetail | null>(null)
  const [previewOpen, setPreviewOpen] = React.useState(false)

  // Inline profile edit state
  const [editingProfile, setEditingProfile] = React.useState(false)
  const [editDisplayName, setEditDisplayName] = React.useState('')
  const [editPhone, setEditPhone] = React.useState('')
  const [editContactChannel, setEditContactChannel] = React.useState('')
  const [savingProfile, setSavingProfile] = React.useState(false)
  const [editError, setEditError] = React.useState<string | null>(null)
  const [editVersionConflict, setEditVersionConflict] = React.useState(false)

  // Add identity state
  const [newEmail, setNewEmail] = React.useState('')
  const [setAsPrimary, setSetAsPrimary] = React.useState(false)
  const [addingIdentity, setAddingIdentity] = React.useState(false)
  const [addError, setAddError] = React.useState<string | null>(null)
  const [addVersionConflict, setAddVersionConflict] = React.useState(false)

  // Revoke identity confirmation state
  const [revokeTarget, setRevokeTarget] = React.useState<AdminCustomerIdentity | null>(null)
  const [revoking, setRevoking] = React.useState(false)
  const [revokeError, setRevokeError] = React.useState<string | null>(null)
  const [revokeVersionConflict, setRevokeVersionConflict] = React.useState(false)

  // Merge dialog state
  const [mergeOpen, setMergeOpen] = React.useState(false)
  const [mergeDirection, setMergeDirection] = React.useState<MergeDirection>('absorb_other')
  const [mergeTransitionNotice, setMergeTransitionNotice] = React.useState<string | null>(null)
  const pendingMergeTargetRef = React.useRef<string | null>(null)

  const abortRef = React.useRef<AbortController | null>(null)
  const reqSeqRef = React.useRef(0)

  const previewAccess = React.useMemo(
    () => resolveStorefrontPreviewAccess(permissions),
    [permissions]
  )
  const previewCustomerId = React.useMemo(
    () => resolveCustomerProfilePreviewCustomerId(profile),
    [profile]
  )
  const previewCustomerItem = React.useMemo(
    () => toStorefrontPreviewCustomerItem(profile),
    [profile]
  )
  const canOpenStorefrontPreview = previewAccess.canPreview && Boolean(previewCustomerId)

  const loadDetail = React.useCallback(async (): Promise<AdminCustomerProfileDetail | null> => {
    if (!customerNo) return null
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++reqSeqRef.current

    setLoading(true)
    setLoadError(null)
    try {
      const res = await customerProfilesApi.getDetail(customerNo, controller.signal)
      if (controller.signal.aborted || seq !== reqSeqRef.current) return null
      setProfile(res.profile)
      onProfileChanged(res.profile)
      return res.profile
    } catch (err) {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return null
      setLoadError(formatCustomerProfileError(err, locale))
      return null
    } finally {
      if (seq === reqSeqRef.current) setLoading(false)
    }
  }, [customerNo, locale, onProfileChanged])

  React.useEffect(() => {
    if (!open || !customerNo) return
    void loadDetail()
    return () => {
      abortRef.current?.abort()
    }
  }, [open, customerNo, loadDetail])

  const activeIdentitiesCount = React.useMemo(
    () => (profile ? profile.identities.filter(i => i.status === 'active').length : 0),
    [profile]
  )

  const isActiveEditable = profile?.status === 'active'
  const mergeAccess = React.useMemo(
    () =>
      resolveCustomerMergeAccess({
        session,
        permissions,
        transitionCapabilities,
        loading: sessionLoading,
        pendingAccess,
        error: sessionError,
        profileStatus: profile?.status ?? null,
      }),
    [
      session,
      permissions,
      transitionCapabilities,
      sessionLoading,
      pendingAccess,
      sessionError,
      profile?.status,
    ]
  )
  const canMergeCustomers = mergeAccess.canMerge

  React.useEffect(() => {
    setMergeTransitionNotice(null)
  }, [customerNo])

  React.useEffect(() => {
    if (canMergeCustomers) {
      setMergeTransitionNotice(null)
    } else if (mergeOpen) {
      setMergeOpen(false)
    }
  }, [canMergeCustomers, mergeOpen])
  const rootJumpTarget =
    profile &&
    ((profile.root_customer_no && profile.root_customer_no !== profile.customer_no
      ? profile.root_customer_no
      : null) ||
      profile.merged_into_customer_no)

  const startEditingProfile = () => {
    if (!profile || !isActiveEditable) return
    setEditDisplayName(profile.display_name || '')
    setEditPhone(profile.phone || '')
    setEditContactChannel(profile.contact_channel || '')
    setEditError(null)
    setEditVersionConflict(false)
    setEditingProfile(true)
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!profile || !isActiveEditable) return

    const nextDisplayName = editDisplayName.trim() || null
    const nextPhone = editPhone.trim() || null
    const nextContactChannel = editContactChannel.trim() || null

    const patch: {
      version: number
      display_name?: string | null
      phone?: string | null
      contact_channel?: string | null
    } = { version: profile.version }

    let hasChanges = false
    if (nextDisplayName !== (profile.display_name ?? null)) {
      patch.display_name = nextDisplayName
      hasChanges = true
    }
    if (nextPhone !== (profile.phone ?? null)) {
      patch.phone = nextPhone
      hasChanges = true
    }
    if (nextContactChannel !== (profile.contact_channel ?? null)) {
      patch.contact_channel = nextContactChannel
      hasChanges = true
    }

    if (!hasChanges) {
      setEditingProfile(false)
      return
    }

    setSavingProfile(true)
    setEditError(null)
    setEditVersionConflict(false)
    try {
      await customerProfilesApi.update(profile.customer_no, patch)
      toast.success(t('客户资料已更新', 'Customer profile updated'))
      setEditingProfile(false)
      await loadDetail()
      onProfileChanged()
    } catch (err) {
      setEditError(formatCustomerProfileError(err, locale))
      setEditVersionConflict(isCustomerProfileVersionConflict(err))
    } finally {
      setSavingProfile(false)
    }
  }

  const handleAddIdentity = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!profile || !isActiveEditable) return
    setAddingIdentity(true)
    setAddError(null)
    setAddVersionConflict(false)
    try {
      await customerProfilesApi.addIdentity(profile.customer_no, {
        email: newEmail,
        version: profile.version,
        is_primary: setAsPrimary || undefined,
      })
      toast.success(
        t(
          `已绑定邮箱：${newEmail.trim().toLowerCase()}`,
          `Bound email: ${newEmail.trim().toLowerCase()}`
        )
      )
      setNewEmail('')
      setSetAsPrimary(false)
      await loadDetail()
      onProfileChanged()
    } catch (err) {
      setAddError(formatCustomerProfileError(err, locale))
      setAddVersionConflict(isCustomerProfileVersionConflict(err))
    } finally {
      setAddingIdentity(false)
    }
  }

  const handleConfirmRevoke = async () => {
    if (!profile || !revokeTarget) return
    setRevoking(true)
    setRevokeError(null)
    setRevokeVersionConflict(false)
    try {
      await customerProfilesApi.revokeIdentity(
        profile.customer_no,
        revokeTarget.id,
        profile.version
      )
      toast.success(
        t(
          `已撤销邮箱：${revokeTarget.email_normalized}`,
          `Revoked email: ${revokeTarget.email_normalized}`
        )
      )
      setRevokeTarget(null)
      await loadDetail()
      onProfileChanged()
    } catch (err) {
      setRevokeError(formatCustomerProfileError(err, locale))
      setRevokeVersionConflict(isCustomerProfileVersionConflict(err))
    } finally {
      setRevoking(false)
    }
  }

  const handleMerged = (result: AdminCustomerMergeResponse) => {
    onProfileChanged()
    if (result.to_customer_no !== customerNo) {
      pendingMergeTargetRef.current = result.to_customer_no
    } else {
      void loadDetail()
    }
  }

  const openMergeDialog = (direction: MergeDirection) => {
    if (!canMergeCustomers) return
    setMergeTransitionNotice(null)
    setMergeDirection(direction)
    setMergeOpen(true)
  }

  const handleMergeTransitionDenied = React.useCallback((message: string) => {
    setMergeTransitionNotice(message)
  }, [])

  const handleMergeOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !canMergeCustomers) return
    setMergeOpen(nextOpen)
    if (!nextOpen && pendingMergeTargetRef.current) {
      const targetNo = pendingMergeTargetRef.current
      pendingMergeTargetRef.current = null
      onSelectCustomerNo(targetNo)
    }
  }

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="w-full sm:max-w-2xl p-0 bg-background"
          data-testid="customer-profile-detail-sheet"
        >
          <SheetHeader className="bg-background">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <SheetTitle className="flex items-center gap-2">
                  <span className="rounded-md bg-[#0B0B0B] px-2 py-0.5 font-mono text-sm font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                    {customerNo || '—'}
                  </span>
                  {profile ? (
                    <Badge variant={profileStatusBadgeVariant(profile.status)}>
                      {translateCustomerProfileStatus(profile.status, locale)}
                    </Badge>
                  ) : null}
                  {profile ? (
                    <span className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums">
                      v{profile.version}
                    </span>
                  ) : null}
                </SheetTitle>
              </div>
              <div className="flex items-center gap-2">
                {profile && canOpenStorefrontPreview ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    title={t('以客户视角查看前台', 'View storefront as customer')}
                    onClick={() => setPreviewOpen(true)}
                    data-testid="profile-detail-storefront-preview-btn"
                  >
                    <MonitorSmartphone className="h-3.5 w-3.5" />
                    {t('前台客户视角', 'Storefront View')}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loading}
                  onClick={() => void loadDetail()}
                  data-testid="profile-detail-refresh-btn"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  {t('刷新', 'Refresh')}
                </Button>
              </div>
            </div>
            <SheetDescription>
              {profile
                ? [profile.display_name, profile.primary_email].filter(Boolean).join(' · ') || '—'
                : t('客户详情', 'Customer detail')}
            </SheetDescription>
          </SheetHeader>

          <ScrollArea className="flex-1 h-[calc(100vh-88px)]">
            <div className="space-y-6 px-6 py-5">
              {loading && !profile ? (
                <div className="space-y-4">
                  <Skeleton className="h-24 w-full rounded-xl" />
                  <Skeleton className="h-32 w-full rounded-xl" />
                  <Skeleton className="h-44 w-full rounded-xl" />
                </div>
              ) : loadError ? (
                <Alert variant="destructive" data-testid="profile-detail-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('加载客户详情失败', 'Failed to Load Customer')}</AlertTitle>
                  <AlertDescription className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>{loadError}</span>
                    <Button type="button" size="sm" variant="outline" onClick={() => void loadDetail()}>
                      {t('重试', 'Retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : profile ? (
                <>
                  {/* Merged Redirect Banner */}
                  {rootJumpTarget ? (
                    <Alert variant="warning" data-testid="profile-merged-banner">
                      <ShieldAlert className="h-4 w-4" />
                      <AlertTitle>
                        {t(`已合并至 ${rootJumpTarget}`, `Merged into ${rootJumpTarget}`)}
                      </AlertTitle>
                      <AlertDescription className="mt-2 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <Button
                          type="button"
                          size="sm"
                          variant="default"
                          onClick={() => onSelectCustomerNo(rootJumpTarget)}
                          data-testid="jump-to-root-cus-btn"
                        >
                          <span>{t(`前往 ${rootJumpTarget}`, `Go to ${rootJumpTarget}`)}</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Button>
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  {/* Basic Profile Information & Inline Edit */}
                  <section className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 dark:border-border dark:bg-muted/30">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold text-foreground">
                        {t('基本资料', 'Profile')}
                      </h3>
                      {isActiveEditable && !editingProfile ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={startEditingProfile}
                          data-testid="profile-edit-btn"
                        >
                          <Pencil className="h-3 w-3" />
                          {t('编辑', 'Edit')}
                        </Button>
                      ) : null}
                    </div>

                    {editingProfile && isActiveEditable ? (
                      <form
                        onSubmit={handleSaveProfile}
                        className="space-y-3"
                        data-testid="profile-edit-form"
                      >
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div className="space-y-1">
                            <Label htmlFor="edit-display-name" className="text-[11px]">
                              {t('客户姓名', 'Name')}
                            </Label>
                            <Input
                              id="edit-display-name"
                              value={editDisplayName}
                              onChange={e => setEditDisplayName(e.target.value)}
                              maxLength={200}
                              placeholder={t('留空则清除', 'Empty to clear')}
                              className="h-8 bg-background text-xs"
                              data-testid="edit-display-name-input"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="edit-phone" className="text-[11px]">
                              {t('联系电话', 'Phone')}
                            </Label>
                            <Input
                              id="edit-phone"
                              value={editPhone}
                              onChange={e => setEditPhone(e.target.value)}
                              maxLength={64}
                              placeholder={t('留空则清除', 'Empty to clear')}
                              className="h-8 bg-background text-xs"
                              data-testid="edit-phone-input"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="edit-contact-channel" className="text-[11px]">
                              {t('联系渠道', 'Contact Channel')}
                            </Label>
                            <Input
                              id="edit-contact-channel"
                              value={editContactChannel}
                              onChange={e => setEditContactChannel(e.target.value)}
                              maxLength={128}
                              placeholder={t('留空则清除', 'Empty to clear')}
                              className="h-8 bg-background text-xs"
                              data-testid="edit-contact-channel-input"
                            />
                          </div>
                        </div>

                        {editError ? (
                          <Alert variant="destructive" data-testid="profile-edit-error">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span>{editError}</span>
                              {editVersionConflict ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setEditingProfile(false)
                                    void loadDetail()
                                  }}
                                >
                                  <RefreshCw className="h-3.5 w-3.5" />
                                  {t('刷新最新资料', 'Refresh')}
                                </Button>
                              ) : null}
                            </AlertDescription>
                          </Alert>
                        ) : null}

                        <div className="flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={savingProfile}
                            onClick={() => setEditingProfile(false)}
                          >
                            {t('取消', 'Cancel')}
                          </Button>
                          <Button
                            type="submit"
                            size="sm"
                            disabled={savingProfile}
                            className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                            data-testid="profile-edit-save-btn"
                          >
                            {savingProfile ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : null}
                            {t('保存', 'Save')}
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <div className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs sm:grid-cols-3">
                        <div>
                          <div className="text-[11px] text-muted-foreground">
                            {t('根客户号', 'Root Customer')}
                          </div>
                          <div className="mt-0.5 font-mono font-semibold text-foreground">
                            {profile.root_customer_no || profile.customer_no}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">CRM ID</div>
                          <div className="mt-0.5 font-mono font-medium text-foreground">
                            {profile.crm_id || '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">
                            {t('来源', 'Source')}
                          </div>
                          <div className="mt-0.5 font-medium text-foreground">
                            {translateCustomerProfileSource(profile.source, locale)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">
                            {t('客户姓名', 'Name')}
                          </div>
                          <div className="mt-0.5 font-medium text-foreground">
                            {profile.display_name || '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">
                            {t('联系电话', 'Phone')}
                          </div>
                          <div className="mt-0.5 tabular-nums text-foreground">
                            {profile.phone || '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">
                            {t('联系渠道', 'Contact Channel')}
                          </div>
                          <div className="mt-0.5 text-foreground">
                            {profile.contact_channel || '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">
                            {t('创建时间', 'Created At')}
                          </div>
                          <div className="mt-0.5 tabular-nums text-muted-foreground">
                            {formatDateTime(profile.created_at, locale)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">
                            {t('更新时间', 'Updated At')}
                          </div>
                          <div className="mt-0.5 tabular-nums text-muted-foreground">
                            {formatDateTime(profile.updated_at, locale)}
                          </div>
                        </div>
                      </div>
                    )}

                    {profile.merged_from_customer_nos.length > 0 ? (
                      <div className="mt-3.5 border-t border-[#E5E2DC] pt-3 dark:border-border">
                        <div className="mb-1.5 text-[11px] text-muted-foreground">
                          {t('已并入客户号', 'Merged From')}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {profile.merged_from_customer_nos.map(fromNo => (
                            <button
                              key={fromNo}
                              type="button"
                              onClick={() => onSelectCustomerNo(fromNo)}
                              data-testid={`merged-from-badge-${fromNo}`}
                              className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 font-mono text-[11px] font-medium text-foreground hover:bg-accent cursor-pointer"
                            >
                              {fromNo}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </section>

                  {/* Order Stats (Independent, Permission-Gated, Never Summed) */}
                  <section className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {t('关联订单', 'Linked Orders')}
                      </h3>
                      {permissions.canAccessUnifiedOrders &&
                      profile.order_count !== null &&
                      profile.order_count !== undefined ? (
                        <Link
                          href={buildCustomerOrdersHref(profile.customer_no)}
                          data-testid="profile-detail-orders-link-btn"
                          className={
                            profile.order_count > 0
                              ? 'inline-flex items-center gap-1.5 rounded-md border border-[#0B0B0B]/20 bg-[#F7F6F3] px-2.5 py-1 text-xs font-semibold tabular-nums text-[#0B0B0B] transition-colors hover:border-[#0B0B0B] hover:bg-[#0B0B0B] hover:text-white cursor-pointer dark:border-border dark:bg-muted dark:text-foreground dark:hover:bg-primary dark:hover:text-primary-foreground'
                              : 'inline-flex items-center gap-1.5 rounded-md border border-[#E5E2DC] bg-background px-2.5 py-1 text-xs font-medium tabular-nums text-muted-foreground transition-colors hover:border-[#0B0B0B]/40 hover:bg-[#F7F6F3] hover:text-foreground cursor-pointer dark:border-border dark:hover:bg-muted'
                          }
                        >
                          <span>{t('产品订单', 'Product Orders')}</span>
                          <span className="font-mono">{profile.order_count}</span>
                          <ArrowUpRight className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                        </Link>
                      ) : null}
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {([
                        { mode: 'bespoke', label: t('定制单', 'Bespoke Orders'), Icon: Sparkles,
                          count: profile.order_stats.flow_count, testId: 'order-stats-flow' },
                        { mode: 'standard', label: t('标品单', 'Standard Orders'), Icon: ShoppingBag,
                          count: profile.order_stats.native_count, testId: 'order-stats-native' },
                      ] as const).map(({ mode, label, Icon, count, testId }) => {
                        const card = (
                          <>
                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                              <Icon className="h-3.5 w-3.5" />
                              {label}
                            </div>
                            <div className="mt-1.5 text-xl font-semibold tabular-nums text-foreground">
                              {permissions.canAccessUnifiedOrders ? count ?? '—' : '—'}
                            </div>
                          </>
                        )
                        const style = 'rounded-xl border border-[#E5E2DC] bg-white p-3.5 dark:border-border dark:bg-card'
                        return permissions.canAccessUnifiedOrders && count != null ? (
                          <Link
                            key={mode}
                            href={buildCustomerOrdersHref(profile.customer_no, mode)}
                            className={style + ' transition-colors hover:border-foreground'}
                            data-testid={testId}
                          >
                            {card}
                          </Link>
                        ) : (
                          <div key={mode} className={style} data-testid={testId}>{card}</div>
                        )
                      })}
                    </div>
                  </section>

                  <Separator />

                  {/* Multi-Email Identities Section */}
                  <section className="space-y-3.5" data-testid="identities-section">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Mail className="h-4 w-4 text-foreground" />
                        <h3 className="text-sm font-semibold text-foreground">
                          {t('关联邮箱', 'Emails')}
                        </h3>
                        <Badge variant="muted" className="tabular-nums">
                          {activeIdentitiesCount}/{profile.identities.length}
                        </Badge>
                      </div>
                    </div>

                    {profile.identities.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
                        {t('暂无邮箱', 'No emails')}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {profile.identities.map(identity => {
                          const canRevoke =
                            isActiveEditable &&
                            identity.customer_no === profile.customer_no &&
                            identity.status !== 'revoked'
                          return (
                            <div
                              key={identity.id}
                              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5"
                              data-testid={`identity-row-${identity.id}`}
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono text-xs font-medium text-foreground break-all">
                                    {identity.email_normalized}
                                  </span>
                                  {identity.is_primary ? (
                                    <Badge
                                      variant="default"
                                      className="bg-[#0B0B0B] text-white text-[10px] px-2 py-0 dark:bg-primary dark:text-primary-foreground"
                                    >
                                      {t('主邮箱', 'Primary')}
                                    </Badge>
                                  ) : null}
                                  <Badge
                                    variant={identityStatusBadgeVariant(identity.status)}
                                    className="flex-wrap text-[10px] px-2 py-0"
                                  >
                                    {identityStatusLabel(identity, locale, onSelectCustomerNo)}
                                  </Badge>
                                  {identity.customer_no !== profile.customer_no ? (
                                    <Badge variant="outline" className="font-mono text-[10px] px-1.5 py-0">
                                      {identity.customer_no}
                                    </Badge>
                                  ) : null}
                                </div>
                                {identity.verified_at ? (
                                  <div className="text-[11px] text-muted-foreground tabular-nums">
                                    {t('已验证 ', 'Verified ')}
                                    {formatDateTime(identity.verified_at, locale)}
                                  </div>
                                ) : null}
                              </div>

                              {canRevoke ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/40"
                                  onClick={() => {
                                    setRevokeTarget(identity)
                                    setRevokeError(null)
                                    setRevokeVersionConflict(false)
                                  }}
                                  data-testid={`revoke-identity-btn-${identity.id}`}
                                >
                                  <Ban className="h-3.5 w-3.5" />
                                  {t('撤销', 'Revoke')}
                                </Button>
                              ) : null}
                            </div>
                          )
                        })}
                      </div>
                    )}

                    {/* Add New Email Form */}
                    {isActiveEditable ? (
                      <form
                        onSubmit={handleAddIdentity}
                        className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 space-y-3 dark:border-border dark:bg-muted/30"
                        data-testid="add-identity-form"
                      >
                        <div className="text-xs font-semibold text-foreground">
                          {t('绑定新邮箱', 'Bind Email')}
                        </div>
                        <div className="flex flex-col gap-2.5 sm:flex-row">
                          <Input
                            type="email"
                            value={newEmail}
                            onChange={e => setNewEmail(e.target.value)}
                            placeholder={t('输入邮箱地址', 'Email address')}
                            maxLength={254}
                            required
                            className="flex-1 bg-background"
                            data-testid="add-identity-email-input"
                          />
                          <Button
                            type="submit"
                            size="sm"
                            disabled={addingIdentity || !newEmail.trim()}
                            className="h-9 bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                            data-testid="add-identity-submit-btn"
                          >
                            {addingIdentity ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" />
                            )}
                            {t('绑定', 'Bind')}
                          </Button>
                        </div>

                        <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                          <Checkbox
                            checked={setAsPrimary}
                            onCheckedChange={checked => setSetAsPrimary(checked === true)}
                            data-testid="add-identity-primary-checkbox"
                          />
                          <span>{t('设为主邮箱', 'Set as primary')}</span>
                        </label>

                        {addError ? (
                          <Alert variant="destructive" data-testid="add-identity-error">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span>{addError}</span>
                              {addVersionConflict ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => void loadDetail()}
                                >
                                  <RefreshCw className="h-3.5 w-3.5" />
                                  {t('刷新最新资料', 'Refresh')}
                                </Button>
                              ) : null}
                            </AlertDescription>
                          </Alert>
                        ) : null}
                      </form>
                    ) : null}
                  </section>

                  {/* Customer Merge Actions (Active Profiles + Transition Mutations Enabled Only) */}
                  {canMergeCustomers ? (
                    <>
                      <Separator />
                      <section
                        className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 space-y-3 dark:border-border dark:bg-muted/30"
                        data-testid="merge-action-section"
                      >
                        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                          <GitMerge className="h-4 w-4" />
                          {t('合并客户', 'Merge Customer')}
                        </h3>
                        <div className="flex flex-wrap gap-2">
                          {mergeAccess.canAbsorbOther ? (
                            <Button
                              type="button"
                              size="sm"
                              className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                              onClick={() => openMergeDialog('absorb_other')}
                              data-testid="open-merge-absorb-btn"
                            >
                              <GitMerge className="h-3.5 w-3.5" />
                              {t('合并其他客户进来', 'Merge Another In')}
                            </Button>
                          ) : null}
                          {mergeAccess.canMergeIntoOther ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => openMergeDialog('merge_into_other')}
                              data-testid="open-merge-into-btn"
                            >
                              <ArrowRight className="h-3.5 w-3.5" />
                              {t('合并到其他客户', 'Merge Into Another')}
                            </Button>
                          ) : null}
                        </div>
                      </section>
                    </>
                  ) : mergeTransitionNotice ? (
                    <>
                      <Separator />
                      <Alert variant="warning" data-testid="merge-transition-denied-notice">
                        <ShieldAlert className="h-4 w-4" />
                        <AlertTitle>
                          {t('暂不支持在此合并客户', 'Customer Merge Unavailable')}
                        </AlertTitle>
                        <AlertDescription className="text-xs">
                          {mergeTransitionNotice}
                        </AlertDescription>
                      </Alert>
                    </>
                  ) : null}

                  <Separator />

                  {/* Historical Merge Audit Logs */}
                  <section className="space-y-3" data-testid="merge-logs-section">
                    <div className="flex items-center gap-2">
                      <History className="h-4 w-4 text-foreground" />
                      <h3 className="text-sm font-semibold text-foreground">
                        {t('合并记录', 'Merge History')}
                      </h3>
                      <Badge variant="muted" className="tabular-nums">
                        {profile.merge_logs.length}
                      </Badge>
                    </div>

                    {profile.merge_logs.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
                        {t('暂无记录', 'No records')}
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {profile.merge_logs.map(log => (
                          <div
                            key={log.id}
                            className="rounded-xl border border-border bg-card p-3.5 space-y-2 text-xs"
                            data-testid={`merge-log-${log.id}`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5 font-mono">
                                <button
                                  type="button"
                                  onClick={() => onSelectCustomerNo(log.from_customer_no)}
                                  className="rounded border border-border bg-muted px-2 py-0.5 font-medium text-foreground hover:bg-accent cursor-pointer"
                                >
                                  {log.from_customer_no}
                                </button>
                                <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                                <button
                                  type="button"
                                  onClick={() => onSelectCustomerNo(log.to_customer_no)}
                                  className="rounded bg-[#0B0B0B] px-2 py-0.5 font-medium text-white hover:opacity-90 cursor-pointer dark:bg-primary dark:text-primary-foreground"
                                >
                                  {log.to_customer_no}
                                </button>
                                <Badge variant="success" className="text-[10px]">
                                  <CheckCircle2 className="h-3 w-3" />
                                  {t(
                                    `迁移 ${log.moved_identities_count} 个邮箱`,
                                    `${log.moved_identities_count} email(s) moved`
                                  )}
                                </Badge>
                              </div>
                              <span className="tabular-nums text-[11px] text-muted-foreground">
                                {formatDateTime(log.created_at, locale)}
                              </span>
                            </div>

                            <div className="text-foreground leading-relaxed">
                              <span className="text-muted-foreground">
                                {t('合并原因：', 'Reason: ')}
                              </span>
                              {log.reason}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                              <span>
                                {t('操作人：', 'Operator: ')}
                                <span className="font-mono text-foreground">{log.actor_id}</span>
                              </span>
                              {log.evidence_ref ? (
                                <span>
                                  {t('凭证备注：', 'Reference: ')}
                                  <span className="text-foreground">{log.evidence_ref}</span>
                                </span>
                              ) : null}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              ) : null}
            </div>
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {/* Secondary Confirmation Dialog for Revoking an Email Identity */}
      <Dialog
        open={Boolean(revokeTarget)}
        onOpenChange={nextOpen => {
          if (!nextOpen && !revoking) {
            setRevokeTarget(null)
            setRevokeError(null)
            setRevokeVersionConflict(false)
          }
        }}
      >
        <DialogContent
          className="max-w-md bg-background border-[#E5E2DC] dark:border-border"
          data-testid="revoke-identity-dialog"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600 dark:text-red-400">
              <Ban className="h-4 w-4" />
              {t('确认撤销邮箱', 'Confirm Revoke')}
            </DialogTitle>
            <DialogDescription>
              {t(
                '撤销后该邮箱将失效，关联账号的登录会话会立即退出，且不可通过再次绑定恢复。',
                'This email will lose access, linked sign-in sessions will be invalidated immediately, and it cannot be re-bound.'
              )}
            </DialogDescription>
          </DialogHeader>

          {revokeTarget ? (
            <div className="rounded-lg border border-border bg-[#F7F6F3] p-3 text-xs space-y-1 dark:bg-muted/40">
              <div className="text-muted-foreground">{t('待撤销邮箱', 'Email to Revoke')}</div>
              <div className="font-mono font-semibold text-foreground break-all">
                {revokeTarget.email_normalized}
              </div>
              {revokeTarget.is_primary ? (
                <div className="pt-1 text-amber-700 dark:text-amber-400">
                  {t(
                    '提示：该邮箱当前为主邮箱，撤销后系统将自动递补其他正常邮箱为主邮箱。',
                    'Note: This is currently the primary email; another active email will be promoted automatically if available.'
                  )}
                </div>
              ) : null}
            </div>
          ) : null}

          {revokeError ? (
            <Alert variant="destructive" data-testid="revoke-identity-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{revokeError}</span>
                {revokeVersionConflict ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setRevokeTarget(null)
                      void loadDetail()
                    }}
                  >
                    {t('刷新最新资料', 'Refresh')}
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={revoking}
              onClick={() => setRevokeTarget(null)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revoking}
              onClick={() => void handleConfirmRevoke()}
              data-testid="revoke-identity-confirm-btn"
            >
              {revoking ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t('撤销中...', 'Revoking...')}
                </>
              ) : (
                t('确认撤销', 'Confirm Revoke')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Merge Dialog (Keyed by profile.customer_no + open to guarantee clean isolation) */}
      {profile && canMergeCustomers ? (
        <CustomerProfileMergeDialog
          key={`${profile.customer_no}-${mergeOpen ? 'open' : 'closed'}`}
          open={mergeOpen}
          onOpenChange={handleMergeOpenChange}
          currentProfile={profile}
          initialDirection={mergeDirection}
          onMerged={handleMerged}
          onRefreshCurrentProfile={loadDetail}
          onTransitionDenied={handleMergeTransitionDenied}
        />
      ) : null}

      {/* Storefront Customer View Dialog (Keyed by customer ID + profile version to re-issue on version change) */}
      <StorefrontOrdersDialog
        key={`${previewCustomerItem?.id || 'detail-preview-none'}-v${profile?.version ?? 0}`}
        customer={previewCustomerItem}
        authorizedOrderKinds={previewAccess.authorizedOrderKinds}
        allowedStudioOrders={previewAccess.allowedStudioOrders}
        allowedChatHistory={previewAccess.allowedChatHistory}
        open={previewOpen}
        onOpenChange={setPreviewOpen}
      />
    </>
  )
}
