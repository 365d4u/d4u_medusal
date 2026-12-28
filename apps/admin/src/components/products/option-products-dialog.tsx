'use client'

import * as React from 'react'
import { AlertTriangle, ExternalLink, Loader2, Package } from 'lucide-react'
import type { ProductOptionGovernanceProductRef } from '@d4u/contracts/product-options'
import { translateProductStatus } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { phase4CatalogApi } from '@/lib/phase4-catalog-api'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { ScrollArea } from '@/components/ui/scroll-area'

interface OptionProductsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  optionTitle: string
  optionValue: string
  onOpenProduct: (productId: string) => void
}

export function OptionProductsDialog({
  open,
  onOpenChange,
  optionTitle,
  optionValue,
  onOpenProduct,
}: OptionProductsDialogProps) {
  const { locale, t } = useAdminI18n()
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [totalCount, setTotalCount] = React.useState(0)
  const [products, setProducts] = React.useState<ProductOptionGovernanceProductRef[]>([])

  React.useEffect(() => {
    if (!open || !optionTitle || !optionValue) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    phase4CatalogApi
      .listOptionGovernanceProducts({ title: optionTitle, value: optionValue }, controller.signal)
      .then(res => {
        if (controller.signal.aborted) return
        setProducts(res.products || [])
        setTotalCount(res.total_count ?? res.products?.length ?? 0)
      })
      .catch(err => {
        if (controller.signal.aborted) return
        setProducts([])
        setTotalCount(0)
        setError(
          err instanceof Error
            ? err.message
            : t('加载关联商品失败，请稍后重试', 'Failed to load linked products')
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [open, optionTitle, optionValue, t])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl border-stone-200 bg-white text-[#0b0b0b] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
        data-testid="option-products-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Package className="h-4 w-4 text-stone-600 dark:text-zinc-400" />
            <span>
              {t('使用该选项值的商品', 'Products Using Option Value')}
            </span>
          </DialogTitle>
          <DialogDescription className="text-xs text-stone-600 dark:text-zinc-400">
            {t(
              `规格组「${optionTitle}」 · 选项值「${optionValue}」${!loading && !error ? `（共 ${totalCount} 件商品）` : ''}`,
              `Group "${optionTitle}" · Value "${optionValue}"${!loading && !error ? ` (${totalCount} products)` : ''}`
            )}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-stone-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t('正在加载关联商品…', 'Loading linked products…')}</span>
          </div>
        ) : error ? (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : products.length === 0 ? (
          <div className="rounded-lg border border-stone-200 bg-stone-50 px-4 py-8 text-center text-xs text-stone-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
            {t('当前没有商品正在使用该选项值。', 'No products currently use this option value.')}
          </div>
        ) : (
          <ScrollArea className="max-h-[380px] pr-2">
            <div className="divide-y divide-stone-200 rounded-lg border border-stone-200 dark:divide-zinc-800 dark:border-zinc-800">
              {products.map(prod => (
                <div
                  key={prod.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-stone-50 dark:hover:bg-zinc-900"
                  data-testid={`option-linked-product-${prod.id}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-[#0b0b0b] dark:text-zinc-100">
                        {prod.title}
                      </span>
                      <Badge
                        variant={prod.status === 'published' ? 'default' : 'muted'}
                        className="shrink-0 text-[10px]"
                      >
                        {translateProductStatus(prod.status, locale)}
                      </Badge>
                      {!prod.is_exclusive && (
                        <Badge
                          variant="outline"
                          className="shrink-0 border-stone-300 text-[10px] text-stone-600 dark:border-zinc-700 dark:text-zinc-300"
                        >
                          {t('共享规格', 'Shared')}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-3 text-[11px] text-stone-500 dark:text-zinc-400">
                      {prod.handle && <span className="truncate">{prod.handle}</span>}
                      <span className="tabular-nums">
                        {t(`${prod.variant_count} 个关联变体`, `${prod.variant_count} linked variants`)}
                      </span>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0 border-stone-300 text-xs hover:bg-[#0b0b0b] hover:text-white dark:border-zinc-700"
                    onClick={() => {
                      onOpenChange(false)
                      onOpenProduct(prod.id)
                    }}
                    data-testid={`option-linked-product-edit-${prod.id}`}
                  >
                    <ExternalLink className="mr-1 h-3.5 w-3.5" />
                    {t('编辑商品', 'Edit Product')}
                  </Button>
                </div>
              ))}
            </div>
          </ScrollArea>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {t('关闭', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
