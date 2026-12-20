'use client'

import * as React from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Minus,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import {
  getInitials,
  getPermissionLabel,
  type StaffPreview,
} from '@/lib/staff-access-api'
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

export interface ImpactPreviewDialogProps {
  open: boolean
  title: string
  description: string
  confirmLabel: string
  destructive?: boolean
  preview: StaffPreview | null
  submitting: boolean
  conflictMessage: string | null
  errorMessage: string | null
  onClose: () => void
  onConfirm: () => void
  onReloadAfterConflict: () => void
}

export function ImpactPreviewDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive = false,
  preview,
  submitting,
  conflictMessage,
  errorMessage,
  onClose,
  onConfirm,
  onReloadAfterConflict,
}: ImpactPreviewDialogProps) {
  const { locale, t } = useAdminI18n()

  const isTruncated =
    preview !== null && preview.totalAffected > preview.affected.length

  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        if (!nextOpen && !submitting) onClose()
      }}
    >
      <DialogContent
        className="max-w-2xl border-[#E5E2DC] bg-[#FFFFFF] p-0 gap-0 overflow-hidden dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="impact-preview-dialog"
      >
        <DialogHeader className="border-b border-[#E5E2DC] bg-[#F7F6F3] px-6 py-4 dark:border-zinc-800 dark:bg-zinc-900">
          <DialogTitle className="text-base font-semibold text-[#0B0B0B] dark:text-zinc-100">
            {title}
          </DialogTitle>
          <DialogDescription className="text-xs text-zinc-600 dark:text-zinc-400">
            {description}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 py-5">
          {conflictMessage && (
            <div
              className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
              data-testid="preview-conflict-alert"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                <div className="flex-1 space-y-2">
                  <div className="font-semibold">
                    {t('检测到并发变更冲突（未覆盖）', 'Concurrent Change Detected (Not Overwritten)')}
                  </div>
                  <p className="leading-relaxed">{conflictMessage}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onReloadAfterConflict}
                    data-testid="preview-conflict-reload-btn"
                    className="h-7 border-amber-400 bg-[#FFFFFF] text-xs text-amber-950 hover:bg-amber-100 dark:border-amber-700 dark:bg-zinc-950 dark:text-amber-200"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('刷新最新数据并保留草稿', 'Reload Latest Data (Keep Draft)')}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {errorMessage && !conflictMessage && (
            <div
              className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
              data-testid="preview-error-alert"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {preview && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <div
                  className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-900"
                  data-testid="preview-stat-affected"
                >
                  <div className="text-[11px] text-zinc-500">
                    {t('总影响人数', 'Total Affected')}
                  </div>
                  <div className="mt-1 text-xl font-semibold text-[#0B0B0B] tabular-nums dark:text-zinc-100">
                    {preview.totalAffected}
                  </div>
                </div>
                <div
                  className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-950"
                  data-testid="preview-stat-gained"
                >
                  <div className="text-[11px] text-zinc-500">
                    {t('净新增权限人数', 'Staff Gaining Access')}
                  </div>
                  <div
                    className={
                      preview.totalGained > 0
                        ? 'mt-1 text-xl font-semibold text-emerald-700 tabular-nums dark:text-emerald-400'
                        : 'mt-1 text-xl font-semibold text-zinc-400 tabular-nums dark:text-zinc-500'
                    }
                  >
                    {preview.totalGained > 0 ? `+${preview.totalGained}` : '0'}
                  </div>
                </div>
                <div
                  className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-950"
                  data-testid="preview-stat-lost"
                >
                  <div className="text-[11px] text-zinc-500">
                    {t('净移除权限人数', 'Staff Losing Access')}
                  </div>
                  <div
                    className={
                      preview.totalLost > 0
                        ? 'mt-1 text-xl font-semibold text-red-700 tabular-nums dark:text-red-400'
                        : 'mt-1 text-xl font-semibold text-zinc-400 tabular-nums dark:text-zinc-500'
                    }
                  >
                    {preview.totalLost > 0 ? `-${preview.totalLost}` : '0'}
                  </div>
                </div>
              </div>

              {isTruncated && (
                <div
                  className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                  data-testid="preview-truncated-notice"
                >
                  {t(
                    `本次共影响 ${preview.totalAffected} 名员工，下方清单仅展示前 ${preview.affected.length} 人明细。`,
                    `This change affects ${preview.totalAffected} employees in total; showing the first ${preview.affected.length} below.`
                  )}
                </div>
              )}

              {preview.totalAffected === 0 ? (
                <div
                  className="flex items-start gap-2.5 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                  data-testid="preview-zero-impact"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                  <div className="space-y-1">
                    <div className="font-medium text-[#0B0B0B] dark:text-zinc-100">
                      {t('无员工生效权限发生净变化', 'No net change to any employee’s effective access')}
                    </div>
                    <p className="text-zinc-600 dark:text-zinc-400">
                      {t(
                        '例如仅调整角色名称/描述、当前无成员归属该角色，或涉及权限已由其他授权渠道完全覆盖。',
                        'For example, only metadata changed, no active staff match, or permissions are already covered by another source.'
                      )}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    <span className="inline-flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5" />
                      {t('受影响员工净增减清单', 'Net Permission Changes by Employee')}
                    </span>
                    <span className="tabular-nums text-[11px]">
                      {t(
                        `展示 ${preview.affected.length} / ${preview.totalAffected} 人`,
                        `Showing ${preview.affected.length} of ${preview.totalAffected}`
                      )}
                    </span>
                  </div>

                  <div
                    className="max-h-[300px] divide-y divide-[#E5E2DC] overflow-y-auto rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950"
                    data-testid="preview-affected-list"
                  >
                    {preview.affected.map((item, idx) => {
                      const superChanged = item.superAdminBefore !== item.superAdminAfter
                      return (
                        <div
                          key={`${item.name}-${idx}`}
                          data-testid={`preview-impact-row-${idx}`}
                          data-person-name={item.name}
                          className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-start sm:justify-between"
                        >
                          <div className="flex items-center gap-2 min-w-[140px]">
                            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[10px] font-semibold text-[#0B0B0B] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">
                              {getInitials(item.name)}
                            </div>
                            <span className="text-xs font-medium text-[#0B0B0B] dark:text-zinc-100">
                              {item.name}
                            </span>
                          </div>

                          <div className="flex flex-1 flex-wrap items-center gap-1.5 sm:justify-end">
                            {superChanged && item.superAdminAfter && (
                              <Badge variant="success" className="text-[11px]">
                                <ShieldCheck className="h-3 w-3" />
                                {t('+ 授予超级管理员', '+ Super Admin')}
                              </Badge>
                            )}
                            {superChanged && !item.superAdminAfter && (
                              <Badge variant="destructive" className="text-[11px]">
                                <ShieldAlert className="h-3 w-3" />
                                {t('- 撤销超级管理员', '- Super Admin')}
                              </Badge>
                            )}
                            {item.added.map(code => (
                              <Badge
                                key={`add-${code}`}
                                variant="success"
                                className="gap-0.5 text-[11px]"
                              >
                                <Plus className="h-2.5 w-2.5" />
                                {getPermissionLabel(code, locale)}
                              </Badge>
                            ))}
                            {item.removed.map(code => (
                              <Badge
                                key={`rem-${code}`}
                                variant="destructive"
                                className="gap-0.5 text-[11px]"
                              >
                                <Minus className="h-2.5 w-2.5" />
                                {getPermissionLabel(code, locale)}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <DialogFooter className="border-t border-[#E5E2DC] bg-[#F7F6F3] px-6 py-3.5 dark:border-zinc-800 dark:bg-zinc-900">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={submitting}
            data-testid="preview-cancel-btn"
            className="border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          >
            {t('返回修改', 'Back to Edit')}
          </Button>
          <Button
            type="button"
            variant={destructive ? 'destructive' : 'default'}
            disabled={submitting || Boolean(conflictMessage) || !preview}
            onClick={onConfirm}
            data-testid="preview-confirm-btn"
            className={
              destructive
                ? undefined
                : 'bg-[#0B0B0B] text-[#FFFFFF] hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950'
            }
          >
            {submitting
              ? t('正在提交保存...', 'Saving...')
              : confirmLabel}
            {!submitting && <ArrowRight className="h-3.5 w-3.5" />}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
