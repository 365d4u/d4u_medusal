'use client'

import * as React from 'react'
import { Info, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAdminI18n } from '@/lib/i18n'
import {
  getPermissionDescription,
  getPermissionLabel,
  groupPermissionCodes,
  type StaffPermission,
} from '@/lib/staff-access-api'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'

export interface PermissionMatrixProps {
  permissionCodes: readonly StaffPermission[]
  selected: readonly StaffPermission[]
  onChange: (next: StaffPermission[]) => void
  /** When true, existing checked permissions can still be unchecked, but new ones cannot be added (for departed/unlisted staff). */
  removeOnly?: boolean
  disabled?: boolean
  testIdPrefix?: string
}

export function PermissionMatrix({
  permissionCodes,
  selected,
  onChange,
  removeOnly = false,
  disabled = false,
  testIdPrefix = 'perm-matrix',
}: PermissionMatrixProps) {
  const { locale, t } = useAdminI18n()
  const [query, setQuery] = React.useState('')

  const selectedSet = React.useMemo(() => new Set<StaffPermission>(selected), [selected])
  const groups = React.useMemo(() => groupPermissionCodes(permissionCodes), [permissionCodes])

  const filteredGroups = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return groups
    return groups
      .map(group => ({
        ...group,
        items: group.items.filter(item => {
          const hay = `${item.zh} ${item.en} ${item.zhDesc} ${item.enDesc}`.toLowerCase()
          return hay.includes(q)
        }),
      }))
      .filter(group => group.items.length > 0)
  }, [groups, query])

  const toggleCode = (code: StaffPermission, checked: boolean) => {
    if (disabled) return
    if (checked && removeOnly) return
    if (checked) {
      onChange([...new Set([...selected, code])])
    } else {
      onChange(selected.filter(item => item !== code))
    }
  }

  const toggleGroup = (codes: StaffPermission[], selectAll: boolean) => {
    if (disabled) return
    if (selectAll && removeOnly) return
    if (selectAll) {
      onChange([...new Set([...selected, ...codes])])
    } else {
      const toRemove = new Set<StaffPermission>(codes)
      onChange(selected.filter(item => !toRemove.has(item)))
    }
  }

  const needsInvoicesPageHint =
    selectedSet.has('create_invoices') && !selectedSet.has('invoices')
  const needsProductsPageHint =
    selectedSet.has('products-publish') && !selectedSet.has('products')

  return (
    <div className="space-y-4" data-testid={testIdPrefix}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" />
          <Input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('筛选权限项...', 'Filter permissions...')}
            data-testid={`${testIdPrefix}-search`}
            className="h-8 border-[#E5E2DC] bg-[#FFFFFF] pl-8 text-xs dark:border-zinc-800 dark:bg-zinc-950"
          />
        </div>
        <div className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400 tabular-nums">
          <span>
            {t(
              `已选 ${selected.length} / ${permissionCodes.length} 项权限`,
              `${selected.length} / ${permissionCodes.length} selected`
            )}
          </span>
          {!disabled && !removeOnly && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => onChange([...permissionCodes])}
              data-testid={`${testIdPrefix}-select-all`}
            >
              {t('全选', 'Select all')}
            </Button>
          )}
          {!disabled && selected.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-zinc-600"
              onClick={() => onChange([])}
              data-testid={`${testIdPrefix}-clear-all`}
            >
              {t('清空', 'Clear')}
            </Button>
          )}
        </div>
      </div>

      {needsInvoicesPageHint && (
        <div
          className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          data-testid={`${testIdPrefix}-invoice-hint`}
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>
            {t(
              '提示：「开具发票」操作需要同时拥有「账单与发票」页面访问权限才能在界面中使用。',
              'Tip: "Create Invoices" also requires the "Invoices & Billing" page permission to use in the console.'
            )}
          </span>
        </div>
      )}

      {needsProductsPageHint && (
        <div
          className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          data-testid={`${testIdPrefix}-products-publish-hint`}
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>
            {t(
              '提示：「商品上架/下架」操作在运营台商品页中使用，通常需要同时拥有「商品与分类」页面访问权限。',
              'Tip: "Product Publish / Unpublish" is used on the Products page and typically requires the "Products & Categories" page permission.'
            )}
          </span>
        </div>
      )}

      {filteredGroups.length === 0 ? (
        <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] py-8 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
          {t('未找到匹配的权限项', 'No matching permissions')}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredGroups.map(group => {
            const groupCodes = group.items.map(i => i.code)
            const selectedInGroup = groupCodes.filter(c => selectedSet.has(c)).length
            const allInGroupSelected = selectedInGroup === groupCodes.length

            return (
              <div
                key={group.key}
                className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
                data-testid={`${testIdPrefix}-group-${group.key}`}
              >
                <div className="flex items-center justify-between gap-2 border-b border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2 dark:border-zinc-800 dark:bg-zinc-900">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                      {locale === 'en' ? group.en : group.zh}
                    </span>
                    <span className="text-[11px] text-zinc-500 tabular-nums">
                      {selectedInGroup}/{groupCodes.length}
                    </span>
                  </div>
                  {!disabled && (
                    <div className="flex items-center gap-1">
                      {!removeOnly && !allInGroupSelected && (
                        <button
                          type="button"
                          onClick={() => toggleGroup(groupCodes, true)}
                          className="rounded px-1.5 py-0.5 text-[11px] font-medium text-[#0B0B0B] hover:bg-[#E5E2DC]/70 cursor-pointer dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          {t('全选本组', 'Select group')}
                        </button>
                      )}
                      {selectedInGroup > 0 && (
                        <button
                          type="button"
                          onClick={() => toggleGroup(groupCodes, false)}
                          className="rounded px-1.5 py-0.5 text-[11px] text-zinc-600 hover:bg-[#E5E2DC]/70 cursor-pointer dark:text-zinc-400 dark:hover:bg-zinc-800"
                        >
                          {t('清空本组', 'Clear')}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-2">
                  {group.items.map(item => {
                    const checked = selectedSet.has(item.code)
                    const itemDisabled = disabled || (removeOnly && !checked)
                    return (
                      <label
                        key={item.code}
                        className={cn(
                          'flex items-start gap-2.5 rounded-lg border p-2.5 transition-colors',
                          itemDisabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                          checked
                            ? 'border-[#0B0B0B] bg-[#F7F6F3] dark:border-zinc-200 dark:bg-zinc-900'
                            : 'border-[#E5E2DC] bg-[#FFFFFF] hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-950'
                        )}
                      >
                        <Checkbox
                          checked={checked}
                          disabled={itemDisabled}
                          onCheckedChange={val => toggleCode(item.code, val === true)}
                          data-testid={`${testIdPrefix}-checkbox-${item.code}`}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-[#0B0B0B] dark:text-zinc-100">
                            {getPermissionLabel(item.code, locale)}
                          </div>
                          <div className="mt-0.5 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                            {getPermissionDescription(item.code, locale)}
                          </div>
                        </div>
                      </label>
                    )
                  })}
                </div>

                {(group.zhHint || group.enHint) && (
                  <div className="border-t border-[#E5E2DC] px-3.5 py-2 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    {locale === 'en' ? group.enHint : group.zhHint}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
