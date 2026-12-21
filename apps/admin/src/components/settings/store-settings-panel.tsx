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
  Info,
  Lock,
  Megaphone,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  SMS_ROTATION_MAX_LABEL_LENGTH,
  SMS_ROTATION_MAX_NUMBERS,
  applyCrispEnabledToHomepage,
  applySmsRotationToHomepage,
  applyTopAdsToHomepage,
  areSmsRotationDraftsEqual,
  buildCrispToggleSavePayload,
  extractCrispEnabledFromHomepage,
  extractTopAdsFromHomepage,
  formatLocaleNumber,
  formatPhase3Error,
  formatSmsPhoneDisplay,
  isWebsiteVersionConflictError,
  looksLikeMaskedSecret,
  nextSmsRotationEntryId,
  normalizeSmsPhone,
  phase3Api,
  readLivestreamSettings,
  readSmsRotationDraft,
  reconcileHomepageNonCrispFields,
  reorderTopAds,
  translateWebsiteSectionKey,
  validateBlockedWords,
  validateLivestreamSettings,
  validateSmsRotationDraft,
  validateStorePaymentSettings,
  validateTopAds,
  validateWebsiteRecord,
  type LivestreamSettings,
  type PaymentConnectionsResponse,
  type RedactedPaymentConnections,
  type ReviewModerationSettings,
  type SmsRotationDraft,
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
import { Switch } from '@/components/ui/switch'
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
type SectionLoadStatus = 'idle' | 'loading' | 'loaded' | 'error'

interface WebsiteSectionEntry {
  key: string
  valid: boolean
  invalidReason?: string
  savedRecord?: WebsiteContentRecord
  /** Latest remote record if server version changed while this section had unsaved dirty edits (P1-B) */
  remoteConflictRecord?: WebsiteContentRecord
  /** Unified per-section draft state (P1-9) */
  topAds: TopAdItem[]
  livestream?: LivestreamSettings
  smsRotation?: SmsRotationDraft
  smsRotationTouched?: boolean
  workingValue: Record<string, unknown>
  rawJsonDraft: string
  dirty: boolean
}

function extractScalarFields(value: Record<string, unknown> | null | undefined): Array<[string, string]> {
  if (!value || typeof value !== 'object') return []
  const dataNode =
    value.data && typeof value.data === 'object' && !Array.isArray(value.data)
      ? (value.data as Record<string, unknown>)
      : value
  const entries: Array<[string, string]> = []
  for (const [k, v] of Object.entries(dataNode)) {
    if (k.startsWith('_') || k === 'top_ads' || k === 'crisp_enabled' || k === 'sms_rotation' || k === 'livestream') continue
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
    smsRotation: rec.key === 'homepage_settings' ? readSmsRotationDraft(rec.value) : undefined,
    smsRotationTouched: false,
    workingValue: structuredClone(rec.value),
    rawJsonDraft: JSON.stringify(rec.value, null, 2),
    dirty: false,
  }
}

export function StoreSettingsPanel() {
  const { locale, t } = useAdminI18n()
  const localeRef = React.useRef(locale)
  localeRef.current = locale
  const { session, permissions } = useStaffSession()

  const grantPages = React.useMemo(() => new Set(session?.grant?.pages || []), [session?.grant?.pages])
  // P1-4: Strict read vs write permissions aligned with backend `apps/backend/src/lib/staff-access.ts`
  const canWriteWebsite = permissions.isSuperAdmin
  const canWriteReviewsPolicy = permissions.isSuperAdmin
  const canWritePayments = permissions.isSuperAdmin || permissions.canAccessFinance
  const canReadStoreReviews = permissions.isSuperAdmin || grantPages.has('reviews')
  const canReadProductReviews = permissions.isSuperAdmin || grantPages.has('product-reviews')

  const [section, setSection] = React.useState<SubSection>('website')

  // ---- 1. Website & top_ads independent state machine (P0-3, P1-5, P1-8, P1-9) ----
  const [websiteStatus, setWebsiteStatus] = React.useState<SectionLoadStatus>('idle')
  const [websiteLoadErrorObj, setWebsiteLoadErrorObj] = React.useState<unknown>(null)
  const [websiteActionError, setWebsiteActionError] = React.useState<string | null>(null)
  const [websiteEntries, setWebsiteEntries] = React.useState<Record<string, WebsiteSectionEntry>>({})
  const [websiteKeyOrder, setWebsiteKeyOrder] = React.useState<string[]>([])
  const [selectedWebsiteKey, setSelectedWebsiteKey] = React.useState<string>('homepage_settings')
  const [websiteSaving, setWebsiteSaving] = React.useState(false)
  // P2-1: Track explicit local Crisp switch draft independently (`null` = untouched, tracks server value)
  const [crispDraftOverride, setCrispDraftOverride] = React.useState<boolean | null>(null)
  const [crispSaving, setCrispSaving] = React.useState(false)
  const [crispActionError, setCrispActionError] = React.useState<string | null>(null)
  const [crispConflict, setCrispConflict] = React.useState(false)
  // P1-B: Post-POST follow-up GET sync failure state (keeps drafts mounted and blocks overwrite until resynced)
  const [crispSyncPending, setCrispSyncPending] = React.useState(false)
  const [crispSyncErrorObj, setCrispSyncErrorObj] = React.useState<unknown>(null)
  const [crispSyncing, setCrispSyncing] = React.useState(false)
  const crispPendingPostRef = React.useRef<{
    submittedEnabled: boolean
    postValue: Record<string, unknown>
  } | null>(null)
  const crispDraftOverrideRef = React.useRef<boolean | null>(null)
  crispDraftOverrideRef.current = crispDraftOverride

  // ---- 2. Payments independent state machine (P1-5) ----
  const [paymentsStatus, setPaymentsStatus] = React.useState<SectionLoadStatus>('idle')
  const [paymentsLoadErrorObj, setPaymentsLoadErrorObj] = React.useState<unknown>(null)
  const [paymentsActionError, setPaymentsActionError] = React.useState<string | null>(null)
  const [payments, setPayments] = React.useState<StorePaymentSettings | null>(null)
  const [paymentsSaved, setPaymentsSaved] = React.useState<StorePaymentSettings | null>(null)
  const [paymentsEnv, setPaymentsEnv] = React.useState<string | undefined>()
  const [paymentsDirty, setPaymentsDirty] = React.useState(false)
  const [paymentsSaving, setPaymentsSaving] = React.useState(false)

  // ---- 3. Payment Connections independent state machine (P1-5, P2-2) ----
  const [connectionsStatus, setConnectionsStatus] = React.useState<SectionLoadStatus>('idle')
  const [connectionsLoadErrorObj, setConnectionsLoadErrorObj] = React.useState<unknown>(null)
  const [connectionsActionError, setConnectionsActionError] = React.useState<string | null>(null)
  const [connectionsMeta, setConnectionsMeta] = React.useState<PaymentConnectionsResponse | null>(null)
  const [connectionsForm, setConnectionsForm] = React.useState<RedactedPaymentConnections | null>(null)
  const [replaceSecretFlags, setReplaceSecretFlags] = React.useState({
    paypal: false,
    ocean: false,
    applepay: false,
  })
  const [connectionsDirty, setConnectionsDirty] = React.useState(false)
  const [connectionsSaving, setConnectionsSaving] = React.useState(false)
  const [copiedWebhook, setCopiedWebhook] = React.useState<string | null>(null)

  // ---- 4. Review Moderation: TWO completely independent state machines (P1-5) ----
  const [storeReviewsStatus, setStoreReviewsStatus] = React.useState<SectionLoadStatus>('idle')
  const [storeReviewsLoadErrorObj, setStoreReviewsLoadErrorObj] = React.useState<unknown>(null)
  const [storeReviewsActionError, setStoreReviewsActionError] = React.useState<string | null>(null)
  const [storeReviewPolicy, setStoreReviewPolicy] = React.useState<ReviewModerationSettings | null>(null)
  const [storeReviewPolicySaved, setStoreReviewPolicySaved] = React.useState<ReviewModerationSettings | null>(null)
  const [newStoreWord, setNewStoreWord] = React.useState('')
  const [storeReviewsSaving, setStoreReviewsSaving] = React.useState(false)

  const [productReviewsStatus, setProductReviewsStatus] = React.useState<SectionLoadStatus>('idle')
  const [productReviewsLoadErrorObj, setProductReviewsLoadErrorObj] = React.useState<unknown>(null)
  const [productReviewsActionError, setProductReviewsActionError] = React.useState<string | null>(null)
  const [productReviewPolicy, setProductReviewPolicy] = React.useState<ReviewModerationSettings | null>(null)
  const [productReviewPolicySaved, setProductReviewPolicySaved] = React.useState<ReviewModerationSettings | null>(null)
  const [newProductWord, setNewProductWord] = React.useState('')
  const [productReviewsSaving, setProductReviewsSaving] = React.useState(false)

  const websiteSeqRef = React.useRef(0)
  const paymentsSeqRef = React.useRef(0)
  const connectionsSeqRef = React.useRef(0)
  const storeReviewsSeqRef = React.useRef(0)
  const productReviewsSeqRef = React.useRef(0)

  // P1-9, P1-B, Item 314 P1 & P2-1: Zero `locale` dependency in ANY load function!
  // Supports:
  // - Full initial/manual load (default)
  // - `preserveDirtyExceptKey`: after saving a non-Crisp section, replaces saved & clean sections while
  //   preserving dirty sections (and surfacing remote conflicts), WITHOUT clearing untouched/dirty Crisp switch drafts.
  // - `reconcileHomepageWithRemote`: after saving the Crisp toggle OR reloading from a 400 conflict / 503 resync,
  //   reconciles `homepage_settings` non-Crisp fields one-by-one: unmodified fields adopt remote latest,
  //   locally edited non-overlapping fields stay preserved as drafts, and overlapping edits enter explicit conflict
  //   state while pinning `savedRecord` to the original base revision to hard-block silent overwrite.
  const loadWebsite = React.useCallback(
    async (options?: {
      preserveDirtyExceptKey?: string
      reconcileHomepageWithRemote?: {
        mode: 'after_crisp_save' | 'conflict_reload'
        postSavedValue?: Record<string, unknown>
        submittedEnabled?: boolean
      }
      preserveUiOnFailure?: boolean
    }): Promise<{
      ok: boolean
      error?: unknown
      homepageNonCrispConflict?: boolean
      crispChangedConcurrently?: boolean
    }> => {
      const seq = ++websiteSeqRef.current
      const preserveUiOnFailure =
        options?.preserveUiOnFailure === true || Boolean(options?.reconcileHomepageWithRemote)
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
        const reconcileOpts = options?.reconcileHomepageWithRemote
        const freshMap: Record<string, WebsiteSectionEntry> = {}
        const keys: string[] = []
        rawList.forEach((raw, idx) => {
          const entry = buildSectionEntryFromRaw(raw, idx)
          freshMap[entry.key] = entry
          keys.push(entry.key)
        })
        const freshHomepage = freshMap['homepage_settings']
        // P2: During post-Crisp-POST sync or conflict reload, treat a 200 response with a
        // missing/malformed `homepage_settings` value as a draft-preserving sync failure rather
        // than replacing the editor with the corrupted card (which would wipe unsaved drafts).
        if (reconcileOpts && (!freshHomepage || !freshHomepage.valid || !freshHomepage.savedRecord)) {
          return {
            ok: false,
            error: new Error(
              freshHomepage?.invalidReason || 'Incomplete homepage_settings payload during sync.'
            ),
          }
        }
        const nextCrispSaved =
          freshHomepage?.valid && freshHomepage.savedRecord
            ? extractCrispEnabledFromHomepage(freshHomepage.savedRecord.value)
            : false

        let homepageNonCrispConflict = false
        let crispChangedConcurrently = false
        let crispRemoteConflictForDraft = false

        setWebsiteEntries(prev => {
          const prevHomepage = prev['homepage_settings']
          const prevCrispSavedRecord = prevHomepage?.remoteConflictRecord ?? prevHomepage?.savedRecord
          const prevCrispSaved =
            prevHomepage?.valid && prevCrispSavedRecord
              ? extractCrispEnabledFromHomepage(prevCrispSavedRecord.value)
              : false

          if (
            !reconcileOpts &&
            crispDraftOverrideRef.current !== null &&
            freshHomepage?.valid &&
            freshHomepage.savedRecord &&
            nextCrispSaved !== prevCrispSaved
          ) {
            crispRemoteConflictForDraft = true
          }

          if (!preserveExcept && !reconcileOpts) {
            return freshMap
          }

          const merged: Record<string, WebsiteSectionEntry> = {}
          for (const key of keys) {
            const fresh = freshMap[key]
            const existing = prev[key]

            if (reconcileOpts && key === 'homepage_settings') {
              if (!fresh.valid || !fresh.savedRecord) {
                merged[key] = fresh
                continue
              }
              if (
                reconcileOpts.mode === 'after_crisp_save' &&
                typeof reconcileOpts.submittedEnabled === 'boolean' &&
                nextCrispSaved !== reconcileOpts.submittedEnabled
              ) {
                crispChangedConcurrently = true
              }

              if (existing?.valid && existing.savedRecord && (existing.dirty || existing.remoteConflictRecord)) {
                const baseLivestream = readLivestreamSettings(existing.savedRecord.value)
                const localLivestreamChanged = Boolean(
                  existing.livestream &&
                    (existing.livestream.enabled !== baseLivestream.enabled ||
                      existing.livestream.label !== baseLivestream.label ||
                      existing.livestream.url !== baseLivestream.url)
                )
                const baseSmsRotation = readSmsRotationDraft(existing.savedRecord.value)
                const localSmsRotationChanged = Boolean(
                  existing.smsRotation &&
                    (existing.smsRotationTouched ||
                      (!baseSmsRotation.seededFromDefault &&
                        !areSmsRotationDraftsEqual(existing.smsRotation, baseSmsRotation)))
                )
                const workingValueForReconcile =
                  localLivestreamChanged || localSmsRotationChanged
                    ? (() => {
                        const cloned = structuredClone(existing.workingValue)
                        const targetNode =
                          cloned.data && typeof cloned.data === 'object' && !Array.isArray(cloned.data)
                            ? (cloned.data as Record<string, unknown>)
                            : cloned
                        if (localLivestreamChanged && existing.livestream) {
                          const existingRawLive =
                            targetNode.livestream &&
                            typeof targetNode.livestream === 'object' &&
                            !Array.isArray(targetNode.livestream)
                              ? (targetNode.livestream as Record<string, unknown>)
                              : {}
                          targetNode.livestream = {
                            ...existingRawLive,
                            enabled: existing.livestream.enabled,
                            label: existing.livestream.label,
                            url: existing.livestream.url,
                          }
                        }
                        if (localSmsRotationChanged && existing.smsRotation) {
                          const smsValidated = validateSmsRotationDraft(existing.smsRotation, localeRef.current)
                          targetNode.sms_rotation = smsValidated.ok && smsValidated.normalized
                            ? smsValidated.normalized
                            : {
                                enabled: existing.smsRotation.enabled,
                                cookie_days: existing.smsRotation.cookie_days,
                                numbers: existing.smsRotation.numbers,
                              }
                        }
                        return cloned
                      })()
                    : existing.workingValue
                // P1: Always compare against the original base snapshot (`existing.savedRecord.value`)
                // so prior remote non-Crisp edits can never be masked by an intermediate POST response.
                const reconciled = reconcileHomepageNonCrispFields({
                  baseValue: existing.savedRecord.value,
                  referenceValue: existing.savedRecord.value,
                  workingValue: workingValueForReconcile,
                  workingTopAds: existing.topAds,
                  remoteValue: fresh.savedRecord.value,
                })
                const nextSmsRotation =
                  localSmsRotationChanged && existing.smsRotation
                    ? existing.smsRotation
                    : readSmsRotationDraft(reconciled.mergedWorkingValue)
                if (reconciled.hasNonCrispConflict) {
                  homepageNonCrispConflict = true
                  // Keep original base savedRecord + version and surface fresh remote record as explicit conflict!
                  merged[key] = {
                    ...existing,
                    remoteConflictRecord: structuredClone(fresh.savedRecord),
                    topAds: reconciled.mergedTopAds,
                    livestream: readLivestreamSettings(reconciled.mergedWorkingValue),
                    smsRotation: nextSmsRotation,
                    smsRotationTouched: localSmsRotationChanged,
                    workingValue: reconciled.mergedWorkingValue,
                    rawJsonDraft: JSON.stringify(reconciled.mergedWorkingValue, null, 2),
                    dirty: true,
                  }
                } else {
                  // Zero overlapping non-Crisp conflicts: advance savedRecord to fresh version while
                  // adopting remote values for unmodified fields and preserving locally modified drafts.
                  merged[key] = {
                    ...existing,
                    savedRecord: structuredClone(fresh.savedRecord),
                    remoteConflictRecord: undefined,
                    topAds: reconciled.mergedTopAds,
                    livestream: readLivestreamSettings(reconciled.mergedWorkingValue),
                    smsRotation: nextSmsRotation,
                    smsRotationTouched: localSmsRotationChanged,
                    workingValue: reconciled.mergedWorkingValue,
                    rawJsonDraft: JSON.stringify(reconciled.mergedWorkingValue, null, 2),
                    dirty: reconciled.hasDirtyNonCrispDrafts,
                  }
                }
              } else {
                merged[key] = fresh
              }
              continue
            }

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

        if (reconcileOpts) {
          setCrispDraftOverride(null)
          setCrispConflict(false)
          setCrispSyncPending(false)
          setCrispSyncErrorObj(null)
          crispPendingPostRef.current = null
          setCrispActionError(
            crispChangedConcurrently
              ? localeRef.current === 'en'
                ? 'Crisp Live Chat was changed by another admin right after your save. Synced to the latest state.'
                : '开关保存后已被其他管理员修改，已同步为最新状态。'
              : null
          )
        } else if (!preserveExcept) {
          setCrispDraftOverride(null)
          setCrispActionError(null)
          setCrispConflict(false)
          setCrispSyncPending(false)
          setCrispSyncErrorObj(null)
          crispPendingPostRef.current = null
        } else if (crispRemoteConflictForDraft) {
          // P2-1: Local user had an explicit unsaved Crisp switch draft AND remote Crisp changed!
          setCrispConflict(true)
        }

        setWebsiteKeyOrder(keys)
        setSelectedWebsiteKey(prev =>
          keys.includes(prev) ? prev : keys.includes('homepage_settings') ? 'homepage_settings' : keys[0] || 'homepage_settings'
        )
        setWebsiteStatus('loaded')
        return {
          ok: true,
          homepageNonCrispConflict,
          crispChangedConcurrently,
        }
      } catch (err) {
        if (seq !== websiteSeqRef.current) return { ok: false, error: err }
        if (!preserveUiOnFailure) {
          // P1-5: On initial/full load failure, transition strictly to error so stale drafts can NEVER submit
          setWebsiteLoadErrorObj(err)
          setWebsiteStatus('error')
        }
        return { ok: false, error: err }
      }
    },
    []
  )

  const loadPayments = React.useCallback(async () => {
    const seq = ++paymentsSeqRef.current
    setPaymentsStatus('loading')
    setPaymentsLoadErrorObj(null)
    setPaymentsActionError(null)
    try {
      const res = await phase3Api.getPaymentSettings()
      if (seq !== paymentsSeqRef.current) return
      setPayments(structuredClone(res.settings))
      setPaymentsSaved(structuredClone(res.settings))
      setPaymentsEnv(res.environment)
      setPaymentsDirty(false)
      setPaymentsStatus('loaded')
    } catch (err) {
      if (seq !== paymentsSeqRef.current) return
      setPaymentsLoadErrorObj(err)
      setPaymentsStatus('error')
    }
  }, [])

  const loadConnections = React.useCallback(async () => {
    const seq = ++connectionsSeqRef.current
    setConnectionsStatus('loading')
    setConnectionsLoadErrorObj(null)
    setConnectionsActionError(null)
    try {
      const res = await phase3Api.getPaymentConnections()
      if (seq !== connectionsSeqRef.current) return
      setConnectionsMeta(res)
      setConnectionsForm({
        ...res.connections,
        paypal: { ...res.connections.paypal, client_secret: '' },
        ocean: { ...res.connections.ocean, secure_code: '' },
        applepay: { ...res.connections.applepay, secure_code: '' },
      })
      setReplaceSecretFlags({ paypal: false, ocean: false, applepay: false })
      setConnectionsDirty(false)
      setConnectionsStatus('loaded')
    } catch (err) {
      if (seq !== connectionsSeqRef.current) return
      // P1-5: Clear stale `can_edit` & lock editing on 403/503 reload failure!
      setConnectionsMeta(null)
      setConnectionsForm(null)
      setConnectionsDirty(false)
      setConnectionsLoadErrorObj(err)
      setConnectionsStatus('error')
    }
  }, [])

  const loadStoreReviewsPolicy = React.useCallback(async () => {
    if (!canReadStoreReviews) return
    const seq = ++storeReviewsSeqRef.current
    setStoreReviewsStatus('loading')
    setStoreReviewsLoadErrorObj(null)
    setStoreReviewsActionError(null)
    try {
      const res = await phase3Api.getReviewModerationSettings('reviews')
      if (seq !== storeReviewsSeqRef.current) return
      setStoreReviewPolicy(structuredClone(res.settings))
      setStoreReviewPolicySaved(structuredClone(res.settings))
      setStoreReviewsStatus('loaded')
    } catch (err) {
      if (seq !== storeReviewsSeqRef.current) return
      setStoreReviewsLoadErrorObj(err)
      setStoreReviewsStatus('error')
    }
  }, [canReadStoreReviews])

  const loadProductReviewsPolicy = React.useCallback(async () => {
    if (!canReadProductReviews) return
    const seq = ++productReviewsSeqRef.current
    setProductReviewsStatus('loading')
    setProductReviewsLoadErrorObj(null)
    setProductReviewsActionError(null)
    try {
      const res = await phase3Api.getReviewModerationSettings('product-reviews')
      if (seq !== productReviewsSeqRef.current) return
      setProductReviewPolicy(structuredClone(res.settings))
      setProductReviewPolicySaved(structuredClone(res.settings))
      setProductReviewsStatus('loaded')
    } catch (err) {
      if (seq !== productReviewsSeqRef.current) return
      setProductReviewsLoadErrorObj(err)
      setProductReviewsStatus('error')
    }
  }, [canReadProductReviews])

  // P1-5: Lazy-load strictly ONLY when status === 'idle' (zero infinite retry loops on error!)
  React.useEffect(() => {
    if (section === 'website' && websiteStatus === 'idle') {
      void loadWebsite()
    }
  }, [section, websiteStatus, loadWebsite])

  React.useEffect(() => {
    if (section === 'payments' && paymentsStatus === 'idle') {
      void loadPayments()
    }
  }, [section, paymentsStatus, loadPayments])

  React.useEffect(() => {
    if (section === 'connections' && connectionsStatus === 'idle') {
      void loadConnections()
    }
  }, [section, connectionsStatus, loadConnections])

  React.useEffect(() => {
    if (section === 'moderation') {
      if (canReadStoreReviews && storeReviewsStatus === 'idle') {
        void loadStoreReviewsPolicy()
      }
      if (canReadProductReviews && productReviewsStatus === 'idle') {
        void loadProductReviewsPolicy()
      }
    }
  }, [
    section,
    canReadStoreReviews,
    canReadProductReviews,
    storeReviewsStatus,
    productReviewsStatus,
    loadStoreReviewsPolicy,
    loadProductReviewsPolicy,
  ])

  const activeEntry = websiteEntries[selectedWebsiteKey] || null
  const homepageEntry = websiteEntries['homepage_settings'] || null
  const homepageHasConflict = Boolean(homepageEntry?.valid && homepageEntry.remoteConflictRecord)
  // Display status badge reflects latest known remote Crisp state, while mutations strictly require
  // an unconflicted `homepageEntry.savedRecord` (never submitting `remoteConflictRecord.version`).
  const crispDisplayRecord =
    homepageEntry?.valid ? (homepageEntry.remoteConflictRecord ?? homepageEntry.savedRecord ?? null) : null
  const homepageCrispReady = websiteStatus === 'loaded' && Boolean(crispDisplayRecord)
  const crispSavedEnabled = crispDisplayRecord
    ? extractCrispEnabledFromHomepage(crispDisplayRecord.value)
    : false
  const crispDisplayedEnabled = crispDraftOverride ?? crispSavedEnabled
  const crispDirty =
    homepageCrispReady && crispDraftOverride !== null && crispDraftOverride !== crispSavedEnabled
  const canWriteCrisp =
    canWriteWebsite &&
    homepageCrispReady &&
    !homepageHasConflict &&
    !crispSaving &&
    !crispSyncing &&
    !crispSyncPending &&
    !websiteSaving

  const handleResyncCrispAfterError = async () => {
    if (crispSyncing || crispSaving || websiteSaving) return
    setCrispSyncing(true)
    try {
      const pending = crispPendingPostRef.current
      const result = await loadWebsite({
        reconcileHomepageWithRemote: pending
          ? {
              mode: 'after_crisp_save',
              postSavedValue: pending.postValue,
              submittedEnabled: pending.submittedEnabled,
            }
          : { mode: 'conflict_reload' },
        preserveUiOnFailure: true,
      })
      if (!result.ok) {
        setCrispSyncErrorObj(result.error ?? new Error('Failed to sync latest revision'))
        return
      }
      if (result.homepageNonCrispConflict) {
        toast.warning(
          t(
            '已同步最新版本，但检测到未保存的首页字段存在并发冲突，请先查看提示。',
            'Synced latest revision, but unsaved homepage edits have a concurrent conflict.'
          )
        )
      } else {
        toast.success(t('已同步最新配置版本', 'Synced latest configuration revision'))
      }
    } finally {
      setCrispSyncing(false)
    }
  }

  const handleSaveCrispToggle = async () => {
    // P1: Hard-block Crisp toggle submission whenever homepage_settings has an unresolved conflict
    // or pending sync, and only ever submit against the clean base `homepageEntry.savedRecord`.
    if (
      !canWriteWebsite ||
      websiteStatus !== 'loaded' ||
      !homepageEntry?.valid ||
      !homepageEntry.savedRecord ||
      Boolean(homepageEntry.remoteConflictRecord) ||
      !crispDirty ||
      crispSaving ||
      crispSyncing ||
      crispSyncPending ||
      crispConflict ||
      websiteSaving
    ) {
      return
    }
    const baseRecord = homepageEntry.savedRecord
    const targetEnabled = crispDisplayedEnabled
    setCrispActionError(null)
    setCrispConflict(false)
    setCrispSaving(true)
    try {
      const payloadValue = buildCrispToggleSavePayload(
        baseRecord.value,
        targetEnabled
      )
      const postRes = await phase3Api.saveWebsiteContent({
        key: 'homepage_settings',
        revision: baseRecord.version,
        value: payloadValue,
      })
      const postValue =
        postRes && typeof postRes.value === 'object' && postRes.value !== null
          ? postRes.value
          : applyCrispEnabledToHomepage(baseRecord.value, targetEnabled)
      crispPendingPostRef.current = {
        submittedEnabled: targetEnabled,
        postValue,
      }
      const syncResult = await loadWebsite({
        reconcileHomepageWithRemote: {
          mode: 'after_crisp_save',
          postSavedValue: postValue,
          submittedEnabled: targetEnabled,
        },
        preserveUiOnFailure: true,
      })
      if (!syncResult.ok) {
        // P1-B: Do NOT fire a misleading "saved" toast or wipe drafts when follow-up GET fails (e.g. 503).
        setCrispSyncPending(true)
        setCrispSyncErrorObj(syncResult.error ?? new Error('Failed to sync latest revision'))
        return
      }
      if (syncResult.homepageNonCrispConflict) {
        toast.warning(
          t(
            'Crisp 开关已保存，但检测到其他未保存首页字段与远端存在冲突，已保留您的草稿并阻止覆盖。',
            'Crisp toggle saved, but unsaved homepage edits conflict with remote changes. Drafts preserved; overwrite blocked.'
          )
        )
      } else if (!syncResult.crispChangedConcurrently) {
        toast.success(
          targetEnabled
            ? t('Crisp 在线聊天已开启', 'Crisp Live Chat enabled')
            : t('Crisp 在线聊天已关闭', 'Crisp Live Chat disabled')
        )
      }
    } catch (err) {
      if (isWebsiteVersionConflictError(err)) {
        setCrispConflict(true)
        setCrispActionError(null)
      } else {
        setCrispConflict(false)
        setCrispActionError(formatPhase3Error(err, localeRef.current))
      }
    } finally {
      setCrispSaving(false)
    }
  }

  const updateActiveWebsiteEntry = (updater: (entry: WebsiteSectionEntry) => WebsiteSectionEntry) => {
    setWebsiteEntries(prev => {
      const current = prev[selectedWebsiteKey]
      if (!current || !current.valid) return prev
      return {
        ...prev,
        [selectedWebsiteKey]: updater(current),
      }
    })
    setWebsiteActionError(null)
  }

  function updateLivestream(patch: Partial<LivestreamSettings>) {
    updateActiveWebsiteEntry(curr => curr.livestream
      ? { ...curr, livestream: { ...curr.livestream, ...patch }, dirty: true }
      : curr)
  }

  function updateSmsRotation(updater: (curr: SmsRotationDraft) => SmsRotationDraft) {
    updateActiveWebsiteEntry(curr =>
      curr.smsRotation
        ? {
            ...curr,
            smsRotation: updater(curr.smsRotation),
            smsRotationTouched: true,
            dirty: true,
          }
        : curr
    )
  }

  const handleSaveWebsite = async () => {
    // P0-3, P1-4, P1-5 & Item 314 P1: Hard guard in submit handler (also block when conflict or Crisp sync unresolved)!
    if (
      !canWriteWebsite ||
      websiteStatus !== 'loaded' ||
      !activeEntry ||
      !activeEntry.valid ||
      !activeEntry.savedRecord ||
      Boolean(activeEntry.remoteConflictRecord) ||
      (activeEntry.key === 'homepage_settings' && crispSyncPending) ||
      websiteSaving ||
      crispSaving ||
      crispSyncing
    ) {
      return
    }
    setWebsiteActionError(null)
    let nextValue: Record<string, unknown>
    if (activeEntry.key === 'homepage_settings') {
      const check = validateTopAds(activeEntry.topAds, localeRef.current)
      if (!check.ok) {
        setWebsiteActionError(check.error)
        return
      }
      const liveError = activeEntry.livestream && validateLivestreamSettings(activeEntry.livestream, localeRef.current)
      if (liveError) {
        setWebsiteActionError(liveError)
        return
      }
      const shouldPersistSmsRotation = Boolean(
        activeEntry.smsRotation && activeEntry.smsRotationTouched
      )
      let normalizedSmsRotation = undefined
      if (shouldPersistSmsRotation && activeEntry.smsRotation) {
        const smsCheck = validateSmsRotationDraft(activeEntry.smsRotation, localeRef.current)
        if (!smsCheck.ok || !smsCheck.normalized) {
          setWebsiteActionError(
            smsCheck.error ||
              t('请修正 iMessage / SMS 号码轮询配置中的错误后再保存。', 'Please fix validation errors in SMS Number Rotation before saving.')
          )
          return
        }
        normalizedSmsRotation = smsCheck.normalized
      }
      let homepageNext = applyTopAdsToHomepage(
        activeEntry.workingValue,
        activeEntry.topAds,
        activeEntry.livestream
      )
      if (normalizedSmsRotation) {
        homepageNext = applySmsRotationToHomepage(homepageNext, normalizedSmsRotation)
      }
      // P2-1: Never publish an unsaved Crisp toggle override when saving non-Crisp homepage fields.
      nextValue = applyCrispEnabledToHomepage(homepageNext, crispSavedEnabled)
    } else {
      try {
        const parsed = JSON.parse(activeEntry.rawJsonDraft)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setWebsiteActionError(t('JSON 顶层必须是对象格式。', 'JSON root must be an object.'))
          return
        }
        nextValue = parsed as Record<string, unknown>
      } catch {
        setWebsiteActionError(t('JSON 格式解析失败，请检查语法。', 'Invalid JSON syntax.'))
        return
      }
    }

    const savedKey = activeEntry.key
    setWebsiteSaving(true)
    try {
      await phase3Api.saveWebsiteContent({
        key: savedKey,
        value: nextValue,
        revision: activeEntry.savedRecord.version,
      })
      // P1-B: Only replace the saved section & clean sections; preserve unsaved dirty drafts in other sections!
      const syncResult = await loadWebsite({
        preserveDirtyExceptKey: savedKey,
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
      toast.success(t('官网与公告配置已保存生效', 'Storefront & announcement settings saved'))
    } catch (err) {
      setWebsiteActionError(formatPhase3Error(err, localeRef.current))
    } finally {
      setWebsiteSaving(false)
    }
  }

  const handleResetActiveWebsite = () => {
    if (!activeEntry || !activeEntry.savedRecord) return
    const targetRecord = activeEntry.remoteConflictRecord ?? activeEntry.savedRecord
    updateActiveWebsiteEntry(curr => ({
      ...curr,
      savedRecord: structuredClone(targetRecord),
      remoteConflictRecord: undefined,
      topAds: targetRecord.key === 'homepage_settings' ? extractTopAdsFromHomepage(targetRecord.value) : [],
      livestream: targetRecord.key === 'homepage_settings' ? readLivestreamSettings(targetRecord.value) : undefined,
      smsRotation: targetRecord.key === 'homepage_settings' ? readSmsRotationDraft(targetRecord.value) : undefined,
      smsRotationTouched: false,
      workingValue: structuredClone(targetRecord.value),
      rawJsonDraft: JSON.stringify(targetRecord.value, null, 2),
      dirty: false,
    }))
    toast.info(t('已还原当前分区为最新已保存配置', 'Reset section to latest saved settings'))
  }

  const handleSavePayments = async () => {
    if (!canWritePayments || paymentsStatus !== 'loaded' || !payments || paymentsSaving) return
    setPaymentsActionError(null)
    // P2: Validate and submit the EXACT same trimmed/normalized payment settings
    const check = validateStorePaymentSettings(payments, localeRef.current)
    if (!check.ok) {
      setPaymentsActionError(check.error)
      return
    }
    const normalizedPayments = check.normalized
    setPaymentsSaving(true)
    try {
      const res = await phase3Api.savePaymentSettings(normalizedPayments)
      setPayments(structuredClone(res.settings))
      setPaymentsSaved(structuredClone(res.settings))
      setPaymentsDirty(false)
      toast.success(t('支付方式与限额策略已保存', 'Payment settings saved'))
    } catch (err) {
      setPaymentsActionError(formatPhase3Error(err, localeRef.current))
    } finally {
      setPaymentsSaving(false)
    }
  }

  const canWriteConnections = canWritePayments && connectionsStatus === 'loaded' && connectionsMeta?.can_edit === true

  const handleSaveConnections = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWriteConnections || !connectionsForm || connectionsSaving) return
    setConnectionsActionError(null)

    // P2-2: Explicit secret replacement & mask-paste guard
    const paypalSecret = replaceSecretFlags.paypal ? (connectionsForm.paypal.client_secret ?? '').trim() : ''
    const oceanSecret = replaceSecretFlags.ocean ? (connectionsForm.ocean.secure_code ?? '').trim() : ''
    const appleSecret = replaceSecretFlags.applepay ? (connectionsForm.applepay.secure_code ?? '').trim() : ''

    if (
      (paypalSecret && looksLikeMaskedSecret(paypalSecret)) ||
      (oceanSecret && looksLikeMaskedSecret(oceanSecret)) ||
      (appleSecret && looksLikeMaskedSecret(appleSecret))
    ) {
      setConnectionsActionError(
        t(
          '检测到您粘贴的密钥包含疑似掩码占位符（如 **** 或 ••••），已拦截保存以防覆盖真实密钥。请粘贴完整真实密钥，或取消勾选「替换密钥」。',
          'Detected mask-like characters (e.g. **** or ••••) in a secret field. Save blocked to prevent overwriting real credentials.'
        )
      )
      return
    }

    const payload: Record<string, unknown> = {
      revision: connectionsForm.revision,
      paypal: {
        enabled: connectionsForm.paypal.enabled,
        environment: connectionsForm.paypal.environment,
        app_name: connectionsForm.paypal.app_name,
        client_id: connectionsForm.paypal.client_id,
        webhook_id: connectionsForm.paypal.webhook_id,
        ...(replaceSecretFlags.paypal && paypalSecret ? { client_secret: paypalSecret } : {}),
      },
      ocean: {
        enabled: connectionsForm.ocean.enabled,
        environment: connectionsForm.ocean.environment,
        account: connectionsForm.ocean.account,
        terminal: connectionsForm.ocean.terminal,
        public_key: connectionsForm.ocean.public_key,
        ...(replaceSecretFlags.ocean && oceanSecret ? { secure_code: oceanSecret } : {}),
      },
      applepay: {
        enabled: connectionsForm.applepay.enabled,
        terminal: connectionsForm.applepay.terminal,
        ...(replaceSecretFlags.applepay && appleSecret ? { secure_code: appleSecret } : {}),
      },
    }

    setConnectionsSaving(true)
    try {
      const res = await phase3Api.savePaymentConnections(payload)
      setConnectionsMeta(prev => (prev ? { ...prev, connections: res.connections } : prev))
      setConnectionsForm({
        ...res.connections,
        paypal: { ...res.connections.paypal, client_secret: '' },
        ocean: { ...res.connections.ocean, secure_code: '' },
        applepay: { ...res.connections.applepay, secure_code: '' },
      })
      setReplaceSecretFlags({ paypal: false, ocean: false, applepay: false })
      setConnectionsDirty(false)
      toast.success(t('支付网关连接配置已更新', 'Payment gateway connections saved'))
    } catch (err) {
      setConnectionsActionError(formatPhase3Error(err, localeRef.current))
    } finally {
      setConnectionsSaving(false)
    }
  }

  const handleAddBlockedWord = (kind: 'reviews' | 'product-reviews') => {
    if (!canWriteReviewsPolicy) return
    const raw = kind === 'reviews' ? newStoreWord : newProductWord
    const policy = kind === 'reviews' ? storeReviewPolicy : productReviewPolicy
    if (!policy) return
    const cleaned = raw.trim().toLowerCase()
    if (!cleaned) return
    const check = validateBlockedWords([...policy.blocked_words, cleaned], localeRef.current)
    if (!check.ok) {
      if (kind === 'reviews') setStoreReviewsActionError(check.error)
      else setProductReviewsActionError(check.error)
      return
    }
    if (kind === 'reviews') {
      setStoreReviewsActionError(null)
      setStoreReviewPolicy({ ...policy, blocked_words: check.normalized })
      setNewStoreWord('')
    } else {
      setProductReviewsActionError(null)
      setProductReviewPolicy({ ...policy, blocked_words: check.normalized })
      setNewProductWord('')
    }
  }

  const handleSaveModeration = async (kind: 'reviews' | 'product-reviews') => {
    if (!canWriteReviewsPolicy) return
    const status = kind === 'reviews' ? storeReviewsStatus : productReviewsStatus
    const policy = kind === 'reviews' ? storeReviewPolicy : productReviewPolicy
    const isBusy = kind === 'reviews' ? storeReviewsSaving : productReviewsSaving
    if (status !== 'loaded' || !policy || isBusy) return

    const check = validateBlockedWords(policy.blocked_words, localeRef.current)
    if (!check.ok) {
      if (kind === 'reviews') setStoreReviewsActionError(check.error)
      else setProductReviewsActionError(check.error)
      return
    }

    if (kind === 'reviews') {
      setStoreReviewsActionError(null)
      setStoreReviewsSaving(true)
    } else {
      setProductReviewsActionError(null)
      setProductReviewsSaving(true)
    }

    try {
      const payload: ReviewModerationSettings = {
        revision: policy.revision,
        require_approval: policy.require_approval,
        blocked_words: check.normalized,
      }
      const res = await phase3Api.saveReviewModerationSettings(kind, payload)
      if (kind === 'reviews') {
        setStoreReviewPolicy(structuredClone(res.settings))
        setStoreReviewPolicySaved(structuredClone(res.settings))
      } else {
        setProductReviewPolicy(structuredClone(res.settings))
        setProductReviewPolicySaved(structuredClone(res.settings))
      }
      toast.success(t('评价审核策略已保存', 'Review moderation policy saved'))
    } catch (err) {
      const msg = formatPhase3Error(err, localeRef.current)
      if (kind === 'reviews') setStoreReviewsActionError(msg)
      else setProductReviewsActionError(msg)
    } finally {
      if (kind === 'reviews') setStoreReviewsSaving(false)
      else setProductReviewsSaving(false)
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

  const activeTopAdsPreview =
    activeEntry?.valid && activeEntry.key === 'homepage_settings'
      ? activeEntry.topAds.filter(item => item.text.trim())
      : []

  const homepageScalarFields =
    activeEntry?.valid && activeEntry.key === 'homepage_settings'
      ? extractScalarFields(activeEntry.workingValue)
      : []

  const activeSmsRotation =
    activeEntry?.valid && activeEntry.key === 'homepage_settings' ? activeEntry.smsRotation ?? null : null
  const activeSmsEnabledCount = activeSmsRotation
    ? activeSmsRotation.numbers.filter(entry => entry.enabled).length
    : 0
  const activeSmsValidation =
    activeSmsRotation && (!activeSmsRotation.seededFromDefault || activeEntry?.smsRotationTouched)
      ? validateSmsRotationDraft(activeSmsRotation, locale)
      : null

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
          {!canWriteWebsite && (
            <Alert variant="warning" data-testid="store-website-readonly-alert">
              <Lock className="h-4 w-4" />
              <AlertDescription>
                {t('仅只读查看，修改需超管权限。', 'Read-only; requires superadmin.')}
              </AlertDescription>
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
            <Card>
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-32 w-full" />
              </CardContent>
            </Card>
          ) : websiteStatus === 'loaded' ? (
            <div className="space-y-4">
              {homepageCrispReady && (
                <Card data-testid="crisp-toggle-card">
                  <CardContent className="pt-5 pb-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                        <MessageSquare className="h-4 w-4 shrink-0 text-foreground" />
                        <Label
                          htmlFor="crisp-enabled-switch"
                          className="text-sm font-semibold text-foreground cursor-pointer"
                        >
                          {t('Crisp 在线聊天', 'Crisp Live Chat')}
                        </Label>
                        <Badge
                          variant={crispSavedEnabled ? 'success' : 'muted'}
                          data-testid="crisp-toggle-status-badge"
                        >
                          {crispSavedEnabled ? t('已开启', 'Enabled') : t('已关闭', 'Disabled')}
                        </Badge>
                        {crispDirty && (
                          <Badge variant="warning" data-testid="crisp-toggle-dirty-badge">
                            {t('未保存', 'Unsaved')}
                          </Badge>
                        )}
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <Switch
                          id="crisp-enabled-switch"
                          checked={crispDisplayedEnabled}
                          disabled={!canWriteCrisp || crispConflict}
                          aria-label={t('Crisp 在线聊天开关', 'Toggle Crisp Live Chat')}
                          onCheckedChange={next => {
                            setCrispDraftOverride(next === crispSavedEnabled ? null : next)
                            setCrispActionError(null)
                          }}
                          data-testid="crisp-enabled-switch"
                        />
                        <Button
                          type="button"
                          size="sm"
                          disabled={!canWriteCrisp || !crispDirty || crispConflict}
                          onClick={() => void handleSaveCrispToggle()}
                          data-testid="crisp-toggle-save-btn"
                        >
                          <Save className="h-3.5 w-3.5" />
                          {crispSaving ? t('保存中...', 'Saving...') : t('保存开关', 'Save Toggle')}
                        </Button>
                      </div>
                    </div>

                    {homepageHasConflict && (
                      <Alert variant="warning" data-testid="crisp-homepage-conflict-notice">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertDescription>
                          {t(
                            '首页配置存在未解决的并发冲突，请先同步最新配置后再修改 Crisp 开关。',
                            'Resolve the homepage settings conflict before updating the Crisp toggle.'
                          )}
                        </AlertDescription>
                      </Alert>
                    )}

                    {crispSyncPending && (
                      <Alert variant="warning" data-testid="crisp-toggle-sync-error">
                        <AlertTriangle className="h-4 w-4" />
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <AlertDescription>
                            {t(
                              '开关已提交，但回读最新配置版本失败。您的其他未保存草稿已保留，请先重新同步版本后再继续保存。',
                              'Toggle was submitted, but syncing the latest revision failed. Unsaved drafts are preserved; resync before saving again.'
                            )}
                            {crispSyncErrorObj
                              ? ` (${formatPhase3Error(crispSyncErrorObj, locale)})`
                              : ''}
                          </AlertDescription>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="bg-background shrink-0"
                            disabled={crispSyncing}
                            onClick={() => void handleResyncCrispAfterError()}
                            data-testid="crisp-toggle-resync-btn"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            {crispSyncing
                              ? t('同步中...', 'Syncing...')
                              : t('重新同步版本', 'Resync Revision')}
                          </Button>
                        </div>
                      </Alert>
                    )}

                    {(crispConflict || crispActionError) && (
                      <Alert variant="destructive" data-testid="crisp-toggle-error">
                        <AlertTriangle className="h-4 w-4" />
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <AlertDescription>
                            {crispConflict
                              ? t(
                                  '配置版本已变更，请先刷新最新配置后再保存（未保存的公告与联系草稿将被保留）。',
                                  'This section changed. Reload the latest settings before saving (unsaved drafts will be preserved).'
                                )
                              : crispActionError}
                          </AlertDescription>
                          {crispConflict && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="bg-background shrink-0"
                              disabled={crispSyncing}
                              onClick={() => void handleResyncCrispAfterError()}
                              data-testid="crisp-toggle-conflict-reload-btn"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              {t('刷新最新配置', 'Reload Latest')}
                            </Button>
                          )}
                        </div>
                      </Alert>
                    )}
                  </CardContent>
                </Card>
              )}

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[230px_minmax(0,1fr)]">
              {/* Website Section Picker */}
              <Card className="h-fit">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">{t('官网内容分区', 'Website Sections')}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 p-2 pt-0">
                  {websiteKeyOrder.map(key => {
                    const entry = websiteEntries[key]
                    const active = key === selectedWebsiteKey
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setSelectedWebsiteKey(key)
                          setWebsiteActionError(null)
                        }}
                        data-testid={`website-section-btn-${key}`}
                        className={
                          active
                            ? 'flex w-full items-center justify-between rounded-md bg-primary px-3 py-2 text-left text-xs font-medium text-primary-foreground cursor-pointer'
                            : 'flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer'
                        }
                      >
                        <span className="truncate">{translateWebsiteSectionKey(key, locale)}</span>
                        <span className="flex items-center gap-1 shrink-0">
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
                        </span>
                      </button>
                    )
                  })}
                </CardContent>
              </Card>

              {/* Active Website Section Editor */}
              <div className="space-y-4 min-w-0">
                {activeEntry?.valid && activeEntry.remoteConflictRecord && (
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
                            '您编辑期间配置已被他人更新。直接保存会被拦截，请先同步最新配置；如需保留本地改动，可先复制后再同步。',
                            'This section was updated while you were editing. Saving now will be blocked; copy your local edits and sync the latest settings first.'
                          )}
                        </AlertDescription>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="bg-background shrink-0"
                        onClick={handleResetActiveWebsite}
                        data-testid="website-conflict-accept-remote-btn"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t('同步最新配置', 'Sync Latest Settings')}
                      </Button>
                    </div>
                  </Alert>
                )}

                {activeEntry?.livestream && (
                  <Card data-testid="livestream-editor">
                    <CardHeader className="pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <CardTitle className="text-base">{t('直播入口', 'Livestream link')}</CardTitle>
                        <div className="flex items-center gap-2">
                          <Label htmlFor="livestream-enabled">{t('显示入口', 'Show link')}</Label>
                          <Switch
                            id="livestream-enabled"
                            checked={activeEntry.livestream.enabled}
                            disabled={!canWriteWebsite || websiteSaving}
                            onCheckedChange={enabled => updateLivestream({ enabled })}
                          />
                        </div>
                      </div>
                      <CardDescription>
                        {t('显示在官网左下角视频上方。关闭后保留地址和文案。', 'Appears above the floating video. Turning it off keeps your URL and label.')}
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
                            value={activeEntry.livestream.label}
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
                            value={activeEntry.livestream.url}
                            disabled={!canWriteWebsite || websiteSaving}
                            onChange={e => updateLivestream({ url: e.target.value })}
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="inline-flex max-w-full items-center gap-2 rounded-full bg-zinc-950 px-3 py-2 text-xs font-semibold text-white">
                          <span className="size-2 shrink-0 rounded-full bg-red-500" />
                          <span className="break-all">{activeEntry.livestream.label.trim() || 'Livestream'}</span>
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            !canWriteWebsite ||
                            websiteSaving ||
                            crispSaving ||
                            crispSyncing ||
                            crispSyncPending ||
                            Boolean(activeEntry.remoteConflictRecord) ||
                            !activeEntry.dirty
                          }
                          onClick={() => void handleSaveWebsite()}
                          data-testid="livestream-save-btn"
                        >
                          <Save className="h-3.5 w-3.5" />
                          {websiteSaving ? t('保存中...', 'Saving...') : t('保存官网配置', 'Save Settings')}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                )}

                {activeSmsRotation && (
                  <Card data-testid="sms-rotation-editor">
                    <CardHeader className="pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <CardTitle className="flex items-center gap-2 text-base">
                            <Smartphone className="h-4 w-4 shrink-0" />
                            {t('iMessage / SMS 号码轮询分流', 'iMessage / SMS Number Rotation')}
                          </CardTitle>
                          <Badge
                            variant={activeSmsRotation.enabled ? 'success' : 'muted'}
                            data-testid="sms-rotation-status-badge"
                          >
                            {activeSmsRotation.enabled ? t('已开启', 'Enabled') : t('已关闭', 'Disabled')}
                          </Badge>
                          <Badge variant="outline" className="tabular-nums" data-testid="sms-rotation-active-count">
                            {t(`${activeSmsEnabledCount} 个启用号码`, `${activeSmsEnabledCount} active`)}
                          </Badge>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <Label htmlFor="sms-rotation-enabled" className="text-xs font-medium cursor-pointer">
                            {t('开启随机号码分流', 'Enable random SMS number rotation')}
                          </Label>
                          <Switch
                            id="sms-rotation-enabled"
                            checked={activeSmsRotation.enabled}
                            disabled={!canWriteWebsite || websiteSaving}
                            aria-label={t('开启随机号码分流', 'Enable random SMS number rotation')}
                            onCheckedChange={enabled =>
                              updateSmsRotation(curr => ({
                                ...curr,
                                enabled,
                                seededFromDefault: false,
                              }))
                            }
                            data-testid="sms-rotation-enabled-switch"
                          />
                        </div>
                      </div>
                      <CardDescription>
                        {t(
                          '开启后，官网 iMessage / SMS 入口将为新访客随机分配一个启用号码，并在 Cookie 粘性期内保持一致。',
                          'When enabled, storefront iMessage / SMS contact links randomly assign an active number per visitor and keep it sticky via cookie.'
                        )}
                      </CardDescription>
                    </CardHeader>

                    <CardContent className="space-y-4">
                      {activeSmsRotation.seededFromDefault && !activeEntry?.smsRotationTouched && (
                        <div
                          className="rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-xs text-muted-foreground"
                          data-testid="sms-rotation-seeded-note"
                        >
                          {t(
                            '已预填当前官网主号码（尚未写入配置）；添加备用号码并开启分流开关后，点击保存即可热生效。',
                            'Pre-filled with the current storefront primary number (not yet saved). Add backup numbers, enable rotation, and save to activate.'
                          )}
                        </div>
                      )}

                      {activeSmsValidation?.masterError && (
                        <Alert variant="destructive" data-testid="sms-rotation-master-error">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertDescription>{activeSmsValidation.masterError}</AlertDescription>
                        </Alert>
                      )}

                      {/* Sticky Cookie Duration */}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[200px_minmax(0,1fr)] sm:items-start">
                        <div className="space-y-1">
                          <Label htmlFor="sms-rotation-cookie-days" className="text-xs font-medium text-foreground">
                            {t('Cookie 粘性天数', 'Sticky cookie duration (days)')}
                          </Label>
                          <Input
                            id="sms-rotation-cookie-days"
                            type="number"
                            min={1}
                            max={365}
                            step={1}
                            value={activeSmsRotation.cookie_days}
                            disabled={!canWriteWebsite || websiteSaving}
                            className="max-w-[160px] tabular-nums"
                            onChange={e => {
                              const val = e.target.value
                              updateSmsRotation(curr => ({
                                ...curr,
                                cookie_days: val,
                                seededFromDefault: false,
                              }))
                            }}
                            data-testid="sms-rotation-cookie-days"
                          />
                        </div>
                        <div className="space-y-1 sm:pt-6">
                          <p className="text-xs text-muted-foreground">
                            {t(
                              '支持 1–365 天（默认 30 天）。在此粘性周期内，同一访客刷新页面或再次访问将持续看到同一分配号码。',
                              '1–365 days (default 30). Visitors keep seeing the same assigned number across refreshes and repeat visits during this window.'
                            )}
                          </p>
                          {activeSmsValidation?.cookieDaysError && (
                            <p
                              className="text-xs font-medium text-red-600"
                              data-testid="sms-rotation-cookie-days-error"
                            >
                              {activeSmsValidation.cookieDaysError}
                            </p>
                          )}
                        </div>
                      </div>

                      <Separator />

                      {/* Editable Numbers List */}
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs font-semibold text-foreground">
                            {t('轮询号码列表', 'Rotation Phone Numbers')}{' '}
                            <span className="font-normal text-muted-foreground tabular-nums">
                              ({activeSmsRotation.numbers.length}/{SMS_ROTATION_MAX_NUMBERS})
                            </span>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={
                              !canWriteWebsite ||
                              websiteSaving ||
                              activeSmsRotation.numbers.length >= SMS_ROTATION_MAX_NUMBERS
                            }
                            onClick={() => {
                              updateSmsRotation(curr => {
                                if (curr.numbers.length >= SMS_ROTATION_MAX_NUMBERS) return curr
                                return {
                                  ...curr,
                                  seededFromDefault: false,
                                  numbers: [
                                    ...curr.numbers,
                                    {
                                      id: nextSmsRotationEntryId(curr.numbers),
                                      phone: '',
                                      label: '',
                                      enabled: true,
                                    },
                                  ],
                                }
                              })
                            }}
                            data-testid="sms-rotation-add-btn"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            {t('添加号码', 'Add Number')}
                          </Button>
                        </div>

                        {activeSmsRotation.numbers.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                            {t(
                              '暂无轮询号码，点击「添加号码」开始配置。',
                              'No rotation numbers yet. Click "Add Number" to add one.'
                            )}
                          </div>
                        ) : (
                          <div className="space-y-3">
                            {activeSmsRotation.numbers.map((item, idx) => {
                              const rowError = activeSmsValidation?.rowErrors[item.id]
                              const normalizedPreview = normalizeSmsPhone(item.phone)
                              const isLastActiveNumber =
                                activeSmsRotation.enabled && item.enabled && activeSmsEnabledCount <= 1

                              return (
                                <div
                                  key={item.id}
                                  className="rounded-lg border border-border bg-muted/50 p-3.5 space-y-3"
                                  data-testid={`sms-rotation-row-${idx}`}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <Badge variant="outline" className="tabular-nums">
                                        #{idx + 1}
                                      </Badge>
                                      <Badge variant="muted" className="font-mono text-[11px]">
                                        {item.id}
                                      </Badge>
                                      <Badge variant={item.enabled ? 'success' : 'muted'}>
                                        {item.enabled ? t('启用中', 'Active') : t('已停用', 'Disabled')}
                                      </Badge>
                                    </div>

                                    <div className="flex items-center gap-3">
                                      <div className="flex items-center gap-2">
                                        <Label
                                          htmlFor={`sms-rotation-row-enabled-${idx}`}
                                          className="text-xs text-muted-foreground cursor-pointer"
                                        >
                                          {t('启用', 'Enabled')}
                                        </Label>
                                        <Switch
                                          id={`sms-rotation-row-enabled-${idx}`}
                                          checked={item.enabled}
                                          disabled={!canWriteWebsite || websiteSaving}
                                          aria-label={t(`启用第 ${idx + 1} 个号码`, `Enable phone #${idx + 1}`)}
                                          onCheckedChange={checked => {
                                            updateSmsRotation(curr => ({
                                              ...curr,
                                              seededFromDefault: false,
                                              numbers: curr.numbers.map((entry, j) =>
                                                j === idx ? { ...entry, enabled: checked } : entry
                                              ),
                                            }))
                                          }}
                                          data-testid={`sms-rotation-row-enabled-${idx}`}
                                        />
                                      </div>

                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={!canWriteWebsite || websiteSaving || isLastActiveNumber}
                                        title={
                                          isLastActiveNumber
                                            ? t(
                                                '开启分流时不能删除最后一个启用号码',
                                                'Cannot remove the last enabled number while rotation is active'
                                              )
                                            : t('删除号码', 'Remove number')
                                        }
                                        aria-label={t('删除号码', 'Remove number')}
                                        onClick={() => {
                                          if (isLastActiveNumber) return
                                          updateSmsRotation(curr => ({
                                            ...curr,
                                            seededFromDefault: false,
                                            numbers: curr.numbers.filter((_, j) => j !== idx),
                                          }))
                                        }}
                                        data-testid={`sms-rotation-row-delete-${idx}`}
                                      >
                                        <Trash2 className="h-3.5 w-3.5 text-red-600" />
                                      </Button>
                                    </div>
                                  </div>

                                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                    <div className="space-y-1">
                                      <Label
                                        htmlFor={`sms-rotation-phone-${idx}`}
                                        className="text-xs text-muted-foreground"
                                      >
                                        {t('手机号码（含国际区号）', 'Phone Number (E.164)')}
                                      </Label>
                                      <Input
                                        id={`sms-rotation-phone-${idx}`}
                                        value={item.phone}
                                        disabled={!canWriteWebsite || websiteSaving}
                                        placeholder="+1 (929) 872-7151"
                                        aria-invalid={Boolean(rowError?.phone)}
                                        onChange={e => {
                                          const val = e.target.value
                                          updateSmsRotation(curr => ({
                                            ...curr,
                                            seededFromDefault: false,
                                            numbers: curr.numbers.map((entry, j) =>
                                              j === idx ? { ...entry, phone: val } : entry
                                            ),
                                          }))
                                        }}
                                        data-testid={`sms-rotation-phone-${idx}`}
                                      />
                                      {rowError?.phone ? (
                                        <p
                                          className="text-xs font-medium text-red-600"
                                          data-testid={`sms-rotation-phone-error-${idx}`}
                                        >
                                          {rowError.phone}
                                        </p>
                                      ) : normalizedPreview ? (
                                        <p className="font-mono text-[11px] text-muted-foreground">
                                          {formatSmsPhoneDisplay(normalizedPreview)} · sms:{normalizedPreview}
                                        </p>
                                      ) : null}
                                    </div>

                                    <div className="space-y-1">
                                      <Label
                                        htmlFor={`sms-rotation-label-${idx}`}
                                        className="text-xs text-muted-foreground"
                                      >
                                        {t('内部备注（可选，仅后台可见）', 'Internal Remark (Optional, Admin-Only)')}
                                      </Label>
                                      <Input
                                        id={`sms-rotation-label-${idx}`}
                                        value={item.label}
                                        maxLength={SMS_ROTATION_MAX_LABEL_LENGTH}
                                        disabled={!canWriteWebsite || websiteSaving}
                                        placeholder={t(
                                          '仅后台可见备注，如：客服1号机',
                                          'Admin-only note, e.g. Support Phone #1'
                                        )}
                                        aria-invalid={Boolean(rowError?.label)}
                                        onChange={e => {
                                          const val = e.target.value
                                          updateSmsRotation(curr => ({
                                            ...curr,
                                            seededFromDefault: false,
                                            numbers: curr.numbers.map((entry, j) =>
                                              j === idx ? { ...entry, label: val } : entry
                                            ),
                                          }))
                                        }}
                                        data-testid={`sms-rotation-label-${idx}`}
                                      />
                                      {rowError?.label && (
                                        <p
                                          className="text-xs font-medium text-red-600"
                                          data-testid={`sms-rotation-label-error-${idx}`}
                                        >
                                          {rowError.label}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>

                      {/* Privacy & Failover Helper Note */}
                      <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-xs text-muted-foreground">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground" />
                        <span>
                          {t(
                            '说明：内部备注仅后台可见，绝不会展示给客户或返回给前台接口；停用某个号码后，原绑定该号码的访客将自动重新分配至其余启用号码。',
                            'Note: Internal remarks are strictly admin-only and never exposed to customers or public storefront APIs. Disabling a number automatically reassigns affected visitors to remaining active numbers.'
                          )}
                        </span>
                      </div>

                      {/* Save / Reset Bar */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                        <div className="flex items-center gap-2">
                          {activeEntry?.dirty && (
                            <Badge variant="warning" data-testid="sms-rotation-dirty-badge">
                              {t('有未保存修改', 'Unsaved changes')}
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canWriteWebsite || !activeEntry?.dirty || websiteSaving}
                            onClick={handleResetActiveWebsite}
                            data-testid="sms-rotation-reset-btn"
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
                              crispSaving ||
                              crispSyncing ||
                              crispSyncPending ||
                              Boolean(activeEntry?.remoteConflictRecord) ||
                              !activeEntry?.dirty
                            }
                            onClick={() => void handleSaveWebsite()}
                            data-testid="sms-rotation-save-btn"
                          >
                            <Save className="h-3.5 w-3.5" />
                            {websiteSaving ? t('保存中...', 'Saving...') : t('保存官网配置', 'Save Settings')}
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                )}
                {activeEntry && !activeEntry.valid ? (
                  // P0-3: Corrupted / missing value record hard-blocks save & shows retry!
                  <Card data-testid="store-website-corrupted-card">
                    <CardContent className="space-y-3 pt-6">
                      <Alert variant="destructive">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertTitle>
                          {t('该官网分区响应数据不完整，已禁止保存覆盖', 'Incomplete website section payload — saving blocked')}
                        </AlertTitle>
                        <AlertDescription>
                          {activeEntry.invalidReason ||
                            t('缺少有效 value 或 version 字段。', 'Missing valid value or version field.')}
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
                ) : activeEntry?.key === 'homepage_settings' ? (
                  <Card data-testid="top-ads-editor-card">
                    <CardHeader className="pb-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <CardTitle className="flex items-center gap-2 text-base">
                            <Megaphone className="h-4 w-4" />
                            {t('顶栏公告条配置', 'Top Announcement Bar')}
                          </CardTitle>
                          <CardDescription>
                            {t(
                              '保存即前台生效，删除即下线。',
                              'Live on storefront once saved; delete to unpublish.'
                            )}
                          </CardDescription>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canWriteWebsite || websiteSaving}
                          onClick={() => {
                            updateActiveWebsiteEntry(curr => ({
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
                      <div className="rounded-lg border border-border bg-zinc-950 px-4 py-2.5 text-xs text-zinc-100">
                        <div className="mb-1 text-[10px] uppercase tracking-wider text-zinc-400">
                          {t('官网顶栏预览', 'Live Storefront Preview')}
                        </div>
                        {activeTopAdsPreview.length === 0 ? (
                          <div className="text-zinc-400">
                            {t('当前无公告条目，保存后官网顶栏将自动隐藏。', 'No banners; storefront top bar will hide once saved.')}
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

                      {activeEntry.topAds.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                          {t('暂无顶栏公告条，点击「新增公告条」创建。', 'No announcement banners yet. Click "Add Banner" to create one.')}
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {activeEntry.topAds.map((item, idx) => (
                            <div
                              key={idx}
                              className="rounded-lg border border-border bg-muted/50 p-3.5 space-y-3"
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
                                      updateActiveWebsiteEntry(curr => ({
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
                                    disabled={!canWriteWebsite || idx === activeEntry.topAds.length - 1 || websiteSaving}
                                    onClick={() => {
                                      updateActiveWebsiteEntry(curr => ({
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
                                      updateActiveWebsiteEntry(curr => ({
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
                                  <Label htmlFor={`top-ad-text-${idx}`} className="text-xs text-muted-foreground">
                                    {t('公告文案', 'Banner Copy')}
                                  </Label>
                                  <Input
                                    id={`top-ad-text-${idx}`}
                                    value={item.text}
                                    disabled={!canWriteWebsite || websiteSaving}
                                    placeholder={t('例如：Free Express Shipping on Custom Orders Over $300', 'e.g. Free Express Shipping Over $300')}
                                    onChange={e => {
                                      const val = e.target.value
                                      updateActiveWebsiteEntry(curr => ({
                                        ...curr,
                                        topAds: curr.topAds.map((a, i) => (i === idx ? { ...a, text: val } : a)),
                                        dirty: true,
                                      }))
                                    }}
                                    data-testid={`top-ad-text-${idx}`}
                                  />
                                </div>
                                <div className="space-y-1">
                                  <Label htmlFor={`top-ad-link-${idx}`} className="text-xs text-muted-foreground">
                                    {t('站内跳转路径（可选，仅支持 / 或 365d4u.com）', 'Internal Link (Optional, / or 365d4u.com)')}
                                  </Label>
                                  <Input
                                    id={`top-ad-link-${idx}`}
                                    value={item.link_url}
                                    disabled={!canWriteWebsite || websiteSaving}
                                    placeholder="/collections/custom"
                                    onChange={e => {
                                      const val = e.target.value
                                      updateActiveWebsiteEntry(curr => ({
                                        ...curr,
                                        topAds: curr.topAds.map((a, i) => (i === idx ? { ...a, link_url: val } : a)),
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
                                    data-testid={`hp-field-${fieldKey}`}
                                    value={fieldValue}
                                    disabled={!canWriteWebsite || websiteSaving}
                                    onChange={e => {
                                      const nextVal = e.target.value
                                      updateActiveWebsiteEntry(curr => ({
                                        ...curr,
                                        workingValue: applyScalarField(curr.workingValue, fieldKey, nextVal),
                                        dirty: true,
                                      }))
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
                          {activeEntry.dirty && (
                            <Badge variant="warning" data-testid="top-ads-dirty-badge">
                              {t('有未保存修改', 'Unsaved changes')}
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canWriteWebsite || !activeEntry.dirty || websiteSaving}
                            onClick={handleResetActiveWebsite}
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
                              crispSaving ||
                              crispSyncing ||
                              crispSyncPending ||
                              Boolean(activeEntry.remoteConflictRecord)
                            }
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
                ) : activeEntry ? (
                  <Card>
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between gap-2">
                        <CardTitle className="text-base">
                          {translateWebsiteSectionKey(activeEntry.key, locale)}
                        </CardTitle>
                        <Badge variant="muted" className="font-mono">
                          {activeEntry.key}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <Textarea
                        rows={14}
                        className="font-mono text-xs leading-relaxed"
                        disabled={!canWriteWebsite || websiteSaving}
                        value={activeEntry.rawJsonDraft}
                        onChange={e => {
                          const v = e.target.value
                          updateActiveWebsiteEntry(curr => ({
                            ...curr,
                            rawJsonDraft: v,
                            dirty: true,
                          }))
                        }}
                      />
                      <div className="flex items-center justify-between gap-2 border-t border-border pt-4">
                        <div>
                          {activeEntry.dirty && (
                            <Badge variant="warning">{t('有未保存修改', 'Unsaved changes')}</Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canWriteWebsite || !activeEntry.dirty || websiteSaving}
                            onClick={handleResetActiveWebsite}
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
                              crispSaving ||
                              crispSyncing ||
                              Boolean(activeEntry.remoteConflictRecord)
                            }
                            onClick={() => void handleSaveWebsite()}
                          >
                            <Save className="h-3.5 w-3.5" />
                            {websiteSaving ? t('保存中...', 'Saving...') : t('保存配置', 'Save Section')}
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ) : null}
              </div>
            </div>
            </div>
          ) : null}
        </div>
      )}

      {/* Sub-section 2: Payment Methods & Oceanpayment Limit */}
      {section === 'payments' && (
        <div className="space-y-4" data-testid="store-section-payments">
          {!canWritePayments && (
            <Alert variant="warning" data-testid="store-payments-readonly-alert">
              <Shield className="h-4 w-4" />
              <AlertDescription>
                {t('仅只读查看，修改需财务或超管权限。', 'Read-only; requires Finance or Superadmin.')}
              </AlertDescription>
            </Alert>
          )}

          {paymentsStatus === 'error' && (
            <Alert variant="destructive" data-testid="store-payments-load-error">
              <AlertTriangle className="h-4 w-4" />
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <AlertTitle>{t('支付配置加载失败', 'Failed to load payment settings')}</AlertTitle>
                  <AlertDescription>
                    {paymentsLoadErrorObj ? formatPhase3Error(paymentsLoadErrorObj, locale) : ''}
                  </AlertDescription>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="bg-background shrink-0"
                  onClick={() => void loadPayments()}
                  data-testid="store-payments-retry-btn"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </div>
            </Alert>
          )}

          {paymentsActionError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{paymentsActionError}</AlertDescription>
            </Alert>
          )}

          {paymentsStatus === 'loading' || paymentsStatus === 'idle' ? (
            <Card>
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-24 w-full" />
              </CardContent>
            </Card>
          ) : paymentsStatus === 'loaded' && payments ? (
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">
                    {t('结账支付方式与排序', 'Checkout Payment Methods')}
                  </CardTitle>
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
                                disabled={!canWritePayments || paymentsSaving}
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
                                disabled={!canWritePayments || paymentsSaving}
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
                                disabled={!canWritePayments || idx === 0 || paymentsSaving}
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
                                  !canWritePayments || idx === payments.methods.length - 1 || paymentsSaving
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
                        disabled={!canWritePayments || paymentsSaving}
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
                      disabled={!canWritePayments || paymentsSaving}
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
                      disabled={!canWritePayments || !paymentsDirty || paymentsSaving}
                      onClick={() => {
                        if (paymentsSaved) setPayments(structuredClone(paymentsSaved))
                        setPaymentsDirty(false)
                        setPaymentsActionError(null)
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t('重置', 'Reset')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!canWritePayments || paymentsSaving}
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

      {/* Sub-section 3: Payment Connections (P1-5 no infinite retry loop, P2-2 explicit secret replace + mask guard) */}
      {section === 'connections' && (
        <div className="space-y-4" data-testid="store-section-connections">
          {connectionsStatus === 'error' && (
            <Alert variant="destructive" data-testid="store-connections-load-error">
              <AlertTriangle className="h-4 w-4" />
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <AlertTitle>{t('支付网关凭据加载失败', 'Failed to load payment connections')}</AlertTitle>
                  <AlertDescription>
                    {connectionsLoadErrorObj ? formatPhase3Error(connectionsLoadErrorObj, locale) : ''}
                  </AlertDescription>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="bg-background shrink-0"
                  onClick={() => void loadConnections()}
                  data-testid="store-connections-retry-btn"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </div>
            </Alert>
          )}

          {connectionsActionError && (
            <Alert variant="destructive" data-testid="store-connections-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{connectionsActionError}</AlertDescription>
            </Alert>
          )}

          {connectionsStatus === 'loading' || connectionsStatus === 'idle' ? (
            <Card>
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-28 w-full" />
              </CardContent>
            </Card>
          ) : connectionsStatus === 'loaded' && connectionsForm && connectionsMeta ? (
            <form onSubmit={handleSaveConnections} className="space-y-4">
              {!canWriteConnections && (
                <Alert variant="warning">
                  <Shield className="h-4 w-4" />
                  <AlertDescription>
                    {t('仅只读查看，修改需财务或超管权限。', 'Read-only; requires Finance or Superadmin.')}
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
                        disabled={!canWriteConnections || connectionsSaving}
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
                        disabled={!canWriteConnections || connectionsSaving}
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
                        disabled={!canWriteConnections || connectionsSaving}
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, paypal: { ...prev.paypal, client_id: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>

                    <div className="space-y-1.5 rounded-md border border-border bg-muted/50 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label className="text-xs text-muted-foreground">Client Secret</Label>
                        <Badge variant={connectionsForm.paypal.client_secret_configured ? 'success' : 'muted'}>
                          {connectionsForm.paypal.client_secret_configured
                            ? t('已安全存储', 'Stored')
                            : t('未配置', 'Not set')}
                        </Badge>
                      </div>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <Checkbox
                          checked={replaceSecretFlags.paypal}
                          disabled={!canWriteConnections || connectionsSaving}
                          onCheckedChange={checked => {
                            const on = checked === true
                            setReplaceSecretFlags(prev => ({ ...prev, paypal: on }))
                            if (!on) {
                              setConnectionsForm(prev =>
                                prev ? { ...prev, paypal: { ...prev.paypal, client_secret: '' } } : prev
                              )
                            }
                            setConnectionsDirty(true)
                          }}
                          data-testid="conn-paypal-replace-secret"
                        />
                        <span>{t('显式替换密钥', 'Replace secret')}</span>
                      </label>
                      {replaceSecretFlags.paypal && (
                        <Input
                          type="password"
                          value={connectionsForm.paypal.client_secret ?? ''}
                          disabled={!canWriteConnections || connectionsSaving}
                          placeholder={t('输入新的完整 Client Secret', 'Enter new Client Secret')}
                          onChange={e => {
                            const v = e.target.value
                            setConnectionsForm(prev =>
                              prev ? { ...prev, paypal: { ...prev.paypal, client_secret: v } } : prev
                            )
                            setConnectionsDirty(true)
                            setConnectionsActionError(null)
                          }}
                          data-testid="conn-paypal-secret-input"
                        />
                      )}
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Webhook ID</Label>
                      <Input
                        value={connectionsForm.paypal.webhook_id}
                        disabled={!canWriteConnections || connectionsSaving}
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
                        disabled={!canWriteConnections || connectionsSaving}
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
                        disabled={!canWriteConnections || connectionsSaving}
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
                        disabled={!canWriteConnections || connectionsSaving}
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
                        disabled={!canWriteConnections || connectionsSaving}
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, ocean: { ...prev.ocean, terminal: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>

                    <div className="space-y-1.5 rounded-md border border-border bg-muted/50 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label className="text-xs text-muted-foreground">Secure Code</Label>
                        <Badge variant={connectionsForm.ocean.secure_code_configured ? 'success' : 'muted'}>
                          {connectionsForm.ocean.secure_code_configured
                            ? t('已安全存储', 'Stored')
                            : t('未配置', 'Not set')}
                        </Badge>
                      </div>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <Checkbox
                          checked={replaceSecretFlags.ocean}
                          disabled={!canWriteConnections || connectionsSaving}
                          onCheckedChange={checked => {
                            const on = checked === true
                            setReplaceSecretFlags(prev => ({ ...prev, ocean: on }))
                            if (!on) {
                              setConnectionsForm(prev =>
                                prev ? { ...prev, ocean: { ...prev.ocean, secure_code: '' } } : prev
                              )
                            }
                            setConnectionsDirty(true)
                          }}
                        />
                        <span>{t('显式替换密钥', 'Replace secret')}</span>
                      </label>
                      {replaceSecretFlags.ocean && (
                        <Input
                          type="password"
                          value={connectionsForm.ocean.secure_code ?? ''}
                          disabled={!canWriteConnections || connectionsSaving}
                          placeholder={t('输入新的完整 Secure Code', 'Enter new Secure Code')}
                          onChange={e => {
                            const v = e.target.value
                            setConnectionsForm(prev =>
                              prev ? { ...prev, ocean: { ...prev.ocean, secure_code: v } } : prev
                            )
                            setConnectionsDirty(true)
                            setConnectionsActionError(null)
                          }}
                        />
                      )}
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
                        disabled={!canWriteConnections || connectionsSaving}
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

                    <div className="rounded-md border border-border bg-muted/50 px-3 py-2 text-[11px] text-muted-foreground">
                      {t('复用 Oceanpayment 商户号与环境：', 'Inherits Oceanpayment account & env: ')}
                      <span className="font-mono text-foreground">
                        {connectionsForm.ocean.account || '—'} ({connectionsForm.ocean.environment})
                      </span>
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">Apple Pay Terminal</Label>
                      <Input
                        value={connectionsForm.applepay.terminal}
                        disabled={!canWriteConnections || connectionsSaving}
                        onChange={e => {
                          const v = e.target.value
                          setConnectionsForm(prev =>
                            prev ? { ...prev, applepay: { ...prev.applepay, terminal: v } } : prev
                          )
                          setConnectionsDirty(true)
                        }}
                      />
                    </div>

                    <div className="space-y-1.5 rounded-md border border-border bg-muted/50 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label className="text-xs text-muted-foreground">Secure Code</Label>
                        <Badge variant={connectionsForm.applepay.secure_code_configured ? 'success' : 'muted'}>
                          {connectionsForm.applepay.secure_code_configured
                            ? t('已安全存储', 'Stored')
                            : t('未配置', 'Not set')}
                        </Badge>
                      </div>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <Checkbox
                          checked={replaceSecretFlags.applepay}
                          disabled={!canWriteConnections || connectionsSaving}
                          onCheckedChange={checked => {
                            const on = checked === true
                            setReplaceSecretFlags(prev => ({ ...prev, applepay: on }))
                            if (!on) {
                              setConnectionsForm(prev =>
                                prev ? { ...prev, applepay: { ...prev.applepay, secure_code: '' } } : prev
                              )
                            }
                            setConnectionsDirty(true)
                          }}
                        />
                        <span>{t('显式替换密钥', 'Replace secret')}</span>
                      </label>
                      {replaceSecretFlags.applepay && (
                        <Input
                          type="password"
                          value={connectionsForm.applepay.secure_code ?? ''}
                          disabled={!canWriteConnections || connectionsSaving}
                          placeholder={t('输入新的完整 Secure Code', 'Enter new Secure Code')}
                          onChange={e => {
                            const v = e.target.value
                            setConnectionsForm(prev =>
                              prev ? { ...prev, applepay: { ...prev.applepay, secure_code: v } } : prev
                            )
                            setConnectionsDirty(true)
                            setConnectionsActionError(null)
                          }}
                        />
                      )}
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
                      <Input readOnly value={row.url} className="flex-1 font-mono text-xs bg-muted/50" />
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
                  disabled={!canWriteConnections || !connectionsDirty || connectionsSaving}
                  onClick={() => void loadConnections()}
                  data-testid="store-connections-reset-btn"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('重置', 'Reset')}
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={!canWriteConnections || connectionsSaving}
                  data-testid="store-connections-save-btn"
                >
                  <Save className="h-3.5 w-3.5" />
                  {connectionsSaving ? t('保存中...', 'Saving...') : t('保存网关凭据', 'Save Credentials')}
                </Button>
              </div>
            </form>
          ) : null}
        </div>
      )}

      {/* Sub-section 4: Review Moderation Defaults (P1-4 superadmin write only, P1-5 two independent state machines) */}
      {section === 'moderation' && (
        <div className="space-y-4" data-testid="store-section-moderation">
          {!canWriteReviewsPolicy && (canReadStoreReviews || canReadProductReviews) && (
            <Alert variant="warning" data-testid="store-moderation-readonly-alert">
              <Lock className="h-4 w-4" />
              <AlertDescription>
                {t('仅只读查看，修改需超管权限。', 'Read-only; requires superadmin.')}
              </AlertDescription>
            </Alert>
          )}

          {!canReadStoreReviews && !canReadProductReviews ? (
            <Alert variant="warning">
              <AlertDescription>
                {t(
                  '当前账号未分配评价管理（reviews / product-reviews）权限，无法查看评价默认审核策略。',
                  'Requires reviews or product-reviews grant to view moderation defaults.'
                )}
              </AlertDescription>
            </Alert>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Store Reviews Policy Card (independent state machine) */}
              {canReadStoreReviews && (
                <Card data-testid="moderation-card-reviews">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">{t('店铺评价默认审核策略', 'Store Reviews Moderation')}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {storeReviewsStatus === 'loading' || storeReviewsStatus === 'idle' ? (
                      <Skeleton className="h-24 w-full" />
                    ) : storeReviewsStatus === 'error' ? (
                      <div className="space-y-3" data-testid="moderation-reviews-load-error">
                        <Alert variant="destructive">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertDescription>
                            {storeReviewsLoadErrorObj
                              ? formatPhase3Error(storeReviewsLoadErrorObj, locale)
                              : ''}
                          </AlertDescription>
                        </Alert>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void loadStoreReviewsPolicy()}
                          data-testid="moderation-reviews-retry-btn"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {t('重试', 'Retry')}
                        </Button>
                      </div>
                    ) : storeReviewPolicy ? (
                      <>
                        {storeReviewsActionError && (
                          <Alert variant="destructive" data-testid="moderation-reviews-error">
                            <AlertDescription>{storeReviewsActionError}</AlertDescription>
                          </Alert>
                        )}
                        <label className="flex items-center gap-2.5 text-sm cursor-pointer">
                          <Checkbox
                            checked={storeReviewPolicy.require_approval}
                            disabled={!canWriteReviewsPolicy || storeReviewsSaving}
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
                            {t('敏感词屏蔽库', 'Blocked Keywords')} (
                            {formatLocaleNumber(storeReviewPolicy.blocked_words.length, locale)}/200)
                          </Label>
                          <div className="flex items-center gap-2">
                            <Input
                              value={newStoreWord}
                              disabled={!canWriteReviewsPolicy || storeReviewsSaving}
                              placeholder={t('输入屏蔽词（最多 100 字符）...', 'Add blocked word (max 100 chars)...')}
                              onChange={e => setNewStoreWord(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  handleAddBlockedWord('reviews')
                                }
                              }}
                              data-testid="moderation-reviews-word-input"
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!canWriteReviewsPolicy || storeReviewsSaving}
                              onClick={() => handleAddBlockedWord('reviews')}
                              data-testid="moderation-reviews-word-add-btn"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              {t('添加', 'Add')}
                            </Button>
                          </div>
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {storeReviewPolicy.blocked_words.map(word => (
                              <Badge key={word} variant="secondary" className="gap-1">
                                <span>{word}</span>
                                {canWriteReviewsPolicy && (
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
                                )}
                              </Badge>
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canWriteReviewsPolicy || storeReviewsSaving}
                            onClick={() => {
                              if (storeReviewPolicySaved) {
                                setStoreReviewPolicy(structuredClone(storeReviewPolicySaved))
                              }
                              setStoreReviewsActionError(null)
                            }}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {t('重置', 'Reset')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={!canWriteReviewsPolicy || storeReviewsSaving}
                            onClick={() => void handleSaveModeration('reviews')}
                            data-testid="moderation-reviews-save-btn"
                          >
                            <Save className="h-3.5 w-3.5" />
                            {t('保存策略', 'Save Policy')}
                          </Button>
                        </div>
                      </>
                    ) : null}
                  </CardContent>
                </Card>
              )}

              {/* Product Comments Policy Card (independent state machine) */}
              {canReadProductReviews && (
                <Card data-testid="moderation-card-product-reviews">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">{t('商品评论默认审核策略', 'Product Comments Moderation')}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {productReviewsStatus === 'loading' || productReviewsStatus === 'idle' ? (
                      <Skeleton className="h-24 w-full" />
                    ) : productReviewsStatus === 'error' ? (
                      <div className="space-y-3" data-testid="moderation-product-reviews-load-error">
                        <Alert variant="destructive">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertDescription>
                            {productReviewsLoadErrorObj
                              ? formatPhase3Error(productReviewsLoadErrorObj, locale)
                              : ''}
                          </AlertDescription>
                        </Alert>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void loadProductReviewsPolicy()}
                          data-testid="moderation-product-reviews-retry-btn"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {t('重试', 'Retry')}
                        </Button>
                      </div>
                    ) : productReviewPolicy ? (
                      <>
                        {productReviewsActionError && (
                          <Alert variant="destructive" data-testid="moderation-product-reviews-error">
                            <AlertDescription>{productReviewsActionError}</AlertDescription>
                          </Alert>
                        )}
                        <label className="flex items-center gap-2.5 text-sm cursor-pointer">
                          <Checkbox
                            checked={productReviewPolicy.require_approval}
                            disabled={!canWriteReviewsPolicy || productReviewsSaving}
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
                            {t('敏感词屏蔽库', 'Blocked Keywords')} (
                            {formatLocaleNumber(productReviewPolicy.blocked_words.length, locale)}/200)
                          </Label>
                          <div className="flex items-center gap-2">
                            <Input
                              value={newProductWord}
                              disabled={!canWriteReviewsPolicy || productReviewsSaving}
                              placeholder={t('输入屏蔽词（最多 100 字符）...', 'Add blocked word (max 100 chars)...')}
                              onChange={e => setNewProductWord(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  handleAddBlockedWord('product-reviews')
                                }
                              }}
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!canWriteReviewsPolicy || productReviewsSaving}
                              onClick={() => handleAddBlockedWord('product-reviews')}
                            >
                              <Plus className="h-3.5 w-3.5" />
                              {t('添加', 'Add')}
                            </Button>
                          </div>
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {productReviewPolicy.blocked_words.map(word => (
                              <Badge key={word} variant="secondary" className="gap-1">
                                <span>{word}</span>
                                {canWriteReviewsPolicy && (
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
                                )}
                              </Badge>
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canWriteReviewsPolicy || productReviewsSaving}
                            onClick={() => {
                              if (productReviewPolicySaved) {
                                setProductReviewPolicy(structuredClone(productReviewPolicySaved))
                              }
                              setProductReviewsActionError(null)
                            }}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {t('重置', 'Reset')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={!canWriteReviewsPolicy || productReviewsSaving}
                            onClick={() => void handleSaveModeration('product-reviews')}
                            data-testid="moderation-product-reviews-save-btn"
                          >
                            <Save className="h-3.5 w-3.5" />
                            {t('保存策略', 'Save Policy')}
                          </Button>
                        </div>
                      </>
                    ) : null}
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
