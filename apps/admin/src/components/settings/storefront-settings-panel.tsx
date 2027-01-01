'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Image as ImageIcon,
  Lock,
  Megaphone,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { HomeBannersSection, type HomeBannersSavedPayload } from './HomeBannersSection'
import {
  applyTopAdsToHomepage,
  extractTopAdsFromHomepage,
  formatPhase3Error,
  omitFrozenContactChannelsFromHomepage,
  phase3Api,
  readLivestreamSettings,
  reorderTopAds,
  translateWebsiteSectionKey,
  validateLivestreamSettings,
  validateTopAds,
  validateWebsiteRecord,
  type LivestreamSettings,
  type TopAdItem,
  type WebsiteContentRecord,
} from '@/lib/phase3-api'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

type StorefrontTab = 'banners' | 'bars' | 'advanced'
type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error'

interface WebsiteSectionEntry {
  key: string
  valid: boolean
  invalidReason?: string
  savedRecord?: WebsiteContentRecord
  /** Latest remote record if server version changed while this section had unsaved dirty edits */
  remoteConflictRecord?: WebsiteContentRecord
  /** Unified per-section draft state */
  topAds: TopAdItem[]
  livestream?: LivestreamSettings
  workingValue: Record<string, unknown>
  rawJsonDraft: string
  dirty: boolean
}

const SCALAR_FIELD_LABELS: Record<string, { zh: string; en: string }> = {
  contact_email: { zh: '基础联系邮箱', en: 'Contact Email' },
  support_email: { zh: '客服邮箱', en: 'Support Email' },
  phone: { zh: '基础联系电话', en: 'Contact Phone' },
  contact_phone: { zh: '联系电话', en: 'Contact Phone' },
  whatsapp: { zh: 'WhatsApp 号码', en: 'WhatsApp Number' },
  site_title: { zh: '官网标题', en: 'Site Title' },
  site_subtitle: { zh: '官网副标题', en: 'Site Subtitle' },
  announcement: { zh: '补充公告文案', en: 'Additional Notice' },
}

function formatScalarFieldLabel(fieldKey: string, t: (zh: string, en: string) => string): string {
  const mapped = SCALAR_FIELD_LABELS[fieldKey]
  if (mapped) return t(mapped.zh, mapped.en)
  return fieldKey
    .split('_')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function extractScalarFields(value: Record<string, unknown> | null | undefined): Array<[string, string]> {
  if (!value || typeof value !== 'object') return []
  const dataNode =
    value.data && typeof value.data === 'object' && !Array.isArray(value.data)
      ? (value.data as Record<string, unknown>)
      : value
  const entries: Array<[string, string]> = []
  for (const [k, v] of Object.entries(dataNode)) {
    if (
      k.startsWith('_') ||
      k === 'top_ads' ||
      k === 'crisp_enabled' ||
      k === 'sms_rotation' ||
      k === 'livestream'
    ) {
      continue
    }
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

function buildSectionEntryFromRaw(raw: unknown, idx: number): WebsiteSectionEntry {
  const checked = validateWebsiteRecord(raw)
  const fallbackKey =
    raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>).key === 'string'
      ? String((raw as Record<string, unknown>).key)
      : `unknown_section_${idx}`
  if (!checked.valid || !checked.record) {
    return {
      key: fallbackKey,
      valid: false,
      invalidReason: checked.reason || 'Malformed website record.',
      topAds: [],
      workingValue: {},
      rawJsonDraft: '',
      dirty: false,
    }
  }
  const rec = checked.record
  return {
    key: rec.key,
    valid: true,
    savedRecord: structuredClone(rec),
    topAds: rec.key === 'homepage_settings' ? extractTopAdsFromHomepage(rec.value) : [],
    livestream: rec.key === 'homepage_settings' ? readLivestreamSettings(rec.value) : undefined,
    workingValue: structuredClone(rec.value),
    rawJsonDraft: JSON.stringify(rec.value, null, 2),
    dirty: false,
  }
}

function resolveTabFromParam(raw: string | null): StorefrontTab {
  const normalized = (raw || '').trim().toLowerCase()
  if (normalized === 'bars') return 'bars'
  if (normalized === 'advanced') return 'advanced'
  return 'banners'
}

export function StorefrontSettingsPanel() {
  const { locale, t } = useAdminI18n()
  const localeRef = React.useRef(locale)
  localeRef.current = locale
  const router = useRouter()
  const searchParams = useSearchParams()
  const { permissions } = useStaffSession()

  const canWriteWebsite = permissions.canWriteWebsite
  const activeTab = resolveTabFromParam(searchParams.get('tab'))

  const [websiteStatus, setWebsiteStatus] = React.useState<LoadStatus>('idle')
  const [websiteLoadErrorObj, setWebsiteLoadErrorObj] = React.useState<unknown>(null)
  const [websiteActionError, setWebsiteActionError] = React.useState<string | null>(null)
  const [websiteEntries, setWebsiteEntries] = React.useState<Record<string, WebsiteSectionEntry>>({})
  const [websiteKeyOrder, setWebsiteKeyOrder] = React.useState<string[]>([])
  const [selectedAdvancedKey, setSelectedAdvancedKey] = React.useState<string>('')
  const [websiteSaving, setWebsiteSaving] = React.useState(false)

  const websiteSeqRef = React.useRef(0)

  const setActiveTab = (nextTab: StorefrontTab) => {
    setWebsiteActionError(null)
    const target = nextTab === 'banners' ? '/settings/storefront' : `/settings/storefront?tab=${nextTab}`
    router.replace(target, { scroll: false })
  }

  // Zero `locale` dependency so language toggling never refetches or wipes unsaved drafts
  const loadWebsite = React.useCallback(
    async (options?: {
      preserveDirtyExceptKey?: string
      preserveUiOnFailure?: boolean
    }): Promise<{
      ok: boolean
      error?: unknown
    }> => {
      const seq = ++websiteSeqRef.current
      const preserveUiOnFailure = options?.preserveUiOnFailure === true
      if (!preserveUiOnFailure) {
        setWebsiteStatus('loading')
        setWebsiteLoadErrorObj(null)
      }
      setWebsiteActionError(null)
      try {
        const res = await phase3Api.getWebsiteContent()
        if (seq !== websiteSeqRef.current) return { ok: false }
        const rawList = Array.isArray(res?.records) ? res.records : null
        if (!rawList) {
          const invalidErr = new Error('Invalid website records response')
          if (!preserveUiOnFailure) {
            setWebsiteLoadErrorObj(invalidErr)
            setWebsiteStatus('error')
          }
          return { ok: false, error: invalidErr }
        }
        const preserveExcept = options?.preserveDirtyExceptKey
        const freshMap: Record<string, WebsiteSectionEntry> = {}
        const keys: string[] = []
        rawList.forEach((raw, idx) => {
          const entry = buildSectionEntryFromRaw(raw, idx)
          freshMap[entry.key] = entry
          keys.push(entry.key)
        })

        setWebsiteEntries(prev => {
          if (!preserveExcept) {
            return freshMap
          }
          const merged: Record<string, WebsiteSectionEntry> = {}
          for (const key of keys) {
            const fresh = freshMap[key]
            const existing = prev[key]
            if (key !== preserveExcept && existing?.valid && existing.dirty) {
              if (!fresh.valid) {
                merged[key] = fresh
              } else {
                const remoteChanged = Boolean(
                  fresh.savedRecord &&
                    existing.savedRecord &&
                    fresh.savedRecord.version !== existing.savedRecord.version
                )
                merged[key] = {
                  ...existing,
                  remoteConflictRecord: remoteChanged ? fresh.savedRecord : undefined,
                }
              }
            } else {
              merged[key] = fresh
            }
          }
          return merged
        })

        setWebsiteKeyOrder(keys)
        const advKeys = keys.filter(k => k !== 'homepage_settings')
        setSelectedAdvancedKey(prev =>
          prev && advKeys.includes(prev) ? prev : advKeys[0] || ''
        )
        setWebsiteStatus('loaded')
        return { ok: true }
      } catch (err) {
        if (seq !== websiteSeqRef.current) return { ok: false, error: err }
        if (!preserveUiOnFailure) {
          setWebsiteLoadErrorObj(err)
          setWebsiteStatus('error')
        }
        return { ok: false, error: err }
      }
    },
    []
  )

  React.useEffect(() => {
    if (websiteStatus === 'idle') {
      void loadWebsite()
    }
  }, [websiteStatus, loadWebsite])

  const homepageEntry = websiteEntries['homepage_settings'] || null
  const advancedKeys = React.useMemo(
    () => websiteKeyOrder.filter(k => k !== 'homepage_settings'),
    [websiteKeyOrder]
  )
  const effectiveAdvancedKey =
    selectedAdvancedKey && advancedKeys.includes(selectedAdvancedKey)
      ? selectedAdvancedKey
      : advancedKeys[0] || ''
  const activeAdvancedEntry = effectiveAdvancedKey
    ? websiteEntries[effectiveAdvancedKey] || null
    : null

  const updateWebsiteEntry = (
    targetKey: string,
    updater: (entry: WebsiteSectionEntry) => WebsiteSectionEntry
  ) => {
    setWebsiteEntries(prev => {
      const current = prev[targetKey]
      if (!current || !current.valid) return prev
      return {
        ...prev,
        [targetKey]: updater(current),
      }
    })
    setWebsiteActionError(null)
  }

  function updateLivestream(patch: Partial<LivestreamSettings>) {
    updateWebsiteEntry('homepage_settings', curr =>
      curr.livestream
        ? { ...curr, livestream: { ...curr.livestream, ...patch }, dirty: true }
        : curr
    )
  }

  const handleHomeBannersSaved = React.useCallback((payload: HomeBannersSavedPayload) => {
    setWebsiteEntries(prev => {
      const curr = prev['homepage_settings']
      if (!curr || !curr.valid || !curr.savedRecord) return prev
      const nextSavedRecord: WebsiteContentRecord = {
        ...curr.savedRecord,
        value: structuredClone(payload.value),
        version: payload.revision,
        revision: payload.revision,
        ...(payload.server_now ? { server_now: payload.server_now } : {}),
      }
      const nextSlides =
        payload.value.data &&
        typeof payload.value.data === 'object' &&
        !Array.isArray(payload.value.data) &&
        Array.isArray((payload.value.data as Record<string, unknown>).slides)
          ? structuredClone((payload.value.data as Record<string, unknown>).slides)
          : Array.isArray(payload.value.slides)
            ? structuredClone(payload.value.slides)
            : []
      const nextWorkingValue =
        curr.workingValue.data &&
        typeof curr.workingValue.data === 'object' &&
        !Array.isArray(curr.workingValue.data)
          ? {
              ...curr.workingValue,
              data: {
                ...(curr.workingValue.data as Record<string, unknown>),
                slides: nextSlides,
              },
            }
          : {
              ...curr.workingValue,
              slides: nextSlides,
            }
      return {
        ...prev,
        homepage_settings: {
          ...curr,
          savedRecord: nextSavedRecord,
          remoteConflictRecord: undefined,
          workingValue: nextWorkingValue,
          rawJsonDraft: JSON.stringify(nextWorkingValue, null, 2),
        },
      }
    })
  }, [])

  const handleSaveWebsiteEntry = async (targetKey: string) => {
    const entry = websiteEntries[targetKey]
    if (
      !canWriteWebsite ||
      websiteStatus !== 'loaded' ||
      !entry ||
      !entry.valid ||
      !entry.savedRecord ||
      Boolean(entry.remoteConflictRecord) ||
      websiteSaving
    ) {
      return
    }
    setWebsiteActionError(null)
    let nextValue: Record<string, unknown>
    if (entry.key === 'homepage_settings') {
      const check = validateTopAds(entry.topAds, localeRef.current)
      if (!check.ok) {
        setWebsiteActionError(check.error)
        return
      }
      const liveError =
        entry.livestream && validateLivestreamSettings(entry.livestream, localeRef.current)
      if (liveError) {
        setWebsiteActionError(liveError)
        return
      }
      // Omit frozen contact channel fields so unrelated website saves never conflict with Contact Channels
      nextValue = omitFrozenContactChannelsFromHomepage(
        applyTopAdsToHomepage(entry.workingValue, entry.topAds, entry.livestream)
      )
    } else {
      try {
        const parsed = JSON.parse(entry.rawJsonDraft)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setWebsiteActionError(
            t('配置内容格式有误，顶层必须是完整配置对象。', 'Configuration root must be an object.')
          )
          return
        }
        nextValue = parsed as Record<string, unknown>
      } catch {
        setWebsiteActionError(
          t('配置格式校验未通过，请检查括号与引号是否完整。', 'Invalid configuration format. Please check syntax.')
        )
        return
      }
    }

    setWebsiteSaving(true)
    try {
      await phase3Api.saveWebsiteContent({
        key: entry.key,
        value: nextValue,
        revision: entry.savedRecord.revision ?? entry.savedRecord.version,
      })
      const syncResult = await loadWebsite({
        preserveDirtyExceptKey: entry.key,
        preserveUiOnFailure: true,
      })
      if (!syncResult.ok) {
        setWebsiteActionError(
          t(
            '配置已提交，但刷新最新配置版本失败，请稍后重试。',
            'Settings submitted, but reloading the latest revision failed. Please retry.'
          )
        )
        return
      }
      toast.success(t('官网配置已保存生效', 'Storefront settings saved'))
    } catch (err) {
      setWebsiteActionError(formatPhase3Error(err, localeRef.current))
    } finally {
      setWebsiteSaving(false)
    }
  }

  const handleResetWebsiteEntry = (targetKey: string) => {
    const entry = websiteEntries[targetKey]
    if (!entry || !entry.savedRecord) return
    const targetRecord = entry.remoteConflictRecord ?? entry.savedRecord
    updateWebsiteEntry(targetKey, curr => ({
      ...curr,
      savedRecord: structuredClone(targetRecord),
      remoteConflictRecord: undefined,
      topAds: targetRecord.key === 'homepage_settings' ? extractTopAdsFromHomepage(targetRecord.value) : [],
      livestream:
        targetRecord.key === 'homepage_settings'
          ? readLivestreamSettings(targetRecord.value)
          : undefined,
      workingValue: structuredClone(targetRecord.value),
      rawJsonDraft: JSON.stringify(targetRecord.value, null, 2),
      dirty: false,
    }))
    toast.info(t('已还原当前分区为最新已保存配置', 'Reset section to latest saved settings'))
  }

  const activeTopAdsPreview =
    homepageEntry?.valid ? homepageEntry.topAds.filter(item => item.text.trim()) : []

  const homepageScalarFields =
    homepageEntry?.valid ? extractScalarFields(homepageEntry.workingValue) : []

  const hasAdvancedDirty = advancedKeys.some(k => websiteEntries[k]?.dirty)
  const hasAdvancedConflict = advancedKeys.some(k => Boolean(websiteEntries[k]?.remoteConflictRecord))

  const tabs: Array<{
    id: StorefrontTab
    icon: React.ComponentType<{ className?: string }>
    zh: string
    en: string
    dirty?: boolean
    conflict?: boolean
  }> = [
    {
      id: 'banners',
      icon: ImageIcon,
      zh: '首页 Banner 轮播',
      en: 'Homepage Banners',
    },
    {
      id: 'bars',
      icon: Megaphone,
      zh: '顶栏公告与直播入口',
      en: 'Top Bar & Livestream',
      dirty: Boolean(homepageEntry?.dirty),
      conflict: Boolean(homepageEntry?.remoteConflictRecord),
    },
    {
      id: 'advanced',
      icon: SlidersHorizontal,
      zh: '高级分区配置',
      en: 'Advanced Sections',
      dirty: hasAdvancedDirty,
      conflict: hasAdvancedConflict,
    },
  ]

  return (
    <div className="space-y-5" data-testid="store-section-website">
      {/* URL-Synced Top Tab Bar */}
      <div
        role="tablist"
        aria-label={t('首页与公告装修分区', 'Storefront Settings Tabs')}
        className="flex flex-wrap items-center gap-1.5 border-b border-[#E5E2DC] pb-3 dark:border-zinc-800"
        data-testid="storefront-tabs"
      >
        {tabs.map(tab => {
          const Icon = tab.icon
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              data-testid={`storefront-tab-${tab.id}`}
              className={cn(
                'inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer',
                active
                  ? 'bg-[#0B0B0B] text-[#FFFFFF] dark:bg-zinc-100 dark:text-zinc-950'
                  : 'border border-[#E5E2DC] bg-[#FFFFFF] text-muted-foreground hover:bg-[#F7F6F3] hover:text-[#0B0B0B] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{t(tab.zh, tab.en)}</span>
              {tab.conflict ? (
                <span
                  className="h-2 w-2 rounded-full bg-red-500"
                  title={t('远端版本已变更', 'Remote version changed')}
                />
              ) : tab.dirty ? (
                <span
                  className="h-2 w-2 rounded-full bg-amber-400"
                  data-testid={`website-section-dirty-${tab.id === 'bars' ? 'homepage_settings' : 'advanced'}`}
                />
              ) : null}
            </button>
          )
        })}
      </div>

      {!canWriteWebsite && (
        <Alert variant="warning" data-testid="store-website-readonly-alert">
          <Lock className="h-4 w-4" />
          <AlertDescription>{t('当前权限仅可查看。', 'Read only.')}</AlertDescription>
        </Alert>
      )}

      {websiteStatus === 'error' && (
        <Alert variant="destructive" data-testid="store-website-load-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>{t('官网配置加载失败', 'Failed to load website settings')}</AlertTitle>
              <AlertDescription>
                {websiteLoadErrorObj ? formatPhase3Error(websiteLoadErrorObj, locale) : ''}
              </AlertDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="bg-background shrink-0"
              onClick={() => void loadWebsite()}
              data-testid="store-website-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </div>
        </Alert>
      )}

      {websiteActionError && (
        <Alert variant="destructive" data-testid="store-website-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{websiteActionError}</AlertDescription>
        </Alert>
      )}

      {websiteStatus === 'loading' || websiteStatus === 'idle' ? (
        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="space-y-3 pt-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-36 w-full" />
          </CardContent>
        </Card>
      ) : websiteStatus === 'loaded' ? (
        <>
          {/* Tab 1: Homepage Banners (Full-Width) */}
          {activeTab === 'banners' && (
            <div className="space-y-4" data-testid="storefront-panel-banners">
              {homepageEntry && !homepageEntry.valid ? (
                <Card
                  className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                  data-testid="store-website-corrupted-card"
                >
                  <CardContent className="space-y-3 pt-6">
                    <Alert variant="destructive">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>
                        {t(
                          '首页配置数据不完整，已禁止保存覆盖',
                          'Incomplete homepage settings — saving blocked'
                        )}
                      </AlertTitle>
                      <AlertDescription>
                        {homepageEntry.invalidReason ||
                          t('配置数据缺少必要字段，请重新加载。', 'Missing required configuration fields.')}
                      </AlertDescription>
                    </Alert>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void loadWebsite()}
                      data-testid="store-website-corrupted-retry-btn"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {t('重新加载', 'Reload')}
                    </Button>
                  </CardContent>
                </Card>
              ) : homepageEntry?.valid && homepageEntry.savedRecord ? (
                <HomeBannersSection
                  record={homepageEntry.savedRecord}
                  canWrite={canWriteWebsite}
                  onSaved={handleHomeBannersSaved}
                  onReloadWebsite={() => loadWebsite()}
                />
              ) : null}
            </div>
          )}

          {/* Tab 2: Top Announcement Bar + Livestream Link + Basic Display Fields (Single Unified Save Bar) */}
          {activeTab === 'bars' && (
            <div className="space-y-4" data-testid="storefront-panel-bars">
              {homepageEntry?.valid && homepageEntry.remoteConflictRecord && (
                <Alert variant="warning" data-testid="website-remote-conflict-alert">
                  <AlertTriangle className="h-4 w-4" />
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <AlertTitle>
                        {t(
                          '首页配置已被他人更新（已保留您的本地未保存草稿）',
                          'Homepage settings were updated elsewhere (your unsaved draft was preserved)'
                        )}
                      </AlertTitle>
                      <AlertDescription>
                        {t(
                          '您编辑期间配置已被他人更新。直接保存会被拦截，请先同步最新配置；如需保留本地改动，可先复制后再同步。',
                          'Settings were updated while you were editing. Sync the latest version before saving.'
                        )}
                      </AlertDescription>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="bg-background shrink-0"
                      onClick={() => handleResetWebsiteEntry('homepage_settings')}
                      data-testid="website-conflict-accept-remote-btn"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {t('同步最新配置', 'Sync Latest Settings')}
                    </Button>
                  </div>
                </Alert>
              )}

              {homepageEntry && !homepageEntry.valid ? (
                <Card
                  className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                  data-testid="store-website-corrupted-card"
                >
                  <CardContent className="space-y-3 pt-6">
                    <Alert variant="destructive">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>
                        {t(
                          '该官网分区响应数据不完整，已禁止保存覆盖',
                          'Incomplete website section payload — saving blocked'
                        )}
                      </AlertTitle>
                      <AlertDescription>
                        {homepageEntry.invalidReason ||
                          t('缺少有效配置数据，请重新加载。', 'Missing valid configuration data.')}
                      </AlertDescription>
                    </Alert>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void loadWebsite()}
                      data-testid="store-website-corrupted-retry-btn"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {t('重新加载', 'Reload')}
                    </Button>
                  </CardContent>
                </Card>
              ) : homepageEntry?.valid ? (
                <>
                  {/* Card 1: Top Announcement Bar */}
                  <Card
                    className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                    data-testid="top-ads-editor-card"
                  >
                    <CardHeader className="pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <CardTitle className="flex items-center gap-2 text-base">
                            <Megaphone className="h-4 w-4" />
                            {t('顶栏公告条', 'Top Announcement Bar')}
                          </CardTitle>
                          <CardDescription>
                            {t(
                              '在官网顶部黑底通知栏轮播展示，保存后立即在前台生效。',
                              'Displayed in the storefront top bar. Live immediately once saved.'
                            )}
                          </CardDescription>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canWriteWebsite || websiteSaving}
                          onClick={() => {
                            updateWebsiteEntry('homepage_settings', curr => ({
                              ...curr,
                              topAds: [...curr.topAds, { text: '', link_url: '' }],
                              dirty: true,
                            }))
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
                      <div className="rounded-lg border border-[#E5E2DC] bg-[#0B0B0B] px-4 py-2.5 text-xs text-zinc-100 dark:border-zinc-800">
                        <div className="mb-1 text-[10px] uppercase tracking-wider text-zinc-400">
                          {t('官网顶栏预览', 'Live Storefront Preview')}
                        </div>
                        {activeTopAdsPreview.length === 0 ? (
                          <div className="text-zinc-400">
                            {t(
                              '当前无公告条目，保存后官网顶栏将自动隐藏。',
                              'No banners; storefront top bar will hide once saved.'
                            )}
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

                      {homepageEntry.topAds.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-[#E5E2DC] py-8 text-center text-xs text-muted-foreground dark:border-zinc-800">
                          {t(
                            '暂无顶栏公告条，点击「新增公告条」创建。',
                            'No announcement banners yet. Click "Add Banner" to create one.'
                          )}
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {homepageEntry.topAds.map((item, idx) => (
                            <div
                              key={idx}
                              className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3]/60 p-3.5 space-y-3 dark:border-zinc-800 dark:bg-zinc-900/50"
                              data-testid={`top-ad-item-${idx}`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <Badge variant="outline" className="tabular-nums">
                                    #{idx + 1}
                                  </Badge>
                                  <Badge variant="success">
                                    {t('保存即前台生效', 'Live on Save')}
                                  </Badge>
                                </div>

                                <div className="flex items-center gap-1">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={!canWriteWebsite || idx === 0 || websiteSaving}
                                    onClick={() => {
                                      updateWebsiteEntry('homepage_settings', curr => ({
                                        ...curr,
                                        topAds: reorderTopAds(curr.topAds, idx, idx - 1),
                                        dirty: true,
                                      }))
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
                                    disabled={
                                      !canWriteWebsite ||
                                      idx === homepageEntry.topAds.length - 1 ||
                                      websiteSaving
                                    }
                                    onClick={() => {
                                      updateWebsiteEntry('homepage_settings', curr => ({
                                        ...curr,
                                        topAds: reorderTopAds(curr.topAds, idx, idx + 1),
                                        dirty: true,
                                      }))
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
                                    disabled={!canWriteWebsite || websiteSaving}
                                    onClick={() => {
                                      updateWebsiteEntry('homepage_settings', curr => ({
                                        ...curr,
                                        topAds: curr.topAds.filter((_, i) => i !== idx),
                                        dirty: true,
                                      }))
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
                                  <Label
                                    htmlFor={`top-ad-text-${idx}`}
                                    className="text-xs text-muted-foreground"
                                  >
                                    {t('公告文案', 'Banner Copy')}
                                  </Label>
                                  <Input
                                    id={`top-ad-text-${idx}`}
                                    value={item.text}
                                    disabled={!canWriteWebsite || websiteSaving}
                                    placeholder={t(
                                      '例如：Free Express Shipping on Custom Orders Over $300',
                                      'e.g. Free Express Shipping Over $300'
                                    )}
                                    onChange={e => {
                                      const val = e.target.value
                                      updateWebsiteEntry('homepage_settings', curr => ({
                                        ...curr,
                                        topAds: curr.topAds.map((a, i) =>
                                          i === idx ? { ...a, text: val } : a
                                        ),
                                        dirty: true,
                                      }))
                                    }}
                                    data-testid={`top-ad-text-${idx}`}
                                  />
                                </div>
                                <div className="space-y-1">
                                  <Label
                                    htmlFor={`top-ad-link-${idx}`}
                                    className="text-xs text-muted-foreground"
                                  >
                                    {t(
                                      '站内跳转路径（可选，仅支持 / 或 365d4u.com）',
                                      'Internal Link (Optional, / or 365d4u.com)'
                                    )}
                                  </Label>
                                  <Input
                                    id={`top-ad-link-${idx}`}
                                    value={item.link_url}
                                    disabled={!canWriteWebsite || websiteSaving}
                                    placeholder="/collections/custom"
                                    onChange={e => {
                                      const val = e.target.value
                                      updateWebsiteEntry('homepage_settings', curr => ({
                                        ...curr,
                                        topAds: curr.topAds.map((a, i) =>
                                          i === idx ? { ...a, link_url: val } : a
                                        ),
                                        dirty: true,
                                      }))
                                    }}
                                    data-testid={`top-ad-link-${idx}`}
                                  />
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  {/* Card 2: Livestream Floating Entrance */}
                  {homepageEntry.livestream && (
                    <Card
                      className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                      data-testid="livestream-editor"
                    >
                      <CardHeader className="pb-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <CardTitle className="text-base">
                            {t('左下角直播入口', 'Floating Livestream Link')}
                          </CardTitle>
                          <div className="flex items-center gap-2">
                            <Label htmlFor="livestream-enabled">{t('显示入口', 'Show link')}</Label>
                            <Switch
                              id="livestream-enabled"
                              checked={homepageEntry.livestream.enabled}
                              disabled={!canWriteWebsite || websiteSaving}
                              onCheckedChange={enabled => updateLivestream({ enabled })}
                            />
                          </div>
                        </div>
                        <CardDescription>
                          {t(
                            '显示在官网左下角视频上方。关闭后保留地址和文案。',
                            'Appears above the floating video. Turning it off keeps your URL and label.'
                          )}
                        </CardDescription>
                      </CardHeader>
                      <CardContent className="space-y-3">
                        <div className="grid gap-3 sm:grid-cols-3">
                          <div className="space-y-1">
                            <Label htmlFor="livestream-label">{t('显示文案', 'Link text')}</Label>
                            <Input
                              id="livestream-label"
                              maxLength={32}
                              placeholder="Livestream"
                              value={homepageEntry.livestream.label}
                              disabled={!canWriteWebsite || websiteSaving}
                              onChange={e => updateLivestream({ label: e.target.value })}
                            />
                          </div>
                          <div className="space-y-1 sm:col-span-2">
                            <Label htmlFor="livestream-url">{t('直播地址', 'Livestream URL')}</Label>
                            <Input
                              id="livestream-url"
                              type="url"
                              maxLength={2048}
                              placeholder="https://"
                              value={homepageEntry.livestream.url}
                              disabled={!canWriteWebsite || websiteSaving}
                              onChange={e => updateLivestream({ url: e.target.value })}
                            />
                          </div>
                        </div>
                        <div className="flex items-center gap-2 pt-1">
                          <span className="text-xs text-muted-foreground">
                            {t('入口样式预览：', 'Preview:')}
                          </span>
                          <span className="inline-flex max-w-full items-center gap-2 rounded-full bg-[#0B0B0B] px-3 py-1.5 text-xs font-semibold text-[#FFFFFF]">
                            <span className="size-2 shrink-0 rounded-full bg-red-500" />
                            <span className="break-all">
                              {homepageEntry.livestream.label.trim() || 'Livestream'}
                            </span>
                          </span>
                        </div>
                      </CardContent>
                    </Card>
                  )}

                  {/* Card 3: Basic Display Configuration */}
                  {homepageScalarFields.length > 0 && (
                    <Card
                      className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                      data-testid="homepage-display-fields-card"
                    >
                      <CardHeader className="pb-3">
                        <CardTitle className="text-base">
                          {t('基础展示配置', 'Basic Display Settings')}
                        </CardTitle>
                        <CardDescription>
                          {t(
                            '维护官网首页引用的基础展示文案与默认联系信息。',
                            'Maintain basic storefront display text and fallback fields.'
                          )}
                        </CardDescription>
                      </CardHeader>
                      <CardContent>
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          {homepageScalarFields.map(([fieldKey, fieldValue]) => (
                            <div key={fieldKey} className="space-y-1">
                              <Label
                                htmlFor={`hp-field-${fieldKey}`}
                                className="text-xs text-muted-foreground"
                              >
                                {formatScalarFieldLabel(fieldKey, t)}
                              </Label>
                              <Input
                                id={`hp-field-${fieldKey}`}
                                data-testid={`hp-field-${fieldKey}`}
                                value={fieldValue}
                                disabled={!canWriteWebsite || websiteSaving}
                                onChange={e => {
                                  const nextVal = e.target.value
                                  updateWebsiteEntry('homepage_settings', curr => ({
                                    ...curr,
                                    workingValue: applyScalarField(
                                      curr.workingValue,
                                      fieldKey,
                                      nextVal
                                    ),
                                    dirty: true,
                                  }))
                                }}
                              />
                            </div>
                          ))}
                        </div>
                      </CardContent>
                    </Card>
                  )}

                  {/* Single Unified Bottom Save Bar (Eliminates Dual Save Buttons) */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] px-4 py-3.5 dark:border-zinc-800 dark:bg-zinc-950"
                    data-testid="storefront-bars-save-bar"
                  >
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      {homepageEntry.dirty ? (
                        <Badge variant="warning" data-testid="top-ads-dirty-badge">
                          {t('有未保存修改', 'Unsaved changes')}
                        </Badge>
                      ) : (
                        <span>
                          {t(
                            '顶栏公告、直播入口与基础展示配置将统一保存生效。',
                            'Top bar, livestream link, and display settings save together.'
                          )}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!canWriteWebsite || !homepageEntry.dirty || websiteSaving}
                        onClick={() => handleResetWebsiteEntry('homepage_settings')}
                        data-testid="top-ads-reset-btn"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {t('重置', 'Reset')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          !canWriteWebsite ||
                          websiteSaving ||
                          Boolean(homepageEntry.remoteConflictRecord)
                        }
                        onClick={() => void handleSaveWebsiteEntry('homepage_settings')}
                        data-testid="top-ads-save-btn"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {websiteSaving
                          ? t('保存中...', 'Saving...')
                          : t('保存公告与展示配置', 'Save Bar & Display Settings')}
                      </Button>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          )}

          {/* Tab 3: Advanced Storefront Sections (4 Remaining Website Partitions) */}
          {activeTab === 'advanced' && (
            <div className="space-y-4" data-testid="storefront-panel-advanced">
              <Alert className="border-[#E5E2DC] bg-[#F7F6F3] text-[#0B0B0B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100">
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <AlertDescription className="text-xs leading-relaxed">
                  {t(
                    '此处收纳瀑布流广告、导航分类树、商品标签与直播热卖等官网高级配置。修改时请保持原有结构完整，保存前请核对内容。',
                    'Advanced storefront placements, navigation categories, tags, and live-sale configurations. Keep the original structure intact and review carefully before saving.'
                  )}
                </AlertDescription>
              </Alert>

              {advancedKeys.length === 0 ? (
                <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
                  <CardContent className="py-8 text-center text-xs text-muted-foreground">
                    {t('暂无可管理的高级官网分区。', 'No advanced website sections available.')}
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-4">
                  {/* Compact Section Selector Strip */}
                  <div className="flex flex-wrap items-center gap-2">
                    {advancedKeys.map(key => {
                      const entry = websiteEntries[key]
                      const active = key === effectiveAdvancedKey
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            setSelectedAdvancedKey(key)
                            setWebsiteActionError(null)
                          }}
                          data-testid={`website-section-btn-${key}`}
                          className={cn(
                            'inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                            active
                              ? 'bg-[#0B0B0B] text-[#FFFFFF] dark:bg-zinc-100 dark:text-zinc-950'
                              : 'border border-[#E5E2DC] bg-[#FFFFFF] text-muted-foreground hover:bg-[#F7F6F3] hover:text-[#0B0B0B] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
                          )}
                        >
                          <span>{translateWebsiteSectionKey(key, locale)}</span>
                          {entry && !entry.valid && (
                            <span className="h-2 w-2 rounded-full bg-red-500" title="Invalid record" />
                          )}
                          {entry?.remoteConflictRecord && (
                            <span
                              className="h-2 w-2 rounded-full bg-red-500"
                              title={t('远端版本已变更', 'Remote version changed')}
                              data-testid={`website-section-conflict-${key}`}
                            />
                          )}
                          {entry?.dirty && (
                            <span
                              className="h-2 w-2 rounded-full bg-amber-400"
                              data-testid={`website-section-dirty-${key}`}
                            />
                          )}
                        </button>
                      )
                    })}
                  </div>

                  {activeAdvancedEntry?.valid && activeAdvancedEntry.remoteConflictRecord && (
                    <Alert variant="warning" data-testid="website-remote-conflict-alert">
                      <AlertTriangle className="h-4 w-4" />
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <AlertTitle>
                            {t(
                              '该分区配置已被他人更新（已保留您的本地未保存草稿）',
                              'This section was updated elsewhere (your unsaved local draft was preserved)'
                            )}
                          </AlertTitle>
                          <AlertDescription>
                            {t(
                              '您编辑期间配置已被他人更新。请先同步最新配置后再重新保存。',
                              'This section was updated while you were editing. Sync latest settings first.'
                            )}
                          </AlertDescription>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="bg-background shrink-0"
                          onClick={() => handleResetWebsiteEntry(activeAdvancedEntry.key)}
                          data-testid="website-conflict-accept-remote-btn"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {t('同步最新配置', 'Sync Latest Settings')}
                        </Button>
                      </div>
                    </Alert>
                  )}

                  {activeAdvancedEntry && !activeAdvancedEntry.valid ? (
                    <Card
                      className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                      data-testid="store-website-corrupted-card"
                    >
                      <CardContent className="space-y-3 pt-6">
                        <Alert variant="destructive">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertTitle>
                            {t(
                              '该官网分区响应数据不完整，已禁止保存覆盖',
                              'Incomplete website section payload — saving blocked'
                            )}
                          </AlertTitle>
                          <AlertDescription>
                            {activeAdvancedEntry.invalidReason ||
                              t('缺少有效配置数据，请重新加载。', 'Missing valid configuration data.')}
                          </AlertDescription>
                        </Alert>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void loadWebsite()}
                          data-testid="store-website-corrupted-retry-btn"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {t('重新加载', 'Reload')}
                        </Button>
                      </CardContent>
                    </Card>
                  ) : activeAdvancedEntry ? (
                    <Card
                      className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                      data-testid="advanced-section-editor-card"
                    >
                      <CardHeader className="pb-3">
                        <CardTitle className="text-base">
                          {translateWebsiteSectionKey(activeAdvancedEntry.key, locale)}
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        <Textarea
                          rows={14}
                          className="font-mono text-xs leading-relaxed"
                          disabled={!canWriteWebsite || websiteSaving}
                          value={activeAdvancedEntry.rawJsonDraft}
                          onChange={e => {
                            const v = e.target.value
                            updateWebsiteEntry(activeAdvancedEntry.key, curr => ({
                              ...curr,
                              rawJsonDraft: v,
                              dirty: true,
                            }))
                          }}
                          data-testid="advanced-section-textarea"
                        />
                        <div className="flex items-center justify-between gap-2 border-t border-[#E5E2DC] pt-4 dark:border-zinc-800">
                          <div>
                            {activeAdvancedEntry.dirty && (
                              <Badge variant="warning">
                                {t('有未保存修改', 'Unsaved changes')}
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={
                                !canWriteWebsite || !activeAdvancedEntry.dirty || websiteSaving
                              }
                              onClick={() => handleResetWebsiteEntry(activeAdvancedEntry.key)}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              {t('重置', 'Reset')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={
                                !canWriteWebsite ||
                                websiteSaving ||
                                Boolean(activeAdvancedEntry.remoteConflictRecord)
                              }
                              onClick={() => void handleSaveWebsiteEntry(activeAdvancedEntry.key)}
                              data-testid="advanced-section-save-btn"
                            >
                              <Save className="h-3.5 w-3.5" />
                              {websiteSaving
                                ? t('保存中...', 'Saving...')
                                : t('保存配置', 'Save Section')}
                            </Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </>
      ) : null}
    </div>
  )
}
