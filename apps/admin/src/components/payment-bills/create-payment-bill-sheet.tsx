'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Plus,
  Trash2,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type { LegacyInvoiceRecord } from '@/lib/admin-types'
import { formatMajorMoney, formatMoney, parseMajorToCents } from '@/lib/format'
import {
  generateLowercaseUuid,
  MAX_MANUAL_INVOICE_ITEMS,
  MAX_MANUAL_INVOICE_NOTE_LENGTH,
  MAX_MANUAL_INVOICE_TOTAL_CENTS,
  validateManualInvoiceDraft,
  type ManualInvoiceDraftItem,
} from '@/lib/shipping-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'

function makeDefaultItem(): ManualInvoiceDraftItem {
  return {
    title: 'Custom Piece',
    unit_price: '',
    quantity: '1',
    thumbnail: '',
  }
}

function makeEmptyExtraItem(): ManualInvoiceDraftItem {
  return {
    title: '',
    unit_price: '',
    quantity: '1',
    thumbnail: '',
  }
}

export interface CreatePaymentBillSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (invoice: LegacyInvoiceRecord) => void
  onViewCreatedBill: (displayId: string) => void
}

export function CreatePaymentBillSheet({
  open,
  onOpenChange,
  onCreated,
  onViewCreatedBill,
}: CreatePaymentBillSheetProps) {
  const { locale, t } = useAdminI18n()

  const [items, setItems] = React.useState<ManualInvoiceDraftItem[]>([makeDefaultItem()])
  const [multiLineMode, setMultiLineMode] = React.useState(false)
  const [email, setEmail] = React.useState('')
  const [note, setNote] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [createdInvoice, setCreatedInvoice] = React.useState<LegacyInvoiceRecord | null>(null)
  const [copied, setCopied] = React.useState(false)

  // Stable Idempotency-Key reused when retrying an identical draft payload
  const idempRef = React.useRef<{ fingerprint: string; key: string } | null>(null)

  const resetForm = React.useCallback(() => {
    setItems([makeDefaultItem()])
    setMultiLineMode(false)
    setEmail('')
    setNote('')
    setError(null)
    setCreatedInvoice(null)
    setCopied(false)
    idempRef.current = null
  }, [])

  React.useEffect(() => {
    if (!open) {
      resetForm()
    }
  }, [open, resetForm])

  const updateItem = (idx: number, field: keyof ManualInvoiceDraftItem, value: string) => {
    setItems(prev => prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row)))
    setError(null)
  }

  const handleAddLineItem = () => {
    if (items.length >= MAX_MANUAL_INVOICE_ITEMS) return
    setMultiLineMode(true)
    setItems(prev => [...prev, makeEmptyExtraItem()])
  }

  const handleRemoveLineItem = (idx: number) => {
    if (items.length <= 1) return
    setItems(prev => {
      const next = prev.filter((_, i) => i !== idx)
      if (next.length === 1 && next[0].quantity === '1') {
        setMultiLineMode(false)
      }
      return next
    })
  }

  const liveTotalCents = React.useMemo(() => {
    let total = 0
    for (const row of items) {
      const unitCents = parseMajorToCents(row.unit_price, {
        maxCents: MAX_MANUAL_INVOICE_TOTAL_CENTS,
      })
      const qty = Number(row.quantity.trim())
      if (unitCents !== null && Number.isInteger(qty) && qty >= 1 && qty <= 1000) {
        total += unitCents * qty
      }
    }
    return total
  }, [items])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting) return
    const check = validateManualInvoiceDraft({ items, email, note }, locale)
    if (!check.ok) {
      setError(check.error)
      return
    }

    const fingerprint = JSON.stringify(check.payload)
    let idempotencyKey: string
    if (idempRef.current && idempRef.current.fingerprint === fingerprint) {
      idempotencyKey = idempRef.current.key
    } else {
      idempotencyKey = generateLowercaseUuid()
      idempRef.current = { fingerprint, key: idempotencyKey }
    }

    setSubmitting(true)
    setError(null)
    try {
      const { invoice } = await adminApi.createManualInvoice(check.payload, idempotencyKey)
      idempRef.current = null
      setCreatedInvoice(invoice)
      toast.success(
        t(`已创建支付账单 #${invoice.display_id}`, `Created payment bill #${invoice.display_id}`)
      )
      onCreated(invoice)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('创建账单失败', 'Failed to create bill'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      toast.success(t('支付链接已复制', 'Payment link copied'))
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error(t('复制失败，请手动复制输入框链接', 'Copy failed; please copy manually'))
    }
  }

  const createdPaymentUrl = createdInvoice?.payment_url || null

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-lg p-0 flex flex-col bg-card border-l border-[#E5E2DC] dark:border-border"
        data-testid="create-payment-bill-sheet"
      >
        <SheetHeader className="px-6 py-4 border-b border-[#E5E2DC] dark:border-border">
          <SheetTitle className="text-base font-semibold text-foreground">
            {t('新建支付账单', 'New Payment Bill')}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {t('创建美元支付账单并生成收款链接', 'Create a USD payment bill and payment link')}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="flex-1">
          <div className="p-6">
            {createdInvoice ? (
              <div
                className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/40 dark:border-emerald-900/60 dark:bg-emerald-950/20 p-5"
                data-testid="created-bill-receipt"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                    <div>
                      <div className="text-sm font-semibold text-foreground tabular-nums">
                        {t(`账单 #${createdInvoice.display_id} 已创建`, `Bill #${createdInvoice.display_id} Created`)}
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                        {formatMajorMoney(createdInvoice.amount, createdInvoice.currency_code)}
                      </div>
                    </div>
                  </div>
                  <Badge variant="warning">{t('待支付', 'Unpaid')}</Badge>
                </div>

                {createdInvoice.invoice_email && (
                  <div className="text-xs text-muted-foreground">
                    {t(
                      `账单邮件已排队发送至 ${createdInvoice.invoice_email}`,
                      `Invoice email queued for ${createdInvoice.invoice_email}`
                    )}
                  </div>
                )}

                {createdPaymentUrl && (
                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">
                      {t('客户支付链接', 'Payment Link')}
                    </Label>
                    <Input
                      readOnly
                      value={createdPaymentUrl}
                      onFocus={e => e.currentTarget.select()}
                      className="font-mono text-xs bg-background"
                      data-testid="created-bill-payment-url"
                    />
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        type="button"
                        size="sm"
                        className="bg-primary text-primary-foreground hover:bg-primary/90"
                        onClick={() => void handleCopyUrl(createdPaymentUrl)}
                        data-testid="created-bill-copy-url"
                      >
                        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        <span>{copied ? t('已复制', 'Copied') : t('复制支付链接', 'Copy Link')}</span>
                      </Button>
                      <Button type="button" size="sm" variant="outline" asChild>
                        <a href={createdPaymentUrl} target="_blank" rel="noreferrer">
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>{t('打开支付页', 'Open Page')}</span>
                        </a>
                      </Button>
                    </div>
                  </div>
                )}

                <Separator />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const num = String(createdInvoice.display_id)
                      onOpenChange(false)
                      onViewCreatedBill(num)
                    }}
                    data-testid="created-bill-view-detail"
                  >
                    {t('查看账单详情', 'View Bill Details')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={resetForm}
                    data-testid="created-bill-create-another"
                  >
                    {t('继续新建', 'Create Another')}
                  </Button>
                </div>
              </div>
            ) : (
              <form id="create-payment-bill-form" onSubmit={handleSubmit} className="space-y-5">
                {error && (
                  <Alert variant="destructive" data-testid="create-bill-error">
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}

                {!multiLineMode ? (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="bill-title">{t('品名', 'Item Name')}</Label>
                      <Input
                        id="bill-title"
                        value={items[0].title}
                        maxLength={200}
                        required
                        onChange={e => updateItem(0, 'title', e.target.value)}
                        placeholder="Custom Piece"
                        disabled={submitting}
                        data-testid="create-bill-title"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="bill-amount">{t('金额 (USD)', 'Amount (USD)')}</Label>
                      <Input
                        id="bill-amount"
                        type="text"
                        inputMode="decimal"
                        required
                        value={items[0].unit_price}
                        onChange={e => updateItem(0, 'unit_price', e.target.value)}
                        placeholder="0.00"
                        disabled={submitting}
                        className="tabular-nums"
                        data-testid="create-bill-amount"
                      />
                      <p className="text-[11px] text-muted-foreground">
                        {t('范围 $0.01 – $1,000,000.00，最多两位小数', 'Range $0.01 – $1,000,000.00, max 2 decimals')}
                      </p>
                    </div>

                    <div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleAddLineItem}
                        disabled={submitting}
                        data-testid="create-bill-add-line"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{t('添加明细行', 'Add Line Item')}</span>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3" data-testid="create-bill-multiline">
                    <div className="flex items-center justify-between">
                      <Label>{t(`账单明细 (${items.length}/${MAX_MANUAL_INVOICE_ITEMS})`, `Line Items (${items.length}/${MAX_MANUAL_INVOICE_ITEMS})`)}</Label>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleAddLineItem}
                        disabled={submitting || items.length >= MAX_MANUAL_INVOICE_ITEMS}
                        data-testid="create-bill-add-line"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{t('添加明细行', 'Add Row')}</span>
                      </Button>
                    </div>

                    <div className="space-y-2.5">
                      {items.map((row, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/60 dark:bg-muted/30 p-3 space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
                              #{idx + 1}
                            </span>
                            {items.length > 1 && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-6 px-1.5 text-muted-foreground hover:text-destructive"
                                onClick={() => handleRemoveLineItem(idx)}
                                disabled={submitting}
                                aria-label={t('移除此行', 'Remove row')}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                          <Input
                            value={row.title}
                            maxLength={200}
                            required
                            onChange={e => updateItem(idx, 'title', e.target.value)}
                            placeholder={t('商品或服务名称（≤200字）', 'Item title (≤200 chars)')}
                            disabled={submitting}
                            className="bg-background"
                            data-testid={`create-bill-line-title-${idx}`}
                          />
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <Label className="text-[11px] text-muted-foreground">
                                {t('单价 (USD)', 'Unit Price (USD)')}
                              </Label>
                              <Input
                                type="text"
                                inputMode="decimal"
                                required
                                value={row.unit_price}
                                onChange={e => updateItem(idx, 'unit_price', e.target.value)}
                                placeholder="0.00"
                                disabled={submitting}
                                className="bg-background tabular-nums"
                                data-testid={`create-bill-line-price-${idx}`}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[11px] text-muted-foreground">
                                {t('数量', 'Qty')}
                              </Label>
                              <Input
                                type="number"
                                min={1}
                                max={1000}
                                step={1}
                                required
                                value={row.quantity}
                                onChange={e => updateItem(idx, 'quantity', e.target.value)}
                                disabled={submitting}
                                className="bg-background tabular-nums"
                                data-testid={`create-bill-line-qty-${idx}`}
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between rounded-lg border border-[#E5E2DC] dark:border-border bg-background px-3.5 py-2.5 text-sm">
                      <span className="text-muted-foreground">{t('预计总额', 'Estimated Total')}</span>
                      <span
                        className="font-semibold text-foreground tabular-nums"
                        data-testid="create-bill-live-total"
                      >
                        {formatMoney(liveTotalCents, 'usd')}
                      </span>
                    </div>
                  </div>
                )}

                <Separator />

                <div className="space-y-1.5">
                  <Label htmlFor="bill-email">
                    {t('客户邮箱', 'Customer Email')}{' '}
                    <span className="text-xs font-normal text-muted-foreground">
                      ({t('选填', 'optional')})
                    </span>
                  </Label>
                  <Input
                    id="bill-email"
                    type="email"
                    maxLength={254}
                    value={email}
                    onChange={e => {
                      setEmail(e.target.value)
                      setError(null)
                    }}
                    placeholder="customer@example.com"
                    disabled={submitting}
                    data-testid="create-bill-email"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {t('留空仅生成支付链接，不发送邮件', 'Leave blank to generate a payment link only without sending email')}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="bill-note">
                    {t('客户可见备注', 'Customer Note')}{' '}
                    <span className="text-xs font-normal text-muted-foreground">
                      ({t('选填', 'optional')})
                    </span>
                  </Label>
                  <Textarea
                    id="bill-note"
                    rows={3}
                    maxLength={MAX_MANUAL_INVOICE_NOTE_LENGTH}
                    value={note}
                    onChange={e => {
                      setNote(e.target.value)
                      setError(null)
                    }}
                    placeholder={t('展示在客户支付页面的说明（≤2000字）', 'Shown on customer payment page (≤2000 chars)')}
                    disabled={submitting}
                    data-testid="create-bill-note"
                  />
                </div>
              </form>
            )}
          </div>
        </ScrollArea>

        {!createdInvoice && (
          <div className="flex items-center justify-end gap-2 border-t border-[#E5E2DC] dark:border-border bg-card px-6 py-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="submit"
              form="create-payment-bill-form"
              disabled={submitting}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
              data-testid="create-bill-submit"
            >
              {submitting ? t('创建中...', 'Creating...') : t('创建支付账单', 'Create Payment Bill')}
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
