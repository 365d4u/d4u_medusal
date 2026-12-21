'use client'

import * as React from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ExternalLink,
  Info,
  MessageCircle,
  Plus,
  Smartphone,
  Trash2,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import {
  CONTACT_DISPLAY_MAX,
  CONTACT_POOL_MAX_COOKIE_DAYS,
  CONTACT_POOL_MAX_NUMBERS,
  CONTACT_POOL_MIN_COOKIE_DAYS,
  CONTACT_PUBLIC_LABEL_MAX,
  CONTACT_STAFF_LABEL_MAX,
  CONTACT_WHATSAPP_GREETING_MAX,
  PRIMARY_SMS_CONTACT,
  addPoolRow,
  buildSafeWhatsAppPreviewUrl,
  computePoolPinReassignmentImpact,
  formatContactPhoneDisplay,
  movePoolRow,
  normalizeContactPhone,
  removePoolRow,
  updatePoolRowPhone,
  type ContactMessagingDraft,
  type ContactPoolKind,
  type ContactPoolRowDraft,
  type PoolValidationErrors,
} from '@/lib/contact-channels-api'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

export interface ContactNumberPoolEditorProps {
  kind: ContactPoolKind
  sectionId: string
  draft: ContactMessagingDraft
  baselineRows: readonly ContactPoolRowDraft[]
  greeting?: string
  onGreetingChange?: (next: string) => void
  onChange: (updater: (prev: ContactMessagingDraft) => ContactMessagingDraft) => void
  errors: PoolValidationErrors
  disabled: boolean
}

export function ContactNumberPoolEditor({
  kind,
  sectionId,
  draft,
  baselineRows,
  greeting = '',
  onGreetingChange,
  onChange,
  errors,
  disabled,
}: ContactNumberPoolEditorProps) {
  const { t } = useAdminI18n()
  const isSms = kind === 'sms'
  const prefix = isSms ? 'sms' : 'whatsapp'

  const activeNumbers = React.useMemo(
    () => draft.numbers.filter(row => row.enabled),
    [draft.numbers]
  )
  const activeCount = activeNumbers.length

  const modeBadge = React.useMemo(() => {
    if (!draft.visible) {
      return {
        variant: 'muted' as const,
        label: t('渠道已隐藏', 'Channel Hidden'),
      }
    }
    if (isSms && !draft.poolEnabled) {
      return {
        variant: 'outline' as const,
        label: t('默认主号模式', 'Primary Default'),
      }
    }
    if (!isSms && !draft.poolEnabled) {
      return {
        variant: 'warning' as const,
        label: t('号码池已暂停', 'Pool Paused'),
      }
    }
    if (activeCount <= 1) {
      return {
        variant: 'default' as const,
        label: t('单号模式', 'Single Number'),
      }
    }
    return {
      variant: 'success' as const,
      label: t('多号粘性分流', 'Sticky Rotation'),
    }
  }, [activeCount, draft.poolEnabled, draft.visible, isSms, t])

  const pinImpact = React.useMemo(
    () => computePoolPinReassignmentImpact(draft.numbers, baselineRows),
    [draft.numbers, baselineRows]
  )

  const sampleWaPreviewPhone = React.useMemo(() => {
    if (isSms) return null
    const firstActive = activeNumbers.find(row => Boolean(normalizeContactPhone(row.phone)))
    if (firstActive) return firstActive.phone
    const firstAny = draft.numbers.find(row => Boolean(normalizeContactPhone(row.phone)))
    return firstAny?.phone ?? null
  }, [activeNumbers, draft.numbers, isSms])

  const waPreviewUrl = React.useMemo(() => {
    if (isSms || !sampleWaPreviewPhone) return null
    return buildSafeWhatsAppPreviewUrl(sampleWaPreviewPhone, greeting)
  }, [greeting, isSms, sampleWaPreviewPhone])

  const Icon = isSms ? Smartphone : MessageCircle

  return (
    <Card
      id={sectionId}
      className="scroll-mt-20 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
      data-testid={`contact-pool-card-${prefix}`}
    >
      <CardHeader className="pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="flex items-center gap-2 text-base text-[#0B0B0B] dark:text-zinc-100">
                <Icon className="h-4 w-4 shrink-0" />
                {isSms ? t('iMessage / SMS 号码池', 'iMessage / SMS Number Pool') : t('WhatsApp 号码池', 'WhatsApp Number Pool')}
              </CardTitle>
              <Badge variant={draft.visible ? 'success' : 'muted'} data-testid={`${prefix}-visible-badge`}>
                {draft.visible ? t('前台展示', 'Visible') : t('已隐藏', 'Hidden')}
              </Badge>
              <Badge variant={modeBadge.variant} data-testid={`${prefix}-mode-badge`}>
                {modeBadge.label}
              </Badge>
              <Badge variant="outline" className="tabular-nums" data-testid={`${prefix}-active-count`}>
                {t(`${activeCount} 个启用号`, `${activeCount} active`)}
              </Badge>
            </div>
            <CardDescription className="text-xs leading-relaxed">
              {isSms
                ? t(
                    '控制官网 iMessage / SMS 渠道显示状态、主号回退策略以及多号粘性分流池。',
                    'Manage storefront iMessage / SMS visibility, primary fallback, and sticky multi-number rotation.'
                  )
                : t(
                    '1 个启用号 = 单号模式，2 个及以上启用号 = 自动按设定天数进行粘性分流（独立 Cookie 绑定，不与 SMS 互相干扰）。',
                    '1 active number = Single mode; 2+ active numbers = automatic sticky rotation with an independent WhatsApp pin cookie.'
                  )}
            </CardDescription>
          </div>

          <div className="flex items-center gap-2.5 shrink-0 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900">
            <Label
              htmlFor={`${prefix}-visible-switch`}
              className="text-xs font-medium text-[#0B0B0B] dark:text-zinc-100 cursor-pointer"
            >
              {t('渠道总开关', 'Channel Visible')}
            </Label>
            <Switch
              id={`${prefix}-visible-switch`}
              checked={draft.visible}
              disabled={disabled}
              aria-label={
                isSms
                  ? t('开启或隐藏 iMessage / SMS 渠道', 'Toggle iMessage / SMS channel visibility')
                  : t('开启或隐藏 WhatsApp 渠道', 'Toggle WhatsApp channel visibility')
              }
              onCheckedChange={checked =>
                onChange(curr => ({
                  ...curr,
                  visible: checked,
                  // For WhatsApp, enabling visibility ensures the pool is active so the single switch feels intuitive.
                  poolEnabled: !isSms && checked ? true : curr.poolEnabled,
                }))
              }
              data-testid={`${prefix}-visible-switch`}
            />
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* SMS-specific pool toggle explanation */}
        {isSms ? (
          <div
            className="flex flex-col gap-3 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-zinc-900"
            data-testid="sms-pool-toggle-box"
          >
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Label
                  htmlFor="sms-pool-enabled-switch"
                  className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100 cursor-pointer"
                >
                  {t('启用 SMS 号码分流池', 'Enable SMS Number Pool')}
                </Label>
                <Badge variant={draft.poolEnabled ? 'success' : 'muted'}>
                  {draft.poolEnabled ? t('号码池生效', 'Pool Active') : t('沿用默认主号', 'Primary Fallback')}
                </Badge>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t(
                  `关闭分流池时沿用默认主号 ${PRIMARY_SMS_CONTACT.display}，已配置号码会安全保留；如需彻底隐藏 SMS 请关闭上方渠道总开关。`,
                  `When pool is OFF, storefront falls back to the default primary number ${PRIMARY_SMS_CONTACT.display} while safely keeping configured rows. Turn OFF the Channel Visible switch above to hide SMS completely.`
                )}
              </p>
            </div>
            <Switch
              id="sms-pool-enabled-switch"
              checked={draft.poolEnabled}
              disabled={disabled}
              aria-label={t('启用 SMS 号码分流池', 'Enable SMS Number Pool')}
              onCheckedChange={checked =>
                onChange(curr => ({
                  ...curr,
                  poolEnabled: checked,
                }))
              }
              data-testid="sms-pool-enabled-switch"
            />
          </div>
        ) : !draft.poolEnabled && draft.visible ? (
          <Alert variant="warning" data-testid="whatsapp-pool-paused-warning">
            <AlertTriangle className="h-4 w-4" />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <AlertDescription className="text-xs">
                {t(
                  '当前 WhatsApp 号码池处于关闭状态，前台不会展示 WhatsApp 入口。点击右侧按钮可重新激活号码池。',
                  'WhatsApp pool is currently paused, so WhatsApp will not appear on the storefront. Re-enable the pool to publish.'
                )}
              </AlertDescription>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => onChange(curr => ({ ...curr, poolEnabled: true }))}
                data-testid="whatsapp-enable-pool-btn"
              >
                {t('激活号码池', 'Activate Pool')}
              </Button>
            </div>
          </Alert>
        ) : null}

        {errors.poolMaster && (
          <Alert variant="destructive" data-testid={`${prefix}-pool-error`}>
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="text-xs">{errors.poolMaster}</AlertDescription>
          </Alert>
        )}

        {/* Public Label + Cookie Sticky Days */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label
                htmlFor={`${prefix}-public-label`}
                className="text-xs font-medium text-[#0B0B0B] dark:text-zinc-100"
              >
                {t('前台展示名称', 'Public Label')}
              </Label>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {draft.public_label.length}/{CONTACT_PUBLIC_LABEL_MAX}
              </span>
            </div>
            <Input
              id={`${prefix}-public-label`}
              value={draft.public_label}
              maxLength={CONTACT_PUBLIC_LABEL_MAX}
              disabled={disabled}
              aria-invalid={Boolean(errors.public_label)}
              placeholder={isSms ? 'iMessage / SMS' : 'WhatsApp'}
              onChange={e => {
                const val = e.target.value
                onChange(curr => ({ ...curr, public_label: val }))
              }}
              data-testid={`${prefix}-public-label`}
              className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
            />
            {errors.public_label && (
              <p
                className="text-xs font-medium text-red-600"
                data-testid={`${prefix}-public-label-error`}
              >
                {errors.public_label}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label
              htmlFor={`${prefix}-cookie-days`}
              className="text-xs font-medium text-[#0B0B0B] dark:text-zinc-100"
            >
              {t('访客粘性天数（1–365 天）', 'Sticky Cookie Duration (1–365 days)')}
            </Label>
            <div className="flex items-center gap-2.5">
              <Input
                id={`${prefix}-cookie-days`}
                type="number"
                min={CONTACT_POOL_MIN_COOKIE_DAYS}
                max={CONTACT_POOL_MAX_COOKIE_DAYS}
                step={1}
                value={draft.cookie_days}
                disabled={disabled}
                aria-invalid={Boolean(errors.cookie_days)}
                onChange={e => {
                  const val = e.target.value
                  onChange(curr => ({ ...curr, cookie_days: val }))
                }}
                data-testid={`${prefix}-cookie-days`}
                className="max-w-[140px] border-[#E5E2DC] bg-[#FFFFFF] tabular-nums dark:border-zinc-800 dark:bg-zinc-950"
              />
              <span className="text-xs text-muted-foreground">
                {t('默认 30 天，多号分流时锁定同一访客分配号码', 'Default 30 days; keeps repeat visitors on the same number')}
              </span>
            </div>
            {errors.cookie_days && (
              <p
                className="text-xs font-medium text-red-600"
                data-testid={`${prefix}-cookie-days-error`}
              >
                {errors.cookie_days}
              </p>
            )}
          </div>
        </div>

        {/* WhatsApp Default Greeting + Live wa.me Preview */}
        {!isSms && onGreetingChange && (
          <div className="space-y-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label
                htmlFor="whatsapp-greeting"
                className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100"
              >
                {t('默认问候语（可选，留空则不预填消息）', 'Default Greeting (Optional, blank = no prefilled text)')}
              </Label>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {greeting.length}/{CONTACT_WHATSAPP_GREETING_MAX}
              </span>
            </div>
            <Textarea
              id="whatsapp-greeting"
              rows={2}
              maxLength={CONTACT_WHATSAPP_GREETING_MAX}
              value={greeting}
              disabled={disabled}
              aria-invalid={Boolean(errors.greeting)}
              placeholder={t(
                '例如：Hi 365D4U, I would like to inquire about custom jewelry.',
                'e.g. Hi 365D4U, I would like to inquire about custom jewelry.'
              )}
              onChange={e => onGreetingChange(e.target.value)}
              data-testid="whatsapp-greeting-input"
              className="border-[#E5E2DC] bg-[#FFFFFF] text-xs dark:border-zinc-800 dark:bg-zinc-950"
            />
            {errors.greeting && (
              <p
                className="text-xs font-medium text-red-600"
                data-testid="whatsapp-greeting-error"
              >
                {errors.greeting}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-muted-foreground">
                  {t('实时链接预览（基于首个启用号码）', 'Live Generated Link Preview (first active number)')}
                </div>
                <div
                  className="mt-0.5 break-all font-mono text-xs text-[#0B0B0B] dark:text-zinc-200"
                  data-testid="whatsapp-link-preview"
                >
                  {waPreviewUrl ??
                    t('请先配置至少一个有效 E.164 号码以生成预览链接', 'Enter a valid E.164 number to preview link')}
                </div>
              </div>
              {waPreviewUrl && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  asChild
                  className="shrink-0 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                >
                  <a
                    href={waPreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="whatsapp-test-link"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {t('新窗口测试链接', 'Test Link')}
                  </a>
                </Button>
              )}
            </div>
          </div>
        )}

        <Separator className="bg-[#E5E2DC] dark:bg-zinc-800" />

        {/* Pin Reassignment Warning */}
        {pinImpact.hasImpact && (
          <Alert variant="warning" data-testid={`${prefix}-pin-impact-warning`}>
            <Info className="h-4 w-4" />
            <AlertDescription className="text-xs leading-relaxed">
              {t(
                '提示：您停用、修改号码或移除了原本启用中的条目。保存后，原 Cookie 绑定到这些号码的回访客户将自动重新分配至其余启用号码。',
                'Heads up: You disabled, replaced, or removed a previously active number. Visitors pinned to it via cookie will automatically reassign to remaining active numbers after saving.'
              )}
            </AlertDescription>
          </Alert>
        )}

        {/* Numbers List Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
            {isSms ? t('SMS 号码列表', 'SMS Pool Numbers') : t('WhatsApp 号码列表', 'WhatsApp Pool Numbers')}{' '}
            <span className="font-normal text-muted-foreground tabular-nums">
              ({draft.numbers.length}/{CONTACT_POOL_MAX_NUMBERS})
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || draft.numbers.length >= CONTACT_POOL_MAX_NUMBERS}
            onClick={() =>
              onChange(curr => ({
                ...curr,
                numbers: addPoolRow(curr.numbers, kind),
              }))
            }
            data-testid={`${prefix}-add-number-btn`}
            className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('添加号码', 'Add Number')}
          </Button>
        </div>

        {/* Rows */}
        {draft.numbers.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3] py-6 text-center text-xs text-muted-foreground dark:border-zinc-800 dark:bg-zinc-900">
            {t('暂无号码，点击「添加号码」新增一条。', 'No numbers configured. Click "Add Number" to add one.')}
          </div>
        ) : (
          <div className="space-y-3">
            {draft.numbers.map((row, idx) => {
              const rowErr = errors.rows[row.rowKey]
              const normalized = normalizeContactPhone(row.phone)
              const autoDisplay = normalized ? formatContactPhoneDisplay(normalized) : ''
              const idRotated = row.originId !== null && row.id !== row.originId
              const isLastActiveInRequiredPool =
                draft.visible && draft.poolEnabled && row.enabled && activeCount <= 1
              const rowWaUrl =
                !isSms && normalized ? buildSafeWhatsAppPreviewUrl(normalized, greeting) : null

              return (
                <div
                  key={row.rowKey}
                  className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 space-y-3 dark:border-zinc-800 dark:bg-zinc-900"
                  data-testid={`${prefix}-row-${idx}`}
                >
                  {/* Row Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <Badge variant="outline" className="bg-[#FFFFFF] tabular-nums dark:bg-zinc-950">
                        #{idx + 1}
                      </Badge>
                      <Badge
                        variant="muted"
                        className="font-mono text-[11px]"
                        data-testid={`${prefix}-row-id-${idx}`}
                      >
                        {row.id}
                      </Badge>
                      <Badge variant={row.enabled ? 'success' : 'muted'}>
                        {row.enabled ? t('启用中', 'Active') : t('已停用', 'Disabled')}
                      </Badge>
                      {idRotated && (
                        <Badge
                          variant="warning"
                          className="text-[11px]"
                          data-testid={`${prefix}-row-id-rotated-${idx}`}
                        >
                          {t('号码已换 · 新标识', 'Phone changed · New ID')}
                        </Badge>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className="flex items-center gap-2 mr-1">
                        <Label
                          htmlFor={`${prefix}-row-enabled-${idx}`}
                          className="text-xs text-muted-foreground cursor-pointer"
                        >
                          {t('启用', 'Enabled')}
                        </Label>
                        <Switch
                          id={`${prefix}-row-enabled-${idx}`}
                          checked={row.enabled}
                          disabled={disabled}
                          aria-label={t(`启用第 ${idx + 1} 个号码`, `Enable number #${idx + 1}`)}
                          onCheckedChange={checked =>
                            onChange(curr => ({
                              ...curr,
                              numbers: curr.numbers.map((entry, j) =>
                                j === idx ? { ...entry, enabled: checked } : entry
                              ),
                            }))
                          }
                          data-testid={`${prefix}-row-enabled-${idx}`}
                        />
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={disabled || idx === 0}
                        aria-label={t(`上移第 ${idx + 1} 个号码`, `Move number #${idx + 1} up`)}
                        onClick={() =>
                          onChange(curr => ({
                            ...curr,
                            numbers: movePoolRow(curr.numbers, idx, idx - 1),
                          }))
                        }
                        data-testid={`${prefix}-row-up-${idx}`}
                        className="h-8 w-8 p-0 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={disabled || idx === draft.numbers.length - 1}
                        aria-label={t(`下移第 ${idx + 1} 个号码`, `Move number #${idx + 1} down`)}
                        onClick={() =>
                          onChange(curr => ({
                            ...curr,
                            numbers: movePoolRow(curr.numbers, idx, idx + 1),
                          }))
                        }
                        data-testid={`${prefix}-row-down-${idx}`}
                        className="h-8 w-8 p-0 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={disabled || isLastActiveInRequiredPool}
                        title={
                          isLastActiveInRequiredPool
                            ? t(
                                '启用中的号码池至少需保留 1 个有效号码',
                                'Keep at least one active number while this pool is enabled'
                              )
                            : t('删除号码', 'Delete number')
                        }
                        aria-label={t(`删除第 ${idx + 1} 个号码`, `Delete number #${idx + 1}`)}
                        onClick={() => {
                          if (isLastActiveInRequiredPool) return
                          onChange(curr => ({
                            ...curr,
                            numbers: removePoolRow(curr.numbers, idx),
                          }))
                        }}
                        data-testid={`${prefix}-row-delete-${idx}`}
                        className="h-8 w-8 p-0 border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-600" />
                      </Button>
                    </div>
                  </div>

                  {/* Row Inputs */}
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                    {/* 1. Phone */}
                    <div className="space-y-1">
                      <Label
                        htmlFor={`${prefix}-phone-${idx}`}
                        className="text-xs text-muted-foreground"
                      >
                        {t('号码（含国际区号）', 'Phone Number (E.164)')}
                      </Label>
                      <Input
                        id={`${prefix}-phone-${idx}`}
                        value={row.phone}
                        disabled={disabled}
                        placeholder={isSms ? '+1 (929) 872-7151' : '+1 (617) 309-7363'}
                        aria-invalid={Boolean(rowErr?.phone)}
                        onChange={e => {
                          const val = e.target.value
                          onChange(curr => ({
                            ...curr,
                            numbers: updatePoolRowPhone(curr.numbers, idx, val, kind),
                          }))
                        }}
                        data-testid={`${prefix}-phone-${idx}`}
                        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                      />
                      {rowErr?.phone ? (
                        <p
                          className="text-xs font-medium text-red-600"
                          data-testid={`${prefix}-phone-error-${idx}`}
                        >
                          {rowErr.phone}
                        </p>
                      ) : normalized ? (
                        <p className="break-all font-mono text-[11px] text-muted-foreground">
                          {autoDisplay} · {isSms ? `sms:${normalized}` : rowWaUrl ?? normalized}
                        </p>
                      ) : null}
                    </div>

                    {/* 2. Optional Display Override */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <Label
                          htmlFor={`${prefix}-display-${idx}`}
                          className="text-xs text-muted-foreground"
                        >
                          {t('前台展示格式（可选覆盖）', 'Public Display (Optional)')}
                        </Label>
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {row.display.length}/{CONTACT_DISPLAY_MAX}
                        </span>
                      </div>
                      <Input
                        id={`${prefix}-display-${idx}`}
                        value={row.display}
                        maxLength={CONTACT_DISPLAY_MAX}
                        disabled={disabled}
                        placeholder={autoDisplay || '+1 (929) 872-7151'}
                        aria-invalid={Boolean(rowErr?.display)}
                        onChange={e => {
                          const val = e.target.value
                          onChange(curr => ({
                            ...curr,
                            numbers: curr.numbers.map((entry, j) =>
                              j === idx ? { ...entry, display: val } : entry
                            ),
                          }))
                        }}
                        data-testid={`${prefix}-display-${idx}`}
                        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                      />
                      {rowErr?.display ? (
                        <p
                          className="text-xs font-medium text-red-600"
                          data-testid={`${prefix}-display-error-${idx}`}
                        >
                          {rowErr.display}
                        </p>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">
                          {t('留空时自动格式化号码展示', 'Auto-formatted from phone when blank')}
                        </p>
                      )}
                    </div>

                    {/* 3. Internal Remark (Internal Only Badge!) */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <Label
                          htmlFor={`${prefix}-label-${idx}`}
                          className="flex items-center gap-1.5 text-xs text-muted-foreground"
                        >
                          <span>{t('内部备注', 'Internal Note')}</span>
                          <Badge
                            variant="outline"
                            className="border-[#E5E2DC] bg-[#FFFFFF] px-1.5 py-0 text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300"
                          >
                            {t('仅内部可见', 'Internal only')}
                          </Badge>
                        </Label>
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {row.label.length}/{CONTACT_STAFF_LABEL_MAX}
                        </span>
                      </div>
                      <Input
                        id={`${prefix}-label-${idx}`}
                        value={row.label}
                        maxLength={CONTACT_STAFF_LABEL_MAX}
                        disabled={disabled}
                        placeholder={t('例如：纽约客服 1 号机', 'e.g. NYC Desk Phone #1')}
                        aria-invalid={Boolean(rowErr?.label)}
                        onChange={e => {
                          const val = e.target.value
                          onChange(curr => ({
                            ...curr,
                            numbers: curr.numbers.map((entry, j) =>
                              j === idx ? { ...entry, label: val } : entry
                            ),
                          }))
                        }}
                        data-testid={`${prefix}-label-${idx}`}
                        className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-700 dark:bg-zinc-950"
                      />
                      {rowErr?.label ? (
                        <p
                          className="text-xs font-medium text-red-600"
                          data-testid={`${prefix}-label-error-${idx}`}
                        >
                          {rowErr.label}
                        </p>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">
                          {t('绝不会下发到前台或展示给访客', 'Never exposed to storefront APIs or customers')}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
