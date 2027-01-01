'use client'

import * as React from 'react'
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  Link2,
  Loader2,
  MessageSquare,
  MinusCircle,
  Radio,
  Upload,
  X,
} from 'lucide-react'
import {
  bannerPreviewSrc,
  formatNewYorkTimeFromBeijingInput,
  getBannerScheduleRangeError,
  type HomeBannerDraft,
  type HomepageBannerClickAction,
} from '@/lib/homepage-banners'
import { useAdminI18n } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

export interface HomeBannerRowEditorProps {
  draft: HomeBannerDraft
  realIndex: number
  canWrite: boolean
  saving: boolean
  pcUploading: boolean
  mobileUploading: boolean
  showTextFields: boolean
  onToggleTextFields: () => void
  onUpdate: (updater: (prev: HomeBannerDraft) => HomeBannerDraft) => void
  onUploadImage: (slot: 'pc' | 'mobile', file: File | null | undefined) => void
  onCollapse: () => void
}

function hasAnyOptionalCopy(draft: HomeBannerDraft): boolean {
  return Boolean(
    draft.alt.trim() ||
      draft.eyebrow.trim() ||
      draft.title.trim() ||
      draft.subtitle.trim() ||
      draft.ctaLabel.trim()
  )
}

export function HomeBannerRowEditor({
  draft,
  realIndex,
  canWrite,
  saving,
  pcUploading,
  mobileUploading,
  showTextFields,
  onToggleTextFields,
  onUpdate,
  onUploadImage,
  onCollapse,
}: HomeBannerRowEditorProps) {
  const { locale, t } = useAdminI18n()
  const startNy = formatNewYorkTimeFromBeijingInput(draft.startsAtBeijing)
  const endNy = formatNewYorkTimeFromBeijingInput(draft.endsAtBeijing)
  const rangeError = getBannerScheduleRangeError(draft, locale)
  const hasCopy = hasAnyOptionalCopy(draft)
  const mobilePreviewSrc = draft.mobileImageUrl.trim() || draft.pcImageUrl.trim()

  return (
    <div
      className="space-y-4 border-t border-border bg-[#fafaf8] p-4 dark:bg-muted/25"
      data-testid={`home-banner-editor-${realIndex}`}
    >
      {/* 1. Desktop & Mobile Artwork Uploads + Previews */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        {/* Desktop Cover (2000×888) */}
        <div className="space-y-2 rounded-lg border border-border bg-card p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-foreground">
                {t('电脑端封面图', 'Desktop Artwork')}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t('推荐尺寸 2000 × 888', 'Recommended 2000 × 888')}
              </div>
            </div>
            <label className="inline-flex shrink-0">
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                disabled={!canWrite || saving || pcUploading}
                onChange={e => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  onUploadImage('pc', file)
                }}
                data-testid={`home-banner-pc-file-${realIndex}`}
              />
              <span
                className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-muted px-2.5 text-xs font-medium text-foreground transition-colors ${
                  !canWrite || saving || pcUploading
                    ? 'pointer-events-none opacity-50'
                    : 'cursor-pointer hover:border-primary hover:bg-primary hover:text-primary-foreground'
                }`}
              >
                {pcUploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {pcUploading ? t('上传中...', 'Uploading...') : t('上传图片', 'Upload')}
              </span>
            </label>
          </div>

          <div className="relative aspect-[2000/888] w-full overflow-hidden rounded-md border border-border bg-muted">
            {draft.pcImageUrl.trim() ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={bannerPreviewSrc(draft.pcImageUrl.trim())}
                alt={draft.alt.trim() || `Desktop Banner #${realIndex + 1}`}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground">
                <ImageIcon className="h-5 w-5" />
                <span className="text-[11px]">
                  {t('暂未设置电脑端图片（2000×888）', 'No desktop image yet (2000×888)')}
                </span>
              </div>
            )}
          </div>

          <Input
            value={draft.pcImageUrl}
            disabled={!canWrite || saving}
            placeholder={t('或粘贴电脑端图片链接（https://...）', 'Or paste desktop image URL')}
            onChange={e => {
              const val = e.target.value
              onUpdate(prev => ({ ...prev, pcImageUrl: val }))
            }}
            className="h-8 border-border bg-background text-xs"
            data-testid={`home-banner-pc-url-${realIndex}`}
          />
        </div>

        {/* Mobile Cover (1200×1200) */}
        <div className="space-y-2 rounded-lg border border-border bg-card p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-foreground">
                {t('手机端封面图', 'Mobile Artwork')}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t('推荐 1200 × 1200（留空沿用电脑端）', 'Recommended 1200 × 1200 (optional)')}
              </div>
            </div>
            <label className="inline-flex shrink-0">
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                disabled={!canWrite || saving || mobileUploading}
                onChange={e => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  onUploadImage('mobile', file)
                }}
                data-testid={`home-banner-mobile-file-${realIndex}`}
              />
              <span
                className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-muted px-2.5 text-xs font-medium text-foreground transition-colors ${
                  !canWrite || saving || mobileUploading
                    ? 'pointer-events-none opacity-50'
                    : 'cursor-pointer hover:border-primary hover:bg-primary hover:text-primary-foreground'
                }`}
              >
                {mobileUploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {mobileUploading ? t('上传中...', 'Uploading...') : t('上传图片', 'Upload')}
              </span>
            </label>
          </div>

          <div className="flex items-center gap-3">
            <div className="relative h-[108px] w-[108px] shrink-0 overflow-hidden rounded-md border border-border bg-muted">
              {mobilePreviewSrc ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={bannerPreviewSrc(mobilePreviewSrc)}
                  alt={draft.alt.trim() || `Mobile Banner #${realIndex + 1}`}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground">
                  <ImageIcon className="h-4 w-4" />
                  <span className="text-[10px]">1200×1200</span>
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {draft.mobileImageUrl.trim()
                  ? t('已配置独立手机端方图。', 'Using dedicated 1:1 mobile artwork.')
                  : draft.pcImageUrl.trim()
                    ? t('当前留空，手机端将自动沿用电脑端图片。', 'Blank — mobile will fall back to desktop artwork.')
                    : t('上传 1:1 方图可让手机首屏文字更清晰。', 'Upload a 1:1 square image for crisp mobile display.')}
              </p>
              <Input
                value={draft.mobileImageUrl}
                disabled={!canWrite || saving}
                placeholder={t('或粘贴手机端图片链接（可选）', 'Or paste mobile image URL (optional)')}
                onChange={e => {
                  const val = e.target.value
                  onUpdate(prev => ({ ...prev, mobileImageUrl: val }))
                }}
                className="h-8 border-border bg-background text-xs"
                data-testid={`home-banner-mobile-url-${realIndex}`}
              />
            </div>
          </div>
        </div>
      </div>

      {/* 2. Scheduling Panel (Beijing Time UTC+8 -> Live US Eastern EST/EDT) */}
      <div className="space-y-3 rounded-lg border border-border bg-card p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <CalendarClock className="h-3.5 w-3.5 text-foreground" />
            {t('定时上下架排期（按北京时间 UTC+8 设置）', 'Schedule (Beijing Time, UTC+8)')}
          </div>
          <span className="text-[11px] text-muted-foreground">
            {t(
              '实时对照美东时间（自动适配冬/夏令时），到点前台自动切换',
              'Live US Eastern (EST/EDT) preview — storefront switches automatically on time'
            )}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {/* Starts At */}
          <div className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <Label
                htmlFor={`banner-start-${draft.id}`}
                className="text-xs font-medium text-foreground"
              >
                {t('定时上架时间（北京时间）', 'Start Time (Beijing)')}
              </Label>
              {draft.startsAtBeijing && canWrite && !saving && (
                <button
                  type="button"
                  onClick={() => onUpdate(prev => ({ ...prev, startsAtBeijing: '' }))}
                  className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                  data-testid={`home-banner-start-clear-${realIndex}`}
                >
                  <X className="h-3 w-3" />
                  {t('清除', 'Clear')}
                </button>
              )}
            </div>
            <Input
              id={`banner-start-${draft.id}`}
              type="datetime-local"
              value={draft.startsAtBeijing}
              disabled={!canWrite || saving}
              onChange={e => {
                const val = e.target.value
                onUpdate(prev => ({ ...prev, startsAtBeijing: val }))
              }}
              className="h-8 border-border bg-background text-xs tabular-nums"
              data-testid={`home-banner-start-${realIndex}`}
            />
            <div
              className="text-[11px] text-muted-foreground tabular-nums"
              data-testid={`home-banner-start-ny-${realIndex}`}
            >
              {startNy ? (
                <span className="inline-flex items-center gap-1 font-medium text-foreground">
                  <span className="font-normal text-muted-foreground">
                    {t('对应美东时间：', 'US Eastern: ')}
                  </span>
                  {startNy}
                </span>
              ) : (
                <span className="text-muted-foreground">
                  {t('留空 = 保存后立即生效', 'Leave blank to go live immediately')}
                </span>
              )}
            </div>
          </div>

          {/* Ends At */}
          <div className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <Label
                htmlFor={`banner-end-${draft.id}`}
                className="text-xs font-medium text-foreground"
              >
                {t('定时下架时间（北京时间）', 'End Time (Beijing)')}
              </Label>
              {draft.endsAtBeijing && canWrite && !saving && (
                <button
                  type="button"
                  onClick={() => onUpdate(prev => ({ ...prev, endsAtBeijing: '' }))}
                  className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                  data-testid={`home-banner-end-clear-${realIndex}`}
                >
                  <X className="h-3 w-3" />
                  {t('清除', 'Clear')}
                </button>
              )}
            </div>
            <Input
              id={`banner-end-${draft.id}`}
              type="datetime-local"
              value={draft.endsAtBeijing}
              disabled={!canWrite || saving}
              onChange={e => {
                const val = e.target.value
                onUpdate(prev => ({ ...prev, endsAtBeijing: val }))
              }}
              className="h-8 border-border bg-background text-xs tabular-nums"
              data-testid={`home-banner-end-${realIndex}`}
            />
            <div
              className="text-[11px] text-muted-foreground tabular-nums"
              data-testid={`home-banner-end-ny-${realIndex}`}
            >
              {endNy ? (
                <span className="inline-flex items-center gap-1 font-medium text-foreground">
                  <span className="font-normal text-muted-foreground">
                    {t('对应美东时间：', 'US Eastern: ')}
                  </span>
                  {endNy}
                </span>
              ) : (
                <span className="text-muted-foreground">
                  {t('留空 = 长期展示直至手动下架', 'Leave blank to display indefinitely')}
                </span>
              )}
            </div>
          </div>
        </div>

        {rangeError && (
          <p
            className="text-xs font-medium text-red-600 dark:text-red-400"
            data-testid={`home-banner-range-error-${realIndex}`}
          >
            {rangeError}
          </p>
        )}
      </div>

      {/* 3. Click Action & Live Sale Toggle */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
        <div className="space-y-2.5 rounded-lg border border-border bg-card p-3.5">
          <div className="text-xs font-semibold text-foreground">
            {t('点击行为', 'Click Behavior')}
          </div>
          <div
            className="flex flex-wrap gap-2"
            role="radiogroup"
            aria-label={t('点击行为', 'Click Behavior')}
          >
            {(
              [
                {
                  value: 'link',
                  icon: Link2,
                  zh: '跳转链接',
                  en: 'Open Link',
                },
                {
                  value: 'contact_menu',
                  icon: MessageSquare,
                  zh: '呼出 Message Us 联系菜单',
                  en: 'Open Message Us Menu',
                },
                {
                  value: 'none',
                  icon: MinusCircle,
                  zh: '纯展示（不可点击）',
                  en: 'Display Only',
                },
              ] as const
            ).map(option => {
              const Icon = option.icon
              const active = draft.clickAction === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={!canWrite || saving}
                  onClick={() =>
                    onUpdate(prev => ({
                      ...prev,
                      clickAction: option.value as HomepageBannerClickAction,
                    }))
                  }
                  data-testid={`home-banner-action-${realIndex}-${option.value}`}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-foreground hover:bg-muted'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t(option.zh, option.en)}
                </button>
              )
            })}
          </div>

          {draft.clickAction === 'link' ? (
            <div className="space-y-1">
              <Label
                htmlFor={`banner-link-${draft.id}`}
                className="text-[11px] text-muted-foreground"
              >
                {t(
                  '跳转地址（必填，支持站内路径如 /shop 或完整网址）',
                  'Destination Link (required, e.g. /shop or https://...)'
                )}
              </Label>
              <Input
                id={`banner-link-${draft.id}`}
                value={draft.linkUrl}
                disabled={!canWrite || saving}
                placeholder="/shop"
                onChange={e => {
                  const val = e.target.value
                  onUpdate(prev => ({ ...prev, linkUrl: val }))
                }}
                className="h-8 border-border bg-background text-xs"
                data-testid={`home-banner-link-${realIndex}`}
              />
            </div>
          ) : draft.clickAction === 'contact_menu' ? (
            <p className="text-[11px] text-muted-foreground">
              {t(
                '访客点击 Banner 时留在首页，直接弹出右下角 Message Us 联系菜单。',
                'Clicking the banner opens the Message Us contact menu right on the homepage.'
              )}
            </p>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              {t(
                '纯视觉海报展示，前台不绑定点击跳转，不会自动附加默认链接。',
                'Pure visual display — no click link or default fallback will be added.'
              )}
            </p>
          )}
        </div>

        {/* Live Sale Switch */}
        <div className="rounded-lg border border-border bg-card px-3.5 py-3 lg:w-[260px]">
          <div className="flex items-center justify-between gap-3">
            <Label
              htmlFor={`banner-live-sale-${draft.id}`}
              className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-foreground"
            >
              <Radio className="h-3.5 w-3.5 text-foreground" />
              {t('直播专场时保留展示', 'Keep During Live Sale')}
            </Label>
            <Switch
              id={`banner-live-sale-${draft.id}`}
              checked={draft.showDuringLiveSale}
              disabled={!canWrite || saving}
              onCheckedChange={checked =>
                onUpdate(prev => ({
                  ...prev,
                  showDuringLiveSale: checked,
                }))
              }
              data-testid={`home-banner-live-sale-${realIndex}`}
            />
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
            {t(
              '开启后，官网有直播热卖商品时该 Banner 仍保留展示。',
              'When enabled, this banner remains visible while Live Sale products are active.'
            )}
          </p>
        </div>
      </div>

      {/* 4. Optional Copy & Alt Text + Footer Collapse Action */}
      <div className="rounded-lg border border-border bg-card px-3.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onToggleTextFields}
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            data-testid={`home-banner-copy-toggle-${realIndex}`}
          >
            {showTextFields ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
            {t(
              '可选文字与无障碍说明（纯图 Banner 可全部留空）',
              'Optional Copy & Alt Text (leave blank for image-only banners)'
            )}
            {hasCopy && !showTextFields && (
              <span className="ml-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground">
                {t('已填说明', 'Filled')}
              </span>
            )}
          </button>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onCollapse}
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            data-testid={`home-banner-collapse-btn-${realIndex}`}
          >
            <ChevronUp className="h-3.5 w-3.5" />
            {t('收起编辑', 'Collapse')}
          </Button>
        </div>

        {showTextFields && (
          <div className="mt-3 grid grid-cols-1 gap-3 border-t border-border pt-3 md:grid-cols-2">
            <div className="space-y-1 md:col-span-2">
              <Label
                htmlFor={`banner-alt-${draft.id}`}
                className="text-[11px] text-muted-foreground"
              >
                {t('图片说明（无障碍与搜索描述）', 'Image Description (Alt Text)')}
              </Label>
              <Input
                id={`banner-alt-${draft.id}`}
                value={draft.alt}
                disabled={!canWrite || saving}
                placeholder={t('例如：2027 新年定制活动主图', 'e.g. New Year Custom Jewelry Campaign')}
                onChange={e => {
                  const val = e.target.value
                  onUpdate(prev => ({ ...prev, alt: val }))
                }}
                className="h-8 border-border bg-background text-xs"
                data-testid={`home-banner-alt-${realIndex}`}
              />
            </div>
            <div className="space-y-1">
              <Label
                htmlFor={`banner-eyebrow-${draft.id}`}
                className="text-[11px] text-muted-foreground"
              >
                {t('眉标（可选）', 'Eyebrow (Optional)')}
              </Label>
              <Input
                id={`banner-eyebrow-${draft.id}`}
                value={draft.eyebrow}
                disabled={!canWrite || saving}
                placeholder={t('留空则不显示', 'Optional')}
                onChange={e => {
                  const val = e.target.value
                  onUpdate(prev => ({ ...prev, eyebrow: val }))
                }}
                className="h-8 border-border bg-background text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label
                htmlFor={`banner-title-${draft.id}`}
                className="text-[11px] text-muted-foreground"
              >
                {t('主标题（可选）', 'Headline (Optional)')}
              </Label>
              <Input
                id={`banner-title-${draft.id}`}
                value={draft.title}
                disabled={!canWrite || saving}
                placeholder={t('留空则不显示', 'Optional')}
                onChange={e => {
                  const val = e.target.value
                  onUpdate(prev => ({ ...prev, title: val }))
                }}
                className="h-8 border-border bg-background text-xs"
                data-testid={`home-banner-title-${realIndex}`}
              />
            </div>
            <div className="space-y-1">
              <Label
                htmlFor={`banner-subtitle-${draft.id}`}
                className="text-[11px] text-muted-foreground"
              >
                {t('副标题（可选）', 'Subtitle (Optional)')}
              </Label>
              <Input
                id={`banner-subtitle-${draft.id}`}
                value={draft.subtitle}
                disabled={!canWrite || saving}
                placeholder={t('留空则不显示', 'Optional')}
                onChange={e => {
                  const val = e.target.value
                  onUpdate(prev => ({ ...prev, subtitle: val }))
                }}
                className="h-8 border-border bg-background text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label
                htmlFor={`banner-cta-${draft.id}`}
                className="text-[11px] text-muted-foreground"
              >
                {t('按钮文案（可选）', 'Button Label (Optional)')}
              </Label>
              <Input
                id={`banner-cta-${draft.id}`}
                value={draft.ctaLabel}
                disabled={!canWrite || saving}
                placeholder={t('留空则不显示', 'Optional')}
                onChange={e => {
                  const val = e.target.value
                  onUpdate(prev => ({ ...prev, ctaLabel: val }))
                }}
                className="h-8 border-border bg-background text-xs"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
