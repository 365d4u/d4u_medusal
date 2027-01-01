'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  Headset,
  Info,
  LayoutPanelTop,
  Lock,
  Mail,
  MessageSquare,
  Phone,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { canWriteContactChannels } from '@/lib/permissions'
import { useStaffSession } from '@/lib/session-context'
import {
  CONTACT_DIRECT_CHANNEL_IDS,
  CONTACT_DISPLAY_MAX,
  CONTACT_PUBLIC_LABEL_MAX,
  CONTACT_SOCIAL_NETWORKS,
  CONTACT_SUPPORT_LIMITS,
  CONTACT_SURFACE_CHANNELS,
  areContactChannelsDraftsEqual,
  contactChannelsApi,
  contactSocialUrl,
  countActiveDirectChannels,
  createDraftFromSettings,
  formatContactPhoneDisplay,
  formatContactTimestamp,
  formatContactChannelsError,
  getContactChannelLabel,
  getContactSurfaceMeta,
  getSocialNetworkLabel,
  getSocialPlaceholder,
  isChannelGloballyActive,
  isContactChannelsAdoptionBlockedError,
  isContactChannelsConfigChangedError,
  isContactChannelsInvalidStoredError,
  isContactChannelsNetworkError,
  moveSurfaceChannel,
  normalizeContactPhone,
  toggleSurfaceChannel,
  validateContactChannelsDraft,
  type AdminContactChannelsResponse,
  type ContactChannelsDraft,
  type ContactSurface,
} from '@/lib/contact-channels-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ContactNumberPoolEditor } from './contact-number-pool-editor'

type LoadStatus = 'loading' | 'loaded' | 'error'

const SURFACE_ORDER: readonly ContactSurface[] = [
  'quick',
  'header',
  'footer_social',
  'contact',
  'custom365d',
]

export function ContactChannelsPanel() {
  const { locale, t } = useAdminI18n()
  const localeRef = React.useRef(locale)
  localeRef.current = locale
  const { session, permissions } = useStaffSession()

  const canWrite = canWriteContactChannels(session)

  const [loadStatus, setLoadStatus] = React.useState<LoadStatus>('loading')
  const [loadErrorObj, setLoadErrorObj] = React.useState<unknown>(null)
  const [serverRecord, setServerRecord] = React.useState<AdminContactChannelsResponse | null>(null)
  const [baselineDraft, setBaselineDraft] = React.useState<ContactChannelsDraft | null>(null)
  const [draft, setDraft] = React.useState<ContactChannelsDraft | null>(null)

  const [saving, setSaving] = React.useState(false)
  const [reloading, setReloading] = React.useState(false)
  const [saveErrorObj, setSaveErrorObj] = React.useState<unknown>(null)
  const [conflictState, setConflictState] = React.useState<{
    message: string
    serverRevision: string | null
  } | null>(null)
  const [attemptedSubmit, setAttemptedSubmit] = React.useState(false)

  const loadSeqRef = React.useRef(0)
  const hashScrolledRef = React.useRef(false)

  const loadSettings = React.useCallback(async (mode: 'initial' | 'reload' = 'initial') => {
    const seq = ++loadSeqRef.current
    if (mode === 'initial') {
      setLoadStatus('loading')
    } else {
      setReloading(true)
    }
    setLoadErrorObj(null)
    try {
      const res = await contactChannelsApi.get()
      if (seq !== loadSeqRef.current) return
      const nextDraft = createDraftFromSettings(res.value)
      setServerRecord(res)
      setBaselineDraft(structuredClone(nextDraft))
      setDraft(nextDraft)
      setConflictState(null)
      setSaveErrorObj(null)
      setAttemptedSubmit(false)
      setLoadStatus('loaded')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      if (mode === 'initial') {
        setLoadErrorObj(err)
        setLoadStatus('error')
      } else {
        setSaveErrorObj(err)
        toast.error(formatContactChannelsError(err, localeRef.current))
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setReloading(false)
      }
    }
  }, [])

  React.useEffect(() => {
    void loadSettings('initial')
  }, [loadSettings])

  // Smooth-scroll to hash target (#live-chat, #sms, #whatsapp, #direct-social, #surfaces-hours) once loaded
  React.useEffect(() => {
    if (loadStatus !== 'loaded' || hashScrolledRef.current || typeof window === 'undefined') return
    const rawHash = window.location.hash.replace(/^#/, '')
    if (!rawHash) return
    const target = document.getElementById(rawHash)
    if (target) {
      hashScrolledRef.current = true
      target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [loadStatus])

  const isDirty = React.useMemo(() => {
    if (!draft || !baselineDraft) return false
    return !areContactChannelsDraftsEqual(draft, baselineDraft)
  }, [draft, baselineDraft])

  // Warn before closing tab with unsaved changes
  React.useEffect(() => {
    if (!isDirty || typeof window === 'undefined') return
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [isDirty])

  const validation = React.useMemo(() => {
    if (!draft) return null
    return validateContactChannelsDraft(draft, locale)
  }, [draft, locale])

  const activeDirectCount = React.useMemo(
    () => (draft ? countActiveDirectChannels(draft) : 0),
    [draft]
  )

  const adoptionWarning = serverRecord?.adoption_warning ?? null
  const controlsDisabled = !canWrite || saving || reloading || Boolean(adoptionWarning)
  const canSubmit =
    canWrite &&
    loadStatus === 'loaded' &&
    Boolean(serverRecord) &&
    Boolean(draft) &&
    isDirty &&
    !saving &&
    !reloading &&
    !adoptionWarning &&
    !conflictState

  const handleDiscard = () => {
    if (!baselineDraft || saving) return
    setDraft(structuredClone(baselineDraft))
    setSaveErrorObj(null)
    setConflictState(null)
    setAttemptedSubmit(false)
    toast.info(t('已放弃未保存修改', 'Discarded unsaved changes'))
  }

  const handleSave = async () => {
    if (!canWrite || !serverRecord || !draft || saving || reloading || adoptionWarning || conflictState) {
      return
    }
    setAttemptedSubmit(true)
    setSaveErrorObj(null)

    const checked = validateContactChannelsDraft(draft, localeRef.current)
    if (!checked.ok) {
      toast.error(checked.firstError)
      return
    }

    setSaving(true)
    try {
      const saved = await contactChannelsApi.save({
        revision: serverRecord.version,
        value: checked.normalized,
      })
      const nextDraft = createDraftFromSettings(saved.value)
      setServerRecord(saved)
      setBaselineDraft(structuredClone(nextDraft))
      setDraft(nextDraft)
      setConflictState(null)
      setSaveErrorObj(null)
      setAttemptedSubmit(false)
      toast.success(
        t(
          '联系渠道配置已保存发布，活跃页面约 60 秒内生效。',
          'Contact channels saved and published. Active storefront pages update within ~60s.'
        )
      )
    } catch (err) {
      if (isContactChannelsConfigChangedError(err)) {
        // CRITICAL: Preserve the user's draft on 409 CONFIG_CHANGED — never overwrite silently!
        setConflictState({
          message: formatContactChannelsError(err, localeRef.current),
          serverRevision: err.serverRevision,
        })
        setSaveErrorObj(null)
      } else {
        setSaveErrorObj(err)
      }
    } finally {
      setSaving(false)
    }
  }

  if (loadStatus === 'loading') {
    return (
      <div className="space-y-4" data-testid="contact-channels-loading">
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    )
  }

  if (loadStatus === 'error' || !serverRecord || !draft || !baselineDraft || !validation) {
    const isCorrupt503 = isContactChannelsInvalidStoredError(loadErrorObj)
    return (
      <Card
        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="contact-channels-load-error"
      >
        <CardContent className="pt-6 space-y-4">
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>
              {isCorrupt503
                ? t('联系渠道权威配置损坏（503）', 'Stored Contact Channels Invalid (503)')
                : t('联系渠道配置加载失败', 'Failed to Load Contact Channels')}
            </AlertTitle>
            <AlertDescription className="text-xs leading-relaxed">
              {formatContactChannelsError(loadErrorObj, locale)}
            </AlertDescription>
          </Alert>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void loadSettings('initial')}
            data-testid="contact-channels-retry-btn"
            className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t('重试加载', 'Retry')}
          </Button>
        </CardContent>
      </Card>
    )
  }

  const normalizedPhonePreview = normalizeContactPhone(draft.phone.phone)
  const autoPhoneDisplay = normalizedPhonePreview
    ? formatContactPhoneDisplay(normalizedPhonePreview)
    : ''

  return (
    <div
      className="space-y-5 rounded-2xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 sm:p-6 dark:border-zinc-800 dark:bg-zinc-900/60"
      data-testid="contact-channels-panel"
    >
      {/* Header & Status Summary Bar */}
      <Card
        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="contact-channels-summary-bar"
      >
        <CardContent className="pt-5 pb-5 space-y-4">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="space-y-2 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Headset className="h-5 w-5 shrink-0 text-[#0B0B0B] dark:text-zinc-100" />
                <h1 className="text-lg font-semibold tracking-tight text-[#0B0B0B] dark:text-zinc-100">
                  {t('联系渠道统一管理', 'Unified Contact Channels')}
                </h1>
                <Badge
                  variant={isDirty ? 'warning' : 'success'}
                  data-testid="contact-channels-draft-badge"
                >
                  {isDirty ? t('有未保存草稿', 'Unsaved Draft') : t('已保存', 'Saved')}
                </Badge>
                <Badge
                  variant={serverRecord.source === 'contact_channels' ? 'default' : 'outline'}
                  data-testid="contact-channels-source-badge"
                >
                  {serverRecord.source === 'contact_channels'
                    ? t('独立配置生效中', 'Active Contact Hub')
                    : t('继承自站点设置', 'Inherited from Store')}
                </Badge>
                {!canWrite && (
                  <Badge variant="muted" data-testid="contact-channels-readonly-badge">
                    <Lock className="h-3 w-3" />
                    {t('只读查看', 'Read-Only')}
                  </Badge>
                )}
              </div>

              {/* Metrics & Timestamps */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5" data-testid="contact-channels-direct-count">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="tabular-nums">
                    {t(
                      `当前启用直连渠道：${activeDirectCount} / ${CONTACT_DIRECT_CHANNEL_IDS.length}`,
                      `Active direct channels: ${activeDirectCount} / ${CONTACT_DIRECT_CHANNEL_IDS.length}`
                    )}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5" data-testid="contact-channels-updated-at">
                  <Clock className="h-3.5 w-3.5" />
                  <span>
                    {t('最近保存：', 'Last saved: ')}
                    {formatContactTimestamp(serverRecord.updated_at, locale)}
                  </span>
                </span>
              </div>

              {/* Propagation Note */}
              <p
                className="text-xs text-muted-foreground"
                data-testid="contact-channels-propagation-note"
              >
                {t(
                  '保存后活跃页面约 60 秒内生效，无需重新部署。',
                  'Active storefront pages update within ~60s with zero redeploy.'
                )}
              </p>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={saving || reloading}
                onClick={() => void loadSettings('reload')}
                data-testid="contact-channels-reload-btn"
                className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {reloading ? t('刷新中...', 'Reloading...') : t('刷新', 'Reload')}
              </Button>

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canWrite || !isDirty || saving || reloading}
                onClick={handleDiscard}
                data-testid="contact-channels-discard-btn"
                className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('放弃修改', 'Discard')}
              </Button>

              <Button
                type="button"
                size="sm"
                disabled={!canSubmit}
                onClick={() => void handleSave()}
                data-testid="contact-channels-save-btn"
                className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-zinc-100 dark:text-[#0B0B0B] dark:hover:bg-zinc-200"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? t('保存发布中...', 'Publishing...') : t('保存并发布', 'Save & Publish')}
              </Button>
            </div>
          </div>

          {/* Section Quick Anchor Links */}
          <div className="flex flex-wrap items-center gap-1.5 border-t border-[#E5E2DC] pt-3 dark:border-zinc-800">
            {(
              [
                { id: 'live-chat', zh: 'Crisp 在线聊天', en: 'Crisp Live Chat' },
                { id: 'sms', zh: 'iMessage / SMS', en: 'iMessage / SMS' },
                { id: 'whatsapp', zh: 'WhatsApp', en: 'WhatsApp' },
                { id: 'direct-social', zh: '电话、邮箱与社媒', en: 'Phone, Email & Social' },
                { id: 'surfaces-hours', zh: '展示位置与服务时间', en: 'Surfaces & Hours' },
              ] as const
            ).map(item => (
              <a
                key={item.id}
                href={`#${item.id}`}
                className="rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-2.5 py-1 text-xs font-medium text-[#0B0B0B] transition-colors hover:bg-[#E5E2DC]/70 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {t(item.zh, item.en)}
              </a>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Read-Only Banner for store-settings-only Staff */}
      {!canWrite && (
        <Alert variant="warning" data-testid="contact-channels-readonly-alert">
          <Lock className="h-4 w-4" />
          <AlertTitle>{t('当前为只读预览模式', 'Read-Only Access Mode')}</AlertTitle>
          <AlertDescription className="text-xs leading-relaxed">
            {t(
              '您拥有「店铺设置」只读权限，可查看所有联系渠道配置；如需编辑或发布变更，请联系超级管理员为您授予「编辑联系渠道（contact-channels-edit）」权限。',
              'You have read-only access via Store Settings. Ask a Super Admin to grant the "Edit Contact Channels" (contact-channels-edit) permission to make and publish changes.'
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Adoption Warning Banner (blocks saving safely until repaired) */}
      {adoptionWarning && (
        <Alert variant="destructive" data-testid="contact-channels-adoption-warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>
            {t(
              '检测到原站点联系配置异常，已安全锁定保存',
              'Legacy Store Contact Data Needs Repair — Saving Blocked'
            )}
          </AlertTitle>
          <AlertDescription className="text-xs leading-relaxed space-y-1">
            <p>{adoptionWarning}</p>
            <p>
              {t(
                '为防止覆盖损坏或冲突的历史数据，系统已禁止首次采纳发布。请先修复原站点记录后点击「刷新」重试。',
                'First-time adoption is blocked to prevent overwriting conflicting or malformed legacy data. Repair the legacy homepage record first, then click Reload.'
              )}
            </p>
          </AlertDescription>
        </Alert>
      )}

      {/* 409 CONFIG_CHANGED Conflict Banner (preserves draft + one-click Reload Latest) */}
      {conflictState && (
        <Alert variant="warning" data-testid="contact-channels-conflict-banner">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <AlertTitle>
                {t('配置版本冲突（409 CONFIG_CHANGED）', 'Configuration Conflict (409 CONFIG_CHANGED)')}
              </AlertTitle>
              <AlertDescription className="text-xs leading-relaxed">
                {conflictState.message}
              </AlertDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={reloading}
              onClick={() => void loadSettings('reload')}
              data-testid="contact-channels-conflict-reload-btn"
              className="shrink-0 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重新加载最新配置', 'Reload Latest')}
            </Button>
          </div>
        </Alert>
      )}

      {/* Save / Network / Adoption / 503 Error Banner */}
      {saveErrorObj !== null && (
        <Alert variant="destructive" data-testid="contact-channels-save-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <AlertTitle>
                {isContactChannelsAdoptionBlockedError(saveErrorObj)
                  ? t('无法采纳原站点配置（409 ADOPTION_BLOCKED）', 'Adoption Blocked (409 ADOPTION_BLOCKED)')
                  : isContactChannelsInvalidStoredError(saveErrorObj)
                    ? t('权威配置损坏（503 INVALID_CONTACT_CHANNELS）', 'Invalid Stored Config (503)')
                    : isContactChannelsNetworkError(saveErrorObj)
                      ? t('网络连接中断，请先刷新核对状态', 'Network Error — Reload & Verify Before Retrying')
                      : t('保存失败', 'Save Failed')}
              </AlertTitle>
              <AlertDescription className="text-xs leading-relaxed">
                {formatContactChannelsError(saveErrorObj, locale)}
              </AlertDescription>
            </div>
            {(isContactChannelsNetworkError(saveErrorObj) ||
              isContactChannelsAdoptionBlockedError(saveErrorObj)) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={reloading}
                onClick={() => void loadSettings('reload')}
                className="shrink-0 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t('刷新核对', 'Reload & Verify')}
              </Button>
            )}
          </div>
        </Alert>
      )}

      {/* Inline Client Validation Summary (shown on submit attempt or critical guardrail breach) */}
      {!validation.ok && (attemptedSubmit || validation.errors.surfaces.contact || validation.errors.sms.poolMaster || validation.errors.whatsapp.poolMaster) && (
        <Alert variant="destructive" data-testid="contact-channels-validation-summary">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>
            {t(
              `请先修正 ${validation.errorCount} 项配置错误后再发布`,
              `Fix ${validation.errorCount} validation error(s) before publishing`
            )}
          </AlertTitle>
          <AlertDescription className="text-xs leading-relaxed">
            {validation.firstError}
          </AlertDescription>
        </Alert>
      )}

      {/* Read-Only Protected Boundaries Info Banner */}
      <div
        className="flex flex-col gap-2 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] px-4 py-3 text-xs text-muted-foreground sm:flex-row sm:items-start sm:justify-between dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="contact-channels-protected-boundary-banner"
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#0B0B0B] dark:text-zinc-200" />
          <div className="space-y-1 leading-relaxed">
            <div className="font-semibold text-[#0B0B0B] dark:text-zinc-100">
              {t('合规与交易安全边界（独立锁定，不受本页开关影响）', 'Protected Legal, Compliance & Payment Boundaries (Always Locked)')}
            </div>
            <p>
              {t(
                '法律与政策页面邮箱（条款、隐私、退换货、物流与知识产权）、/sms-consent 10DLC 短信合规披露、历史 @custom365d 品牌迁移声明及 /pay/* 支付恢复帮助邮箱均由代码独立锁定，关闭或调整此处运营联系渠道不会影响上述合规与交易链路。',
                'Legal & policy emails (Terms, Privacy, Refund, Shipping, IP), /sms-consent 10DLC disclosures, historical @custom365d brand notice references, and /pay/* payment recovery emails stay safely locked in code outside operational channel toggles.'
              )}
            </p>
          </div>
        </div>
        {permissions.canAccessSettingsStorefront && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            asChild
            className="shrink-0 border-[#E5E2DC] bg-[#F7F6F3] dark:border-zinc-700 dark:bg-zinc-900"
          >
            <Link href="/settings/storefront?tab=bars" data-testid="contact-channels-link-store">
              {t('前往官网装修（公告 / 直播）', 'Storefront (Ads / Livestream)')}
            </Link>
          </Button>
        )}
      </div>

      {/* ==================================================================== */}
      {/* Section A — Crisp Live Chat (#live-chat)                             */}
      {/* ==================================================================== */}
      <Card
        id="live-chat"
        className="scroll-mt-20 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="contact-section-live-chat"
      >
        <CardHeader className="pb-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="flex items-center gap-2 text-base text-[#0B0B0B] dark:text-zinc-100">
                  <MessageSquare className="h-4 w-4 shrink-0" />
                  {t('Crisp 在线聊天', 'Crisp Live Chat')}
                </CardTitle>
                <Badge
                  variant={draft.crispEnabled ? 'success' : 'muted'}
                  data-testid="live-chat-status-badge"
                >
                  {draft.crispEnabled ? t('已开启', 'Enabled') : t('已关闭', 'Disabled')}
                </Badge>
              </div>
              <CardDescription className="text-xs leading-relaxed">
                {t(
                  '控制前台可聊天页面的 Crisp 在线客服开关；关闭后活跃页面将在约 60 秒内卸载聊天入口且不加载第三方脚本。',
                  'Controls Crisp Live Chat across eligible storefront pages. Turning OFF disables chat controls and stops loading the SDK within ~60s.'
                )}
              </CardDescription>
            </div>

            <div className="flex items-center gap-2.5 shrink-0 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
              <Label
                htmlFor="contact-crisp-enabled-switch"
                className="text-xs font-medium text-[#0B0B0B] dark:text-zinc-100 cursor-pointer"
              >
                {t('开启在线聊天', 'Enable Live Chat')}
              </Label>
              <Switch
                id="contact-crisp-enabled-switch"
                checked={draft.crispEnabled}
                disabled={controlsDisabled}
                aria-label={t('Crisp 在线聊天开关', 'Toggle Crisp Live Chat')}
                onCheckedChange={checked =>
                  setDraft(curr => (curr ? { ...curr, crispEnabled: checked } : curr))
                }
                data-testid="live-chat-enabled-switch"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div
            className="flex items-start gap-2.5 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 text-xs text-muted-foreground dark:border-zinc-800 dark:bg-zinc-900"
            data-testid="live-chat-security-note"
          >
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0B0B0B] dark:text-zinc-200" />
            <div className="space-y-1 leading-relaxed">
              <p>
                {t(
                  '安全隔离说明：Crisp Website ID 由服务端环境变量（CRISP_WEBSITE_ID）单独托管，绝不打包进前端静态产物，且不在关闭状态下暴露。',
                  'Security note: Crisp Website ID is managed strictly via server runtime env (CRISP_WEBSITE_ID) with zero static bundle exposure and is never returned when OFF.'
                )}
              </p>
              <p className="font-medium text-[#0B0B0B] dark:text-zinc-200">
                {t(
                  '支付与追踪硬隔离（始终关闭，无法被配置覆盖）：/pay/*、/payit/*、/checkout*、/tracking/meta-payment。',
                  'Hard-isolated routes (always OFF, cannot be overridden): /pay/*, /payit/*, /checkout*, and /tracking/meta-payment.'
                )}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ==================================================================== */}
      {/* Section B — iMessage / SMS (#sms) & WhatsApp (#whatsapp)             */}
      {/* ==================================================================== */}
      <ContactNumberPoolEditor
        kind="sms"
        sectionId="sms"
        draft={draft.sms}
        baselineRows={baselineDraft.sms.numbers}
        onChange={updater =>
          setDraft(curr => (curr ? { ...curr, sms: updater(curr.sms) } : curr))
        }
        errors={validation.errors.sms}
        disabled={controlsDisabled}
      />

      <ContactNumberPoolEditor
        kind="whatsapp"
        sectionId="whatsapp"
        draft={draft.whatsapp}
        baselineRows={baselineDraft.whatsapp.numbers}
        greeting={draft.whatsapp.greeting}
        onGreetingChange={greeting =>
          setDraft(curr =>
            curr ? { ...curr, whatsapp: { ...curr.whatsapp, greeting } } : curr
          )
        }
        onChange={updater =>
          setDraft(curr =>
            curr
              ? {
                  ...curr,
                  whatsapp: {
                    ...updater(curr.whatsapp),
                    greeting: curr.whatsapp.greeting,
                  },
                }
              : curr
          )
        }
        errors={validation.errors.whatsapp}
        disabled={controlsDisabled}
      />

      {/* ==================================================================== */}
      {/* Section C — Phone, Support Email & 4 Social Accounts (#direct-social)*/}
      {/* ==================================================================== */}
      <div id="direct-social" className="scroll-mt-20 space-y-5" data-testid="contact-section-direct-social">
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {/* Phone Card */}
          <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950" data-testid="contact-phone-card">
            <CardHeader className="pb-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CardTitle className="flex items-center gap-2 text-base text-[#0B0B0B] dark:text-zinc-100">
                    <Phone className="h-4 w-4 shrink-0" />
                    {t('客服电话', 'Phone Support')}
                  </CardTitle>
                  <Badge variant={draft.phone.visible ? 'success' : 'muted'}>
                    {draft.phone.visible ? t('前台展示', 'Visible') : t('已隐藏', 'Hidden')}
                  </Badge>
                </div>
                <div className="flex items-center gap-2">
                  <Label htmlFor="phone-visible-switch" className="text-xs cursor-pointer">
                    {t('启用展示', 'Visible')}
                  </Label>
                  <Switch
                    id="phone-visible-switch"
                    checked={draft.phone.visible}
                    disabled={controlsDisabled}
                    onCheckedChange={checked =>
                      setDraft(curr =>
                        curr ? { ...curr, phone: { ...curr.phone, visible: checked } } : curr
                      )
                    }
                    data-testid="phone-visible-switch"
                  />
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="phone-public-label" className="text-xs font-medium">
                    {t('前台展示名称', 'Public Label')}
                  </Label>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {draft.phone.public_label.length}/{CONTACT_PUBLIC_LABEL_MAX}
                  </span>
                </div>
                <Input
                  id="phone-public-label"
                  maxLength={CONTACT_PUBLIC_LABEL_MAX}
                  value={draft.phone.public_label}
                  disabled={controlsDisabled}
                  aria-invalid={Boolean(validation.errors.phone.public_label)}
                  placeholder="Call Us"
                  onChange={e => {
                    const val = e.target.value
                    setDraft(curr =>
                      curr ? { ...curr, phone: { ...curr.phone, public_label: val } } : curr
                    )
                  }}
                  data-testid="phone-public-label"
                  className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                />
                {validation.errors.phone.public_label && (
                  <p className="text-xs font-medium text-red-600">{validation.errors.phone.public_label}</p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="phone-number-input" className="text-xs font-medium">
                    {t('电话号码（E.164）', 'Phone Number (E.164)')}
                  </Label>
                  <Input
                    id="phone-number-input"
                    value={draft.phone.phone}
                    disabled={controlsDisabled}
                    aria-invalid={Boolean(validation.errors.phone.phone)}
                    placeholder="+1 (617) 309-7891"
                    onChange={e => {
                      const val = e.target.value
                      setDraft(curr => {
                        if (!curr) return curr
                        const prevNorm = normalizeContactPhone(curr.phone.phone)
                        const nextNorm = normalizeContactPhone(val)
                        const prevAuto = prevNorm ? formatContactPhoneDisplay(prevNorm) : ''
                        const nextDisplay =
                          curr.phone.display === '' || (prevAuto && curr.phone.display === prevAuto)
                            ? nextNorm
                              ? formatContactPhoneDisplay(nextNorm)
                              : ''
                            : curr.phone.display
                        return {
                          ...curr,
                          phone: { ...curr.phone, phone: val, display: nextDisplay },
                        }
                      })
                    }}
                    data-testid="phone-number-input"
                    className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                  />
                  {validation.errors.phone.phone ? (
                    <p className="text-xs font-medium text-red-600" data-testid="phone-number-error">
                      {validation.errors.phone.phone}
                    </p>
                  ) : normalizedPhonePreview ? (
                    <p className="font-mono text-[11px] text-muted-foreground">
                      tel:{normalizedPhonePreview}
                    </p>
                  ) : null}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="phone-display-input" className="text-xs font-medium">
                      {t('展示文本（可选）', 'Display Text (Optional)')}
                    </Label>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {draft.phone.display.length}/{CONTACT_DISPLAY_MAX}
                    </span>
                  </div>
                  <Input
                    id="phone-display-input"
                    maxLength={CONTACT_DISPLAY_MAX}
                    value={draft.phone.display}
                    disabled={controlsDisabled}
                    aria-invalid={Boolean(validation.errors.phone.display)}
                    placeholder={autoPhoneDisplay || '+1 (617) 309-7891'}
                    onChange={e => {
                      const val = e.target.value
                      setDraft(curr =>
                        curr ? { ...curr, phone: { ...curr.phone, display: val } } : curr
                      )
                    }}
                    data-testid="phone-display-input"
                    className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                  />
                  {validation.errors.phone.display && (
                    <p className="text-xs font-medium text-red-600">{validation.errors.phone.display}</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Customer Support Email Card */}
          <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950" data-testid="contact-email-card">
            <CardHeader className="pb-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CardTitle className="flex items-center gap-2 text-base text-[#0B0B0B] dark:text-zinc-100">
                    <Mail className="h-4 w-4 shrink-0" />
                    {t('客服邮箱', 'Customer Support Email')}
                  </CardTitle>
                  <Badge variant={draft.email.visible ? 'success' : 'muted'}>
                    {draft.email.visible ? t('前台展示', 'Visible') : t('已隐藏', 'Hidden')}
                  </Badge>
                </div>
                <div className="flex items-center gap-2">
                  <Label htmlFor="email-visible-switch" className="text-xs cursor-pointer">
                    {t('启用展示', 'Visible')}
                  </Label>
                  <Switch
                    id="email-visible-switch"
                    checked={draft.email.visible}
                    disabled={controlsDisabled}
                    onCheckedChange={checked =>
                      setDraft(curr =>
                        curr ? { ...curr, email: { ...curr.email, visible: checked } } : curr
                      )
                    }
                    data-testid="email-visible-switch"
                  />
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="email-public-label" className="text-xs font-medium">
                    {t('前台展示名称', 'Public Label')}
                  </Label>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {draft.email.public_label.length}/{CONTACT_PUBLIC_LABEL_MAX}
                  </span>
                </div>
                <Input
                  id="email-public-label"
                  maxLength={CONTACT_PUBLIC_LABEL_MAX}
                  value={draft.email.public_label}
                  disabled={controlsDisabled}
                  aria-invalid={Boolean(validation.errors.email.public_label)}
                  placeholder="Email Support"
                  onChange={e => {
                    const val = e.target.value
                    setDraft(curr =>
                      curr ? { ...curr, email: { ...curr.email, public_label: val } } : curr
                    )
                  }}
                  data-testid="email-public-label"
                  className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                />
                {validation.errors.email.public_label && (
                  <p className="text-xs font-medium text-red-600">{validation.errors.email.public_label}</p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="email-address-input" className="text-xs font-medium">
                  {t('运营客服邮箱地址（仅单个邮箱）', 'Operational Support Mailbox (single address)')}
                </Label>
                <Input
                  id="email-address-input"
                  type="email"
                  value={draft.email.address}
                  disabled={controlsDisabled}
                  aria-invalid={Boolean(validation.errors.email.address)}
                  placeholder="support@365d4u.com"
                  onChange={e => {
                    const val = e.target.value
                    setDraft(curr =>
                      curr ? { ...curr, email: { ...curr.email, address: val } } : curr
                    )
                  }}
                  data-testid="email-address-input"
                  className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                />
                {validation.errors.email.address ? (
                  <p className="text-xs font-medium text-red-600" data-testid="email-address-error">
                    {validation.errors.email.address}
                  </p>
                ) : draft.email.address.trim() ? (
                  <p className="font-mono text-[11px] text-muted-foreground">
                    mailto:{draft.email.address.trim()}
                  </p>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* 4 Social Accounts Card */}
        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950" data-testid="contact-social-card">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base text-[#0B0B0B] dark:text-zinc-100">
              <Globe className="h-4 w-4 shrink-0" />
              {t('社交媒体官方账号', 'Official Social Accounts')}
            </CardTitle>
            <CardDescription className="text-xs leading-relaxed">
              {t(
                '仅支持填写账号标识（Instagram / TikTok / YouTube 使用 @handle；Facebook 支持主页名或 p/Custom365d-100085503407078），系统自动拼接受信任的标准 HTTPS 主页链接。',
                'Enter profile handles only (@handle for Instagram, TikTok, YouTube; page name or p/Custom365d-100085503407078 for Facebook). Canonical HTTPS URLs are generated automatically.'
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {CONTACT_SOCIAL_NETWORKS.map(network => {
              const entry = draft.social[network]
              const canonicalUrl = contactSocialUrl(network, entry.handle.trim())
              const socialError = validation.errors.social[network]

              return (
                <div
                  key={network}
                  className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 space-y-2.5 dark:border-zinc-800 dark:bg-zinc-900"
                  data-testid={`social-row-${network}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Label
                        htmlFor={`social-handle-${network}`}
                        className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100"
                      >
                        {getSocialNetworkLabel(network, locale)}
                      </Label>
                      <Badge variant={entry.visible ? 'success' : 'muted'}>
                        {entry.visible ? t('展示', 'Visible') : t('隐藏', 'Hidden')}
                      </Badge>
                    </div>
                    <Switch
                      id={`social-visible-${network}`}
                      checked={entry.visible}
                      disabled={controlsDisabled}
                      aria-label={t(
                        `启用或隐藏 ${getSocialNetworkLabel(network, 'zh-CN')}`,
                        `Toggle ${getSocialNetworkLabel(network, 'en')} visibility`
                      )}
                      onCheckedChange={checked =>
                        setDraft(curr =>
                          curr
                            ? {
                                ...curr,
                                social: {
                                  ...curr.social,
                                  [network]: { ...curr.social[network], visible: checked },
                                },
                              }
                            : curr
                        )
                      }
                      data-testid={`social-visible-${network}`}
                    />
                  </div>

                  <Input
                    id={`social-handle-${network}`}
                    value={entry.handle}
                    disabled={controlsDisabled}
                    aria-invalid={Boolean(socialError)}
                    placeholder={getSocialPlaceholder(network)}
                    onChange={e => {
                      const val = e.target.value
                      setDraft(curr =>
                        curr
                          ? {
                              ...curr,
                              social: {
                                ...curr.social,
                                [network]: { ...curr.social[network], handle: val },
                              },
                            }
                          : curr
                      )
                    }}
                    data-testid={`social-handle-${network}`}
                    className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                  />

                  {socialError ? (
                    <p
                      className="text-xs font-medium text-red-600"
                      data-testid={`social-error-${network}`}
                    >
                      {socialError}
                    </p>
                  ) : canonicalUrl ? (
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="break-all font-mono text-[11px] text-muted-foreground"
                        data-testid={`social-url-preview-${network}`}
                      >
                        {canonicalUrl}
                      </span>
                      <a
                        href={canonicalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[#0B0B0B] underline-offset-2 hover:underline dark:text-zinc-200"
                        data-testid={`social-preview-link-${network}`}
                      >
                        {t('打开', 'Open')}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </CardContent>
        </Card>
      </div>

      {/* ==================================================================== */}
      {/* Section D — Display Surfaces, Ordering & Support Hours               */}
      {/* ==================================================================== */}
      <div id="surfaces-hours" className="scroll-mt-20 space-y-5" data-testid="contact-section-surfaces-hours">
        {/* Surfaces & Ordering Card */}
        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950" data-testid="contact-surfaces-card">
          <CardHeader className="pb-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <CardTitle className="flex items-center gap-2 text-base text-[#0B0B0B] dark:text-zinc-100">
                  <LayoutPanelTop className="h-4 w-4 shrink-0" />
                  {t('展示位置与渠道排序', 'Display Surfaces & Channel Order')}
                </CardTitle>
                <CardDescription className="text-xs leading-relaxed">
                  {t(
                    '按页面场景独立勾选要展示的渠道并调整前后顺序。若某渠道在上方全局已关闭，前台会自动跳过该项。',
                    'Select included channels and arrange their display order per storefront surface. Channels turned OFF globally are automatically omitted on the storefront.'
                  )}
                </CardDescription>
              </div>

              <div className="flex items-center gap-2.5 shrink-0 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                <Label
                  htmlFor="surfaces-floating-enabled-switch"
                  className="text-xs font-medium text-[#0B0B0B] dark:text-zinc-100 cursor-pointer"
                >
                  {t('右下角浮动联系按钮', 'Floating Contact Widget')}
                </Label>
                <Switch
                  id="surfaces-floating-enabled-switch"
                  checked={draft.surfaces.floating_enabled}
                  disabled={controlsDisabled}
                  onCheckedChange={checked =>
                    setDraft(curr =>
                      curr
                        ? {
                            ...curr,
                            surfaces: { ...curr.surfaces, floating_enabled: checked },
                          }
                        : curr
                    )
                  }
                  data-testid="surfaces-floating-enabled-switch"
                />
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {validation.errors.surfaces.contact && (
              <Alert variant="destructive" data-testid="surfaces-contact-guardrail-error">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription className="text-xs">
                  {validation.errors.surfaces.contact}
                </AlertDescription>
              </Alert>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {SURFACE_ORDER.map(surface => {
                const meta = getContactSurfaceMeta(surface, locale)
                const allowed = CONTACT_SURFACE_CHANNELS[surface]
                const selectedList = draft.surfaces[surface] as readonly string[]
                const excludedList = allowed.filter(id => !selectedList.includes(id))

                return (
                  <div
                    key={surface}
                    className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 space-y-3 dark:border-zinc-800 dark:bg-zinc-900"
                    data-testid={`surface-card-${surface}`}
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                          {meta.title}
                        </h3>
                        <Badge
                          variant="outline"
                          className="bg-[#FFFFFF] tabular-nums text-[11px] dark:bg-zinc-950"
                          data-testid={`surface-${surface}-count`}
                        >
                          {selectedList.length}/{allowed.length}
                        </Badge>
                      </div>
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        {meta.description}
                      </p>
                    </div>

                    {/* Included items in display order */}
                    <div className="space-y-1.5">
                      {selectedList.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-[#E5E2DC] bg-[#FFFFFF] px-3 py-2.5 text-center text-[11px] text-muted-foreground dark:border-zinc-700 dark:bg-zinc-950">
                          {t('当前未勾选任何展示渠道', 'No channels selected for this surface')}
                        </div>
                      ) : (
                        selectedList.map((rawId, idx) => {
                          const channelId = rawId as (typeof CONTACT_SURFACE_CHANNELS)[typeof surface][number]
                          const globallyActive = isChannelGloballyActive(draft, channelId)
                          return (
                            <div
                              key={channelId}
                              className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-950"
                              data-testid={`surface-${surface}-item-${channelId}`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Checkbox
                                  id={`surface-${surface}-check-${channelId}`}
                                  checked
                                  disabled={controlsDisabled}
                                  onCheckedChange={checked => {
                                    setDraft(curr =>
                                      curr
                                        ? {
                                            ...curr,
                                            surfaces: toggleSurfaceChannel(
                                              curr.surfaces,
                                              surface,
                                              channelId,
                                              checked === true
                                            ),
                                          }
                                        : curr
                                    )
                                  }}
                                  data-testid={`surface-${surface}-toggle-${channelId}`}
                                />
                                <span className="text-[11px] font-mono text-muted-foreground tabular-nums">
                                  {idx + 1}.
                                </span>
                                <Label
                                  htmlFor={`surface-${surface}-check-${channelId}`}
                                  className="truncate text-xs font-medium text-[#0B0B0B] dark:text-zinc-100 cursor-pointer"
                                >
                                  {getContactChannelLabel(channelId, locale)}
                                </Label>
                                {!globallyActive && (
                                  <Badge
                                    variant="muted"
                                    className="px-1.5 py-0 text-[10px]"
                                    data-testid={`surface-${surface}-off-globally-${channelId}`}
                                  >
                                    {t('全局已关', 'Off globally')}
                                  </Badge>
                                )}
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={controlsDisabled || idx === 0}
                                  aria-label={t(
                                    `上移 ${getContactChannelLabel(channelId, 'zh-CN')}`,
                                    `Move ${getContactChannelLabel(channelId, 'en')} up`
                                  )}
                                  onClick={() =>
                                    setDraft(curr =>
                                      curr
                                        ? {
                                            ...curr,
                                            surfaces: moveSurfaceChannel(
                                              curr.surfaces,
                                              surface,
                                              idx,
                                              idx - 1
                                            ),
                                          }
                                        : curr
                                    )
                                  }
                                  data-testid={`surface-${surface}-up-${channelId}`}
                                  className="h-7 w-7 p-0 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                                >
                                  <ArrowUp className="h-3 w-3" />
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={controlsDisabled || idx === selectedList.length - 1}
                                  aria-label={t(
                                    `下移 ${getContactChannelLabel(channelId, 'zh-CN')}`,
                                    `Move ${getContactChannelLabel(channelId, 'en')} down`
                                  )}
                                  onClick={() =>
                                    setDraft(curr =>
                                      curr
                                        ? {
                                            ...curr,
                                            surfaces: moveSurfaceChannel(
                                              curr.surfaces,
                                              surface,
                                              idx,
                                              idx + 1
                                            ),
                                          }
                                        : curr
                                    )
                                  }
                                  data-testid={`surface-${surface}-down-${channelId}`}
                                  className="h-7 w-7 p-0 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                                >
                                  <ArrowDown className="h-3 w-3" />
                                </Button>
                              </div>
                            </div>
                          )
                        })
                      )}
                    </div>

                    {/* Excluded items (check to re-add) */}
                    {excludedList.length > 0 && (
                      <div className="space-y-1.5 pt-1 border-t border-[#E5E2DC] dark:border-zinc-800">
                        <div className="text-[11px] text-muted-foreground">
                          {t('未在此位置展示（勾选即可加入）', 'Excluded from this surface (check to add)')}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {excludedList.map(rawId => {
                            const channelId = rawId as (typeof CONTACT_SURFACE_CHANNELS)[typeof surface][number]
                            const globallyActive = isChannelGloballyActive(draft, channelId)
                            return (
                              <label
                                key={channelId}
                                data-testid={`surface-${surface}-excluded-${channelId}`}
                                className="inline-flex items-center gap-1.5 rounded-md border border-[#E5E2DC] bg-[#FFFFFF] px-2.5 py-1 text-xs text-muted-foreground cursor-pointer dark:border-zinc-800 dark:bg-zinc-950"
                              >
                                <Checkbox
                                  checked={false}
                                  disabled={controlsDisabled}
                                  onCheckedChange={checked => {
                                    if (checked !== true) return
                                    setDraft(curr =>
                                      curr
                                        ? {
                                            ...curr,
                                            surfaces: toggleSurfaceChannel(
                                              curr.surfaces,
                                              surface,
                                              channelId,
                                              true
                                            ),
                                          }
                                        : curr
                                    )
                                  }}
                                  data-testid={`surface-${surface}-toggle-${channelId}`}
                                />
                                <span>{getContactChannelLabel(channelId, locale)}</span>
                                {!globallyActive && (
                                  <Badge
                                    variant="muted"
                                    className="px-1.5 py-0 text-[10px]"
                                    data-testid={`surface-${surface}-off-globally-${channelId}`}
                                  >
                                    {t('全局已关', 'Off globally')}
                                  </Badge>
                                )}
                              </label>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </CardContent>
        </Card>

        {/* Support Hours & Concierge Copy Card */}
        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950" data-testid="contact-support-copy-card">
          <CardHeader className="pb-4">
            <CardTitle className="flex items-center gap-2 text-base text-[#0B0B0B] dark:text-zinc-100">
              <Clock className="h-4 w-4 shrink-0" />
              {t('服务时间与客服文案', 'Support Hours & Concierge Copy')}
            </CardTitle>
            <CardDescription className="text-xs leading-relaxed">
              {t(
                '统一配置 /contact 与运营帮助条展示的服务时间及响应承诺文案（纯文本，不支持 HTML）。',
                'Shared plain-text availability and response promise copy for /contact and operational help strips.'
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="support-concierge-title" className="text-xs font-medium">
                  {t('客服主标题', 'Concierge Title')}
                </Label>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {draft.support.concierge_title.length}/{CONTACT_SUPPORT_LIMITS.concierge_title}
                </span>
              </div>
              <Input
                id="support-concierge-title"
                maxLength={CONTACT_SUPPORT_LIMITS.concierge_title}
                value={draft.support.concierge_title}
                disabled={controlsDisabled}
                aria-invalid={Boolean(validation.errors.support.concierge_title)}
                onChange={e => {
                  const val = e.target.value
                  setDraft(curr =>
                    curr ? { ...curr, support: { ...curr.support, concierge_title: val } } : curr
                  )
                }}
                data-testid="support-concierge-title"
                className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
              />
              {validation.errors.support.concierge_title && (
                <p className="text-xs font-medium text-red-600">
                  {validation.errors.support.concierge_title}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="support-hours-label" className="text-xs font-medium">
                  {t('服务时间标题', 'Support Hours Label')}
                </Label>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {draft.support.hours_label.length}/{CONTACT_SUPPORT_LIMITS.hours_label}
                </span>
              </div>
              <Input
                id="support-hours-label"
                maxLength={CONTACT_SUPPORT_LIMITS.hours_label}
                value={draft.support.hours_label}
                disabled={controlsDisabled}
                aria-invalid={Boolean(validation.errors.support.hours_label)}
                onChange={e => {
                  const val = e.target.value
                  setDraft(curr =>
                    curr ? { ...curr, support: { ...curr.support, hours_label: val } } : curr
                  )
                }}
                data-testid="support-hours-label"
                className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
              />
              {validation.errors.support.hours_label && (
                <p className="text-xs font-medium text-red-600">
                  {validation.errors.support.hours_label}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="support-hours-detail" className="text-xs font-medium">
                  {t('服务时间详情', 'Support Hours Detail')}
                </Label>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {draft.support.hours_detail.length}/{CONTACT_SUPPORT_LIMITS.hours_detail}
                </span>
              </div>
              <Input
                id="support-hours-detail"
                maxLength={CONTACT_SUPPORT_LIMITS.hours_detail}
                value={draft.support.hours_detail}
                disabled={controlsDisabled}
                aria-invalid={Boolean(validation.errors.support.hours_detail)}
                onChange={e => {
                  const val = e.target.value
                  setDraft(curr =>
                    curr ? { ...curr, support: { ...curr.support, hours_detail: val } } : curr
                  )
                }}
                data-testid="support-hours-detail"
                className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
              />
              {validation.errors.support.hours_detail && (
                <p className="text-xs font-medium text-red-600">
                  {validation.errors.support.hours_detail}
                </p>
              )}
            </div>

            <div className="space-y-1.5 md:col-span-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="support-response-time" className="text-xs font-medium">
                  {t('响应时效说明', 'Response Time Promise')}
                </Label>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {draft.support.response_time.length}/{CONTACT_SUPPORT_LIMITS.response_time}
                </span>
              </div>
              <Textarea
                id="support-response-time"
                rows={2}
                maxLength={CONTACT_SUPPORT_LIMITS.response_time}
                value={draft.support.response_time}
                disabled={controlsDisabled}
                aria-invalid={Boolean(validation.errors.support.response_time)}
                onChange={e => {
                  const val = e.target.value
                  setDraft(curr =>
                    curr ? { ...curr, support: { ...curr.support, response_time: val } } : curr
                  )
                }}
                data-testid="support-response-time"
                className="border-[#E5E2DC] bg-[#FFFFFF] text-xs dark:border-zinc-800 dark:bg-zinc-950"
              />
              {validation.errors.support.response_time && (
                <p className="text-xs font-medium text-red-600">
                  {validation.errors.support.response_time}
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Bottom Solid Save Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {isDirty ? (
            <Badge variant="warning">{t('有未保存草稿', 'Unsaved Draft')}</Badge>
          ) : (
            <Badge variant="success">{t('与服务端一致', 'Up to date')}</Badge>
          )}
          {!validation.ok && (
            <span className="font-medium text-red-600">
              {t(`存在 ${validation.errorCount} 项待修正错误`, `${validation.errorCount} validation error(s)`)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canWrite || !isDirty || saving || reloading}
            onClick={handleDiscard}
            className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('放弃修改', 'Discard')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canSubmit}
            onClick={() => void handleSave()}
            data-testid="contact-channels-bottom-save-btn"
            className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-zinc-100 dark:text-[#0B0B0B] dark:hover:bg-zinc-200"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? t('保存发布中...', 'Publishing...') : t('保存并发布', 'Save & Publish')}
          </Button>
        </div>
      </div>
    </div>
  )
}
