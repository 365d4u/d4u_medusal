'use client'

import * as React from 'react'
import { AlertTriangle, RefreshCw, ShieldAlert } from 'lucide-react'
import type { UnpaidShippingBillWarning } from '@/lib/admin-types'
import { formatMoney } from '@/lib/format'
import { MAX_FORCE_SHIP_REASON_LENGTH } from '@/lib/shipping-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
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
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

export function UnpaidShippingBillOverrideDialog({
  warning,
  open,
  submitting,
  confirmDisabled = false,
  reloadPending = false,
  onRetryReload,
  error,
  onOpenChange,
  onConfirm,
}: {
  warning: UnpaidShippingBillWarning | null
  open: boolean
  submitting: boolean
  confirmDisabled?: boolean
  reloadPending?: boolean
  onRetryReload?: () => void
  error?: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: (reason: string) => void | Promise<void>
}) {
  const { t } = useAdminI18n()
  const [reason, setReason] = React.useState('')

  React.useEffect(() => {
    if (open) {
      setReason('')
    }
  }, [open, warning])

  const trimmed = reason.trim()
  const valid = trimmed.length >= 1 && trimmed.length <= MAX_FORCE_SHIP_REASON_LENGTH

  return (
    <Dialog open={open} onOpenChange={next => !submitting && onOpenChange(next)}>
      <DialogContent
        className="sm:max-w-lg max-h-[90vh] flex flex-col"
        data-testid="unpaid-shipping-bill-override-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{t('存在未支付物流账单', 'Unpaid Shipping Fee Bill Warning')}</span>
          </DialogTitle>
          <DialogDescription>
            {t(
              '以下关联物流账单尚未支付。如需强行放行发货，请填写放行原因并确认（将写入账单审计记录）。',
              'The linked shipping fee bill(s) below are still unpaid. Enter an override reason to force ship (recorded in bill audit log).'
            )}
          </DialogDescription>
        </DialogHeader>

        {warning && (
          <div
            className="max-h-[40vh] overflow-y-auto rounded-lg border border-amber-200 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/40 divide-y divide-amber-200/70 dark:divide-amber-900/50 text-xs"
            data-testid="unpaid-shipping-bills-warning-list"
          >
            {warning.unpaid_shipping_bills.map(bill => (
              <div key={bill.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-semibold tabular-nums text-foreground">
                      {bill.bill_no}
                    </span>
                    <Badge variant="warning" className="text-[10px]">
                      {t('未支付', 'Unpaid')}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-muted-foreground truncate">
                    {bill.original_shipping_method
                      ? `${bill.original_shipping_method} → ${bill.requested_shipping_method}`
                      : bill.requested_shipping_method}
                  </div>
                </div>
                <span className="font-semibold tabular-nums text-foreground shrink-0">
                  {formatMoney(bill.amount_cents, bill.currency_code)}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="force-ship-reason-input">
              {t('放行原因 *', 'Override Reason *')}
            </Label>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {trimmed.length}/{MAX_FORCE_SHIP_REASON_LENGTH}
            </span>
          </div>
          <Textarea
            id="force-ship-reason-input"
            value={reason}
            onChange={e => setReason(e.target.value)}
            maxLength={MAX_FORCE_SHIP_REASON_LENGTH}
            placeholder={t(
              '例如：主管确认按原标准物流发出，客户放弃升级',
              'e.g. Supervisor approved shipping via original standard method'
            )}
            className="min-h-[76px]"
            disabled={submitting}
            data-testid="force-ship-reason-input"
          />
        </div>

        {reloadPending && !submitting && (
          <div
            className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 flex items-center justify-between gap-2"
            data-testid="override-reload-pending-banner"
          >
            <span>
              {t(
                '订单状态正在同步或刷新失败，确认放行前需完成最新状态加载。',
                'Order state is refreshing or refresh failed. Reload before confirming override.'
              )}
            </span>
            {onRetryReload && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs bg-background shrink-0"
                onClick={onRetryReload}
                data-testid="override-retry-reload-btn"
              >
                <RefreshCw className="h-3 w-3" />
                <span>{t('重新加载', 'Retry Reload')}</span>
              </Button>
            )}
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
            {error}
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
            data-testid="cancel-force-ship-btn"
          >
            {t('取消', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!valid || submitting || confirmDisabled}
            onClick={() => void onConfirm(trimmed)}
            data-testid="confirm-force-ship-btn"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>
              {submitting
                ? t('提交中...', 'Submitting...')
                : t('确认强行放行发货', 'Confirm Force Ship')}
            </span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
