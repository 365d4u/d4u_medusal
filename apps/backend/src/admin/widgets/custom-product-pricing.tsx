import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Hint,
  Input,
  Label,
  Skeleton,
  StatusBadge,
  Text,
  Textarea,
  clx,
  toast,
} from '@medusajs/ui'
import { ArrowPath, LockClosedSolid, ShieldCheck, Sparkles } from '@medusajs/icons'
import type { CustomProductPricingMode } from '../../shared/contracts/custom-product-pricing'
import { translateAdmin, useAdminI18n } from '../lib/admin-i18n'
import {
  CustomOrderApiError,
  customOrdersApi,
  formatCurrencyCode,
  formatDateTime,
} from '../lib/custom-orders-api'
import {
  MAX_ESTIMATED_PRICE_NOTE_LENGTH,
  buildProductPricingFormState,
  getProductPricingDisplayKindLabel,
  getProductPricingGuidanceExamples,
  getProductPricingSourceMeta,
  validateAndBuildProductPricingPayload,
  type ProductPricingFormState,
  type ProductPricingSpecResponse,
  type ProductPricingSpecSource,
  type UpdateProductPricingSpecResponse,
} from '../lib/custom-product-pricing'

type LoadFailureKind = 'forbidden' | 'unavailable_503' | 'error'

interface LoadFailure {
  kind: LoadFailureKind
}

const inFlightSpecLoads = new Map<string, Promise<ProductPricingSpecResponse>>()
const inFlightSpecSaves = new Map<string, Promise<UpdateProductPricingSpecResponse>>()
const recentForbiddenLoads = new Map<string, number>()
const FORBIDDEN_DEDUPE_WINDOW_MS = 5000

function fetchProductPricingSpecOnce(
  productId: string,
  force = false
): Promise<ProductPricingSpecResponse> {
  if (!force) {
    const forbiddenAt = recentForbiddenLoads.get(productId)
    if (forbiddenAt !== undefined && Date.now() - forbiddenAt < FORBIDDEN_DEDUPE_WINDOW_MS) {
      return Promise.reject(new CustomOrderApiError(403, 'FORBIDDEN'))
    }
    const existing = inFlightSpecLoads.get(productId)
    if (existing) return existing
  } else {
    recentForbiddenLoads.delete(productId)
  }

  const promise = customOrdersApi
    .getProductPricingSpec(productId)
    .then(res => {
      recentForbiddenLoads.delete(productId)
      return res
    })
    .catch(err => {
      if (err instanceof CustomOrderApiError && err.status === 403) {
        recentForbiddenLoads.set(productId, Date.now())
      }
      throw err
    })
    .finally(() => {
      if (inFlightSpecLoads.get(productId) === promise) {
        inFlightSpecLoads.delete(productId)
      }
    })

  inFlightSpecLoads.set(productId, promise)
  return promise
}

export default function CustomProductPricingWidget({ data }: { data?: { id?: string } }) {
  const productId = typeof data?.id === 'string' ? data.id.trim() : ''
  const { t, locale } = useAdminI18n()

  const [loading, setLoading] = useState(Boolean(productId))
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null)
  const [source, setSource] = useState<ProductPricingSpecSource>('default_standard')
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [baseline, setBaseline] = useState<ProductPricingFormState | null>(null)
  const [form, setForm] = useState<ProductPricingFormState | null>(null)

  const [dirty, setDirty] = useState(false)
  const [savingProductIds, setSavingProductIds] = useState<string[]>([])
  const [saveError, setSaveError] = useState<string | null>(null)
  const [writeForbidden, setWriteForbidden] = useState(false)
  const [submitAttempted, setSubmitAttempted] = useState(false)

  const saving = Boolean(
    productId && (savingProductIds.includes(productId) || inFlightSpecSaves.has(productId))
  )
  const reqSeqRef = useRef(0)

  const applyServerSpec = useCallback(
    (res: ProductPricingSpecResponse, options: { preserveSaveError?: boolean } = {}) => {
      const nextForm = buildProductPricingFormState(res.resolved_pricing)
      setSource(res.source)
      setUpdatedAt(res.spec?.updated_at ?? null)
      setBaseline(nextForm)
      setForm(nextForm)
      setDirty(false)
      if (!options.preserveSaveError) {
        setSaveError(null)
      }
      setSubmitAttempted(false)
    },
    []
  )

  const applySavedSpec = useCallback((updated: UpdateProductPricingSpecResponse) => {
    const nextForm = buildProductPricingFormState(updated.spec)
    setSource('spec')
    setUpdatedAt(updated.spec.updated_at)
    setBaseline(nextForm)
    setForm(nextForm)
    setDirty(false)
    setSaveError(null)
    setSubmitAttempted(false)
  }, [])

  const loadSpec = useCallback(
    async (targetProductId: string, force = false) => {
      if (!targetProductId) return
      const seq = ++reqSeqRef.current
      setLoading(true)
      setLoadFailure(null)
      setSaveError(null)
      setWriteForbidden(false)

      // If this product already has an in-flight PUT, NEVER fire a pre-commit GET that would
      // establish a stale baseline. Keep it locked until the in-flight PUT settles.
      const pendingSave = inFlightSpecSaves.get(targetProductId)
      let preserveSaveErrorAfterPendingFailure = false
      if (pendingSave) {
        setSavingProductIds(prev =>
          prev.includes(targetProductId) ? prev : [...prev, targetProductId]
        )
        try {
          const updated = await pendingSave
          if (seq !== reqSeqRef.current) return
          applySavedSpec(updated)
          return
        } catch (err) {
          if (seq !== reqSeqRef.current) return
          preserveSaveErrorAfterPendingFailure = true
          if (err instanceof CustomOrderApiError && err.status === 403) {
            setWriteForbidden(true)
            setSaveError(translateAdmin('d4u.widgets.customPricing.writeForbiddenError'))
          } else if (
            err instanceof CustomOrderApiError &&
            (err.status === 503 || err.code === 'IAM_UNAVAILABLE')
          ) {
            setSaveError(translateAdmin('d4u.widgets.customPricing.saveUnavailable503'))
          } else {
            setSaveError(translateAdmin('d4u.widgets.customPricing.saveFailedFallback'))
          }
        } finally {
          setSavingProductIds(prev =>
            inFlightSpecSaves.has(targetProductId)
              ? prev
              : prev.filter(id => id !== targetProductId)
          )
          if (seq === reqSeqRef.current && !preserveSaveErrorAfterPendingFailure) {
            setLoading(false)
          }
        }
      }

      try {
        const res = await fetchProductPricingSpecOnce(targetProductId, force || preserveSaveErrorAfterPendingFailure)
        if (seq !== reqSeqRef.current) return
        applyServerSpec(res, { preserveSaveError: preserveSaveErrorAfterPendingFailure })
      } catch (err) {
        if (seq !== reqSeqRef.current) return
        if (err instanceof CustomOrderApiError) {
          if (err.status === 403) {
            setLoadFailure({ kind: 'forbidden' })
          } else if (err.status === 503 || err.code === 'IAM_UNAVAILABLE') {
            setLoadFailure({ kind: 'unavailable_503' })
          } else {
            setLoadFailure({ kind: 'error' })
          }
        } else {
          setLoadFailure({ kind: 'error' })
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [applySavedSpec, applyServerSpec]
  )

  useEffect(() => {
    if (!productId) {
      setLoading(false)
      setForm(null)
      setBaseline(null)
      setLoadFailure(null)
      return
    }
    void loadSpec(productId)
    return () => {
      reqSeqRef.current += 1
    }
  }, [productId, loadSpec])

  const validation = useMemo(
    () => (form ? validateAndBuildProductPricingPayload(form, locale) : null),
    [form, locale]
  )

  if (!productId) return null

  const updateField = <K extends keyof ProductPricingFormState>(
    key: K,
    value: ProductPricingFormState[K]
  ) => {
    setForm(prev => (prev ? { ...prev, [key]: value } : prev))
    setDirty(true)
    setSaveError(null)
  }

  const handleModeChange = (mode: CustomProductPricingMode) => {
    if (!form || form.pricing_mode === mode || saving || writeForbidden) return
    setForm(prev => (prev ? { ...prev, pricing_mode: mode } : prev))
    setDirty(true)
    setSaveError(null)
    setSubmitAttempted(false)
  }

  const handleReset = () => {
    if (!baseline || saving) return
    setForm({ ...baseline })
    setDirty(false)
    setSaveError(null)
    setSubmitAttempted(false)
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!form || !validation || saving || writeForbidden) return

    setSubmitAttempted(true)
    setSaveError(null)

    if (!validation.valid || !validation.payload) {
      const firstError =
        Object.values(validation.errors).find(Boolean) ||
        t('d4u.widgets.customPricing.validation.fixBeforeSave')
      setSaveError(firstError)
      toast.error(firstError)
      return
    }

    const targetProductId = productId
    if (inFlightSpecSaves.has(targetProductId)) return
    const seq = reqSeqRef.current
    inFlightSpecLoads.delete(targetProductId)
    const savePromise = customOrdersApi
      .updateProductPricingSpec(targetProductId, validation.payload)
      .finally(() => {
        if (inFlightSpecSaves.get(targetProductId) === savePromise) {
          inFlightSpecSaves.delete(targetProductId)
        }
      })
    inFlightSpecSaves.set(targetProductId, savePromise)
    setSavingProductIds(prev =>
      prev.includes(targetProductId) ? prev : [...prev, targetProductId]
    )
    try {
      const updated = await savePromise
      if (seq !== reqSeqRef.current) return
      applySavedSpec(updated)
      toast.success(t('d4u.widgets.customPricing.savedToast'))
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      if (err instanceof CustomOrderApiError) {
        if (err.status === 403) {
          const msg = t('d4u.widgets.customPricing.writeForbiddenError')
          setWriteForbidden(true)
          setSaveError(msg)
          toast.error(msg)
          return
        }
        if (err.status === 503 || err.code === 'IAM_UNAVAILABLE') {
          const msg = t('d4u.widgets.customPricing.saveUnavailable503')
          setSaveError(msg)
          toast.error(msg)
          return
        }
      }
      const msg = t('d4u.widgets.customPricing.saveFailedFallback')
      setSaveError(msg)
      toast.error(msg)
    } finally {
      setSavingProductIds(prev =>
        inFlightSpecSaves.has(targetProductId) ? prev : prev.filter(id => id !== targetProductId)
      )
    }
  }

  const sourceMeta = getProductPricingSourceMeta(source, locale)
  const currencyLabel = formatCurrencyCode(form?.currency_code)
  const guidanceExamples = getProductPricingGuidanceExamples(form?.currency_code)
  const isNonUsdCurrency = Boolean(form && form.currency_code.trim().toLowerCase() !== 'usd')
  const canSave = !saving && !writeForbidden && (dirty || source === 'legacy_heuristic')

  return (
    <Container className="divide-y p-0" data-testid="custom-product-pricing-widget">
      <div className="flex flex-wrap items-start justify-between gap-3 px-6 py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
              {t('d4u.widgets.customPricing.title')}
            </Heading>
            {!loading && !loadFailure && (
              <StatusBadge
                color={sourceMeta.color}
                data-testid="custom-pricing-source-badge"
              >
                {sourceMeta.label}
              </StatusBadge>
            )}
            {!loading && !loadFailure && form && (
              <Badge
                color={isNonUsdCurrency ? 'blue' : 'grey'}
                size="2xsmall"
                data-testid="custom-pricing-currency-badge"
              >
                {t('d4u.widgets.customPricing.currencyBadge', { currency: currencyLabel })}
              </Badge>
            )}
            {saving && loading && (
              <Badge color="blue" size="2xsmall" data-testid="custom-pricing-saving-badge">
                {t('d4u.common.saving')}
              </Badge>
            )}
            {writeForbidden && (
              <Badge color="orange" size="2xsmall" data-testid="custom-pricing-readonly-badge">
                <LockClosedSolid className="mr-1 h-3 w-3" />
                {t('d4u.widgets.customPricing.readOnlyBadge')}
              </Badge>
            )}
          </div>
          <Text size="small" className="mt-0.5 text-ui-fg-subtle">
            {t('d4u.widgets.customPricing.subtitle')}
          </Text>
        </div>

        {updatedAt && !loading && !loadFailure && (
          <Text
            size="xsmall"
            className="shrink-0 tabular-nums text-ui-fg-muted"
            data-testid="custom-pricing-updated-at"
          >
            {t('d4u.widgets.customPricing.lastUpdated', {
              date: formatDateTime(updatedAt, locale),
            })}
          </Text>
        )}
      </div>

      <div className="px-6 py-5">
        {loading ? (
          <div className="flex flex-col gap-3" data-testid="custom-pricing-loading">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-12 w-2/3" />
          </div>
        ) : loadFailure ? (
          <div
            className="flex flex-col gap-3"
            data-testid={
              loadFailure.kind === 'forbidden'
                ? 'custom-pricing-forbidden'
                : loadFailure.kind === 'unavailable_503'
                  ? 'custom-pricing-unavailable-503'
                  : 'custom-pricing-load-error'
            }
          >
            <Alert
              variant={
                loadFailure.kind === 'forbidden' || loadFailure.kind === 'unavailable_503'
                  ? 'warning'
                  : 'error'
              }
              role="alert"
            >
              <div className="flex flex-col gap-1">
                {loadFailure.kind === 'forbidden' && (
                  <Text size="small" weight="plus">
                    {t('d4u.widgets.customPricing.forbiddenTitle')}
                  </Text>
                )}
                {loadFailure.kind === 'unavailable_503' && (
                  <Text size="small" weight="plus">
                    {t('d4u.widgets.customPricing.unavailable503Title')}
                  </Text>
                )}
                <Text size="small">
                  {loadFailure.kind === 'forbidden'
                    ? t('d4u.widgets.customPricing.forbiddenDesc')
                    : loadFailure.kind === 'unavailable_503'
                      ? t('d4u.widgets.customPricing.unavailable503Desc')
                      : t('d4u.widgets.customPricing.loadErrorFallback')}
                </Text>
              </div>
            </Alert>
            {loadFailure.kind !== 'forbidden' && (
              <div>
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  onClick={() => void loadSpec(productId, true)}
                >
                  <ArrowPath className="h-3.5 w-3.5" />
                  {t('d4u.common.retry')}
                </Button>
              </div>
            )}
          </div>
        ) : form && validation ? (
          <form onSubmit={e => void handleSubmit(e)} noValidate className="flex flex-col gap-5">
            {source === 'legacy_heuristic' && (
              <Alert variant="warning" data-testid="custom-pricing-legacy-notice">
                <Text size="small">{t('d4u.widgets.customPricing.legacyFallbackNotice')}</Text>
              </Alert>
            )}

            {isNonUsdCurrency && (
              <Alert variant="info" data-testid="custom-pricing-non-usd-notice">
                <Text size="small">
                  {t('d4u.widgets.customPricing.nonUsdCurrencyNotice', {
                    currency: currencyLabel,
                  })}
                </Text>
              </Alert>
            )}

            {saveError && (
              <Alert variant="error" role="alert" data-testid="custom-pricing-error-alert">
                <Text size="small">{saveError}</Text>
              </Alert>
            )}

            {/* Pricing Mode Selector */}
            <fieldset disabled={saving || writeForbidden} className="m-0 min-w-0 border-0 p-0">
              <div className="flex flex-col gap-2">
                <Label size="small" weight="plus" className="text-ui-fg-base">
                  {t('d4u.widgets.customPricing.pricingModeLabel')}
                </Label>
                <div
                  role="radiogroup"
                  aria-label={t('d4u.widgets.customPricing.pricingModeLabel')}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                >
                  {(
                    [
                      {
                        value: 'standard' as const,
                        title: t('d4u.widgets.customPricing.modeStandardTitle'),
                        desc: t('d4u.widgets.customPricing.modeStandardDesc'),
                      },
                      {
                        value: 'custom_quote' as const,
                        title: t('d4u.widgets.customPricing.modeCustomTitle'),
                        desc: t('d4u.widgets.customPricing.modeCustomDesc'),
                      },
                    ] as const
                  ).map(option => {
                    const selected = form.pricing_mode === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`custom-pricing-mode-${option.value}`}
                        disabled={saving || writeForbidden}
                        onClick={() => handleModeChange(option.value)}
                        className={clx(
                          'flex flex-col items-start gap-1 rounded-lg border px-4 py-3 text-left transition-colors',
                          selected
                            ? 'border-ui-border-interactive bg-ui-bg-subtle'
                            : 'border-ui-border-base bg-ui-bg-base hover:bg-ui-bg-subtle/60',
                          (saving || writeForbidden) && 'cursor-not-allowed opacity-60'
                        )}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <Text size="small" weight="plus" className="text-ui-fg-base">
                            {option.title}
                          </Text>
                          <span
                            className={clx(
                              'h-3.5 w-3.5 shrink-0 rounded-full border',
                              selected
                                ? 'border-4 border-ui-fg-interactive bg-ui-bg-base'
                                : 'border-ui-border-strong bg-ui-bg-base'
                            )}
                          />
                        </div>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {option.desc}
                        </Text>
                      </button>
                    )
                  })}
                </div>
              </div>

              {form.pricing_mode === 'standard' ? (
                <div className="mt-4" data-testid="custom-pricing-standard-notice">
                  <Alert variant="info">
                    <Text size="small">{t('d4u.widgets.customPricing.standardSwitchNotice')}</Text>
                  </Alert>
                </div>
              ) : (
                <div className="mt-5 flex flex-col gap-5">
                  {/* Starting Deposit */}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    <div>
                      <Label
                        htmlFor="custom-pricing-deposit"
                        size="small"
                        weight="plus"
                        className="mb-1.5 block text-ui-fg-base"
                      >
                        {t('d4u.widgets.customPricing.depositLabel', { currency: currencyLabel })}
                      </Label>
                      <Input
                        id="custom-pricing-deposit"
                        data-testid="custom-pricing-deposit-input"
                        type="text"
                        inputMode="decimal"
                        className="tabular-nums"
                        placeholder={t('d4u.widgets.customPricing.depositPlaceholder')}
                        aria-invalid={Boolean(
                          validation.errors.deposit || validation.errors.deposit_exceeds_min
                        )}
                        value={form.deposit_major}
                        onChange={e => updateField('deposit_major', e.target.value)}
                      />
                      {validation.errors.deposit ? (
                        <Text
                          size="xsmall"
                          className="mt-1 text-ui-fg-error"
                          data-testid="custom-pricing-deposit-error"
                        >
                          {validation.errors.deposit}
                        </Text>
                      ) : validation.errors.deposit_exceeds_min ? (
                        <Text
                          size="xsmall"
                          className="mt-1 text-ui-fg-error"
                          data-testid="custom-pricing-deposit-error"
                        >
                          {validation.errors.deposit_exceeds_min}
                        </Text>
                      ) : (
                        <Hint className="mt-1 text-ui-fg-subtle">
                          {t('d4u.widgets.customPricing.depositHint')}
                        </Hint>
                      )}
                    </div>

                    {/* Estimated Total Min & Max */}
                    <div className="md:col-span-2">
                      <Label size="small" weight="plus" className="mb-1.5 block text-ui-fg-base">
                        {t('d4u.widgets.customPricing.estimateRangeLabel', {
                          currency: currencyLabel,
                        })}
                      </Label>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <Label
                            htmlFor="custom-pricing-min"
                            size="xsmall"
                            className="mb-1 block text-ui-fg-subtle"
                          >
                            {t('d4u.widgets.customPricing.estimateMinLabel', {
                              currency: currencyLabel,
                            })}
                          </Label>
                          <Input
                            id="custom-pricing-min"
                            data-testid="custom-pricing-min-input"
                            type="text"
                            inputMode="decimal"
                            className="tabular-nums"
                            placeholder={t('d4u.widgets.customPricing.estimateMinPlaceholder')}
                            aria-invalid={Boolean(
                              validation.errors.estimated_min || validation.errors.range
                            )}
                            value={form.estimated_min_major}
                            onChange={e => updateField('estimated_min_major', e.target.value)}
                          />
                          {validation.errors.estimated_min && (
                            <Text size="xsmall" className="mt-1 text-ui-fg-error">
                              {validation.errors.estimated_min}
                            </Text>
                          )}
                        </div>
                        <div>
                          <Label
                            htmlFor="custom-pricing-max"
                            size="xsmall"
                            className="mb-1 block text-ui-fg-subtle"
                          >
                            {t('d4u.widgets.customPricing.estimateMaxLabel', {
                              currency: currencyLabel,
                            })}
                          </Label>
                          <Input
                            id="custom-pricing-max"
                            data-testid="custom-pricing-max-input"
                            type="text"
                            inputMode="decimal"
                            className="tabular-nums"
                            placeholder={t('d4u.widgets.customPricing.estimateMaxPlaceholder')}
                            aria-invalid={Boolean(
                              validation.errors.estimated_max || validation.errors.range
                            )}
                            value={form.estimated_max_major}
                            onChange={e => updateField('estimated_max_major', e.target.value)}
                          />
                          {validation.errors.estimated_max && (
                            <Text size="xsmall" className="mt-1 text-ui-fg-error">
                              {validation.errors.estimated_max}
                            </Text>
                          )}
                        </div>
                      </div>
                      {validation.errors.range ? (
                        <Text
                          size="xsmall"
                          className="mt-1.5 text-ui-fg-error"
                          data-testid="custom-pricing-range-error"
                        >
                          {validation.errors.range}
                        </Text>
                      ) : (
                        <Hint className="mt-1.5 text-ui-fg-subtle">
                          {t('d4u.widgets.customPricing.estimateGuidance', {
                            rangeExample: guidanceExamples.rangeExample,
                            singleExample: guidanceExamples.singleExample,
                          })}
                        </Hint>
                      )}
                    </div>
                  </div>

                  {/* Estimated Price Note */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <Label
                        htmlFor="custom-pricing-note"
                        size="small"
                        weight="plus"
                        className="text-ui-fg-base"
                      >
                        {t('d4u.widgets.customPricing.priceNoteLabel')}
                      </Label>
                      <Text
                        size="xsmall"
                        className={clx(
                          'tabular-nums',
                          validation.errors.note ? 'text-ui-fg-error' : 'text-ui-fg-muted'
                        )}
                      >
                        {t('d4u.widgets.customPricing.noteCounter', {
                          count: validation.noteLength,
                          max: MAX_ESTIMATED_PRICE_NOTE_LENGTH,
                        })}
                      </Text>
                    </div>
                    <Textarea
                      id="custom-pricing-note"
                      data-testid="custom-pricing-note-input"
                      rows={2}
                      placeholder={t('d4u.widgets.customPricing.priceNotePlaceholder')}
                      aria-invalid={Boolean(validation.errors.note)}
                      value={form.estimated_price_note}
                      onChange={e => updateField('estimated_price_note', e.target.value)}
                    />
                    {validation.errors.note && (
                      <Text
                        size="xsmall"
                        className="mt-1 text-ui-fg-error"
                        data-testid="custom-pricing-note-error"
                      >
                        {validation.errors.note}
                      </Text>
                    )}
                  </div>

                  {/* Phase 1 Status Notice (Read-Only) */}
                  <div className="rounded-lg border border-ui-border-base bg-ui-bg-subtle px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <ShieldCheck className="h-4 w-4 shrink-0 text-ui-fg-subtle" />
                      <Text size="small" weight="plus" className="text-ui-fg-base">
                        {t('d4u.widgets.customPricing.phase1Label')}
                      </Text>
                      <Badge color="blue" size="2xsmall">
                        {t('d4u.widgets.customPricing.phase1Badge')}
                      </Badge>
                    </div>
                    <Text size="xsmall" className="mt-1 leading-relaxed text-ui-fg-subtle">
                      {t('d4u.widgets.customPricing.phase1Desc')}
                    </Text>
                  </div>

                  {/* Live Storefront Preview Bar */}
                  <div
                    className="rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4"
                    data-testid="custom-pricing-preview"
                  >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Sparkles className="h-4 w-4 text-ui-fg-interactive" />
                        <Text size="small" weight="plus" className="text-ui-fg-base">
                          {t('d4u.widgets.customPricing.previewTitle')}
                        </Text>
                      </div>
                      {validation.display && (
                        <Badge color="purple" size="2xsmall" data-testid="custom-pricing-preview-kind">
                          {getProductPricingDisplayKindLabel(validation.display.kind, locale)}
                        </Badge>
                      )}
                    </div>

                    {validation.display ? (
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div
                          className="rounded-md border border-ui-border-base bg-ui-bg-base p-3"
                          data-testid="custom-pricing-preview-card"
                        >
                          <Text size="xsmall" className="text-ui-fg-muted">
                            {t('d4u.widgets.customPricing.previewCardLabel')}
                          </Text>
                          <div className="mt-1.5 text-sm font-semibold tabular-nums text-ui-fg-base">
                            {validation.display.primary_label}
                          </div>
                          <Text size="xsmall" className="mt-0.5 text-ui-fg-subtle">
                            {validation.display.card_secondary_label}
                          </Text>
                        </div>

                        <div
                          className="rounded-md border border-ui-border-base bg-ui-bg-base p-3"
                          data-testid="custom-pricing-preview-pdp"
                        >
                          <Text size="xsmall" className="text-ui-fg-muted">
                            {t('d4u.widgets.customPricing.previewPdpLabel')}
                          </Text>
                          <div className="mt-1.5 text-base font-semibold tabular-nums text-ui-fg-base">
                            {validation.display.primary_label}
                          </div>
                          {validation.display.deposit_label && (
                            <Text size="xsmall" className="mt-1 font-medium text-ui-fg-base">
                              {validation.display.deposit_label}
                              {validation.display.deposit_credit_note
                                ? ` · ${validation.display.deposit_credit_note}`
                                : ''}
                            </Text>
                          )}
                          {form.estimated_price_note.trim() && (
                            <Text size="xsmall" className="mt-1 text-ui-fg-subtle">
                              {form.estimated_price_note.trim()}
                            </Text>
                          )}
                        </div>
                      </div>
                    ) : (
                      <Text
                        size="small"
                        className={clx(
                          submitAttempted ? 'text-ui-fg-error' : 'text-ui-fg-subtle'
                        )}
                      >
                        {t('d4u.widgets.customPricing.previewFixErrors')}
                      </Text>
                    )}
                  </div>
                </div>
              )}
            </fieldset>

            {/* Footer Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ui-border-base pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  variant="primary"
                  size="small"
                  isLoading={saving}
                  disabled={!canSave}
                  data-testid="custom-pricing-save-btn"
                >
                  {saving
                    ? t('d4u.common.saving')
                    : t('d4u.widgets.customPricing.saveButton')}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={!dirty || saving}
                  onClick={handleReset}
                  data-testid="custom-pricing-reset-btn"
                >
                  {t('d4u.widgets.customPricing.resetButton')}
                </Button>
              </div>

              {dirty && !writeForbidden && (
                <Badge color="orange" size="2xsmall">
                  {t('d4u.common.unsavedChanges')}
                </Badge>
              )}
            </div>
          </form>
        ) : null}
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: 'product.details.after',
})
