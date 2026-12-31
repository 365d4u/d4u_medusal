'use client'

import * as React from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Mail,
  MessageSquare,
  Send,
  ShieldCheck,
} from 'lucide-react'
import { toast } from 'sonner'
import { useAdminI18n } from '@/lib/i18n'
import {
  commsApi,
  formatCommsError,
  normalizeSmsNumber,
  resolveSmsTestRoutePreview,
  translateCommsStatus,
  translateDeliveryErrorCode,
  translateSmsProvider,
  translateSmsProviderMode,
  translateSmsProviderShort,
  translateTemplateName,
  type CommsChannel,
  type CommsSendResult,
  type CommsTemplate,
  type SmsProvider,
  type SmsProviderMode,
  type SmsRoutingPolicy,
  type SmsTestRoutePreview,
} from '@/lib/comms-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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

interface CommsTestSendDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  channel: CommsChannel
  templates: CommsTemplate[]
  initialTemplateKey?: string
  smsProviderMode: SmsProviderMode
  smsRoutingPolicy?: SmsRoutingPolicy
  onSent?: (result: CommsSendResult) => void
  onViewLogs?: () => void
}

type ProviderOverrideSelection = 'policy' | SmsProvider

interface SubmittedTestContext {
  requestedDryRun: boolean
  mode: SmsProviderMode
  routePreview: SmsTestRoutePreview
}

export function CommsTestSendDialog({
  open,
  onOpenChange,
  channel,
  templates,
  initialTemplateKey,
  smsProviderMode,
  smsRoutingPolicy,
  onSent,
  onViewLogs,
}: CommsTestSendDialogProps) {
  const { locale, t } = useAdminI18n()

  const channelTemplates = React.useMemo(
    () => templates.filter(item => item.channel === channel),
    [templates, channel]
  )

  const [templateKey, setTemplateKey] = React.useState(initialTemplateKey || '')
  const [recipient, setRecipient] = React.useState('')
  const [dryRun, setDryRun] = React.useState(true)
  const [providerOverride, setProviderOverride] =
    React.useState<ProviderOverrideSelection>('policy')
  const [sampleMessage, setSampleMessage] = React.useState('We have received your request.')
  const [submitting, setSubmitting] = React.useState(false)
  const [errorText, setErrorText] = React.useState<string | null>(null)
  const [result, setResult] = React.useState<CommsSendResult | null>(null)
  const [submittedContext, setSubmittedContext] = React.useState<SubmittedTestContext | null>(null)

  React.useEffect(() => {
    if (!open) return
    const fallbackKey =
      initialTemplateKey && channelTemplates.some(item => item.template_key === initialTemplateKey)
        ? initialTemplateKey
        : channelTemplates[0]?.template_key || ''
    setTemplateKey(fallbackKey)
    setDryRun(true)
    setProviderOverride('policy')
    setErrorText(null)
    setResult(null)
    setSubmittedContext(null)
  }, [open, initialTemplateKey, channelTemplates])

  React.useEffect(() => {
    if (smsProviderMode !== 'crm_gateway') {
      setProviderOverride('policy')
    }
  }, [smsProviderMode])

  const selectedTemplate = React.useMemo(
    () => channelTemplates.find(item => item.template_key === templateKey) || null,
    [channelTemplates, templateKey]
  )

  const activeOverride: SmsProvider | undefined =
    channel === 'sms' && smsProviderMode === 'crm_gateway' && providerOverride !== 'policy'
      ? providerOverride
      : undefined

  const currentRoutePreview = React.useMemo(
    () =>
      resolveSmsTestRoutePreview(
        smsProviderMode,
        smsRoutingPolicy,
        templateKey,
        activeOverride
      ),
    [smsProviderMode, smsRoutingPolicy, templateKey, activeOverride]
  )

  const formatRouteHitLabel = React.useCallback(
    (preview: SmsTestRoutePreview): string => {
      if (preview.source === 'disabled') {
        return t('通道未启用', 'SMS Disabled')
      }
      if (preview.source === 'dry_run') {
        return t('模拟测试通道', 'Simulation Channel')
      }
      if (preview.source === 'direct' && preview.primaryProvider) {
        return preview.primaryProvider === 'telnyx'
          ? t('直连 Telnyx', 'Direct Telnyx')
          : t('Zernio 独立号', 'Zernio Direct')
      }
      if (preview.primaryProvider) {
        const providerShort = translateSmsProviderShort(preview.primaryProvider)
        const accountSuffix = preview.primaryAccountId ? ` (${preview.primaryAccountId})` : ''
        if (preview.source === 'override') {
          return t(
            `CRM Outbox · ${providerShort}${accountSuffix}（指定单通道测试）`,
            `CRM Outbox · ${providerShort}${accountSuffix} (Single-channel override)`
          )
        }
        if (preview.source === 'template_override') {
          return t(
            `CRM Outbox · ${providerShort}${accountSuffix}（按模板单独指定）`,
            `CRM Outbox · ${providerShort}${accountSuffix} (Template override)`
          )
        }
        return t(
          `CRM Outbox · ${providerShort}${accountSuffix}（按全局默认策略）`,
          `CRM Outbox · ${providerShort}${accountSuffix} (Global default policy)`
        )
      }
      return translateSmsProviderMode(smsProviderMode, locale).label
    },
    [locale, smsProviderMode, t]
  )

  const needsSupportMessage =
    channel === 'sms' && selectedTemplate?.template_key === 'sms_customer_support_reply'

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedTemplate) return
    setErrorText(null)
    setResult(null)

    const trimmedRecipient = recipient.trim()
    if (!trimmedRecipient) {
      setErrorText(
        channel === 'email'
          ? t('请输入测试收件邮箱。', 'Please enter a test email address.')
          : t('请输入测试接收手机号。', 'Please enter a test phone number.')
      )
      return
    }

    const formattedRecipient =
      channel === 'sms' ? normalizeSmsNumber(trimmedRecipient) : trimmedRecipient

    const variables: Record<string, string> = {}
    if (needsSupportMessage && sampleMessage.trim()) {
      variables.MESSAGE = sampleMessage.trim()
    }

    const snapshot: SubmittedTestContext = {
      requestedDryRun: dryRun,
      mode: smsProviderMode,
      routePreview: currentRoutePreview,
    }

    setSubmitting(true)
    try {
      const res = await commsApi.testSend(
        channel === 'email'
          ? {
              channel: 'email',
              template_key: selectedTemplate.template_key,
              recipient: formattedRecipient,
              variables,
              dry_run: dryRun,
            }
          : {
              channel: 'sms',
              template_key: selectedTemplate.template_key,
              recipient: formattedRecipient,
              variables,
              dry_run: dryRun,
              ...(activeOverride ? { provider_override: activeOverride } : {}),
            }
      )
      setResult(res)
      setSubmittedContext(snapshot)
      onSent?.(res)
      toast.success(
        dryRun
          ? t('模拟测试已记录', 'Simulated test recorded')
          : t('测试发送已提交', 'Test message submitted')
      )
    } catch (err) {
      setErrorText(formatCommsError(err, locale))
    } finally {
      setSubmitting(false)
    }
  }

  const smsModeLabel = translateSmsProviderMode(smsProviderMode, locale).label

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="comms-test-send-dialog"
      >
        <DialogHeader>
          <div className="flex items-center gap-2">
            {channel === 'email' ? (
              <Mail className="h-4 w-4 text-foreground" />
            ) : (
              <MessageSquare className="h-4 w-4 text-foreground" />
            )}
            <DialogTitle>
              {channel === 'email'
                ? t('发送测试邮件', 'Send Test Email')
                : t('发送测试短信', 'Send Test SMS')}
            </DialogTitle>
          </div>
          <DialogDescription>
            {t(
              '测试发送将使用当前已保存的模板内容，并自动写入发送记录方便核查。',
              'Test sends use the currently saved template and are recorded in Delivery Logs.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="comms-test-template">{t('测试模板', 'Template')}</Label>
            <Select value={templateKey} onValueChange={setTemplateKey}>
              <SelectTrigger id="comms-test-template" data-testid="comms-test-template-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {channelTemplates.map(item => (
                  <SelectItem key={item.template_key} value={item.template_key}>
                    {translateTemplateName(item.template_key, item.name, locale)}
                    {!item.enabled ? ` (${t('已停用', 'Disabled')})` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedTemplate && !selectedTemplate.enabled && (
              <p className="text-[11px] text-amber-700 dark:text-amber-400">
                {t(
                  '提示：该模板目前处于停用状态，提交测试将被系统自动跳过。',
                  'Note: This template is currently disabled and will be skipped when sent.'
                )}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="comms-test-recipient">
              {channel === 'email' ? t('测试收件邮箱', 'Test Email Address') : t('测试接收手机号', 'Test Phone Number')}
            </Label>
            <Input
              id="comms-test-recipient"
              value={recipient}
              onChange={e => setRecipient(e.target.value)}
              placeholder={
                channel === 'email'
                  ? 'ops@365d4u.com'
                  : t('+1 415 555 0199（支持美加 10 位号码）', '+1 415 555 0199 (10-digit US/CA supported)')
              }
              data-testid="comms-test-recipient-input"
            />
          </div>

          {needsSupportMessage && (
            <div className="space-y-1.5">
              <Label htmlFor="comms-test-sample-message">
                {t('示例回复正文（{{MESSAGE}}）', 'Sample Reply Text ({{MESSAGE}})')}
              </Label>
              <Input
                id="comms-test-sample-message"
                value={sampleMessage}
                onChange={e => setSampleMessage(e.target.value)}
                data-testid="comms-test-sample-message-input"
              />
            </div>
          )}

          {/* Optional SMS Test Channel Override */}
          {channel === 'sms' && (
            <div className="space-y-1.5">
              <Label htmlFor="comms-test-provider-override">
                {t('指定测试通道（可选）', 'Target Test Channel (Optional)')}
              </Label>
              <Select
                value={providerOverride}
                disabled={smsProviderMode !== 'crm_gateway'}
                onValueChange={val => setProviderOverride(val as ProviderOverrideSelection)}
              >
                <SelectTrigger
                  id="comms-test-provider-override"
                  data-testid="comms-test-provider-override-select"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="policy" data-testid="comms-test-provider-option-policy">
                    {t('按当前路由策略', 'Follow Current Routing Policy')}
                  </SelectItem>
                  {smsProviderMode === 'crm_gateway' && (
                    <>
                      <SelectItem value="telnyx" data-testid="comms-test-provider-option-telnyx">
                        {t('仅测试 Telnyx 通道', 'Test Telnyx Channel Only')}
                      </SelectItem>
                      <SelectItem value="zernio" data-testid="comms-test-provider-option-zernio">
                        {t('仅测试 Zernio 通道', 'Test Zernio Channel Only')}
                      </SelectItem>
                    </>
                  )}
                </SelectContent>
              </Select>
              <p
                className="text-[11px] leading-relaxed text-muted-foreground"
                data-testid="comms-test-route-preview"
              >
                {smsProviderMode === 'crm_gateway'
                  ? activeOverride
                    ? t(
                        `本次仅经 CRM Outbox 测试 ${translateSmsProvider(activeOverride, locale)}，不会自动切换备用通道。`,
                        `Probes ${translateSmsProvider(activeOverride, locale)} via CRM Outbox only; failover is skipped.`
                      )
                    : currentRoutePreview.primaryProvider
                      ? currentRoutePreview.fallbackProvider
                        ? t(
                            `预计命中：${translateSmsProvider(currentRoutePreview.primaryProvider, locale)}（故障回退：${translateSmsProvider(currentRoutePreview.fallbackProvider, locale)}）。`,
                            `Resolved route: ${translateSmsProvider(currentRoutePreview.primaryProvider, locale)} (failover: ${translateSmsProvider(currentRoutePreview.fallbackProvider, locale)}).`
                          )
                        : t(
                            `预计命中：${translateSmsProvider(currentRoutePreview.primaryProvider, locale)}（未开启故障回退）。`,
                            `Resolved route: ${translateSmsProvider(currentRoutePreview.primaryProvider, locale)} (no failover).`
                          )
                      : t('按当前已保存的路由策略执行。', 'Uses the saved routing policy.')
                  : t(
                      `当前为「${smsModeLabel}」模式；切换为「经 CRM Outbox 统一发送」后可单独指定 Telnyx 或 Zernio 测试通道。`,
                      `Current mode: ${smsModeLabel}. Switch to Via CRM Outbox to probe Telnyx or Zernio individually.`
                    )}
              </p>
            </div>
          )}

          {/* Send mode selector: Simulation vs Live */}
          <div className="space-y-2">
            <Label>{t('发送方式', 'Delivery Mode')}</Label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setDryRun(true)}
                data-testid="comms-test-mode-dry-run"
                className={`rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                  dryRun
                    ? 'border-[#0B0B0B] bg-[#FAF9F6] dark:border-white dark:bg-zinc-900'
                    : 'border-[#E5E2DC] bg-[#FFFFFF] hover:bg-muted/40 dark:border-zinc-800 dark:bg-zinc-950'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {t('模拟测试模式', 'Simulation Mode')}
                  </span>
                  <Badge variant={dryRun ? 'default' : 'muted'} className="text-[10px]">
                    {t('推荐', 'Safe')}
                  </Badge>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  {t('仅做全链路校验并记录日志，不向客户真正发信，不产生费用。', 'Validates and logs the test without sending a real message or incurring fees.')}
                </p>
              </button>

              <button
                type="button"
                onClick={() => setDryRun(false)}
                data-testid="comms-test-mode-live"
                className={`rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                  !dryRun
                    ? 'border-amber-600 bg-amber-50/70 dark:border-amber-500 dark:bg-amber-950/30'
                    : 'border-[#E5E2DC] bg-[#FFFFFF] hover:bg-muted/40 dark:border-zinc-800 dark:bg-zinc-950'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {t('真实发送', 'Live Send')}
                  </span>
                  <Badge variant={!dryRun ? 'warning' : 'muted'} className="text-[10px]">
                    {t('实发', 'Live')}
                  </Badge>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  {channel === 'sms'
                    ? t(`按当前通道模式（${smsModeLabel}）提交发送，测试环境仍受白名单保护。`, `Submits via current SMS mode (${smsModeLabel}). Test env allowlist still applies.`)
                    : t('通过发信服务器真实投递至上方测试邮箱。', 'Delivers an actual email to the test inbox above.')}
                </p>
              </button>
            </div>
          </div>

          {!dryRun && (
            <Alert variant="warning" data-testid="comms-test-live-warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle className="text-xs">
                {t('当前已切换为「真实发送」', 'Live Send Selected')}
              </AlertTitle>
              <AlertDescription className="text-xs">
                {channel === 'sms'
                  ? t(
                      '请确认收件号码属于内部测试手机；短信入队后可在「发送记录」查看运营商最终送达状态。',
                      'Verify this is an internal test phone. Check Delivery Logs for final carrier status.'
                    )
                  : t(
                      '请确认收件邮箱属于内部测试账号，避免误发给真实客户。',
                      'Verify this is an internal test inbox so no customer receives a test email.'
                    )}
              </AlertDescription>
            </Alert>
          )}

          {errorText && (
            <Alert variant="destructive" data-testid="comms-test-send-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">{errorText}</AlertDescription>
            </Alert>
          )}

          {result && (
            <div
              className="rounded-lg border border-[#E5E2DC] bg-[#FAF9F6] p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-900"
              data-testid="comms-test-send-result"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  {result.status === 'failed' || result.status === 'suppressed' ? (
                    <AlertTriangle className="h-4 w-4 text-red-600" />
                  ) : result.status === 'dry_run' ? (
                    <ShieldCheck className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                  )}
                  <span>{t('测试结果', 'Test Result')}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {submittedContext && (
                    <Badge
                      variant={
                        result.status === 'dry_run' || submittedContext.requestedDryRun
                          ? 'info'
                          : 'warning'
                      }
                      className="text-[10px]"
                      data-testid="comms-test-send-mode-badge"
                    >
                      {result.status === 'dry_run' || submittedContext.requestedDryRun
                        ? t('模拟测试', 'Simulated')
                        : t('真实发送', 'Live Send')}
                    </Badge>
                  )}
                  <Badge
                    variant={
                      result.status === 'failed' || result.status === 'suppressed'
                        ? 'destructive'
                        : result.status === 'skipped'
                          ? 'warning'
                          : 'success'
                    }
                    data-testid="comms-test-send-status-badge"
                  >
                    {translateCommsStatus(result.status, locale)}
                  </Badge>
                </div>
              </div>
              <div className="mt-2 space-y-1 text-[11px] text-muted-foreground">
                {channel === 'sms' && submittedContext && (
                  <div className="text-foreground" data-testid="comms-test-send-channel-hit">
                    <span className="text-muted-foreground">
                      {t('命中通道', 'Matched Channel')}:{' '}
                    </span>
                    <span className="font-medium">
                      {formatRouteHitLabel(submittedContext.routePreview)}
                    </span>
                  </div>
                )}
                <div className="font-mono tabular-nums">
                  {t('记录编号', 'Delivery ID')}: {result.id}
                </div>
                {result.error_code && (
                  <div className="text-red-700 dark:text-red-400">
                    {translateDeliveryErrorCode(result.error_code, locale)}
                  </div>
                )}
              </div>
              {onViewLogs && (
                <div className="mt-2.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    onClick={() => {
                      onOpenChange(false)
                      onViewLogs()
                    }}
                  >
                    {t('前往发送记录查看', 'View in Delivery Logs')}
                  </Button>
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t('关闭', 'Close')}
            </Button>
            <Button
              type="submit"
              disabled={submitting || !selectedTemplate}
              className="bg-[#0B0B0B] text-white hover:bg-[#1F1F1F] dark:bg-white dark:text-black dark:hover:bg-zinc-200"
              data-testid="comms-test-send-submit"
            >
              <Send className="h-3.5 w-3.5" />
              {submitting
                ? t('正在提交...', 'Sending...')
                : dryRun
                  ? t('执行模拟测试', 'Run Simulation')
                  : t('立即真实发送', 'Send Live Test')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
