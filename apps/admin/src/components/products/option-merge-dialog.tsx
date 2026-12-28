'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitMerge,
  Loader2,
  ShieldAlert,
} from 'lucide-react'
import type {
  ProductOptionGovernanceGroup,
  ProductOptionMergeApplyResponse,
  ProductOptionMergePreviewResponse,
} from '@d4u/contracts/product-options'
import { useAdminI18n } from '@/lib/i18n'
import { suggestMergeTargetForValues } from '@/lib/option-governance'
import { phase4CatalogApi } from '@/lib/phase4-catalog-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { ScrollArea } from '@/components/ui/scroll-area'

interface OptionMergeDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  group: ProductOptionGovernanceGroup | null
  fromValues: string[]
  onCompleted: () => void
}

export function OptionMergeDialog({
  open,
  onOpenChange,
  group,
  fromValues,
  onCompleted,
}: OptionMergeDialogProps) {
  const { t } = useAdminI18n()

  const [targetValue, setTargetValue] = React.useState('')
  const [syncVariantTitles, setSyncVariantTitles] = React.useState(true)
  const [addToLibrary, setAddToLibrary] = React.useState(true)

  const [step, setStep] = React.useState<'configure' | 'preview' | 'done'>('configure')
  const [previewLoading, setPreviewLoading] = React.useState(false)
  const [applyLoading, setApplyLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [preview, setPreview] = React.useState<ProductOptionMergePreviewResponse | null>(null)
  const [applyResult, setApplyResult] = React.useState<ProductOptionMergeApplyResponse | null>(null)

  React.useEffect(() => {
    if (!open || !group) return
    setStep('configure')
    setError(null)
    setPreview(null)
    setApplyResult(null)
    setSyncVariantTitles(true)
    setAddToLibrary(true)
    setTargetValue(suggestMergeTargetForValues(group, fromValues))
  }, [open, group, fromValues])

  const activeStandards = React.useMemo(
    () => (group?.values ?? []).filter(v => v.is_standard).slice(0, 12),
    [group]
  )

  const effectiveSources = React.useMemo(() => {
    const cleanTarget = targetValue.trim()
    return fromValues.filter(v => v.trim() && v.trim() !== cleanTarget)
  }, [fromValues, targetValue])

  const handlePreview = async () => {
    if (!group || previewLoading) return
    const cleanTarget = targetValue.trim()
    if (!cleanTarget) {
      setError(t('请输入合并后的目标标准写法', 'Please enter a target standard value'))
      return
    }
    if (effectiveSources.length === 0) {
      setError(
        t(
          '目标写法不能与所有待合并旧值完全相同，请调整目标写法。',
          'Target value must differ from at least one source value.'
        )
      )
      return
    }

    setPreviewLoading(true)
    setError(null)
    try {
      const res = await phase4CatalogApi.previewOptionMerge({
        title: group.title,
        from_values: effectiveSources,
        to_value: cleanTarget,
        sync_variant_titles: syncVariantTitles,
        add_to_library: addToLibrary,
      })
      setPreview(res)
      setStep('preview')
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('预览影响失败，请稍后重试', 'Failed to preview merge impact')
      )
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleApply = async () => {
    if (!group || !preview || applyLoading) return
    setApplyLoading(true)
    setError(null)
    try {
      const res = await phase4CatalogApi.applyOptionMerge({
        title: preview.title,
        from_values: preview.from_values,
        to_value: preview.to_value,
        sync_variant_titles: preview.sync_variant_titles,
        add_to_library: preview.add_to_library,
        preview_token: preview.preview_token,
      })
      setApplyResult(res)
      setStep('done')
      toast.success(
        t(
          `已完成合并：更新 ${res.updated_product_count} 件商品、${res.updated_variant_count} 个变体`,
          `Merge completed: updated ${res.updated_product_count} products and ${res.updated_variant_count} variants`
        )
      )
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('执行批量合并失败，请重新预览后再试', 'Failed to apply merge. Please preview again.')
      )
    } finally {
      setApplyLoading(false)
    }
  }

  const handleCloseAfterDone = () => {
    onOpenChange(false)
    onCompleted()
  }

  if (!group) return null

  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        if (!nextOpen && step === 'done') {
          handleCloseAfterDone()
          return
        }
        onOpenChange(nextOpen)
      }}
    >
      <DialogContent
        className="max-w-2xl border-stone-200 bg-white text-[#0b0b0b] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
        data-testid="option-merge-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <GitMerge className="h-4 w-4 text-[#0b0b0b] dark:text-zinc-100" />
            <span>
              {step === 'configure'
                ? t('跨商品重命名 / 合并选项值', 'Rename / Merge Option Values')
                : step === 'preview'
                  ? t('确认合并影响范围', 'Confirm Merge Impact')
                  : t('批量合并完成', 'Bulk Merge Completed')}
            </span>
          </DialogTitle>
          <DialogDescription className="text-xs text-stone-600 dark:text-zinc-400">
            {t(
              `规格组「${group.title}」 · 将全店匹配的旧写法统一为标准写法，自动跳过存在变体冲突的商品。`,
              `Group "${group.title}" · Unifies matching values store-wide while safely skipping conflicting products.`
            )}
          </DialogDescription>
        </DialogHeader>

        {error && (
          <Alert variant="destructive" data-testid="option-merge-error">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* STEP 1: CONFIGURE */}
        {step === 'configure' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-stone-700 dark:text-zinc-300">
                {t(`待合并旧值（${fromValues.length} 项）`, `Source Values (${fromValues.length})`)}
              </Label>
              <div
                className="flex flex-wrap gap-1.5 rounded-lg border border-stone-200 bg-stone-50 p-2.5 dark:border-zinc-800 dark:bg-zinc-900"
                data-testid="option-merge-sources"
              >
                {fromValues.map(val => (
                  <span
                    key={val}
                    className="inline-flex items-center rounded-full border border-stone-300 bg-white px-2.5 py-0.5 text-xs font-medium text-[#0b0b0b] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    {val}
                  </span>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label
                htmlFor="option-merge-target-input"
                className="text-xs font-medium text-stone-700 dark:text-zinc-300"
              >
                {t('合并后的目标标准写法', 'Target Standard Value')}
              </Label>
              <Input
                id="option-merge-target-input"
                value={targetValue}
                onChange={e => {
                  setTargetValue(e.target.value)
                  if (error) setError(null)
                }}
                placeholder={t('例如：Brass Moissanite', 'e.g. Brass Moissanite')}
                className="border-stone-300 bg-white text-sm text-[#0b0b0b] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                data-testid="option-merge-target-input"
              />
              {activeStandards.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] text-stone-500 dark:text-zinc-400">
                    {t('快速选用标准值：', 'Quick pick standard:')}
                  </span>
                  {activeStandards.map(std => (
                    <button
                      key={std.value}
                      type="button"
                      onClick={() => setTargetValue(std.value)}
                      className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                        targetValue.trim() === std.value
                          ? 'border-[#0b0b0b] bg-[#0b0b0b] text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-[#0b0b0b]'
                          : 'border-stone-200 bg-stone-50 text-stone-700 hover:border-stone-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300'
                      }`}
                    >
                      {std.value}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2.5 rounded-lg border border-stone-200 bg-stone-50 p-3 dark:border-zinc-800 dark:bg-zinc-900">
              <label className="flex items-start gap-2.5 text-xs text-[#0b0b0b] cursor-pointer dark:text-zinc-100">
                <Checkbox
                  checked={syncVariantTitles}
                  onCheckedChange={v => setSyncVariantTitles(v === true)}
                  data-testid="option-merge-sync-titles-checkbox"
                />
                <span>
                  <span className="font-medium">
                    {t('同步更新变体标题中的旧写法', 'Also update matching segments in variant titles')}
                  </span>
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">
                    {t(
                      '仅按「/」分段精确替换旧写法（如 brassmoissanites / 18 inch → Brass Moissanite / 18 inch），不改动自定义标题。',
                      'Replaces exact slash-separated segments only, leaving custom variant titles intact.'
                    )}
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 text-xs text-[#0b0b0b] cursor-pointer dark:text-zinc-100">
                <Checkbox
                  checked={addToLibrary}
                  onCheckedChange={v => setAddToLibrary(v === true)}
                  data-testid="option-merge-add-library-checkbox"
                />
                <span>
                  <span className="font-medium">
                    {t('自动将目标写法收录至标准规格库', 'Save target spelling to standard option library')}
                  </span>
                  <span className="block text-[11px] text-stone-500 dark:text-zinc-400">
                    {t(
                      '合并完成后，商品编辑页下拉列表将优先推荐该标准写法。',
                      'Future product edits will recommend this standard spelling at the top.'
                    )}
                  </span>
                </span>
              </label>
            </div>
          </div>
        )}

        {/* STEP 2: PREVIEW */}
        {step === 'preview' && preview && (
          <div className="space-y-4" data-testid="option-merge-preview-panel">
            {/* Summary numbers */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-stone-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
                <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                  {t('将更新商品', 'Products to Update')}
                </div>
                <div
                  className="mt-1 text-lg font-semibold tabular-nums text-[#0b0b0b] dark:text-zinc-100"
                  data-testid="option-merge-preview-product-count"
                >
                  {preview.affected_product_count}
                </div>
              </div>
              <div className="rounded-lg border border-stone-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
                <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                  {t('将更新变体', 'Variants to Update')}
                </div>
                <div
                  className="mt-1 text-lg font-semibold tabular-nums text-[#0b0b0b] dark:text-zinc-100"
                  data-testid="option-merge-preview-variant-count"
                >
                  {preview.affected_variant_count}
                </div>
              </div>
              <div className="rounded-lg border border-stone-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
                <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                  {t('同步变体标题', 'Variant Titles Synced')}
                </div>
                <div
                  className="mt-1 text-lg font-semibold tabular-nums text-[#0b0b0b] dark:text-zinc-100"
                  data-testid="option-merge-preview-title-count"
                >
                  {preview.variant_title_change_count}
                </div>
              </div>
              <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-[11px] text-stone-500 dark:text-zinc-400">
                  {t('冲突跳过商品', 'Skipped Products')}
                </div>
                <div
                  className="mt-1 text-lg font-semibold tabular-nums text-[#0b0b0b] dark:text-zinc-100"
                  data-testid="option-merge-preview-skipped-count"
                >
                  {preview.skipped_product_count}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900">
              <span className="text-stone-600 dark:text-zinc-400">{t('变更规则：', 'Rule:')}</span>
              <span className="font-medium text-[#0b0b0b] dark:text-zinc-100">
                {preview.from_values.join('、')}
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-stone-500" />
              <span className="rounded bg-[#0b0b0b] px-2 py-0.5 font-medium text-white dark:bg-zinc-100 dark:text-[#0b0b0b]">
                {preview.to_value}
              </span>
              {preview.will_add_to_library && (
                <Badge variant="outline" className="ml-auto border-stone-300 text-[10px]">
                  {t('将同步收录至标准库', 'Will add to standard library')}
                </Badge>
              )}
            </div>

            {/* Sample Variant Title Diffs */}
            {preview.sample_changes.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-stone-700 dark:text-zinc-300">
                  {t(
                    `变更预览示例（展示前 ${preview.sample_changes.length} 条）`,
                    `Preview Examples (first ${preview.sample_changes.length})`
                  )}
                </div>
                <ScrollArea className="max-h-48 rounded-lg border border-stone-200 dark:border-zinc-800">
                  <div className="divide-y divide-stone-200 text-xs dark:divide-zinc-800">
                    {preview.sample_changes.map(sample => (
                      <div
                        key={`${sample.product_id}-${sample.variant_id}`}
                        className="px-3 py-2"
                        data-testid={`option-merge-sample-${sample.variant_id}`}
                      >
                        <div className="font-medium text-[#0b0b0b] dark:text-zinc-100">
                          {sample.product_title}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-stone-600 dark:text-zinc-400">
                          <span>{t('选项值：', 'Value:')}</span>
                          <span className="line-through">{sample.before_value}</span>
                          <ArrowRight className="h-3 w-3" />
                          <span className="font-medium text-[#0b0b0b] dark:text-zinc-100">
                            {sample.after_value}
                          </span>
                        </div>
                        {sample.variant_title_changed && (
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-stone-600 dark:text-zinc-400">
                            <span>{t('变体标题：', 'Variant Title:')}</span>
                            <span className="line-through">{sample.before_variant_title}</span>
                            <ArrowRight className="h-3 w-3" />
                            <span className="font-medium text-[#0b0b0b] dark:text-zinc-100">
                              {sample.after_variant_title}
                            </span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </div>
            )}

            {/* Skipped Products Warning */}
            {preview.skipped_products.length > 0 && (
              <Alert
                className="border-stone-300 bg-stone-50 text-[#0b0b0b] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                data-testid="option-merge-skipped-list"
              >
                <ShieldAlert className="h-4 w-4 text-stone-700 dark:text-zinc-300" />
                <AlertTitle className="text-xs font-semibold">
                  {t(
                    `以下 ${preview.skipped_products.length} 件商品存在冲突或特殊规格，已自动跳过保护`,
                    `${preview.skipped_products.length} product(s) skipped for safety`
                  )}
                </AlertTitle>
                <AlertDescription className="mt-1.5 space-y-1.5 text-xs">
                  {preview.skipped_products.map(sp => (
                    <div
                      key={sp.product_id}
                      className="rounded border border-stone-200 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-950"
                      data-testid={`option-merge-skipped-${sp.product_id}`}
                    >
                      <div className="font-medium">{sp.product_title}</div>
                      <div className="text-[11px] text-stone-600 dark:text-zinc-400">
                        {sp.message}
                      </div>
                    </div>
                  ))}
                </AlertDescription>
              </Alert>
            )}

            {preview.affected_product_count === 0 && preview.skipped_product_count === 0 && (
              <div className="rounded-lg border border-stone-200 bg-stone-50 px-4 py-6 text-center text-xs text-stone-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                {t(
                  '当前没有在售或草稿商品使用这些旧写法。',
                  'No active products currently use the selected source values.'
                )}
              </div>
            )}
          </div>
        )}

        {/* STEP 3: DONE */}
        {step === 'done' && applyResult && (
          <div className="space-y-4" data-testid="option-merge-result-panel">
            <div className="flex items-start gap-3 rounded-lg border border-stone-200 bg-stone-50 p-3.5 dark:border-zinc-800 dark:bg-zinc-900">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#0b0b0b] dark:text-zinc-100" />
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-[#0b0b0b] dark:text-zinc-100">
                  {t(
                    `已成功更新 ${applyResult.updated_product_count} 件商品、${applyResult.updated_variant_count} 个变体${applyResult.updated_variant_title_count > 0 ? `（含 ${applyResult.updated_variant_title_count} 个变体标题同步）` : ''}`,
                    `Updated ${applyResult.updated_product_count} product(s) and ${applyResult.updated_variant_count} variant(s)`
                  )}
                </div>
                <div className="text-stone-600 dark:text-zinc-400">
                  {t(
                    `跳过 ${applyResult.skipped_product_count} 件 · 失败 ${applyResult.failed_product_count} 件${applyResult.library_updated ? ' · 已自动收录至标准规格库' : ''}`,
                    `Skipped ${applyResult.skipped_product_count} · Failed ${applyResult.failed_product_count}${applyResult.library_updated ? ' · Added to standard library' : ''}`
                  )}
                </div>
              </div>
            </div>

            {applyResult.results.length > 0 && (
              <ScrollArea className="max-h-52 rounded-lg border border-stone-200 dark:border-zinc-800">
                <div className="divide-y divide-stone-200 text-xs dark:divide-zinc-800">
                  {applyResult.results.map(item => (
                    <div
                      key={item.product_id}
                      className="flex items-start justify-between gap-3 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[#0b0b0b] dark:text-zinc-100">
                          {item.product_title}
                        </div>
                        {item.message && (
                          <div className="mt-0.5 text-[11px] text-stone-500 dark:text-zinc-400">
                            {item.message}
                          </div>
                        )}
                      </div>
                      <Badge
                        variant={
                          item.status === 'updated'
                            ? 'default'
                            : item.status === 'skipped'
                              ? 'muted'
                              : 'destructive'
                        }
                        className="shrink-0 text-[10px]"
                      >
                        {item.status === 'updated'
                          ? t(`已更新 ${item.updated_variant_count} 变体`, `Updated (${item.updated_variant_count})`)
                          : item.status === 'skipped'
                            ? t('已跳过', 'Skipped')
                            : t('失败', 'Failed')}
                      </Badge>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          {step === 'configure' && (
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                {t('取消', 'Cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={previewLoading}
                onClick={() => void handlePreview()}
                className="bg-[#0b0b0b] text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-[#0b0b0b]"
                data-testid="option-merge-preview-btn"
              >
                {previewLoading && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {t('预览影响', 'Preview Impact')}
              </Button>
            </>
          )}

          {step === 'preview' && preview && (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={applyLoading}
                onClick={() => {
                  setStep('configure')
                  setError(null)
                }}
              >
                {t('返回修改', 'Back')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={
                  applyLoading ||
                  (preview.affected_product_count === 0 && !preview.will_add_to_library)
                }
                onClick={() => void handleApply()}
                className="bg-[#0b0b0b] text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-[#0b0b0b]"
                data-testid="option-merge-confirm-btn"
              >
                {applyLoading && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {t(
                  `确认执行合并（${preview.affected_product_count} 件商品）`,
                  `Confirm Merge (${preview.affected_product_count} products)`
                )}
              </Button>
            </>
          )}

          {step === 'done' && (
            <Button
              type="button"
              size="sm"
              onClick={handleCloseAfterDone}
              className="bg-[#0b0b0b] text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-[#0b0b0b]"
              data-testid="option-merge-done-btn"
            >
              {t('完成并刷新', 'Done & Refresh')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
