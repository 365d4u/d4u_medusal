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
  translateCommsStatus,
  translateDeliveryErrorCode,
  translateSmsProviderMode,
  translateTemplateName,
  type CommsChannel,
  type CommsSendResult,
  type CommsTemplate,
  type SmsProviderMode,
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
  onSent?: (result: CommsSendResult) => void
  onViewLogs?: () => void
}

export function CommsTestSendDialog({
  open,
  onOpenChange,
  channel,
  templates,
  initialTemplateKey,
  smsProviderMode,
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
  const [sampleMessage, setSampleMessage] = React.useState('We have received your request.')
  const [submitting, setSubmitting] = React.useState(false)
  const [errorText, setErrorText] = React.useState<string | null>(null)
  const [result, setResult] = React.useState<CommsSendResult | null>(null)

  React.useEffect(() => {
    if (!open) return
    const fallbackKey =
      initialTemplateKey && channelTemplates.some(item => item.template_key === initialTemplateKey)
        ? initialTemplateKey
        : channelTemplates[0]?.template_key || ''
    setTemplateKey(fallbackKey)
    setDryRun(true)
    setErrorText(null)
    setResult(null)
  }, [open, initialTemplateKey, channelTemplates])

  const selectedTemplate = React.useMemo(
    () => channelTemplates.find(item => item.template_key === templateKey) || null,
    [channelTemplates, templateKey]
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
            }
      )
      setResult(res)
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
                    <ShieldCheck className="h-4 w-4 text-emerald-700" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  )}
                  <span>{t('测试结果', 'Test Result')}</span>
                </div>
                <Badge
                  variant={
                    result.status === 'failed' || result.status === 'suppressed'
                      ? 'destructive'
                      : result.status === 'skipped'
                        ? 'warning'
                        : 'success'
                  }
                >
                  {translateCommsStatus(result.status, locale)}
                </Badge>
              </div>
              <div className="mt-2 space-y-1 text-[11px] text-muted-foreground">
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
