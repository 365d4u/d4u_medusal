'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  CreditCard,
  Globe,
  Megaphone,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  Trash2,
  X,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  applyTopAdsToHomepage,
  extractTopAdsFromHomepage,
  formatPhase3Error,
  normalizeBlockedWords,
  phase3Api,
  reorderTopAds,
  translateWebsiteSectionKey,
  validateStorePaymentSettings,
  validateTopAds,
  type PaymentConnectionsResponse,
  type RedactedPaymentConnections,
  type ReviewModerationSettings,
  type StorePaymentSettings,
  type TopAdItem,
  type WebsiteContentRecord,
} from '@/lib/phase3-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'

type SubSection = 'website' | 'payments' | 'connections' | 'moderation'

function extractScalarFields(value: Record<string, unknown> | null | undefined): Array<[string, string]> {
  if (!value || typeof value !== 'object') return []
  const dataNode =
    value.data && typeof value.data === 'object' && !Array.isArray(value.data)
      ? (value.data as Record<string, unknown>)
      : value
  const entries: Array<[string, string]> = []
  for (const [k, v] of Object.entries(dataNode)) {
    if (k.startsWith('_') || k === 'top_ads') continue
    if (typeof v === 'string') {
      entries.push([k, v])
    }
  }
  return entries
}

function applyScalarField(
  value: Record<string, unknown>,
  fieldKey: string,
  nextVal: string
): Record<string, unknown> {
  if (value.data && typeof value.data === 'object' && !Array.isArray(value.data)) {
    return {
      ...value,
      data: {
        ...(value.data as Record<string, unknown>),
        [fieldKey]: nextVal,
      },
    }
  }
  return {
    ...value,
    [fieldKey]: nextVal,
  }
}

export function StoreSettingsPanel() {
  const { locale, t } = useAdminI18n()
  const { session, permissions } = useStaffSession()
  const grantPages = React.useMemo(() => new Set(session?.grant?.pages || []), [session?.grant?.pages])
  const canEditFinance = permissions.canAccessFinance
  const canStoreReviews = permissions.isSuperAdmin || grantPages.has('reviews')
  const canProductReviews = permissions.isSuperAdmin || grantPages.has('product-reviews')

  const [section, setSection] = React.useState<SubSection>('website')

  // Website content & top_ads state
  const [websiteRecords, setWebsiteRecords] = React.useState<WebsiteContentRecord[]>([])
  const [websiteSaved, setWebsiteSaved] = React.useState<WebsiteContentRecord[]>([])
  const [selectedWebsiteKey, setSelectedWebsiteKey] = React.useState<string>('homepage_settings')
  const [topAds, setTopAds] = React.useState<TopAdItem[]>([])
  const [rawJsonDraft, setRawJsonDraft] = React.useState('')
  const [websiteLoading, setWebsiteLoading] = React.useState(true)
  const [websiteError, setWebsiteError] = React.useState<string | null>(null)
  const [websiteDirty, setWebsiteDirty] = React.useState(false)
  const [websiteSaving, setWebsiteSaving] = React.useState(false)

  // Payment settings state
  const [payments, setPayments] = React.useState<StorePaymentSettings | null>(null)
  const [paymentsSaved, setPaymentsSaved] = React.useState<StorePaymentSettings | null>(null)
  const [paymentsEnv, setPaymentsEnv] = React.useState<string | undefined>()
  const [paymentsLoading, setPaymentsLoading] = React.useState(true)
  const [paymentsError, setPaymentsError] = React.useState<string | null>(null)
  const [paymentsDirty, setPaymentsDirty] = React.useState(false)
  const [paymentsSaving, setPaymentsSaving] = React.useState(false)

  // Payment connections state
  const [connectionsMeta, setConnectionsMeta] = React.useState<PaymentConnectionsResponse | null>(null)
  const [connectionsForm, setConnectionsForm] = React.useState<RedactedPaymentConnections | null>(null)
  const [connectionsLoading, setConnectionsLoading] = React.useState(false)
  const [connectionsError, setConnectionsError] = React.useState<string | null>(null)
  const [connectionsDirty, setConnectionsDirty] = React.useState(false)
  const [connectionsSaving, setConnectionsSaving] = React.useState(false)
  const [copiedWebhook, setCopiedWebhook] = React.useState<string | null>(null)

  // Review moderation settings state
  const [storeReviewPolicy, setStoreReviewPolicy] = React.useState<ReviewModerationSettings | null>(null)
  const [storeReviewPolicySaved, setStoreReviewPolicySaved] = React.useState<ReviewModerationSettings | null>(null)
  const [productReviewPolicy, setProductReviewPolicy] = React.useState<ReviewModerationSettings | null>(null)
  const [productReviewPolicySaved, setProductReviewPolicySaved] = React.useState<ReviewModerationSettings | null>(null)
  const [newStoreWord, setNewStoreWord] = React.useState('')
  const [newProductWord, setNewProductWord] = React.useState('')
  const [moderationLoading, setModerationLoading] = React.useState(false)
  const [moderationError, setModerationError] = React.useState<string | null>(null)
  const [moderationSaving, setModerationSaving] = React.useState<string | null>(null)

  const syncWebsiteEditorForKey = React.useCallback(
    (records: WebsiteContentRecord[], key: string) => {
      const rec = records.find(r => r.key === key) || records[0]
      if (!rec) return
      setSelectedWebsiteKey(rec.key)
      if (rec.key === 'homepage_settings') {
        setTopAds(extractTopAdsFromHomepage(rec.value))
      } else {
        setRawJsonDraft(JSON.stringify(rec.value ?? {}, null, 2))
      }
      setWebsiteDirty(false)
    },
    []
  )

  const loadWebsite = React.useCallback(async () => {
    setWebsiteLoading(true)
    setWebsiteError(null)
    try {
      const res = await phase3Api.getWebsiteContent()
      const list = res.records || []
      setWebsiteRecords(list)
      setWebsiteSaved(structuredClone(list))
      const targetKey = list.some(r => r.key === 'homepage_settings')
        ? 'homepage_settings'
        : list[0]?.key || 'homepage_settings'
      syncWebsiteEditorForKey(list, targetKey)
    } catch (err) {
      setWebsiteError(formatPhase3Error(err, locale))
    } finally {
      setWebsiteLoading(false)
    }
  }, [locale, syncWebsiteEditorForKey])

  const loadPayments = React.useCallback(async () => {
    setPaymentsLoading(true)
    setPaymentsError(null)
    try {
      const res = await phase3Api.getPaymentSettings()
      setPayments(res.settings)
      setPaymentsSaved(structuredClone(res.settings))
      setPaymentsEnv(res.environment)
      setPaymentsDirty(false)
    } catch (err) {
      setPaymentsError(formatPhase3Error(err, locale))
    } finally {
      setPaymentsLoading(false)
    }
  }, [locale])

  const loadConnections = React.useCallback(async () => {
    setConnectionsLoading(true)
    setConnectionsError(null)
    try {
      const res = await phase3Api.getPaymentConnections()
      setConnectionsMeta(res)
      setConnectionsForm({
        ...res.connections,
        paypal: { ...res.connections.paypal, client_secret: '' },
        ocean: { ...res.connections.ocean, secure_code: '' },
        applepay: { ...res.connections.applepay, secure_code: '' },
      })
      setConnectionsDirty(false)
    } catch (err) {
      setConnectionsError(formatPhase3Error(err, locale))
    } finally {
      setConnectionsLoading(false)
    }
  }, [locale])

  const loadModeration = React.useCallback(async () => {
    if (!canStoreReviews && !canProductReviews) return
    setModerationLoading(true)
    setModerationError(null)
    try {
      if (canStoreReviews) {
        const sr = await phase3Api.getReviewModerationSettings('reviews')
        setStoreReviewPolicy(sr.settings)
        setStoreReviewPolicySaved(structuredClone(sr.settings))
      }
      if (canProductReviews) {
        const pr = await phase3Api.getReviewModerationSettings('product-reviews')
        setProductReviewPolicy(pr.settings)
        setProductReviewPolicySaved(structuredClone(pr.settings))
      }
    } catch (err) {
      setModerationError(formatPhase3Error(err, locale))
    } finally {
      setModerationLoading(false)
    }
  }, [canStoreReviews, canProductReviews, locale])

  React.useEffect(() => {
    void loadWebsite()
    void loadPayments()
  }, [loadWebsite, loadPayments])

  React.useEffect(() => {
    if (section === 'connections' && !connectionsMeta && !connectionsLoading) {
      void loadConnections()
    }
    if (section === 'moderation' && !storeReviewPolicy && !productReviewPolicy && !moderationLoading) {
      void loadModeration()
    }
  }, [
    section,
    connectionsMeta,
    connectionsLoading,
    loadConnections,
    storeReviewPolicy,
    productReviewPolicy,
    moderationLoading,
    loadModeration,
  ])

  const activeWebsiteRecord = React.useMemo(
    () => websiteRecords.find(r => r.key === selectedWebsiteKey) || null,
    [websiteRecords, selectedWebsiteKey]
  )

  const handleSelectWebsiteKey = (key: string) => {
    setSelectedWebsiteKey(key)
    const rec = websiteRecords.find(r => r.key === key)
    if (rec) {
      if (key === 'homepage_settings') {
        setTopAds(extractTopAdsFromHomepage(rec.value))
      } else {
        setRawJsonDraft(JSON.stringify(rec.value ?? {}, null, 2))
      }
    }
    setWebsiteDirty(false)
    setWebsiteError(null)
  }

  const handleSaveWebsite = async () => {
    if (!activeWebsiteRecord || websiteSaving) return
    setWebsiteError(null)
    let nextValue: Record<string, unknown>
    if (activeWebsiteRecord.key === 'homepage_settings') {
      const check = validateTopAds(topAds, locale)
      if (!check.ok) {
        setWebsiteError(check.error)
        return
      }
      nextValue = applyTopAdsToHomepage(activeWebsiteRecord.value, topAds)
    } else {
      try {
        const parsed = JSON.parse(rawJsonDraft)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setWebsiteError(t('JSON 顶层必须是对象格式。', 'JSON root must be an object.'))
          return
        }
        nextValue = parsed as Record<string, unknown>
      } catch {
        setWebsiteError(t('JSON 格式解析失败，请检查语法。', 'Invalid JSON syntax.'))
        return
      }
    }

    setWebsiteSaving(true)
    try {
      await phase3Api.saveWebsiteContent({
        key: activeWebsiteRecord.key,
        value: nextValue,
        revision: activeWebsiteRecord.version,
      })
      const fresh = await phase3Api.getWebsiteContent()
      const list = fresh.records || []
      setWebsiteRecords(list)
      setWebsiteSaved(structuredClone(list))
      syncWebsiteEditorForKey(list, activeWebsiteRecord.key)
      toast.success(t('官网与公告配置已保存生效', 'Storefront & announcement settings saved'))
    } catch (err) {
      setWebsiteError(formatPhase3Error(err, locale))
    } finally {
      setWebsiteSaving(false)
    }
  }

  const handleResetWebsite = () => {
    const savedList = structuredClone(websiteSaved)
    setWebsiteRecords(savedList)
    syncWebsiteEditorForKey(savedList, selectedWebsiteKey)
    setWebsiteError(null)
    toast.info(t('已还原为上次保存的配置', 'Reset to last saved settings'))
  }

  const handleSavePayments = async () => {
    if (!payments || paymentsSaving || !canEditFinance) return
    setPaymentsError(null)
    const check = validateStorePaymentSettings(payments, locale)
    if (!check.ok) {
      setPaymentsError(check.error)
      return
    }
    setPaymentsSaving(true)
    try {
      const res = await phase3Api.savePaymentSettings(payments)
      setPayments(res.settings)
      setPaymentsSaved(structuredClone(res.settings))
      setPaymentsDirty(false)
      toast.success(t('支付方式与限额策略已保存', 'Payment settings saved'))
    } catch (err) {
      setPaymentsError(formatPhase3Error(err, locale))
    } finally {
      setPaymentsSaving(false)
    }
  }

  const handleSaveConnections = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!connectionsForm || connectionsSaving || !connectionsMeta?.can_edit) return
    setConnectionsError(null)
    setConnectionsSaving(true)
    try {
      const res = await phase3Api.savePaymentConnections(connectionsForm)
      setConnectionsMeta(prev => (prev ? { ...prev, connections: res.connections } : prev))
      setConnectionsForm({
        ...res.connections,
        paypal: { ...res.connections.paypal, client_secret: '' },
        ocean: { ...res.connections.ocean, secure_code: '' },
        applepay: { ...res.connections.applepay, secure_code: '' },
      })
      setConnectionsDirty(false)
      toast.success(t('支付网关连接配置已更新', 'Payment gateway connections saved'))
    } catch (err) {
      setConnectionsError(formatPhase3Error(err, locale))
    } finally {
      setConnectionsSaving(false)
    }
  }

  const handleSaveModeration = async (kind: 'reviews' | 'product-reviews') => {
    const policy = kind === 'reviews' ? storeReviewPolicy : productReviewPolicy
    if (!policy || moderationSaving) return
    setModerationError(null)
    setModerationSaving(kind)
    try {
      const payload: ReviewModerationSettings = {
        revision: policy.revision,
        require_approval: policy.require_approval,
        blocked_words: normalizeBlockedWords(policy.blocked_words),
      }
      const res = await phase3Api.saveReviewModerationSettings(kind, payload)
      if (kind === 'reviews') {
        setStoreReviewPolicy(res.settings)
        setStoreReviewPolicySaved(structuredClone(res.settings))
      } else {
        setProductReviewPolicy(res.settings)
        setProductReviewPolicySaved(structuredClone(res.settings))
      }
      toast.success(t('评价审核策略已保存', 'Review moderation policy saved'))
    } catch (err) {
      setModerationError(formatPhase3Error(err, locale))
    } finally {
      setModerationSaving(null)
    }
  }

  const handleCopyWebhook = async (key: string, val: string) => {
    if (!val) return
    try {
      await navigator.clipboard?.writeText(val)
      setCopiedWebhook(key)
      toast.success(t('已复制回调地址', 'Copied webhook URL'))
      setTimeout(() => setCopiedWebhook(prev => (prev === key ? null : prev)), 1500)
    } catch {
      // ignore
    }
  }

  const activeTopAdsPreview = topAds.filter(item => item.enabled && item.text.trim())
  const homepageScalarFields =
    activeWebsiteRecord?.key === 'homepage_settings'
      ? extractScalarFields(activeWebsiteRecord.value)
      : []

  return (
    <div className="space-y-5" data-testid="store-settings-panel">
      {/* Sub-navigation Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'website', icon: Megaphone, zh: '顶栏公告与官网配置', en: 'Top Ads & Website' },
            { id: 'payments', icon: CreditCard, zh: '支付方式与限额', en: 'Payments & Limits' },
            { id: 'connections', icon: Shield, zh: '支付网关凭据', en: 'Gateway Credentials' },
            { id: 'moderation', icon: MessageSquare, zh: '评价默认审核策略', en: 'Review Moderation' },
          ] as const
        ).map(item => {
          const Icon = item.icon
          const active = section === item.id
          return (
            <Button
              key={item.id}
              type="button"
              size="sm"
              variant={active ? 'default' : 'outline'}
              onClick={() => setSection(item.id)}
              data-testid={`store-subtab-${item.id}`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t(item.zh, item.en)}
            </Button>
          )
        })}
      </div>

      {/* Sub-section 1: Top Ads & Website Content */}
      {section === 'website' && (
        <div className="space-y-4" data-testid="store-section-website">
          {websiteError && (
            <Alert variant="destructive" data-testid="store-website-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{websiteError}</AlertDescription>
            </Alert>
          )}

          {websiteLoading && websiteRecords.length === 0 ? (
            <Card>
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-32 w-full" />
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[230px_minmax(0,1fr)]">
              {/* Website Section Picker */}
              <Card className="h-fit">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">{t('官网内容分区', 'Website Sections')}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 p-2 pt-0">
                  {websiteRecords.map(rec => {
                    const active = rec.key === selectedWebsiteKey
                    return (
                      <button
                        key={rec.key}
                        type="button"
                        onClick={() => handleSelectWebsiteKey(rec.key)}
                        data-testid={`website-section-btn-${rec.key}`}
                        className={
                          active
                            ? 'flex w-full items-center justify-between rounded-md bg-zinc-900 px-3 py-2 text-left text-xs font-medium text-white cursor-pointer'
                            : 'flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:bg-zinc-100 hover:text-foreground cursor-pointer'
                        }
                      >
                        <span className="truncate">{translateWebsiteSectionKey(rec.key, locale)}</span>
                        {active && websiteDirty && (
                          <span className="h-2 w-2 rounded-full bg-amber-400" />
                        )}
                      </button>
                    )
                  })}
                </CardContent>
              </Card>

              {/* Active Website Section Editor */}
              <div className="space-y-4 min-w-0">
                {activeWebsiteRecord?.key === 'homepage_settings' ? (
                  <>
                    {/* Top Ads Structured Editor */}
                    <Card data-testid="top-ads-editor-card">
                      <CardHeader className="pb-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <CardTitle className="flex items-center gap-2 text-base">
                              <Megaphone className="h-4 w-4" />
                              {t('顶栏公告条配置（top_ads）', 'Top Announcement Bar (top_ads)')}
                            </CardTitle>
                            <CardDescription>
                              {t(
                                '支持新增、编辑、排序与开关控制；保存后实时同步至官网顶部公告栏。',
                                'Add, edit, reorder, or toggle storefront announcement banners.'
                              )}
                            </CardDescription>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setTopAds(prev => [...prev, { text: '', link_url: '', enabled: true }])
                              setWebsiteDirty(true)
                            }}
                            data-testid="top-ads-add-btn"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            {t('新增公告条', 'Add Banner')}
                          </Button>
                        </div>
                      </CardHeader>

                      <CardContent className="space-y-4">
                        {/* Live Storefront Strip Preview */}
                        <div className="rounded-lg border border-border bg-zinc-950 px-4 py-2.5 text-xs text-zinc-100">
                          <div className="mb-1 text-[10px] uppercase tracking-wider text-zinc-400">
                            {t('官网顶栏预览', 'Live Storefront Preview')}
                          </div>
                          {activeTopAdsPreview.length === 0 ? (
                            <div className="text-zinc-400">
                              {t('当前无启用公告，官网顶栏将自动隐藏。', 'No enabled banners; storefront top bar will hide.')}
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                              {activeTopAdsPreview.map((ad, idx) => (
                                <span key={idx} className="font-medium">
                                  {ad.text}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        {topAds.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                            {t('暂无顶栏公告条，点击「新增公告条」创建。', 'No announcement banners yet. Click "Add Banner" to create one.')}
                          </div>
                        ) : (
                          <div className="space-y-3">
                            {topAds.map((item, idx) => (
                              <div
                                key={idx}
                                className="rounded-lg border border-border bg-zinc-50/70 p-3.5 space-y-3"
                                data-testid={`top-ad-item-${idx}`}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2.5">
                                    <Badge variant="outline" className="tabular-nums">
                                      #{idx + 1}
                                    </Badge>
                                    <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                                      <Checkbox
                                        checked={item.enabled}
                                        onCheckedChange={checked => {
                                          setTopAds(prev =>
                                            prev.map((a, i) =>
                                              i === idx ? { ...a, enabled: checked === true } : a
                                            )
                                          )
                                          setWebsiteDirty(true)
                                        }}
                                        data-testid={`top-ad-enabled-${idx}`}
                                      />
                                      <span>
                                        {item.enabled ? t('启用展示', 'Enabled') : t('已停用', 'Hidden')}
                                      </span>
                                    </label>
                                  </div>

                                  <div className="flex items-center gap-1">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={idx === 0}
                                      onClick={() => {
                                        setTopAds(prev => reorderTopAds(prev, idx, idx - 1))
                                        setWebsiteDirty(true)
                                      }}
                                      aria-label={t('上移', 'Move up')}
                                      data-testid={`top-ad-up-${idx}`}
                                    >
                                      <ArrowUp className="h-3.5 w-3.5" />
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={idx === topAds.length - 1}
                                      onClick={() => {
                                        setTopAds(prev => reorderTopAds(prev, idx, idx + 1))
                                        setWebsiteDirty(true)
                                      }}
                                      aria-label={t('下移', 'Move down')}
                                      data-testid={`top-ad-down-${idx}`}
                                    >
                                      <ArrowDown className="h-3.5 w-3.5" />
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => {
                                        setTopAds(prev => prev.filter((_, i) => i !== idx))
                                        setWebsiteDirty(true)
                                      }}
                                      aria-label={t('删除公告条', 'Delete banner')}
                                      data-testid={`top-ad-delete-${idx}`}
                                    >
                                      <Trash2 className="h-3.5 w-3.5 text-red-600" />
                                    </Button>
                                  </div>
                                </div>

                                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                  <div className="space-y-1">
                                    <Label htmlFor={`top-ad-text-${idx}`} className="text-xs text-muted-foreground">
                                      {t('公告文案', 'Banner Copy')}
                                    </Label>
                                    <Input
                                      id={`top-ad-text-${idx}`}
                                      value={item.text}
                                      placeholder={t('例如：Free Express Shipping on Custom Orders Over $300', 'e.g. Free Express Shipping Over $300')}
                                      onChange={e => {
                                        const val = e.target.value
                                        setTopAds(prev =>
                                          prev.map((a, i) => (i === idx ? { ...a, text: val } : a))
                                        )
                                        setWebsiteDirty(true)
                                      }}
                                      data-testid={`top-ad-text-${idx}`}
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <Label htmlFor={`top-ad-link-${idx}`} className="text-xs text-muted-foreground">
                                      {t('点击跳转链接（可选）', 'Link URL (Optional)')}
                                    </Label>
                                    <Input
                                      id={`top-ad-link-${idx}`}
                                      value={item.link_url}
                                      placeholder="/collections/custom"
                                      onChange={e => {
                                        const val = e.target.value
                                        setTopAds(prev =>
                                          prev.map((a, i) => (i === idx ? { ...a, link_url: val } : a))
                                        )
                                        setWebsiteDirty(true)
                                      }}
                                      data-testid={`top-ad-link-${idx}`}
                                    />
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Additional Homepage Contact & Display Fields */}
                        {homepageScalarFields.length > 0 && (
                          <>
                            <Separator />
                            <div className="space-y-3">
                              <div className="text-xs font-semibold text-foreground">
                                {t('官网联系与基础展示配置', 'Storefront Contact & Display Fields')}
                              </div>
                              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                {homepageScalarFields.map(([fieldKey, fieldValue]) => (
                                  <div key={fieldKey} className="space-y-1">
                                    <Label htmlFor={`hp-field-${fieldKey}`} className="text-xs text-muted-foreground">
                                      {fieldKey}
                                    </Label>
                                    <Input
                                      id={`hp-field-${fieldKey}`}
                                      value={fieldValue}
                                      onChange={e => {
                                        const nextVal = e.target.value
                                        setWebsiteRecords(prev =>
                                          prev.map(r =>
                                            r.key === 'homepage_settings'
                                              ? { ...r, value: applyScalarField(r.value, fieldKey, nextVal) }
                                              : r
                                          )
                                        )
                                        setWebsiteDirty(true)
                                      }}
                                    />
                                  </div>
                                ))}
                              </div>
                            </div>
                          </>
                        )}

                        {/* Save / Reset Bar */}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                          <div className="flex items-center gap-2">
                            {websiteDirty && (
                              <Badge variant="warning">{t('有未保存修改', 'Unsaved changes')}</Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!websiteDirty || websiteSaving}
                              onClick={handleResetWebsite}
                              data-testid="top-ads-reset-btn"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              {t('重置', 'Reset')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={websiteSaving}
                              onClick={() => void handleSaveWebsite()}
                              data-testid="top-ads-save-btn"
                            >
                              <Save className="h-3.5 w-3.5" />
                              {websiteSaving ? t('保存中...', 'Saving...') : t('保存官网配置', 'Save Settings')}
                            </Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  </>
                ) : activeWebsiteRecord ? (
                  <Card>
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle className="text-base">
                          {translateWebsiteSectionKey(activeWebsiteRecord.key, locale)}
                        </CardTitle>
                        <Badge variant="muted" className="font-mono">
                          {activeWebsiteRecord.key}
                        </Badge>
                      </div>
                      <CardDescription>
                        {t(
                          '编辑当前官网内容 JSON 配置，保存前将执行服务端乐观锁（revision）与 XSS 脚本拦截校验。',
                          'Edit website section JSON. Validated with optimistic revision checks and script sanitization.'
                        )}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <Textarea
                        rows={14}
                        className="font-mono text-xs leading-relaxed"
                        value={rawJsonDraft}
                        onChange={e => {
                          setRawJsonDraft(e.target.value)
                          setWebsiteDirty(true)
                        }}
                      />
                      <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!websiteDirty || websiteSaving}
                          onClick={handleResetWebsite}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {t('重置', 'Reset')}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={websiteSaving}
                          onClick={() => void handleSaveWebsite()}
                        >
                          <Save className="h-3.5 w-3.5" />
                          {websiteSaving ? t('保存中...', 'Saving...') : t('保存配置', 'Save Section')}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ) : null}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sub-section 2: Payment Methods & Oceanpayment Limit */}
      {section === 'payments' && (
        <div className="space-y-4" data-testid="store-section-payments">
          {paymentsError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{paymentsError}</AlertDescription>
            </Alert>
          )}
          {!canEditFinance && (
            <Alert variant="warning">
              <Shield className="h-4 w-4" />
              <AlertDescription>
                {t(
                  '当前账号为只读模式；修改支付方式开关与 Oceanpayment 限额需要财务或超级管理员权限。',
                  'Read-only view: Finance or Superadmin role is required to save payment settings.'
                )}
              </AlertDescription>
            </Alert>
          )}

          {paymentsLoading && !payments ? (
            <Card>
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-24 w-full" />
              </CardContent>
            </Card>
          ) : payments ? (
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">
                      {t('结账支付方式与排序', 'Checkout Payment Methods')}
                    </CardTitle>
                    <CardDescription>
                      {t(
                        '控制官网结账页显示的支付方式、文案和展示顺序。',
                        'Configure enabled checkout payment methods, labels, and ordering.'
                      )}
                    </CardDescription>
                  </div>
                  {paymentsEnv && (
                    <Badge variant="outline" className="font-mono">
                      {paymentsEnv}
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="rounded-lg border border-border overflow-hidden">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-[140px]">{t('状态', 'Status')}</TableHead>
                        <TableHead>{t('展示名称', 'Display Label')}</TableHead>
                        <TableHead className="text-right w-[150px]">{t('排序', 'Order')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {payments.methods.map((m, idx) => (
                        <TableRow key={m.id}>
                          <TableCell>
                            <label className="flex items-center gap-2 cursor-pointer">
                              <Checkbox
                                checked={m.enabled}
                                disabled={!canEditFinance || paymentsSaving}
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
                            <div className="space-y-1 max-w-md">
                              <Input
                                value={m.label}
                                disabled={!canEditFinance || paymentsSaving}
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
                              <div className="font-mono text-[11px] text-muted-foreground">{m.id}</div>
                            </div>
                          </TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!canEditFinance || idx === 0 || paymentsSaving}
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
                                disabled={
                                  !canEditFinance || idx === payments.methods.length - 1 || paymentsSaving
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
                      ))}
                    </TableBody>
                  </Table>
                </div>

                <Separator />

                {/* Oceanpayment Limit */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="space-y-2">
                    <div className="text-sm font-medium text-foreground">
                      {t('Oceanpayment 单笔金额限制', 'Oceanpayment Order Limit')}
                    </div>
                    <label className="flex items-center gap-2.5 text-xs cursor-pointer">
                      <Checkbox
                        checked={payments.ocean.enabled}
                        disabled={!canEditFinance || paymentsSaving}
                        onCheckedChange={checked => {
                          setPayments(prev =>
                            prev ? { ...prev, ocean: { ...prev.ocean, enabled: checked === true } } : prev
                          )
                          setPaymentsDirty(true)
                        }}
                      />
                      <span>{t('启用单笔限额风控拦截', 'Enforce single-order amount cap')}</span>
                    </label>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="ocean-threshold-usd" className="text-xs text-muted-foreground">
                      {t('限额阈值（USD）', 'Threshold (USD)')}
                    </Label>
                    <Input
                      id="ocean-threshold-usd"
                      type="number"
                      min="0.01"
                      step="0.01"
                      disabled={!canEditFinance || paymentsSaving}
                      value={payments.ocean.threshold}
                      className="max-w-xs tabular-nums"
                      onChange={e => {
                        setPayments(prev =>
                          prev
                            ? { ...prev, ocean: { ...prev.ocean, threshold: Number(e.target.value) } }
                            : prev
                        )
                        setPaymentsDirty(true)
                      }}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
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
                      disabled={!paymentsDirty || paymentsSaving}
                      onClick={() => {
                        if (paymentsSaved) setPayments(structuredClone(paymentsSaved))
                        setPaymentsDirty(false)
                        setPaymentsError(null)
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t('重置', 'Reset')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!canEditFinance || paymentsSaving}
                      onClick={() => void handleSavePayments()}
                      data-testid="store-payments-save-btn"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {paymentsSaving ? t('保存中...', 'Saving...') : t('保存支付配置', 'Save Payment Settings')}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}

      {/* Sub-section 3: Payment Connections */}
      {section === 'connections' && (
        <div className="space-y-4" data-testid="store-section-connections">
          {connectionsError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{connectionsError}</AlertDescription>
            </Alert>
          )}
          {connectionsLoading && !connectionsForm ? (
            <Card>
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-28 w-full" />
              </CardContent>
            </Card>
          ) : connectionsForm && connectionsMeta ? (
            <form onSubmit={handleSaveConnections} className="space-y-4">
              {!connectionsMeta.can_edit && (
                <Alert variant="warning">
                  <Shield className="h-4 w-4" />
                  <AlertDescription>
                    {t(
                      '网关凭据仅财务与超级管理员可修改，当前为只读视图。',
                      'Gateway credentials require Finance or Superadmin permissions to edit.'
                    )}
                  </AlertDescription>
                </Alert>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                {/* PayPal */}
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-1.5 text-sm">
                        <Globe className="h-4 w-4" />
                        PayPal
                      </CardTitle>
                      <Badge variant={connectionsForm.paypal.enabled ? 'success' : 'muted'}>
                        {connectionsForm.paypal.enabled ? t('已启用', 'Enabled') : t('停用', 'Off')}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={connectionsForm.paypal.enabled}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onCheckedChange={checked => {
                          setConnectionsForm(prev =>
                            prev ? { ...prev, paypal: { ...prev.paypal, enabled: checked === true } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                      <span>{t('启用 PayPal 通道', 'Enable PayPal')}</span>
                    </label>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">{t('运行环境', 'Environment')}</Label>
                      <Select
                        value={connectionsForm.paypal.environment}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onValueChange={val => {
                          setConnectionsForm(prev =>
                            prev
                              ? {
                                  ...prev,
                                  paypal: { ...prev.paypal, environment: val as 'sandbox' | 'production' },
                                }
                              : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="sandbox">Sandbox</SelectItem>
                          <SelectItem value="production">Production</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Client ID</Label>
                      <Input
                        value={connectionsForm.paypal.client_id}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, paypal: { ...prev.paypal, client_id: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Client Secret</Label>
                      <Input
                        type="password"
                        value={connectionsForm.paypal.client_secret ?? ''}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        placeholder={
                          connectionsForm.paypal.client_secret_configured
                            ? t('已配置（留空保持不变）', 'Configured (leave blank to keep)')
                            : t('未配置', 'Not configured')
                        }
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, paypal: { ...prev.paypal, client_secret: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Webhook ID</Label>
                      <Input
                        value={connectionsForm.paypal.webhook_id}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, paypal: { ...prev.paypal, webhook_id: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>
                  </CardContent>
                </Card>

                {/* Oceanpayment */}
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-1.5 text-sm">
                        <CreditCard className="h-4 w-4" />
                        Oceanpayment
                      </CardTitle>
                      <Badge variant={connectionsForm.ocean.enabled ? 'success' : 'muted'}>
                        {connectionsForm.ocean.enabled ? t('已启用', 'Enabled') : t('停用', 'Off')}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={connectionsForm.ocean.enabled}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onCheckedChange={checked => {
                          setConnectionsForm(prev =>
                            prev ? { ...prev, ocean: { ...prev.ocean, enabled: checked === true } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                      <span>{t('启用信用卡通道', 'Enable Credit Card')}</span>
                    </label>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">{t('运行环境', 'Environment')}</Label>
                      <Select
                        value={connectionsForm.ocean.environment}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onValueChange={val => {
                          setConnectionsForm(prev =>
                            prev
                              ? {
                                  ...prev,
                                  ocean: { ...prev.ocean, environment: val as 'sandbox' | 'production' },
                                }
                              : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="sandbox">Sandbox</SelectItem>
                          <SelectItem value="production">Production</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Account</Label>
                      <Input
                        value={connectionsForm.ocean.account}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, ocean: { ...prev.ocean, account: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Terminal</Label>
                      <Input
                        value={connectionsForm.ocean.terminal}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, ocean: { ...prev.ocean, terminal: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Secure Code</Label>
                      <Input
                        type="password"
                        value={connectionsForm.ocean.secure_code ?? ''}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        placeholder={
                          connectionsForm.ocean.secure_code_configured
                            ? t('已配置（留空保持不变）', 'Configured (leave blank to keep)')
                            : t('未配置', 'Not configured')
                        }
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, ocean: { ...prev.ocean, secure_code: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>
                  </CardContent>
                </Card>

                {/* Apple Pay */}
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-1.5 text-sm">
                        <Shield className="h-4 w-4" />
                        Apple Pay
                      </CardTitle>
                      <Badge variant={connectionsForm.applepay.enabled ? 'success' : 'muted'}>
                        {connectionsForm.applepay.enabled ? t('已启用', 'Enabled') : t('停用', 'Off')}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <Checkbox
                        checked={connectionsForm.applepay.enabled}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onCheckedChange={checked => {
                          setConnectionsForm(prev =>
                            prev
                              ? { ...prev, applepay: { ...prev.applepay, enabled: checked === true } }
                              : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                      <span>{t('启用 Apple Pay', 'Enable Apple Pay')}</span>
                    </label>

                    <div className="rounded-md border border-border bg-zinc-50 px-3 py-2 text-[11px] text-muted-foreground">
                      {t('复用 Oceanpayment 商户号与环境：', 'Inherits Oceanpayment account & env: ')}
                      <span className="font-mono text-foreground">
                        {connectionsForm.ocean.account || '—'} ({connectionsForm.ocean.environment})
                      </span>
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Apple Pay Terminal</Label>
                      <Input
                        value={connectionsForm.applepay.terminal}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, applepay: { ...prev.applepay, terminal: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Secure Code</Label>
                      <Input
                        type="password"
                        value={connectionsForm.applepay.secure_code ?? ''}
                        disabled={!connectionsMeta.can_edit || connectionsSaving}
                        placeholder={
                          connectionsForm.applepay.secure_code_configured
                            ? t('已配置（留空保持不变）', 'Configured (leave blank to keep)')
                            : t('未配置', 'Not configured')
                        }
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, applepay: { ...prev.applepay, secure_code: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* Webhooks Reference */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">{t('Webhook 回调地址参考', 'Webhook Callback URLs')}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2.5 text-xs">
                  {(
                    [
                      { key: 'paypal', label: 'PayPal Webhook', url: connectionsMeta.webhooks.paypal },
                      { key: 'ocean', label: 'Oceanpayment Callback', url: connectionsMeta.webhooks.ocean },
                    ] as const
                  ).map(row => (
                    <div key={row.key} className="flex flex-wrap items-center gap-2">
                      <span className="w-40 text-muted-foreground">{row.label}</span>
                      <Input readOnly value={row.url} className="flex-1 font-mono text-xs bg-zinc-50" />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void handleCopyWebhook(row.key, row.url)}
                      >
                        {copiedWebhook === row.key ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedWebhook === row.key ? t('已复制', 'Copied') : t('复制', 'Copy')}
                      </Button>
                    </div>
                  ))}
                </CardContent>
              </Card>

              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!connectionsDirty || connectionsSaving}
                  onClick={() => void loadConnections()}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('重置', 'Reset')}
                </Button>
                <Button type="submit" size="sm" disabled={!connectionsMeta.can_edit || connectionsSaving}>
                  <Save className="h-3.5 w-3.5" />
                  {connectionsSaving ? t('保存中...', 'Saving...') : t('保存网关凭据', 'Save Credentials')}
                </Button>
              </div>
            </form>
          ) : null}
        </div>
      )}

      {/* Sub-section 4: Review Moderation Defaults */}
      {section === 'moderation' && (
        <div className="space-y-4" data-testid="store-section-moderation">
          {moderationError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{moderationError}</AlertDescription>
            </Alert>
          )}
          {!canStoreReviews && !canProductReviews ? (
            <Alert variant="warning">
              <AlertDescription>
                {t(
                  '当前账号未分配评价管理（reviews / product-reviews）权限，无法修改评价默认审核策略。',
                  'Requires reviews or product-reviews grant to manage moderation defaults.'
                )}
              </AlertDescription>
            </Alert>
          ) : moderationLoading && !storeReviewPolicy && !productReviewPolicy ? (
            <Card>
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-24 w-full" />
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {canStoreReviews && storeReviewPolicy && (
                <Card data-testid="moderation-card-reviews">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">{t('店铺评价默认审核策略', 'Store Reviews Moderation')}</CardTitle>
                    <CardDescription>
                      {t('控制客户提交的店铺评价是否先审后发及敏感词自动拦截列表。', 'Control approval workflow and blocked keywords for store reviews.')}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <label className="flex items-center gap-2.5 text-sm cursor-pointer">
                      <Checkbox
                        checked={storeReviewPolicy.require_approval}
                        onCheckedChange={checked =>
                          setStoreReviewPolicy(prev =>
                            prev ? { ...prev, require_approval: checked === true } : prev
                          )
                        }
                        data-testid="moderation-reviews-require-approval"
                      />
                      <span>{t('默认开启「先审后发」（require_approval）', 'Require approval before publishing')}</span>
                    </label>

                    <div className="space-y-2">
                      <Label className="text-xs text-muted-foreground">
                        {t('敏感词屏蔽库', 'Blocked Keywords')} ({storeReviewPolicy.blocked_words.length})
                      </Label>
                      <div className="flex items-center gap-2">
                        <Input
                          value={newStoreWord}
                          placeholder={t('输入屏蔽词回车添加...', 'Add blocked word...')}
                          onChange={e => setNewStoreWord(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              const cleaned = newStoreWord.trim().toLowerCase()
                              if (!cleaned) return
                              setStoreReviewPolicy(prev =>
                                prev
                                  ? {
                                      ...prev,
                                      blocked_words: normalizeBlockedWords([...prev.blocked_words, cleaned]),
                                    }
                                  : prev
                              )
                              setNewStoreWord('')
                            }
                          }}
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            const cleaned = newStoreWord.trim().toLowerCase()
                            if (!cleaned) return
                            setStoreReviewPolicy(prev =>
                              prev
                                ? {
                                    ...prev,
                                    blocked_words: normalizeBlockedWords([...prev.blocked_words, cleaned]),
                                  }
                                : prev
                            )
                            setNewStoreWord('')
                          }}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {t('添加', 'Add')}
                        </Button>
                      </div>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {storeReviewPolicy.blocked_words.map(word => (
                          <Badge key={word} variant="secondary" className="gap-1">
                            <span>{word}</span>
                            <button
                              type="button"
                              aria-label={`Remove ${word}`}
                              className="hover:text-red-600 cursor-pointer"
                              onClick={() =>
                                setStoreReviewPolicy(prev =>
                                  prev
                                    ? {
                                        ...prev,
                                        blocked_words: prev.blocked_words.filter(w => w !== word),
                                      }
                                    : prev
                                )
                              }
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </Badge>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (storeReviewPolicySaved) setStoreReviewPolicy(structuredClone(storeReviewPolicySaved))
                        }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {t('重置', 'Reset')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={moderationSaving === 'reviews'}
                        onClick={() => void handleSaveModeration('reviews')}
                        data-testid="moderation-reviews-save-btn"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {t('保存策略', 'Save Policy')}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )}

              {canProductReviews && productReviewPolicy && (
                <Card data-testid="moderation-card-product-reviews">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">{t('商品评论默认审核策略', 'Product Comments Moderation')}</CardTitle>
                    <CardDescription>
                      {t('控制商品详情页问答与买家秀评论的审核与关键词屏蔽规则。', 'Control approval workflow and blocked keywords for product comments.')}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <label className="flex items-center gap-2.5 text-sm cursor-pointer">
                      <Checkbox
                        checked={productReviewPolicy.require_approval}
                        onCheckedChange={checked =>
                          setProductReviewPolicy(prev =>
                            prev ? { ...prev, require_approval: checked === true } : prev
                          )
                        }
                      />
                      <span>{t('默认开启「先审后发」（require_approval）', 'Require approval before publishing')}</span>
                    </label>

                    <div className="space-y-2">
                      <Label className="text-xs text-muted-foreground">
                        {t('敏感词屏蔽库', 'Blocked Keywords')} ({productReviewPolicy.blocked_words.length})
                      </Label>
                      <div className="flex items-center gap-2">
                        <Input
                          value={newProductWord}
                          placeholder={t('输入屏蔽词回车添加...', 'Add blocked word...')}
                          onChange={e => setNewProductWord(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              const cleaned = newProductWord.trim().toLowerCase()
                              if (!cleaned) return
                              setProductReviewPolicy(prev =>
                                prev
                                  ? {
                                      ...prev,
                                      blocked_words: normalizeBlockedWords([...prev.blocked_words, cleaned]),
                                    }
                                  : prev
                              )
                              setNewProductWord('')
                            }
                          }}
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            const cleaned = newProductWord.trim().toLowerCase()
                            if (!cleaned) return
                            setProductReviewPolicy(prev =>
                              prev
                                ? {
                                    ...prev,
                                    blocked_words: normalizeBlockedWords([...prev.blocked_words, cleaned]),
                                  }
                                : prev
                            )
                            setNewProductWord('')
                          }}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {t('添加', 'Add')}
                        </Button>
                      </div>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {productReviewPolicy.blocked_words.map(word => (
                          <Badge key={word} variant="secondary" className="gap-1">
                            <span>{word}</span>
                            <button
                              type="button"
                              aria-label={`Remove ${word}`}
                              className="hover:text-red-600 cursor-pointer"
                              onClick={() =>
                                setProductReviewPolicy(prev =>
                                  prev
                                    ? {
                                        ...prev,
                                        blocked_words: prev.blocked_words.filter(w => w !== word),
                                      }
                                    : prev
                                )
                              }
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </Badge>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (productReviewPolicySaved) {
                            setProductReviewPolicy(structuredClone(productReviewPolicySaved))
                          }
                        }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {t('重置', 'Reset')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={moderationSaving === 'product-reviews'}
                        onClick={() => void handleSaveModeration('product-reviews')}
                      >
                        <Save className="h-3.5 w-3.5" />
                        {t('保存策略', 'Save Policy')}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
