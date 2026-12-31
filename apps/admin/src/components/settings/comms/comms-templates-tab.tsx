'use client'

import * as React from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Lock,
  Mail,
  MessageSquare,
  Moon,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  Smartphone,
  Sun,
} from 'lucide-react'
import { toast } from 'sonner'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  COMMS_CATEGORY_ORDER,
  buildLocalEmailReadOnlyPreview,
  buildLocalSmsPreview,
  buildSandboxedEmailSrcDoc,
  commsApi,
  formatCommsError,
  isCommsVersionConflict,
  translateCommsCategory,
  translateCommsChannel,
  translateTemplateName,
  type CommsChannel,
  type CommsTemplate,
  type SmsProviderMode,
  type SmsRoutingPolicy,
} from '@/lib/comms-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { CommsTestSendDialog } from './comms-test-send-dialog'

interface TemplateDraft {
  enabled: boolean
  subject: string
  body_html: string
  body_text: string
  use_brand_layout: boolean
}

function draftFromTemplate(tpl: CommsTemplate): TemplateDraft {
  return {
    enabled: tpl.enabled,
    subject: tpl.subject ?? '',
    body_html: tpl.body_html ?? '',
    body_text: tpl.body_text ?? '',
    use_brand_layout: tpl.use_brand_layout,
  }
}

function isDraftDirty(tpl: CommsTemplate, draft: TemplateDraft): boolean {
  if (tpl.enabled !== draft.enabled) return true
  if (tpl.channel === 'email') {
    return (
      (tpl.subject ?? '') !== draft.subject ||
      (tpl.body_html ?? '') !== draft.body_html ||
      (tpl.body_text ?? '') !== draft.body_text ||
      tpl.use_brand_layout !== draft.use_brand_layout
    )
  }
  return (tpl.body_text ?? '') !== draft.body_text
}

interface CommsTemplatesTabProps {
  templates: CommsTemplate[]
  loading: boolean
  loadError: unknown
  canManage: boolean
  allowedLinkHosts: readonly string[]
  smsProviderMode: SmsProviderMode
  smsRoutingPolicy?: SmsRoutingPolicy
  initialTemplateKey?: string | null
  onReloadTemplates: () => Promise<void>
  onTemplateSaved: (updated: CommsTemplate) => void
  onSwitchToLogs: () => void
}

export function CommsTemplatesTab({
  templates,
  loading,
  loadError,
  canManage,
  allowedLinkHosts,
  smsProviderMode,
  smsRoutingPolicy,
  initialTemplateKey,
  onReloadTemplates,
  onTemplateSaved,
  onSwitchToLogs,
}: CommsTemplatesTabProps) {
  const { locale, t } = useAdminI18n()

  const [channelFilter, setChannelFilter] = React.useState<'all' | CommsChannel>('all')
  const [selectedId, setSelectedId] = React.useState<string>('')
  const initialTemplateAppliedRef = React.useRef(false)
  const [draft, setDraft] = React.useState<TemplateDraft | null>(null)
  const [showEmailPlainText, setShowEmailPlainText] = React.useState(false)
  const [previewAppearance, setPreviewAppearance] = React.useState<'light' | 'dark'>('light')

  const [saving, setSaving] = React.useState(false)
  const [resetting, setResetting] = React.useState(false)
  const [conflictMessage, setConflictMessage] = React.useState<string | null>(null)

  // Live email server preview (only for canManage; email-log read-only uses safe local preview)
  const [serverEmailPreview, setServerEmailPreview] = React.useState<{
    subject: string
    html: string
  } | null>(null)
  const [previewLoading, setPreviewLoading] = React.useState(false)
  const [previewError, setPreviewError] = React.useState<string | null>(null)

  const [testDialogOpen, setTestDialogOpen] = React.useState(false)

  const subjectInputRef = React.useRef<HTMLInputElement | null>(null)
  const bodyTextareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const lastFocusedFieldRef = React.useRef<'subject' | 'body'>('body')
  const previewSeqRef = React.useRef(0)

  const filteredTemplates = React.useMemo(() => {
    if (channelFilter === 'all') return templates
    return templates.filter(item => item.channel === channelFilter)
  }, [templates, channelFilter])

  const groupedTemplates = React.useMemo(() => {
    const groups: Array<{ category: CommsTemplate['category']; items: CommsTemplate[] }> = []
    for (const category of COMMS_CATEGORY_ORDER) {
      const items = filteredTemplates.filter(item => item.category === category)
      if (items.length > 0) groups.push({ category, items })
    }
    return groups
  }, [filteredTemplates])

  const selectedTemplate = React.useMemo(() => {
    const byId = filteredTemplates.find(
      item => `${item.channel}:${item.template_key}` === selectedId
    )
    if (byId) return byId
    if (!initialTemplateAppliedRef.current && initialTemplateKey) {
      const byInitial = filteredTemplates.find(item => item.template_key === initialTemplateKey)
      if (byInitial) return byInitial
    }
    return filteredTemplates[0] ?? null
  }, [filteredTemplates, selectedId, initialTemplateKey])

  const selectedKeyComposite = selectedTemplate
    ? `${selectedTemplate.channel}:${selectedTemplate.template_key}`
    : ''

  // Sync draft when switching template or when server template version updates
  const syncedTemplateRef = React.useRef<string>('')
  React.useEffect(() => {
    if (!selectedTemplate) {
      setDraft(null)
      syncedTemplateRef.current = ''
      return
    }
    if (!initialTemplateAppliedRef.current && initialTemplateKey && selectedTemplate.template_key === initialTemplateKey) {
      initialTemplateAppliedRef.current = true
    }
    const stamp = `${selectedTemplate.channel}:${selectedTemplate.template_key}@${selectedTemplate.version}:${selectedTemplate.updated_at ?? ''}`
    if (syncedTemplateRef.current !== stamp) {
      syncedTemplateRef.current = stamp
      setSelectedId(`${selectedTemplate.channel}:${selectedTemplate.template_key}`)
      setDraft(draftFromTemplate(selectedTemplate))
      setConflictMessage(null)
      setPreviewError(null)
      setServerEmailPreview(null)
    }
  }, [selectedTemplate, initialTemplateKey])

  const fetchEmailPreview = React.useCallback(
    async (tpl: CommsTemplate, currentDraft: TemplateDraft) => {
      if (!canManage || tpl.channel !== 'email') return
      const seq = ++previewSeqRef.current
      setPreviewLoading(true)
      setPreviewError(null)
      try {
        const res = await commsApi.previewTemplate('email', tpl.template_key, {
          draft: {
            enabled: currentDraft.enabled,
            subject: currentDraft.subject,
            body_html: currentDraft.body_html,
            body_text: currentDraft.body_text || null,
            use_brand_layout: currentDraft.use_brand_layout,
          },
          variables: {},
        })
        if (seq !== previewSeqRef.current) return
        if ('html' in res) {
          setServerEmailPreview({ subject: res.subject, html: res.html })
        }
      } catch (err) {
        if (seq !== previewSeqRef.current) return
        setPreviewError(formatCommsError(err, locale))
      } finally {
        if (seq === previewSeqRef.current) {
          setPreviewLoading(false)
        }
      }
    },
    [canManage, locale]
  )

  // Debounced server preview for editable email templates
  React.useEffect(() => {
    if (!canManage || !selectedTemplate || !draft || selectedTemplate.channel !== 'email') {
      return
    }
    const timer = window.setTimeout(() => {
      void fetchEmailPreview(selectedTemplate, draft)
    }, 280)
    return () => window.clearTimeout(timer)
  }, [
    canManage,
    selectedTemplate,
    draft?.subject,
    draft?.body_html,
    draft?.body_text,
    draft?.use_brand_layout,
    fetchEmailPreview,
  ])

  // Real-time local SMS analysis & preview using shared analyzeSmsText()
  const smsPreview = React.useMemo(() => {
    if (!selectedTemplate || !draft || selectedTemplate.channel !== 'sms') return null
    return buildLocalSmsPreview(
      draft.body_text,
      allowedLinkHosts,
      selectedTemplate.template_key
    )
  }, [selectedTemplate, draft?.body_text, allowedLinkHosts])

  // Safe local preview for email-log read-only users (never triggers POST /preview -> zero 403)
  const localReadOnlyEmailPreview = React.useMemo(() => {
    if (canManage || !selectedTemplate || !draft || selectedTemplate.channel !== 'email') {
      return null
    }
    return buildLocalEmailReadOnlyPreview(
      {
        template_key: selectedTemplate.template_key,
        name: selectedTemplate.name,
        subject: draft.subject,
        body_html: draft.body_html,
        use_brand_layout: draft.use_brand_layout,
      },
      locale
    )
  }, [canManage, selectedTemplate, draft, locale])

  const effectiveEmailPreview = canManage ? serverEmailPreview : localReadOnlyEmailPreview

  const smsBlockedByCompliance = Boolean(
    smsPreview &&
      (smsPreview.analysis.errors.length > 0 ||
        smsPreview.missingTrackingUrl ||
        smsPreview.hasDisallowedHostInShipped)
  )

  const dirty = Boolean(selectedTemplate && draft && isDraftDirty(selectedTemplate, draft))

  const handleInsertVariable = (varName: string) => {
    if (!canManage || !selectedTemplate || !draft) return
    const token = `{{${varName}}}`
    if (selectedTemplate.channel === 'email' && lastFocusedFieldRef.current === 'subject') {
      const el = subjectInputRef.current
      if (el) {
        const start = el.selectionStart ?? draft.subject.length
        const end = el.selectionEnd ?? draft.subject.length
        const next = draft.subject.slice(0, start) + token + draft.subject.slice(end)
        setDraft(prev => (prev ? { ...prev, subject: next } : prev))
        requestAnimationFrame(() => {
          el.focus()
          el.setSelectionRange(start + token.length, start + token.length)
        })
        return
      }
      setDraft(prev => (prev ? { ...prev, subject: prev.subject + token } : prev))
      return
    }

    const field = selectedTemplate.channel === 'email' ? 'body_html' : 'body_text'
    const el = bodyTextareaRef.current
    const currentVal = draft[field]
    if (el) {
      const start = el.selectionStart ?? currentVal.length
      const end = el.selectionEnd ?? currentVal.length
      const next = currentVal.slice(0, start) + token + currentVal.slice(end)
      setDraft(prev => (prev ? { ...prev, [field]: next } : prev))
      requestAnimationFrame(() => {
        el.focus()
        el.setSelectionRange(start + token.length, start + token.length)
      })
      return
    }
    setDraft(prev => (prev ? { ...prev, [field]: prev[field] + token } : prev))
  }

  const handleSave = async () => {
    if (!canManage || !selectedTemplate || !draft || saving) return
    if (smsBlockedByCompliance) {
      toast.error(
        t('请先修正红色合规拦截项后再保存。', 'Resolve the red compliance issues before saving.')
      )
      return
    }

    setSaving(true)
    setConflictMessage(null)
    try {
      const updated = await commsApi.updateTemplate(
        selectedTemplate.channel,
        selectedTemplate.template_key,
        selectedTemplate.channel === 'email'
          ? {
              version: selectedTemplate.version,
              enabled: draft.enabled,
              subject: draft.subject.trim(),
              body_html: draft.body_html,
              body_text: draft.body_text.trim() ? draft.body_text : null,
              use_brand_layout: draft.use_brand_layout,
            }
          : {
              version: selectedTemplate.version,
              enabled: draft.enabled,
              subject: null,
              body_html: null,
              body_text: draft.body_text,
              use_brand_layout: false,
            }
      )
      onTemplateSaved(updated)
      toast.success(t('模板已保存', 'Template saved'))
    } catch (err) {
      if (isCommsVersionConflict(err)) {
        setConflictMessage(formatCommsError(err, locale))
      } else {
        toast.error(formatCommsError(err, locale))
      }
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async () => {
    if (!canManage || !selectedTemplate || resetting) return
    const confirmed = window.confirm(
      t(
        '确认恢复为系统默认模板？当前自定义修改将被清除。',
        'Reset this template to system defaults? Custom edits will be cleared.'
      )
    )
    if (!confirmed) return

    setResetting(true)
    setConflictMessage(null)
    try {
      const updated = await commsApi.resetTemplate(
        selectedTemplate.channel,
        selectedTemplate.template_key,
        selectedTemplate.version
      )
      onTemplateSaved(updated)
      toast.success(t('已恢复为系统默认模板', 'Template reset to default'))
    } catch (err) {
      if (isCommsVersionConflict(err)) {
        setConflictMessage(formatCommsError(err, locale))
      } else {
        toast.error(formatCommsError(err, locale))
      }
    } finally {
      setResetting(false)
    }
  }

  if (loading && templates.length === 0) {
    return (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Skeleton className="h-[460px] lg:col-span-4 rounded-xl" />
        <Skeleton className="h-[460px] lg:col-span-8 rounded-xl" />
      </div>
    )
  }

  if (loadError && templates.length === 0) {
    return (
      <Alert variant="destructive" data-testid="comms-templates-load-error">
        <AlertTriangle className="h-4 w-4" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <AlertTitle>{t('加载模板失败', 'Failed to load templates')}</AlertTitle>
            <AlertDescription>{formatCommsError(loadError, locale)}</AlertDescription>
          </div>
          <Button size="sm" variant="outline" onClick={() => void onReloadTemplates()}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t('重试', 'Retry')}
          </Button>
        </div>
      </Alert>
    )
  }

  const emailCount = templates.filter(item => item.channel === 'email').length
  const smsCount = templates.filter(item => item.channel === 'sms').length

  return (
    <div className="space-y-4" data-testid="comms-templates-tab">
      {/* Top Channel Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex items-center rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] p-1 dark:border-zinc-800 dark:bg-zinc-950"
          data-testid="comms-template-channel-filter"
        >
          {(
            [
              ['all', t(`全部 (${templates.length})`, `All (${templates.length})`)],
              ['email', t(`邮件 (${emailCount})`, `Email (${emailCount})`)],
              ['sms', t(`短信 (${smsCount})`, `SMS (${smsCount})`)],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setChannelFilter(val)}
              data-testid={`comms-filter-${val}`}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                channelFilter === val
                  ? 'bg-[#0B0B0B] text-white dark:bg-white dark:text-black'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void onReloadTemplates()}
          disabled={loading}
          data-testid="comms-templates-refresh-btn"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('刷新列表', 'Refresh')}
        </Button>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left Grouped Template List */}
        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950 lg:col-span-4">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold">
              {t('消息模板目录', 'Template Directory')}
            </CardTitle>
            <CardDescription className="text-xs">
              {t('选择模板查看或编辑文案与实时预览', 'Select a template to inspect, edit, or preview')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 pt-0">
            {groupedTemplates.map(group => (
              <div key={group.category} className="space-y-1.5">
                <div className="px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  {translateCommsCategory(group.category, locale)}
                </div>
                <div className="space-y-1">
                  {group.items.map(item => {
                    const composite = `${item.channel}:${item.template_key}`
                    const isSelected = composite === selectedKeyComposite
                    return (
                      <button
                        key={composite}
                        type="button"
                        onClick={() => setSelectedId(composite)}
                        data-testid={`comms-template-item-${item.channel}-${item.template_key}`}
                        className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-[#0B0B0B] bg-[#FAF9F6] dark:border-white dark:bg-zinc-900'
                            : 'border-transparent hover:border-[#E5E2DC] hover:bg-muted/40 dark:hover:border-zinc-800'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-medium leading-snug text-foreground">
                            {translateTemplateName(item.template_key, item.name, locale)}
                          </span>
                          <Badge
                            variant={item.channel === 'email' ? 'outline' : 'secondary'}
                            className="shrink-0 px-1.5 py-0 text-[10px]"
                          >
                            {translateCommsChannel(item.channel, locale)}
                          </Badge>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span
                            className={`inline-flex items-center gap-1 ${
                              item.enabled
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-muted-foreground'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                item.enabled ? 'bg-emerald-600' : 'bg-zinc-400'
                              }`}
                            />
                            {item.enabled ? t('已启用', 'Enabled') : t('已停用', 'Disabled')}
                          </span>
                          {item.is_customized && (
                            <Badge variant="info" className="px-1.5 py-0 text-[10px]">
                              {t('已自定义', 'Customized')}
                            </Badge>
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        {/* Right Editor & Real-Time Preview */}
        <div className="space-y-4 lg:col-span-8">
          {selectedTemplate && draft && (
            <>
              <Card
                className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                data-testid="comms-template-editor-card"
              >
                <CardHeader className="pb-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {selectedTemplate.channel === 'email' ? (
                          <Mail className="h-4 w-4 text-foreground" />
                        ) : (
                          <MessageSquare className="h-4 w-4 text-foreground" />
                        )}
                        <CardTitle className="text-base font-semibold">
                          {translateTemplateName(
                            selectedTemplate.template_key,
                            selectedTemplate.name,
                            locale
                          )}
                        </CardTitle>
                        <Badge variant="outline" className="text-[10px]">
                          {translateCommsChannel(selectedTemplate.channel, locale)}
                        </Badge>
                        {selectedTemplate.is_customized && (
                          <Badge variant="info" className="text-[10px]">
                            {t('已自定义', 'Customized')}
                          </Badge>
                        )}
                        {!canManage && (
                          <Badge variant="muted" className="text-[10px]">
                            <Lock className="mr-1 h-2.5 w-2.5" />
                            {t('只读模式', 'Read-only')}
                          </Badge>
                        )}
                      </div>
                      <CardDescription className="text-xs tabular-nums">
                        {translateCommsCategory(selectedTemplate.category, locale)} ·{' '}
                        {t(`版本 v${selectedTemplate.version}`, `Version v${selectedTemplate.version}`)}
                        {selectedTemplate.updated_at
                          ? ` · ${t('更新于', 'Updated')} ${formatDateTime(selectedTemplate.updated_at, locale)}`
                          : ` · ${t('使用系统默认文案', 'System default')}`}
                      </CardDescription>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-center gap-2 rounded-lg border border-[#E5E2DC] px-2.5 py-1.5 dark:border-zinc-800">
                        <span className="text-xs text-muted-foreground">
                          {draft.enabled ? t('已启用', 'Enabled') : t('已停用', 'Disabled')}
                        </span>
                        <Switch
                          checked={draft.enabled}
                          disabled={!canManage || saving}
                          onCheckedChange={checked =>
                            setDraft(prev => (prev ? { ...prev, enabled: checked } : prev))
                          }
                          aria-label={t('模板启停开关', 'Toggle template enabled')}
                          data-testid="comms-template-enabled-switch"
                        />
                      </div>

                      {canManage && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setTestDialogOpen(true)}
                            data-testid="comms-open-test-send-btn"
                          >
                            <Send className="h-3.5 w-3.5" />
                            {t('发送测试', 'Test Send')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={resetting || saving}
                            onClick={() => void handleReset()}
                            data-testid="comms-template-reset-btn"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {t('恢复默认', 'Reset')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={saving || resetting || smsBlockedByCompliance || !dirty}
                            onClick={() => void handleSave()}
                            className="bg-[#0B0B0B] text-white hover:bg-[#1F1F1F] dark:bg-white dark:text-black dark:hover:bg-zinc-200"
                            data-testid="comms-template-save-btn"
                          >
                            <Save className="h-3.5 w-3.5" />
                            {saving ? t('保存中...', 'Saving...') : t('保存修改', 'Save')}
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-4">
                  {conflictMessage && (
                    <Alert variant="destructive" data-testid="comms-template-conflict-alert">
                      <AlertTriangle className="h-4 w-4" />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <AlertTitle className="text-xs">
                            {t('发现版本更新冲突', 'Version Conflict Detected')}
                          </AlertTitle>
                          <AlertDescription className="text-xs">{conflictMessage}</AlertDescription>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void onReloadTemplates()}
                          data-testid="comms-template-conflict-reload"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {t('刷新最新版本', 'Load Latest')}
                        </Button>
                      </div>
                    </Alert>
                  )}

                  {selectedTemplate.channel === 'email' ? (
                    <div className="space-y-4">
                      {selectedTemplate.template_key === 'order_progress_notice' && (
                        <div
                          className="rounded-lg border border-[#E5E2DC] bg-[#FAF9F6] px-3.5 py-2.5 text-xs text-muted-foreground dark:border-zinc-800 dark:bg-zinc-900"
                          data-testid="comms-order-progress-notice-hint"
                        >
                          <span className="font-medium text-foreground">
                            {t('订单阶段进度通知模板说明：', 'Order Progress Notice Template Note: ')}
                          </span>
                          {t(
                            '发送时会自动填充所选订单的阶段文案、每单最多 4 张实拍预览图（含视频提醒）及 1 个汇总主按钮。正文中需保留一次 {{CONTENT}}，纯文本备用版本中需保留一次 {{TEXT}}。',
                            'Populates selected order stage updates, up to 4 preview photos per order (with video notice), and a single summary button. Keep {{CONTENT}} once in HTML body and {{TEXT}} once in plain-text fallback.'
                          )}
                        </div>
                      )}
                      <div className="space-y-1.5">
                        <Label htmlFor="comms-email-subject">
                          {t('邮件标题', 'Email Subject')}
                        </Label>
                        <Input
                          id="comms-email-subject"
                          ref={subjectInputRef}
                          readOnly={!canManage}
                          value={draft.subject}
                          onFocus={() => {
                            lastFocusedFieldRef.current = 'subject'
                          }}
                          onChange={e =>
                            setDraft(prev => (prev ? { ...prev, subject: e.target.value } : prev))
                          }
                          data-testid="comms-email-subject-input"
                        />
                      </div>

                      <div className="flex items-center justify-between rounded-lg border border-[#E5E2DC] bg-[#FAF9F6] px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900">
                        <div>
                          <div className="text-xs font-medium text-foreground">
                            {t('套用黑曜石品牌信封版式', 'Wrap in Obsidian Brand Envelope')}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {t(
                              '自动加上品牌抬头与深浅色自适应外框，无需手写完整信封排版。',
                              'Automatically applies the branded header and light/dark responsive card shell.'
                            )}
                          </div>
                        </div>
                        <Switch
                          checked={draft.use_brand_layout}
                          disabled={!canManage || saving}
                          onCheckedChange={checked =>
                            setDraft(prev => (prev ? { ...prev, use_brand_layout: checked } : prev))
                          }
                          data-testid="comms-email-brand-layout-switch"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <Label htmlFor="comms-email-body">
                            {t('邮件正文内容', 'Email Body Content')}
                          </Label>
                          <button
                            type="button"
                            onClick={() => setShowEmailPlainText(prev => !prev)}
                            className="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground cursor-pointer"
                          >
                            {showEmailPlainText
                              ? t('收起纯文本备用版本', 'Hide plain-text fallback')
                              : t('编辑纯文本备用版本', 'Edit plain-text fallback')}
                          </button>
                        </div>
                        <Textarea
                          id="comms-email-body"
                          ref={bodyTextareaRef}
                          readOnly={!canManage}
                          rows={8}
                          className="font-mono text-xs leading-relaxed"
                          value={draft.body_html}
                          onFocus={() => {
                            lastFocusedFieldRef.current = 'body'
                          }}
                          onChange={e =>
                            setDraft(prev => (prev ? { ...prev, body_html: e.target.value } : prev))
                          }
                          data-testid="comms-email-body-input"
                        />
                      </div>

                      {showEmailPlainText && (
                        <div className="space-y-1.5">
                          <Label htmlFor="comms-email-text">
                            {t('纯文本备用正文（可选）', 'Plain-Text Fallback (Optional)')}
                          </Label>
                          <Textarea
                            id="comms-email-text"
                            readOnly={!canManage}
                            rows={4}
                            className="text-xs"
                            value={draft.body_text}
                            onChange={e =>
                              setDraft(prev =>
                                prev ? { ...prev, body_text: e.target.value } : prev
                              )
                            }
                            data-testid="comms-email-text-input"
                          />
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="comms-sms-body">
                          {t('短信正文内容', 'SMS Message Body')}
                        </Label>
                        <Textarea
                          id="comms-sms-body"
                          ref={bodyTextareaRef}
                          readOnly={!canManage}
                          rows={4}
                          className="text-sm leading-relaxed"
                          value={draft.body_text}
                          onFocus={() => {
                            lastFocusedFieldRef.current = 'body'
                          }}
                          onChange={e =>
                            setDraft(prev => (prev ? { ...prev, body_text: e.target.value } : prev))
                          }
                          data-testid="comms-sms-body-input"
                        />
                        <p className="text-[11px] text-muted-foreground">
                          {t(
                            '建议在句末保留退订提示（如 Reply STOP to opt out.），正文禁止包含电话号码。',
                            'Keep an opt-out reminder (e.g., Reply STOP to opt out.). Phone numbers are not permitted in SMS body.'
                          )}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Clickable Allowed Variable Tags */}
                  {selectedTemplate.allowed_variables.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="text-xs font-medium text-foreground">
                        {canManage
                          ? t('点击插入可用变量标签', 'Click to Insert Allowed Variables')
                          : t('可用变量标签', 'Allowed Variables')}
                      </div>
                      <div className="flex flex-wrap gap-1.5" data-testid="comms-variable-tags">
                        {selectedTemplate.allowed_variables.map(varName => (
                          <button
                            key={varName}
                            type="button"
                            disabled={!canManage}
                            onClick={() => handleInsertVariable(varName)}
                            data-testid={`comms-var-chip-${varName}`}
                            className={`rounded-md border border-[#E5E2DC] bg-[#FAF9F6] px-2 py-1 font-mono text-[11px] text-foreground transition-colors dark:border-zinc-800 dark:bg-zinc-900 ${
                              canManage
                                ? 'cursor-pointer hover:border-[#0B0B0B] hover:bg-white dark:hover:border-zinc-500'
                                : 'cursor-default opacity-80'
                            }`}
                          >
                            {`{{${varName}}}`}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Real-Time Preview Panel */}
              {selectedTemplate.channel === 'email' ? (
                <Card
                  className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                  data-testid="comms-email-preview-card"
                >
                  <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Eye className="h-4 w-4 text-foreground" />
                        <CardTitle className="text-sm font-semibold">
                          {t('品牌信封实时预览', 'Live Brand Envelope Preview')}
                        </CardTitle>
                        {previewLoading && (
                          <span className="text-[11px] text-muted-foreground">
                            {t('更新中...', 'Updating...')}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <div className="inline-flex rounded-md border border-[#E5E2DC] p-0.5 dark:border-zinc-800">
                          <button
                            type="button"
                            onClick={() => setPreviewAppearance('light')}
                            data-testid="comms-preview-light-btn"
                            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] cursor-pointer ${
                              previewAppearance === 'light'
                                ? 'bg-[#0B0B0B] text-white dark:bg-white dark:text-black'
                                : 'text-muted-foreground hover:text-foreground'
                            }`}
                          >
                            <Sun className="h-3 w-3" />
                            {t('浅色', 'Light')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPreviewAppearance('dark')}
                            data-testid="comms-preview-dark-btn"
                            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] cursor-pointer ${
                              previewAppearance === 'dark'
                                ? 'bg-[#0B0B0B] text-white dark:bg-white dark:text-black'
                                : 'text-muted-foreground hover:text-foreground'
                            }`}
                          >
                            <Moon className="h-3 w-3" />
                            {t('深色', 'Dark')}
                          </button>
                        </div>
                        {canManage && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={previewLoading}
                            onClick={() => void fetchEmailPreview(selectedTemplate, draft)}
                            data-testid="comms-email-preview-refresh"
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${previewLoading ? 'animate-spin' : ''}`}
                            />
                            {t('刷新预览', 'Refresh')}
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 pt-0">
                    {previewError && (
                      <Alert variant="destructive" data-testid="comms-email-preview-error">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertDescription className="text-xs">{previewError}</AlertDescription>
                      </Alert>
                    )}
                    {effectiveEmailPreview && (
                      <>
                        <div className="rounded-md border border-[#E5E2DC] bg-[#FAF9F6] px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900">
                          <span className="text-muted-foreground">{t('预览主题：', 'Subject: ')}</span>
                          <span className="font-medium text-foreground" data-testid="comms-email-preview-subject">
                            {effectiveEmailPreview.subject}
                          </span>
                        </div>
                        <div className="overflow-hidden rounded-lg border border-[#E5E2DC] dark:border-zinc-800">
                          <iframe
                            title={t('邮件实时沙盒预览', 'Email Live Preview')}
                            sandbox=""
                            referrerPolicy="no-referrer"
                            className="h-[420px] w-full border-0 bg-white"
                            srcDoc={buildSandboxedEmailSrcDoc(
                              effectiveEmailPreview.html,
                              previewAppearance
                            )}
                            data-testid="comms-email-preview-iframe"
                          />
                        </div>
                      </>
                    )}
                  </CardContent>
                </Card>
              ) : (
                smsPreview && (
                  <Card
                    className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                    data-testid="comms-sms-preview-card"
                  >
                    <CardHeader className="pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Smartphone className="h-4 w-4 text-foreground" />
                          <CardTitle className="text-sm font-semibold">
                            {t('手机短信实时预览与合规检查', 'Live SMS Preview & Compliance Check')}
                          </CardTitle>
                        </div>
                        <Badge
                          variant={
                            smsPreview.analysis.segment_count > 10
                              ? 'destructive'
                              : smsPreview.analysis.segment_count > 1
                                ? 'warning'
                                : 'outline'
                          }
                          className="tabular-nums"
                          data-testid="comms-sms-segment-badge"
                        >
                          {t(
                            `${smsPreview.analysis.character_count} 字符 · 预计 ${smsPreview.analysis.segment_count} 条计费`,
                            `${smsPreview.analysis.character_count} chars · ${smsPreview.analysis.segment_count} segment${smsPreview.analysis.segment_count === 1 ? '' : 's'}`
                          )}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4 pt-0">
                      {/* Phone SMS Bubble */}
                      <div className="rounded-xl border border-[#E5E2DC] bg-[#FAF9F6] p-4 dark:border-zinc-800 dark:bg-zinc-900">
                        <div className="mx-auto max-w-sm space-y-2">
                          <div className="text-center text-[11px] font-medium text-muted-foreground">
                            365D4U · {t('短信预览', 'Text Message')}
                          </div>
                          <div
                            className="rounded-2xl rounded-tl-sm border border-[#E5E2DC] bg-[#FFFFFF] px-4 py-3 text-sm leading-relaxed text-[#0B0B0B] whitespace-pre-wrap break-words dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                            data-testid="comms-sms-bubble-preview"
                          >
                            {smsPreview.renderedText || t('（暂无短信正文）', '(Empty SMS body)')}
                          </div>
                        </div>
                      </div>

                      {/* Billing & Encoding Strip */}
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] px-3.5 py-2.5 text-xs dark:border-zinc-800"
                        data-testid="comms-sms-segment-summary"
                      >
                        <div className="text-muted-foreground">
                          <span className="font-medium text-foreground">
                            {t('短信分段计费提示：', 'Segment Billing: ')}
                          </span>
                          {smsPreview.analysis.encoding === 'GSM-7'
                            ? t(
                                '标准英文与数字字符（单条最多 160 字，多条按 153 字/条计费）',
                                'Standard characters (160 chars for 1 segment, 153 chars/segment when multi-part)'
                              )
                            : t(
                                '含中文、全角标点或表情符号（单条最多 70 字，多条按 67 字/条计费）',
                                'Includes Chinese, Unicode, or emoji (70 chars for 1 segment, 67 chars/segment when multi-part)'
                              )}
                        </div>
                        <span className="font-mono text-xs font-medium text-foreground tabular-nums">
                          {smsPreview.analysis.units}{' '}
                          {smsPreview.analysis.encoding === 'GSM-7'
                            ? `/ ${smsPreview.analysis.segment_count <= 1 ? 160 : smsPreview.analysis.segment_count * 153}`
                            : `/ ${smsPreview.analysis.segment_count <= 1 ? 70 : smsPreview.analysis.segment_count * 67}`}
                        </span>
                      </div>

                      <Separator />

                      {/* Traffic-Light Compliance Alerts */}
                      <div className="space-y-2.5" data-testid="comms-sms-compliance-panel">
                        {smsPreview.analysis.embedded_phone && (
                          <Alert variant="destructive" data-testid="sms-compliance-error-phone">
                            <ShieldAlert className="h-4 w-4" />
                            <AlertTitle className="text-xs">
                              {t('合规拦截：正文检测到电话号码', 'Blocked: Phone Number Detected')}
                            </AlertTitle>
                            <AlertDescription className="text-xs">
                              {t(
                                '北美运营商与平台合规规则禁止在短信正文中嵌入电话号码。请先删除正文中的电话号码，否则无法保存或发送。',
                                'Phone numbers are not allowed inside SMS body text. Remove the phone number to save or send.'
                              )}
                            </AlertDescription>
                          </Alert>
                        )}

                        {smsPreview.analysis.segment_count > 10 && (
                          <Alert variant="destructive" data-testid="sms-compliance-error-segments">
                            <ShieldAlert className="h-4 w-4" />
                            <AlertTitle className="text-xs">
                              {t('合规拦截：短信长度超出 10 条分段上限', 'Blocked: Exceeds 10 Segments')}
                            </AlertTitle>
                            <AlertDescription className="text-xs">
                              {t(
                                `当前正文预计拆分为 ${smsPreview.analysis.segment_count} 条计费，超过单次发送上限（10 条），请精简内容。`,
                                `Message spans ${smsPreview.analysis.segment_count} segments (max 10). Shorten the text to save.`
                              )}
                            </AlertDescription>
                          </Alert>
                        )}

                        {(smsPreview.missingTrackingUrl || smsPreview.hasDisallowedHostInShipped) && (
                          <Alert variant="destructive" data-testid="sms-compliance-error-tracking">
                            <ShieldAlert className="h-4 w-4" />
                            <AlertTitle className="text-xs">
                              {t('发货短信链接校验未通过', 'Shipped SMS Link Check Failed')}
                            </AlertTitle>
                            <AlertDescription className="text-xs">
                              {t(
                                '发货通知短信必须保留 {{TRACKING_URL}} 物流链接变量，且不能在固定文案中写入其他外链。',
                                'Order shipped SMS must include {{TRACKING_URL}} and cannot hardcode other external links.'
                              )}
                            </AlertDescription>
                          </Alert>
                        )}

                        {smsPreview.analysis.unapproved_hosts.length > 0 && (
                          <Alert variant="warning" data-testid="sms-compliance-warning-hosts">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertTitle className="text-xs">
                              {t('外链域名提醒：发现非官网白名单链接', 'Warning: Unapproved Link Domain')}
                            </AlertTitle>
                            <AlertDescription className="text-xs">
                              {t(
                                `检测到非官网白名单域名：${smsPreview.analysis.unapproved_hosts.join(', ')}。正式发送时将被合规拦截，请替换为官网链接或在「通道与收件配置」中维护白名单。`,
                                `Detected link domain outside approved hosts: ${smsPreview.analysis.unapproved_hosts.join(', ')}. Live delivery will block unapproved domains.`
                              )}
                            </AlertDescription>
                          </Alert>
                        )}

                        {!smsBlockedByCompliance &&
                          smsPreview.analysis.unapproved_hosts.length === 0 && (
                            <div
                              className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300"
                              data-testid="sms-compliance-ok"
                            >
                              <CheckCircle2 className="h-4 w-4 shrink-0" />
                              <span>
                                {t(
                                  '合规检查通过：未包含电话号码，链接域名符合白名单要求。',
                                  'Compliance passed: no embedded phone numbers and all links match approved domains.'
                                )}
                              </span>
                            </div>
                          )}
                      </div>
                    </CardContent>
                  </Card>
                )
              )}
            </>
          )}
        </div>
      </div>

      {/* Test Send Modal */}
      {selectedTemplate && canManage && (
        <CommsTestSendDialog
          open={testDialogOpen}
          onOpenChange={setTestDialogOpen}
          channel={selectedTemplate.channel}
          templates={templates}
          initialTemplateKey={selectedTemplate.template_key}
          smsProviderMode={smsProviderMode}
          smsRoutingPolicy={smsRoutingPolicy}
          onViewLogs={onSwitchToLogs}
        />
      )}
    </div>
  )
}
