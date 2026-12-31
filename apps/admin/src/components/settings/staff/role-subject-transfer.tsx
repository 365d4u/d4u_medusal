'use client'

import * as React from 'react'
import { AlertTriangle, Building2, Search, User, Users, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAdminI18n } from '@/lib/i18n'
import {
  getInitials,
  resolveDepartmentNames,
  type StaffDepartmentNode,
  type StaffDirectoryPerson,
  type StaffEmployee,
  type StaffRoleSubject,
} from '@/lib/staff-access-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { DepartmentTree } from './department-tree'

export interface RoleSubjectTransferProps {
  departments: readonly StaffDepartmentNode[]
  departmentMap: ReadonlyMap<string, StaffDepartmentNode>
  activePeople: readonly StaffDirectoryPerson[]
  employeeByOpenId: ReadonlyMap<string, StaffEmployee>
  subjects: readonly StaffRoleSubject[]
  onChange: (next: StaffRoleSubject[]) => void
  departmentAccessEnabled: boolean
  disabled?: boolean
}

export function RoleSubjectTransfer({
  departments,
  departmentMap,
  activePeople,
  employeeByOpenId,
  subjects,
  onChange,
  departmentAccessEnabled,
  disabled = false,
}: RoleSubjectTransferProps) {
  const { t } = useAdminI18n()
  const [sourceMode, setSourceMode] = React.useState<'department' | 'person'>('department')
  const [personQuery, setPersonQuery] = React.useState('')

  const selectedDeptIds = React.useMemo(
    () => new Set(subjects.filter(s => s.type === 'department').map(s => s.id)),
    [subjects]
  )
  const selectedPersonIds = React.useMemo(
    () => new Set(subjects.filter(s => s.type === 'person').map(s => s.id)),
    [subjects]
  )

  const selectedDepartments = React.useMemo(
    () => subjects.filter(s => s.type === 'department'),
    [subjects]
  )
  const selectedPeople = React.useMemo(
    () => subjects.filter(s => s.type === 'person'),
    [subjects]
  )

  const filteredPeople = React.useMemo(() => {
    const q = personQuery.trim().toLowerCase()
    if (!q) return activePeople
    return activePeople.filter(person => {
      const deptNames = resolveDepartmentNames(person.departmentIds, departmentMap).join(' ')
      const hay = `${person.name} ${deptNames}`.toLowerCase()
      return hay.includes(q)
    })
  }, [activePeople, personQuery, departmentMap])

  const handleToggleDepartment = (deptId: string, checked: boolean) => {
    if (disabled) return
    if (checked) {
      if (selectedDeptIds.has(deptId)) return
      onChange([...subjects, { type: 'department', id: deptId }])
    } else {
      onChange(subjects.filter(s => !(s.type === 'department' && s.id === deptId)))
    }
  }

  const handleTogglePerson = (openId: string, checked: boolean) => {
    if (disabled) return
    if (checked) {
      if (selectedPersonIds.has(openId)) return
      onChange([...subjects, { type: 'person', id: openId }])
    } else {
      onChange(subjects.filter(s => !(s.type === 'person' && s.id === openId)))
    }
  }

  const handleRemoveSubject = (subj: StaffRoleSubject) => {
    if (disabled) return
    onChange(subjects.filter(s => !(s.type === subj.type && s.id === subj.id)))
  }

  const handleClearAll = () => {
    if (disabled) return
    onChange([])
  }

  return (
    <div className="space-y-3" data-testid="role-subject-transfer">
      {!departmentAccessEnabled && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
          <span>
            {t(
              '组织目录当前已过期：您仍可调整部门授权配置并保存，但部门成员继承将在目录重新同步成功后生效。',
              'Directory is currently stale: you can still edit and save department assignments, and inheritance will resume after the next successful sync.'
            )}
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* Left Shuttle Pane: Available Departments & Active People */}
        <div className="flex flex-col rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex items-center justify-between gap-2 border-b border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900">
            <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
              {t('可选授权对象', 'Available Directory')}
            </span>
            <div className="inline-flex rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
              <button
                type="button"
                onClick={() => setSourceMode('department')}
                data-testid="transfer-source-departments"
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  sourceMode === 'department'
                    ? 'bg-[#0B0B0B] text-[#FFFFFF] dark:bg-zinc-100 dark:text-zinc-950'
                    : 'text-zinc-600 hover:text-[#0B0B0B] dark:text-zinc-400'
                )}
              >
                <Building2 className="h-3 w-3" />
                {t('按部门选择', 'Departments')}
              </button>
              <button
                type="button"
                onClick={() => setSourceMode('person')}
                data-testid="transfer-source-people"
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                  sourceMode === 'person'
                    ? 'bg-[#0B0B0B] text-[#FFFFFF] dark:bg-zinc-100 dark:text-zinc-950'
                    : 'text-zinc-600 hover:text-[#0B0B0B] dark:text-zinc-400'
                )}
              >
                <Users className="h-3 w-3" />
                {t('按员工选择', 'Employees')}
              </button>
            </div>
          </div>

          <div className="p-3">
            {sourceMode === 'department' ? (
              <DepartmentTree
                mode="multi"
                departments={departments}
                selectedIds={selectedDeptIds}
                onToggle={handleToggleDepartment}
                maxHeightClass="max-h-[360px]"
                testIdPrefix="transfer-dept-tree"
              />
            ) : (
              <div className="space-y-2.5" data-testid="transfer-people-list">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" />
                  <Input
                    value={personQuery}
                    onChange={e => setPersonQuery(e.target.value)}
                    placeholder={t('按员工姓名或部门搜索...', 'Search employee name or department...')}
                    data-testid="transfer-people-search"
                    className="h-8 border-[#E5E2DC] bg-[#FFFFFF] pl-8 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                  />
                </div>

                <div className="max-h-[360px] space-y-1 overflow-y-auto pr-1">
                  {filteredPeople.length === 0 ? (
                    <div className="py-8 text-center text-xs text-zinc-500">
                      {t('未找到匹配的在职员工', 'No matching active employees')}
                    </div>
                  ) : (
                    filteredPeople.map((person, index) => {
                      const checked = selectedPersonIds.has(person.openId)
                      const deptNames = resolveDepartmentNames(
                        person.departmentIds,
                        departmentMap
                      )
                      return (
                        <label
                          key={person.openId}
                          data-testid={`transfer-person-row-${index}`}
                          data-person-name={person.name}
                          className={cn(
                            'flex items-center gap-2.5 rounded-lg border px-2.5 py-2 transition-colors',
                            disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                            checked
                              ? 'border-[#0B0B0B] bg-[#F7F6F3] dark:border-zinc-200 dark:bg-zinc-900'
                              : 'border-transparent hover:bg-[#F7F6F3]/80 dark:hover:bg-zinc-900/60'
                          )}
                        >
                          <Checkbox
                            checked={checked}
                            disabled={disabled}
                            onCheckedChange={val =>
                              handleTogglePerson(person.openId, val === true)
                            }
                            aria-label={person.name}
                          />
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[11px] font-semibold text-[#0B0B0B] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">
                            {getInitials(person.name)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-[#0B0B0B] dark:text-zinc-100">
                                {person.name}
                              </span>
                              {!person.membershipsKnown && (
                                <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                                  {t('部门待同步', 'Dept unknown')}
                                </Badge>
                              )}
                            </div>
                            <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                              {deptNames.length > 0
                                ? deptNames.join(' · ')
                                : t('未分配部门', 'No department')}
                            </div>
                          </div>
                        </label>
                      )
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Shuttle Pane: Selected Departments & People */}
        <div
          className="flex flex-col rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
          data-testid="transfer-selected-pane"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900">
            <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100 tabular-nums">
              {t(
                `已选授权对象（${selectedDepartments.length} 部门 · ${selectedPeople.length} 成员）`,
                `Selected (${selectedDepartments.length} depts · ${selectedPeople.length} people)`
              )}
            </span>
            {!disabled && subjects.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px] text-muted-foreground hover:text-red-700 dark:hover:text-red-400"
                onClick={handleClearAll}
                data-testid="transfer-clear-all"
              >
                {t('清空全部', 'Clear all')}
              </Button>
            )}
          </div>

          <div className="max-h-[416px] flex-1 space-y-4 overflow-y-auto p-3">
            {subjects.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center py-12 text-center"
                data-testid="transfer-selected-empty"
              >
                <Users className="mb-2 h-6 w-6 text-zinc-300 dark:text-zinc-700" />
                <p className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('暂未选择部门或成员', 'No departments or employees selected')}
                </p>
                <p className="mt-1 text-[11px] text-zinc-400">
                  {t(
                    '在左侧勾选部门（自动包含子部门）或具体员工',
                    'Check departments (including sub-departments) or employees on the left'
                  )}
                </p>
              </div>
            ) : (
              <>
                {selectedDepartments.length > 0 && (
                  <div className="space-y-1.5" data-testid="transfer-selected-departments">
                    <div className="text-[11px] font-medium text-zinc-500">
                      {t(
                        `已选部门（${selectedDepartments.length}）· 含所有下级子部门`,
                        `Selected Departments (${selectedDepartments.length}) · Includes sub-depts`
                      )}
                    </div>
                    <div className="space-y-1">
                      {selectedDepartments.map(subj => {
                        const dept = departmentMap.get(subj.id)
                        return (
                          <div
                            key={`dept:${subj.id}`}
                            data-testid={`selected-dept-item-${subj.id}`}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-900"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <Building2 className="h-3.5 w-3.5 shrink-0 text-[#0B0B0B] dark:text-zinc-200" />
                              <span className="truncate text-xs font-medium text-[#0B0B0B] dark:text-zinc-100">
                                {dept ? dept.name : t('已移除的部门', 'Removed Department')}
                              </span>
                              {dept ? (
                                <span className="shrink-0 text-[11px] text-zinc-500 tabular-nums">
                                  {t(
                                    `直属 ${dept.directMemberCount} / 共 ${dept.totalMemberCount} 人`,
                                    `${dept.directMemberCount} direct / ${dept.totalMemberCount} total`
                                  )}
                                </span>
                              ) : (
                                <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                                  {t('历史保留', 'Retained')}
                                </Badge>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => handleRemoveSubject(subj)}
                              aria-label={t('移除部门', 'Remove department')}
                              data-testid={`remove-selected-dept-${subj.id}`}
                              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer disabled:opacity-40"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}

                {selectedPeople.length > 0 && (
                  <div className="space-y-1.5" data-testid="transfer-selected-people">
                    <div className="text-[11px] font-medium text-zinc-500">
                      {t(
                        `已选成员（${selectedPeople.length}）`,
                        `Selected Employees (${selectedPeople.length})`
                      )}
                    </div>
                    <div className="space-y-1">
                      {selectedPeople.map((subj, idx) => {
                        const emp = employeeByOpenId.get(subj.id)
                        const displayName = emp?.name || t('已移除成员', 'Removed Staff')
                        const deptNames = emp
                          ? resolveDepartmentNames(emp.departmentIds, departmentMap)
                          : []
                        const isInactive = emp && emp.status !== 'active'
                        return (
                          <div
                            key={`person:${subj.id}`}
                            data-testid={`selected-person-item-${idx}`}
                            data-person-name={displayName}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-950"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[10px] font-semibold text-[#0B0B0B] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">
                                {emp ? getInitials(displayName) : <User className="h-3 w-3" />}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-xs font-medium text-[#0B0B0B] dark:text-zinc-100">
                                    {displayName}
                                  </span>
                                  {isInactive && (
                                    <Badge variant="destructive" className="px-1.5 py-0 text-[10px]">
                                      {emp.status === 'departed'
                                        ? t('已离职', 'Departed')
                                        : t('未在目录中', 'Unlisted')}
                                    </Badge>
                                  )}
                                </div>
                                {deptNames.length > 0 && (
                                  <div className="truncate text-[11px] text-zinc-500">
                                    {deptNames.join(' · ')}
                                  </div>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => handleRemoveSubject(subj)}
                              aria-label={t('移除成员', 'Remove employee')}
                              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer disabled:opacity-40"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
