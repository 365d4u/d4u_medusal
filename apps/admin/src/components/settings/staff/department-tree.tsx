'use client'

import * as React from 'react'
import { Building2, ChevronDown, ChevronRight, Folder, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAdminI18n } from '@/lib/i18n'
import {
  filterDepartmentTree,
  type StaffDepartmentNode,
} from '@/lib/staff-access-api'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'

interface DepartmentTreeBaseProps {
  departments: readonly StaffDepartmentNode[]
  searchPlaceholder?: string
  showSearch?: boolean
  maxHeightClass?: string
  testIdPrefix?: string
}

export interface DepartmentTreeSingleSelectProps extends DepartmentTreeBaseProps {
  mode: 'single'
  selectedId: string | null
  onSelect: (departmentId: string | null) => void
  allLabel?: string
  allCount?: number
}

export interface DepartmentTreeMultiSelectProps extends DepartmentTreeBaseProps {
  mode: 'multi'
  selectedIds: ReadonlySet<string>
  onToggle: (departmentId: string, checked: boolean) => void
}

export type DepartmentTreeProps =
  | DepartmentTreeSingleSelectProps
  | DepartmentTreeMultiSelectProps

function collectInitialExpanded(nodes: readonly StaffDepartmentNode[]): Set<string> {
  const set = new Set<string>()
  for (const node of nodes) {
    set.add(node.id)
    for (const child of node.children || []) {
      set.add(child.id)
    }
  }
  return set
}

export function DepartmentTree(props: DepartmentTreeProps) {
  const {
    departments,
    searchPlaceholder,
    showSearch = true,
    maxHeightClass = 'max-h-[420px]',
    testIdPrefix = 'dept-tree',
  } = props
  const { t } = useAdminI18n()
  const [query, setQuery] = React.useState('')
  const [expanded, setExpanded] = React.useState<Set<string>>(() =>
    collectInitialExpanded(departments)
  )

  // Ensure root levels expand when departments arrive for the first time
  React.useEffect(() => {
    setExpanded(prev => {
      if (prev.size > 0) return prev
      return collectInitialExpanded(departments)
    })
  }, [departments])

  const filtered = React.useMemo(
    () => filterDepartmentTree(departments, query),
    [departments, query]
  )

  const toggleExpand = (id: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const isExpanded = (id: string) => {
    if (query.trim().length > 0 && filtered.expandedIds.has(id)) return true
    return expanded.has(id)
  }

  const renderNodes = (
    nodes: readonly StaffDepartmentNode[],
    depth: number,
    visited: Set<string>
  ): React.ReactNode => {
    return nodes.map(node => {
      if (visited.has(node.id)) return null
      const nextVisited = new Set(visited)
      nextVisited.add(node.id)
      const hasChildren = Array.isArray(node.children) && node.children.length > 0
      const open = hasChildren && isExpanded(node.id)
      const paddingLeft = 8 + depth * 16

      if (props.mode === 'multi') {
        const checked = props.selectedIds.has(node.id)
        return (
          <div key={node.id}>
            <div
              className={cn(
                'group flex items-center gap-1.5 rounded-lg py-1.5 pr-2 text-xs transition-colors',
                checked
                  ? 'bg-[#F7F6F3] text-[#0B0B0B] font-medium dark:bg-zinc-900 dark:text-zinc-100'
                  : 'text-zinc-700 hover:bg-[#F7F6F3]/80 dark:text-zinc-300 dark:hover:bg-zinc-900/60'
              )}
              style={{ paddingLeft }}
              data-testid={`${testIdPrefix}-node-${node.id}`}
            >
              {hasChildren ? (
                <button
                  type="button"
                  onClick={() => toggleExpand(node.id)}
                  aria-label={open ? t('折叠部门', 'Collapse') : t('展开部门', 'Expand')}
                  data-testid={`${testIdPrefix}-toggle-${node.id}`}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  {open ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : (
                <span className="inline-block h-5 w-5 shrink-0" />
              )}

              <Checkbox
                checked={checked}
                onCheckedChange={val => props.onToggle(node.id, val === true)}
                data-testid={`${testIdPrefix}-checkbox-${node.id}`}
                aria-label={node.name}
              />

              <button
                type="button"
                onClick={() => props.onToggle(node.id, !checked)}
                className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left cursor-pointer"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {depth === 0 ? (
                    <Building2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  )}
                  <span className="truncate">{node.name}</span>
                </span>
                <span
                  className="shrink-0 rounded-full border border-[#E5E2DC] bg-[#FFFFFF] px-1.5 py-0.5 text-[10px] text-zinc-600 tabular-nums dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400"
                  title={t(
                    `直属 ${node.directMemberCount} 人 / 含子部门共 ${node.totalMemberCount} 人`,
                    `Direct: ${node.directMemberCount} / Total with sub-depts: ${node.totalMemberCount}`
                  )}
                  data-testid={`${testIdPrefix}-count-${node.id}`}
                >
                  {t(
                    `直属 ${node.directMemberCount} / 共 ${node.totalMemberCount}`,
                    `${node.directMemberCount} / ${node.totalMemberCount}`
                  )}
                </span>
              </button>
            </div>
            {open && renderNodes(node.children, depth + 1, nextVisited)}
          </div>
        )
      }

      // Single-select filter tree mode
      const isSelected = props.selectedId === node.id
      return (
        <div key={node.id}>
          <div
            className={cn(
              'flex items-center gap-1 rounded-lg py-1.5 pr-2 text-xs transition-colors',
              isSelected
                ? 'bg-[#0B0B0B] text-[#FFFFFF] font-medium dark:bg-zinc-100 dark:text-zinc-950'
                : 'text-zinc-700 hover:bg-[#F7F6F3] dark:text-zinc-300 dark:hover:bg-zinc-900'
            )}
            style={{ paddingLeft }}
            data-testid={`${testIdPrefix}-node-${node.id}`}
          >
            {hasChildren ? (
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation()
                  toggleExpand(node.id)
                }}
                aria-label={open ? t('折叠部门', 'Collapse') : t('展开部门', 'Expand')}
                data-testid={`${testIdPrefix}-toggle-${node.id}`}
                className={cn(
                  'flex h-5 w-5 shrink-0 items-center justify-center rounded cursor-pointer',
                  isSelected
                    ? 'text-zinc-300 hover:bg-zinc-800 hover:text-white dark:text-zinc-700'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                {open ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span className="inline-block h-5 w-5 shrink-0" />
            )}

            <button
              type="button"
              onClick={() => props.onSelect(node.id)}
              data-testid={`${testIdPrefix}-select-${node.id}`}
              className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left cursor-pointer"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {depth === 0 ? (
                  <Building2
                    className={cn(
                      'h-3.5 w-3.5 shrink-0',
                      isSelected ? 'text-zinc-300 dark:text-zinc-700' : 'text-zinc-500'
                    )}
                  />
                ) : (
                  <Folder
                    className={cn(
                      'h-3.5 w-3.5 shrink-0',
                      isSelected ? 'text-zinc-300 dark:text-zinc-700' : 'text-zinc-400'
                    )}
                  />
                )}
                <span className="truncate">{node.name}</span>
              </span>
              <span
                className={cn(
                  'shrink-0 text-[11px] tabular-nums',
                  isSelected
                    ? 'text-zinc-300 dark:text-zinc-700'
                    : 'text-zinc-500 dark:text-zinc-400'
                )}
                title={t(
                  `直属 ${node.directMemberCount} 人 / 含子部门共 ${node.totalMemberCount} 人`,
                  `Direct: ${node.directMemberCount} / Total: ${node.totalMemberCount}`
                )}
              >
                {node.totalMemberCount}
              </span>
            </button>
          </div>
          {open && renderNodes(node.children, depth + 1, nextVisited)}
        </div>
      )
    })
  }

  return (
    <div className="flex flex-col gap-2" data-testid={testIdPrefix}>
      {showSearch && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" />
          <Input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={
              searchPlaceholder || t('搜索部门名称...', 'Search departments...')
            }
            data-testid={`${testIdPrefix}-search`}
            className="h-8 border-[#E5E2DC] bg-[#FFFFFF] pl-8 text-xs dark:border-zinc-800 dark:bg-zinc-950"
          />
        </div>
      )}

      <div className={cn('overflow-y-auto space-y-0.5 pr-1', maxHeightClass)}>
        {props.mode === 'single' && !query.trim() && (
          <button
            type="button"
            onClick={() => props.onSelect(null)}
            data-testid={`${testIdPrefix}-select-all`}
            className={cn(
              'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer',
              props.selectedId === null
                ? 'bg-[#0B0B0B] text-[#FFFFFF] font-medium dark:bg-zinc-100 dark:text-zinc-950'
                : 'text-zinc-700 hover:bg-[#F7F6F3] dark:text-zinc-300 dark:hover:bg-zinc-900'
            )}
          >
            <span className="truncate">{props.allLabel || t('全部成员', 'All Staff')}</span>
            {typeof props.allCount === 'number' && (
              <span
                className={cn(
                  'text-[11px] tabular-nums',
                  props.selectedId === null
                    ? 'text-zinc-300 dark:text-zinc-700'
                    : 'text-zinc-500'
                )}
              >
                {props.allCount}
              </span>
            )}
          </button>
        )}

        {filtered.nodes.length === 0 ? (
          <div className="py-6 text-center text-xs text-zinc-500">
            {query.trim()
              ? t('未找到匹配的部门', 'No matching departments')
              : t('暂无组织部门数据', 'No departments available')}
          </div>
        ) : (
          renderNodes(filtered.nodes, 0, new Set<string>())
        )}
      </div>
    </div>
  )
}
