'use client'

import * as React from 'react'
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Eye,
  KeyRound,
  LogOut,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserX,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  employeeMatchesDepartment,
  formatPermissionSourceBadge,
  getEmployeeInheritedRoles,
  getInitials,
  getPermissionLabel,
  isEmployeeDraftDirty,
  mergeEmployeeDraftOnRefresh,
  resolveDepartmentNames,
  validateEmployeeDraft,
  type MergeFieldConflict,
  type StaffDepartmentNode,
  type StaffEmployee,
  type StaffEmployeeDetail,
  type StaffEmployeeInput,
  type StaffEmployeeStatus,
  type StaffPermission,
  type StaffRole,
} from '@/lib/staff-access-api'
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DepartmentTree } from './department-tree'
import { PermissionMatrix } from './permission-matrix'

export interface EmployeePermissionsTabProps {
  departments: readonly StaffDepartmentNode[]
  departmentMap: ReadonlyMap<string, StaffDepartmentNode>
  roles: readonly StaffRole[]
  roleNameById: ReadonlyMap<string, string>
  permissionCodes: readonly StaffPermission[]
  employees: readonly StaffEmployee[]
  selfUserId: string
  departmentAccessEnabled: boolean
  previewing: boolean
  revoking: boolean
  mutationsPaused?: boolean
  conflictBanner: string | null
  onReloadWorkspace: () => void
  onLoadEmployeeDetail: (openId: string) => Promise<StaffEmployeeDetail | null>
  onRequestSaveEmployee: (params: {
    employee: StaffEmployee
    draft: StaffEmployeeInput
  }) => void
  onRevokeEmployee: (employee: StaffEmployee) => Promise<boolean>
  onDirtyChange?: (dirty: boolean) => void
  /** Incremented ONLY when an employee save succeeds (invalidates pre-save in-flight detail requests). */
  employeeSaveVersion: number
  refreshMergeNonce: number
}

function employeeToDraft(emp: StaffEmployee): StaffEmployeeInput {
  return {
    roleIds: [...emp.roleIds],
    directGrant: {
      isSuperAdmin: emp.directGrant.isSuperAdmin === true,
      permissions: [...emp.directGrant.permissions],
    },
  }
}

type StatusFilter = 'all' | StaffEmployeeStatus

export function EmployeePermissionsTab({
  departments,
  departmentMap,
  roles,
  roleNameById,
  permissionCodes,
  employees,
  selfUserId,
  departmentAccessEnabled,
  previewing,
  revoking,
  mutationsPaused = false,
  conflictBanner,
  onReloadWorkspace,
  onLoadEmployeeDetail,
  onRequestSaveEmployee,
  onRevokeEmployee,
  onDirtyChange,
  employeeSaveVersion,
  refreshMergeNonce,
}: EmployeePermissionsTabProps) {
  const { locale, t } = useAdminI18n()
  const [selectedDeptId, setSelectedDeptId] = React.useState<string | null>(null)
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all')
  const [searchQuery, setSearchQuery] = React.useState('')

  // Drawer state (openId strictly internal in React state, never rendered into DOM text)
  const [drawerOpen, setDrawerOpen] = React.useState(false)
  const [activeOpenId, setActiveOpenId] = React.useState<string | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const [detailOverride, setDetailOverride] = React.useState<StaffEmployee | null>(null)
  const [baseline, setBaseline] = React.useState<StaffEmployeeInput | null>(null)
  const [draft, setDraft] = React.useState<StaffEmployeeInput | null>(null)
  const [drawerTab, setDrawerTab] = React.useState<'roles' | 'direct' | 'effective'>('roles')
  const [validationError, setValidationError] = React.useState<string | null>(null)
  const [mergeNotice, setMergeNotice] = React.useState<string | null>(null)
  const [fieldConflicts, setFieldConflicts] = React.useState<MergeFieldConflict[]>([])
  const [revokeDialogOpen, setRevokeDialogOpen] = React.useState(false)

  // P1-1 & P3 synchronous guards
  const detailReqSeqRef = React.useRef(0)
  const activeOpenIdRef = React.useRef<string | null>(null)
  const drawerOpenRef = React.useRef(false)
  const baselineRef = React.useRef<StaffEmployeeInput | null>(null)
  const draftRef = React.useRef<StaffEmployeeInput | null>(null)
  const fieldConflictsRef = React.useRef<MergeFieldConflict[]>([])
  fieldConflictsRef.current = fieldConflicts
  const revokingLocalRef = React.useRef(false)

  const setBaselineSynced = React.useCallback((next: StaffEmployeeInput | null) => {
    baselineRef.current = next
    setBaseline(next)
  }, [])

  const setDraftSynced = React.useCallback(
    (
      updater:
        | StaffEmployeeInput
        | null
        | ((prev: StaffEmployeeInput | null) => StaffEmployeeInput | null)
    ) => {
      if (typeof updater === 'function') {
        const next = updater(draftRef.current)
        draftRef.current = next
        setDraft(next)
      } else {
        draftRef.current = updater
        setDraft(updater)
      }
    },
    []
  )

  const selectedEmployee = React.useMemo(() => {
    if (!activeOpenId) return null
    if (detailOverride && detailOverride.openId === activeOpenId) return detailOverride
    return employees.find(e => e.openId === activeOpenId) || null
  }, [activeOpenId, detailOverride, employees])

  // Helper: apply a fresh remote StaffEmployee for the currently open employee via 3-way merge
  const reconcileWithRemoteEmployee = React.useCallback(
    (fresh: StaffEmployee, options: { announceIfCleanMerge?: boolean } = {}) => {
      setDetailOverride(fresh)
      const remoteSnap = employeeToDraft(fresh)
      const currentBase = baselineRef.current
      const currentDraft = draftRef.current
      const existingConflicts = fieldConflictsRef.current

      if (
        (!currentBase || !currentDraft || !isEmployeeDraftDirty(currentDraft, currentBase)) &&
        existingConflicts.length === 0
      ) {
        setBaselineSynced(remoteSnap)
        setDraftSynced(remoteSnap)
        setFieldConflicts([])
        if (options.announceIfCleanMerge) {
          setMergeNotice(null)
        }
        return
      }

      const merged = mergeEmployeeDraftOnRefresh({
        baseline: currentBase || remoteSnap,
        draft: currentDraft || remoteSnap,
        remote: remoteSnap,
        existingConflicts,
        locale,
      })
      setBaselineSynced(merged.newBaseline)
      setDraftSynced(merged.merged)
      setFieldConflicts(merged.conflicts)
      if (merged.conflicts.length > 0) {
        setMergeNotice(null)
      } else if (merged.remoteChanges.length > 0) {
        setMergeNotice(
          locale === 'en'
            ? `Merged server updates (${merged.remoteChanges.join('; ')}) with your local edits. Review and preview again.`
            : `已按字段增量合并服务端最新变更（${merged.remoteChanges.join('；')}），您的本地修改已保留。请核对后重新预览保存。`
        )
      }
    },
    [locale, setBaselineSynced, setDraftSynced]
  )

  // P1-1 & P2-1: Sync baseline & draft cleanly after a confirmed employee save AND invalidate all pre-save in-flight detail requests!
  const prevEmpSaveVersionRef = React.useRef(employeeSaveVersion)
  React.useEffect(() => {
    if (employeeSaveVersion === prevEmpSaveVersionRef.current) return
    prevEmpSaveVersionRef.current = employeeSaveVersion
    ++detailReqSeqRef.current
    setDetailLoading(false)
    if (!activeOpenIdRef.current) return
    const updated = employees.find(e => e.openId === activeOpenIdRef.current)
    if (updated) {
      const snap = employeeToDraft(updated)
      setDetailOverride(updated)
      setBaselineSynced(snap)
      setDraftSynced(snap)
      setValidationError(null)
      setMergeNotice(null)
      setFieldConflicts([])
    }
  }, [employeeSaveVersion, employees, setBaselineSynced, setDraftSynced])

  // P1-2: Baseline-aware 3-way merge when workspace refreshes (409 reload / manual sync / refresh button)
  const prevRefreshNonceRef = React.useRef(refreshMergeNonce)
  React.useEffect(() => {
    if (refreshMergeNonce === prevRefreshNonceRef.current) return
    prevRefreshNonceRef.current = refreshMergeNonce
    if (!drawerOpenRef.current || !activeOpenIdRef.current) return

    const targetOpenId = activeOpenIdRef.current
    const fromList = employees.find(e => e.openId === targetOpenId)
    if (fromList) {
      reconcileWithRemoteEmployee(fromList, { announceIfCleanMerge: true })
    }

    // Also pull latest detail endpoint guarded by sequence + identity + revision
    const seq = ++detailReqSeqRef.current
    setDetailLoading(true)
    void onLoadEmployeeDetail(targetOpenId)
      .then(detail => {
        if (
          seq !== detailReqSeqRef.current ||
          !drawerOpenRef.current ||
          activeOpenIdRef.current !== targetOpenId
        ) {
          return
        }
        if (detail?.employee && detail.employee.openId === targetOpenId) {
          reconcileWithRemoteEmployee(detail.employee)
        }
      })
      .finally(() => {
        if (seq === detailReqSeqRef.current) {
          setDetailLoading(false)
        }
      })
  }, [refreshMergeNonce, employees, onLoadEmployeeDetail, reconcileWithRemoteEmployee])

  const countsByStatus = React.useMemo(() => {
    let active = 0
    let departed = 0
    let unlisted = 0
    for (const emp of employees) {
      if (emp.status === 'active') active++
      else if (emp.status === 'departed') departed++
      else unlisted++
    }
    return { all: employees.length, active, departed, unlisted }
  }, [employees])

  const filteredEmployees = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return employees.filter(emp => {
      if (statusFilter !== 'all' && emp.status !== statusFilter) return false
      if (!employeeMatchesDepartment(emp, selectedDeptId)) return false
      if (q) {
        const deptNames = resolveDepartmentNames(emp.departmentIds, departmentMap).join(' ')
        const roleNames = emp.roleIds.map(id => roleNameById.get(id) || '').join(' ')
        const hay = `${emp.name} ${deptNames} ${roleNames}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [employees, statusFilter, selectedDeptId, searchQuery, departmentMap, roleNameById])

  // P1-1: Monotonic sequence + openId identity guard; preserves in-flight user edits via 3-way merge
  const openEmployeeDrawer = async (emp: StaffEmployee) => {
    const seq = ++detailReqSeqRef.current
    const targetOpenId = emp.openId
    activeOpenIdRef.current = targetOpenId
    drawerOpenRef.current = true

    const initialSnap = employeeToDraft(emp)
    setActiveOpenId(targetOpenId)
    setDetailOverride(emp)
    setBaselineSynced(initialSnap)
    setDraftSynced(initialSnap)
    setDrawerTab('roles')
    setValidationError(null)
    setMergeNotice(null)
    setFieldConflicts([])
    setDrawerOpen(true)
    setDetailLoading(true)

    try {
      const detail = await onLoadEmployeeDetail(targetOpenId)
      if (
        seq !== detailReqSeqRef.current ||
        !drawerOpenRef.current ||
        activeOpenIdRef.current !== targetOpenId
      ) {
        return
      }
      if (detail?.employee && detail.employee.openId === targetOpenId) {
        reconcileWithRemoteEmployee(detail.employee)
      }
    } finally {
      if (seq === detailReqSeqRef.current) {
        setDetailLoading(false)
      }
    }
  }

  const closeEmployeeDrawer = () => {
    ++detailReqSeqRef.current
    drawerOpenRef.current = false
    activeOpenIdRef.current = null
    setDrawerOpen(false)
    setDetailLoading(false)
    setMergeNotice(null)
    setFieldConflicts([])
    setValidationError(null)
  }

  const isSelf = Boolean(
    selectedEmployee && selfUserId && selectedEmployee.userId === selfUserId
  )
  const isInactive = Boolean(selectedEmployee && selectedEmployee.status !== 'active')

  const inheritedRoles = React.useMemo(() => {
    if (!selectedEmployee) return []
    return getEmployeeInheritedRoles({
      employee: selectedEmployee,
      roles,
      departmentMap,
      departmentAccessEnabled,
    })
  }, [selectedEmployee, roles, departmentMap, departmentAccessEnabled])

  const dirty = React.useMemo(() => {
    if (!drawerOpen || !baseline || !draft) return false
    return isEmployeeDraftDirty(draft, baseline)
  }, [drawerOpen, baseline, draft])

  React.useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  const handleTogglePersonalRole = (roleId: string, checked: boolean) => {
    if (!draftRef.current || previewing) return
    if (checked && isInactive) return
    setValidationError(null)
    setDraftSynced(prev => {
      if (!prev) return prev
      const roleIds = checked
        ? [...new Set([...prev.roleIds, roleId])]
        : prev.roleIds.filter(id => id !== roleId)
      return { ...prev, roleIds }
    })
  }

  const handleToggleSuperAdmin = (checked: boolean) => {
    if (!draftRef.current || previewing) return
    if (isSelf && !checked) return
    if (isInactive && checked) return
    setValidationError(null)
    setDraftSynced(prev =>
      prev
        ? {
            ...prev,
            directGrant: { ...prev.directGrant, isSuperAdmin: checked },
          }
        : prev
    )
  }

  const handleClearAllAccess = () => {
    if (!draftRef.current || previewing || isSelf) return
    setValidationError(null)
    setFieldConflicts([])
    setDraftSynced({
      roleIds: [],
      directGrant: { isSuperAdmin: false, permissions: [] },
    })
  }

  const handleResetDraft = () => {
    if (selectedEmployee) {
      const snap = employeeToDraft(selectedEmployee)
      setBaselineSynced(snap)
      setDraftSynced(snap)
    } else if (baselineRef.current) {
      setDraftSynced({
        roleIds: [...baselineRef.current.roleIds],
        directGrant: {
          isSuperAdmin: baselineRef.current.directGrant.isSuperAdmin,
          permissions: [...baselineRef.current.directGrant.permissions],
        },
      })
    }
    setValidationError(null)
    setMergeNotice(null)
    setFieldConflicts([])
  }

  const handleResolveConflict = (field: MergeFieldConflict['field'], choice: 'local' | 'remote') => {
    const conflict = fieldConflicts.find(c => c.field === field)
    if (!conflict) return
    if (field === 'isSuperAdmin' && typeof conflict.remoteValue === 'boolean') {
      const remoteVal = conflict.remoteValue
      setBaselineSynced(
        baselineRef.current
          ? {
              ...baselineRef.current,
              directGrant: { ...baselineRef.current.directGrant, isSuperAdmin: remoteVal },
            }
          : null
      )
      if (choice === 'remote') {
        setDraftSynced(prev =>
          prev
            ? {
                ...prev,
                directGrant: { ...prev.directGrant, isSuperAdmin: remoteVal },
              }
            : prev
        )
      }
    }
    setFieldConflicts(prev => prev.filter(c => c.field !== field))
  }

  const handlePreviewAndSave = () => {
    if (!selectedEmployee || !draft || fieldConflicts.length > 0 || mutationsPaused) return
    const err = validateEmployeeDraft({
      employee: selectedEmployee,
      draft,
      selfUserId,
      locale,
    })
    if (err) {
      setValidationError(err)
      return
    }
    setValidationError(null)
    onRequestSaveEmployee({ employee: selectedEmployee, draft })
  }

  // P3: Synchronous ref lock prevents duplicate revoke POST on same-tick double click
  const handleConfirmRevoke = async () => {
    if (!selectedEmployee || revokingLocalRef.current) return
    revokingLocalRef.current = true
    try {
      const ok = await onRevokeEmployee(selectedEmployee)
      if (ok) {
        setRevokeDialogOpen(false)
      }
    } finally {
      revokingLocalRef.current = false
    }
  }

  const renderStatusBadge = (status: StaffEmployeeStatus) => {
    if (status === 'active') {
      return <Badge variant="success">{t('在职', 'Active')}</Badge>
    }
    if (status === 'departed') {
      return <Badge variant="destructive">{t('已离职', 'Departed')}</Badge>
    }
    return <Badge variant="warning">{t('未在目录中', 'Unlisted')}</Badge>
  }

  return (
    <div
      className="grid grid-cols-1 gap-4 lg:grid-cols-[248px_minmax(0,1fr)]"
      data-testid="employee-permissions-tab"
    >
      {/* Left Rail: Department Tree Filter */}
      <aside className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-3 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="mb-2.5 flex items-center gap-2 px-1">
          <Building2 className="h-4 w-4 text-[#0B0B0B] dark:text-zinc-200" />
          <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
            {t('按部门筛选', 'Filter by Department')}
          </span>
        </div>
        <DepartmentTree
          mode="single"
          departments={departments}
          selectedId={selectedDeptId}
          onSelect={setSelectedDeptId}
          allLabel={t('全部成员', 'All Employees')}
          allCount={employees.length}
          maxHeightClass="max-h-[520px]"
          testIdPrefix="emp-dept-filter"
        />
      </aside>

      {/* Right Main Area: Unified Employee Directory Table */}
      <section className="flex flex-col rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-col gap-3 border-b border-[#E5E2DC] p-4 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800">
          <div className="relative flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" />
            <Input
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={t('按员工姓名、部门或角色搜索...', 'Search by name, department, or role...')}
              data-testid="employee-search-input"
              className="h-8 border-[#E5E2DC] bg-[#FFFFFF] pl-8 text-xs dark:border-zinc-800 dark:bg-zinc-950"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5" data-testid="employee-status-filters">
            {(
              [
                ['all', t('全部', 'All'), countsByStatus.all],
                ['active', t('在职', 'Active'), countsByStatus.active],
                ['departed', t('已离职', 'Departed'), countsByStatus.departed],
                ['unlisted', t('未在目录中', 'Unlisted'), countsByStatus.unlisted],
              ] as Array<[StatusFilter, string, number]>
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                data-testid={`employee-status-filter-${key}`}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer tabular-nums',
                  statusFilter === key
                    ? 'border-[#0B0B0B] bg-[#0B0B0B] text-[#FFFFFF] dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                    : 'border-[#E5E2DC] bg-[#F7F6F3] text-zinc-700 hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300'
                )}
              >
                <span>{label}</span>
                <span className="opacity-75">{count}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <Table data-testid="employee-table">
            <TableHeader>
              <TableRow className="bg-[#F7F6F3] hover:bg-[#F7F6F3] dark:bg-zinc-900 dark:hover:bg-zinc-900">
                <TableHead className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-200">
                  {t('员工', 'Employee')}
                </TableHead>
                <TableHead className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-200">
                  {t('所属部门', 'Department')}
                </TableHead>
                <TableHead className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-200">
                  {t('激活与登录状态', 'Activation & Login')}
                </TableHead>
                <TableHead className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-200">
                  {t('角色与生效权限', 'Roles & Effective Access')}
                </TableHead>
                <TableHead className="text-right text-xs font-semibold text-[#0B0B0B] dark:text-zinc-200">
                  {t('操作', 'Action')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredEmployees.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-12 text-center text-xs text-zinc-500">
                    {t('当前筛选条件下暂无员工记录', 'No employees match the current filters')}
                  </TableCell>
                </TableRow>
              ) : (
                filteredEmployees.map((emp, idx) => {
                  const deptNames = resolveDepartmentNames(emp.departmentIds, departmentMap)
                  const empIsSelf = Boolean(selfUserId && emp.userId === selfUserId)
                  const personalRoleNames = emp.roleIds
                    .map(id => roleNameById.get(id))
                    .filter((n): n is string => Boolean(n))
                  const isActivated = Boolean(emp.userId || emp.lastLoginAt)

                  return (
                    <TableRow
                      key={emp.openId}
                      data-testid={`employee-row-${idx}`}
                      data-employee-name={emp.name}
                      onClick={() => void openEmployeeDrawer(emp)}
                      className="cursor-pointer transition-colors hover:bg-[#F7F6F3]/80 dark:hover:bg-zinc-900/60"
                    >
                      <TableCell>
                        <div className="flex items-center gap-2.5">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-xs font-semibold text-[#0B0B0B] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">
                            {getInitials(emp.name)}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                                {emp.name}
                              </span>
                              {renderStatusBadge(emp.status)}
                              {empIsSelf && (
                                <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                  {t('当前账号', 'You')}
                                </Badge>
                              )}
                            </div>
                          </div>
                        </div>
                      </TableCell>

                      <TableCell>
                        {!emp.membershipsKnown ? (
                          <Badge variant="warning" className="text-[11px]">
                            {t('部门归属待同步', 'Dept Pending')}
                          </Badge>
                        ) : deptNames.length > 0 ? (
                          <div className="flex flex-wrap gap-1 max-w-[220px]">
                            {deptNames.slice(0, 2).map(name => (
                              <span
                                key={name}
                                className="inline-flex items-center rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-1.5 py-0.5 text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                              >
                                {name}
                              </span>
                            ))}
                            {deptNames.length > 2 && (
                              <span className="text-[11px] text-zinc-500">
                                +{deptNames.length - 2}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-zinc-400">
                            {t('未分配部门', 'Unassigned')}
                          </span>
                        )}
                      </TableCell>

                      <TableCell>
                        {isActivated ? (
                          <div className="space-y-0.5">
                            <div className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                              <UserCheck className="h-3.5 w-3.5" />
                              {t('已激活', 'Activated')}
                            </div>
                            {emp.lastLoginAt && (
                              <div className="text-[11px] text-zinc-500 tabular-nums">
                                {formatDateTime(emp.lastLoginAt)}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-zinc-400">
                            {t('尚未登录', 'Not logged in')}
                          </span>
                        )}
                      </TableCell>

                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1">
                          {emp.effective.isSuperAdmin ? (
                            <Badge variant="default" className="bg-[#0B0B0B] text-[#FFFFFF] dark:bg-zinc-100 dark:text-zinc-950">
                              <ShieldCheck className="h-3 w-3" />
                              {t('超级管理员', 'Super Admin')}
                            </Badge>
                          ) : !emp.effective.enabled ? (
                            <Badge variant="muted">
                              <UserX className="h-3 w-3" />
                              {t('无访问权限', 'No Access')}
                            </Badge>
                          ) : (
                            <Badge variant="success" className="tabular-nums">
                              {t(
                                `${emp.effective.permissions.length} 项生效权限`,
                                `${emp.effective.permissions.length} active perms`
                              )}
                            </Badge>
                          )}

                          {personalRoleNames.slice(0, 2).map(roleName => (
                            <Badge key={roleName} variant="outline" className="text-[11px]">
                              {roleName}
                            </Badge>
                          ))}
                          {personalRoleNames.length > 2 && (
                            <span className="text-[11px] text-zinc-500">
                              +{personalRoleNames.length - 2}
                            </span>
                          )}
                        </div>
                      </TableCell>

                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={e => {
                            e.stopPropagation()
                            void openEmployeeDrawer(emp)
                          }}
                          data-testid={`employee-manage-btn-${idx}`}
                          className="h-7 border-[#E5E2DC] bg-[#FFFFFF] px-2.5 text-xs text-[#0B0B0B] hover:bg-[#F7F6F3] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                        >
                          {t('管理权限', 'Manage')}
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      {/* Right Sheet Drawer: Selected Employee 3-Tab Workspace */}
      <Sheet
        open={drawerOpen}
        onOpenChange={nextOpen => {
          if (!nextOpen && !previewing && !revoking) {
            closeEmployeeDrawer()
          }
        }}
      >
        <SheetContent
          side="right"
          className="w-full sm:max-w-2xl border-[#E5E2DC] bg-[#FFFFFF] p-0 dark:border-zinc-800 dark:bg-zinc-950"
          data-testid="employee-detail-sheet"
        >
          {selectedEmployee && draft && (
            <>
              <SheetHeader className="border-b border-[#E5E2DC] bg-[#F7F6F3] px-6 py-4 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between pr-6">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#FFFFFF] text-sm font-semibold text-[#0B0B0B] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">
                      {getInitials(selectedEmployee.name)}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <SheetTitle className="text-base font-semibold text-[#0B0B0B] dark:text-zinc-100">
                          {selectedEmployee.name}
                        </SheetTitle>
                        {renderStatusBadge(selectedEmployee.status)}
                        {isSelf && (
                          <Badge variant="outline" className="text-[10px]">
                            {t('当前登录账号', 'Current Account')}
                          </Badge>
                        )}
                      </div>
                      <SheetDescription className="text-xs text-zinc-600 dark:text-zinc-400">
                        {selectedEmployee.membershipsKnown
                          ? resolveDepartmentNames(
                              selectedEmployee.departmentIds,
                              departmentMap
                            ).join(' · ') || t('未分配部门', 'No department assigned')
                          : t('部门归属待目录同步确认', 'Department membership pending sync')}
                        {' · '}
                        {selectedEmployee.lastLoginAt
                          ? t(
                              `上次登录：${formatDateTime(selectedEmployee.lastLoginAt)}`,
                              `Last login: ${formatDateTime(selectedEmployee.lastLoginAt)}`
                            )
                          : t('尚未登录运营台', 'Never signed in')}
                      </SheetDescription>
                    </div>
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={revoking || previewing}
                    onClick={() => setRevokeDialogOpen(true)}
                    data-testid="employee-revoke-sessions-btn"
                    className="h-8 shrink-0 border-red-200 bg-background text-xs text-red-700 hover:bg-red-50 hover:text-red-800 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60 dark:hover:text-red-200"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    {t('强制退出该员工会话', 'Force Sign Out')}
                  </Button>
                </div>
              </SheetHeader>

              <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
                {detailLoading && (
                  <div className="text-xs text-zinc-500" data-testid="employee-detail-loading">
                    {t('正在核对最新权限详情...', 'Refreshing latest access details...')}
                  </div>
                )}

                {conflictBanner && (
                  <div
                    className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between"
                    data-testid="employee-conflict-banner"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                      <span>{conflictBanner}</span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={onReloadWorkspace}
                      className="h-7 shrink-0 border-amber-400 bg-background text-xs text-amber-950 dark:border-amber-700 dark:text-amber-200"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {t('刷新并合并最新数据', 'Refresh & Merge')}
                    </Button>
                  </div>
                )}

                {fieldConflicts.length > 0 && (
                  <div
                    className="space-y-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-950 dark:border-red-800/70 dark:bg-red-950/50 dark:text-red-200"
                    data-testid="employee-merge-conflicts"
                  >
                    <div className="flex items-center gap-2 font-semibold">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-red-700 dark:text-red-400" />
                      {t(
                        '检测到同项重叠冲突，请确认后再预览保存：',
                        'Conflicting concurrent edits detected. Resolve before previewing:'
                      )}
                    </div>
                    {fieldConflicts.map(conflict => (
                      <div
                        key={conflict.field}
                        data-testid={`employee-field-conflict-${conflict.field}`}
                        className="rounded-lg border border-red-200 bg-card p-2.5 space-y-2 dark:border-red-800/70"
                      >
                        <div className="font-semibold text-foreground">{conflict.label}</div>
                        <div className="grid grid-cols-2 gap-2 text-[11px]">
                          <div className="rounded border border-border bg-muted p-2">
                            <div className="text-muted-foreground">{t('您的修改：', 'Your edit:')}</div>
                            <div className="mt-0.5 font-medium text-foreground">
                              {conflict.localDisplay}
                            </div>
                          </div>
                          <div className="rounded border border-border bg-muted p-2">
                            <div className="text-muted-foreground">{t('远端最新：', 'Server latest:')}</div>
                            <div className="mt-0.5 font-medium text-foreground">
                              {conflict.remoteDisplay}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => handleResolveConflict(conflict.field, 'remote')}
                            data-testid={`employee-conflict-use-remote-${conflict.field}`}
                            className="h-7 border-border bg-background text-[11px]"
                          >
                            {t('采用远端最新', 'Use Server Value')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => handleResolveConflict(conflict.field, 'local')}
                            data-testid={`employee-conflict-keep-local-${conflict.field}`}
                            className="h-7 bg-primary text-[11px] text-primary-foreground hover:bg-primary/90"
                          >
                            {t('保留我的修改', 'Keep My Edit')}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {mergeNotice && fieldConflicts.length === 0 && (
                  <div
                    className="flex items-start gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground"
                    data-testid="employee-merge-notice"
                  >
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                    <span>{mergeNotice}</span>
                  </div>
                )}

                {isInactive && (
                  <div
                    className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
                    data-testid="employee-inactive-banner"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <div className="space-y-0.5">
                      <div className="font-semibold">
                        {selectedEmployee.status === 'departed'
                          ? t('该员工已离职：全部访问已自动停用', 'Employee Departed: Access Automatically Disabled')
                          : t('该员工不在最新组织目录中', 'Employee Not Listed in Latest Directory')}
                      </div>
                      <p>
                        {t(
                          '非在职人员不接受新增授权，仅支持清空其已保留的个人角色与直接授权。',
                          'Inactive staff cannot be granted new access. You may only clear their retained permissions.'
                        )}
                      </p>
                    </div>
                  </div>
                )}

                {validationError && (
                  <div
                    className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-800/70 dark:bg-red-950/50 dark:text-red-300"
                    data-testid="employee-validation-error"
                  >
                    {validationError}
                  </div>
                )}

                <Tabs
                  value={drawerTab}
                  onValueChange={val => setDrawerTab(val as 'roles' | 'direct' | 'effective')}
                >
                  <TabsList className="w-full justify-start bg-[#F7F6F3] border border-[#E5E2DC] dark:bg-zinc-900 dark:border-zinc-800">
                    <TabsTrigger
                      value="roles"
                      data-testid="employee-tab-roles"
                      className="gap-1.5 text-xs"
                    >
                      <Shield className="h-3.5 w-3.5" />
                      {t('分配角色', 'Assign Roles')}
                      <span className="rounded-full bg-[#E5E2DC] px-1.5 text-[10px] font-semibold text-[#0B0B0B] tabular-nums dark:bg-zinc-800 dark:text-zinc-200">
                        {draft.roleIds.length}
                      </span>
                    </TabsTrigger>
                    <TabsTrigger
                      value="direct"
                      data-testid="employee-tab-direct"
                      className="gap-1.5 text-xs"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      {t('直接授权', 'Direct Grant')}
                      {draft.directGrant.isSuperAdmin && (
                        <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                          {t('超管', 'Super')}
                        </Badge>
                      )}
                    </TabsTrigger>
                    <TabsTrigger
                      value="effective"
                      data-testid="employee-tab-effective"
                      className="gap-1.5 text-xs"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {t('生效权限与来源', 'Effective & Sources')}
                      <span className="rounded-full bg-[#E5E2DC] px-1.5 text-[10px] font-semibold text-[#0B0B0B] tabular-nums dark:bg-zinc-800 dark:text-zinc-200">
                        {selectedEmployee.effective.permissions.length}
                      </span>
                    </TabsTrigger>
                  </TabsList>

                  {/* Tab 1: Personal Roles + Read-only Department-Inherited Roles */}
                  <TabsContent value="roles" className="mt-4 space-y-4">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <div>
                          <h3 className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                            {t('个人分配角色', 'Personal Assigned Roles')}
                          </h3>
                          <p className="text-[11px] text-zinc-500">
                            {t(
                              '仅保存直接分配给该员工本人的角色，不会修改部门继承关系。',
                              'Saves only roles directly assigned to this person without altering department assignments.'
                            )}
                          </p>
                        </div>
                      </div>

                      {roles.length === 0 ? (
                        <div className="rounded-xl border border-border bg-muted/60 py-6 text-center text-xs text-muted-foreground">
                          {t('暂无可用角色，请先在「角色管理」中创建角色', 'No roles defined yet.')}
                        </div>
                      ) : (
                        <div className="space-y-1.5" data-testid="employee-personal-roles-list">
                          {roles.map(role => {
                            const checked = draft.roleIds.includes(role.id)
                            const itemDisabled = previewing || (isInactive && !checked)
                            return (
                              <label
                                key={role.id}
                                className={cn(
                                  'flex items-start gap-2.5 rounded-xl border p-3 transition-colors',
                                  itemDisabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                                  checked
                                    ? 'border-[#0B0B0B] bg-[#F7F6F3] dark:border-zinc-200 dark:bg-zinc-900'
                                    : 'border-[#E5E2DC] bg-[#FFFFFF] hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-950'
                                )}
                              >
                                <Checkbox
                                  checked={checked}
                                  disabled={itemDisabled}
                                  onCheckedChange={val =>
                                    handleTogglePersonalRole(role.id, val === true)
                                  }
                                  data-testid={`employee-role-checkbox-${role.id}`}
                                  className="mt-0.5"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                                      {role.name}
                                    </span>
                                    <span className="text-[11px] text-zinc-500 tabular-nums">
                                      {t(`${role.permissions.length} 项权限`, `${role.permissions.length} perms`)}
                                    </span>
                                  </div>
                                  {role.description && (
                                    <p className="mt-0.5 text-[11px] text-zinc-500">
                                      {role.description}
                                    </p>
                                  )}
                                </div>
                              </label>
                            )
                          })}
                        </div>
                      )}
                    </div>

                    {/* Department-Inherited Roles (Read-only display — NEVER written back to roleIds!) */}
                    <div
                      className="space-y-2 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 dark:border-zinc-800 dark:bg-zinc-900"
                      data-testid="employee-inherited-roles-section"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                          {t('部门继承角色（只读）', 'Department-Inherited Roles (Read-Only)')}
                        </span>
                        <span className="text-[11px] text-zinc-500">
                          {t('需在「角色管理 → 授权对象」中调整', 'Manage in Role Management')}
                        </span>
                      </div>
                      {inheritedRoles.length === 0 ? (
                        <p className="text-xs text-zinc-500">
                          {t('该员工当前未通过所属部门继承任何角色。', 'No roles inherited via departments.')}
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {inheritedRoles.map(item => (
                            <div
                              key={item.roleId}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                            >
                              <div className="flex items-center gap-2">
                                <Building2 className="h-3.5 w-3.5 text-zinc-500" />
                                <span className="font-medium text-[#0B0B0B] dark:text-zinc-100">
                                  {item.roleName}
                                </span>
                                <span className="text-[11px] text-zinc-500">
                                  {t(
                                    `继承自 ${item.departmentNames.join('、')}`,
                                    `via ${item.departmentNames.join(', ')}`
                                  )}
                                </span>
                              </div>
                              <Badge variant={item.active ? 'success' : 'warning'} className="text-[10px]">
                                {item.active
                                  ? t('继承生效中', 'Active')
                                  : t('暂未生效', 'Paused')}
                              </Badge>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </TabsContent>

                  {/* Tab 2: Direct Grant + Super Admin Switch */}
                  <TabsContent value="direct" className="mt-4 space-y-4">
                    <div
                      className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 dark:border-zinc-800 dark:bg-zinc-900"
                      data-testid="employee-superadmin-card"
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <ShieldCheck className="h-4 w-4 text-[#0B0B0B] dark:text-zinc-100" />
                            <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                              {t('超级管理员', 'Super Administrator')}
                            </span>
                          </div>
                          <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                            {t(
                              '超级管理员拥有运营台全部页面、业务操作及「员工与权限」管理权，且只能通过个人直接授权开启。',
                              'Super administrators have full console access including Staff & Permissions management, granted only at the individual level.'
                            )}
                          </p>
                        </div>
                        <Switch
                          checked={draft.directGrant.isSuperAdmin}
                          disabled={
                            previewing ||
                            (isSelf && draft.directGrant.isSuperAdmin) ||
                            (isInactive && !draft.directGrant.isSuperAdmin)
                          }
                          onCheckedChange={handleToggleSuperAdmin}
                          data-testid="employee-superadmin-switch"
                          aria-label={t('超级管理员开关', 'Super Administrator Switch')}
                        />
                      </div>

                      {isSelf && (
                        <div
                          className="mt-3 flex items-start gap-2 rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-3 py-2 text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
                          data-testid="employee-self-guard-notice"
                        >
                          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                          <span>
                            {t(
                              '当前账号为您的登录身份，系统已锁定防误撤保护；如需取消超管权限，请由其他超级管理员操作。',
                              'Self-lockout protection is active for your own account; ask another super administrator to revoke your status.'
                            )}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                        {t('细粒度个人直接授权', 'Direct Granular Permissions')}
                      </div>
                      <PermissionMatrix
                        permissionCodes={permissionCodes}
                        selected={draft.directGrant.permissions}
                        onChange={(next: StaffPermission[]) =>
                          setDraftSynced(prev =>
                            prev
                              ? {
                                  ...prev,
                                  directGrant: { ...prev.directGrant, permissions: next },
                                }
                              : prev
                          )
                        }
                        removeOnly={isInactive}
                        disabled={previewing}
                        testIdPrefix="employee-direct-perm"
                      />
                    </div>
                  </TabsContent>

                  {/* Tab 3: Effective Permissions & Provenance Sources */}
                  <TabsContent value="effective" className="mt-4 space-y-4">
                    <div
                      className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 dark:border-zinc-800 dark:bg-zinc-900"
                      data-testid="employee-effective-summary"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {selectedEmployee.effective.enabled ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                          ) : (
                            <ShieldAlert className="h-4 w-4 text-zinc-500" />
                          )}
                          <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                            {selectedEmployee.status === 'departed'
                              ? t('已离职 · 所有权限已停用', 'Departed · All access disabled')
                              : selectedEmployee.effective.isSuperAdmin
                                ? t('超级管理员 · 全部权限生效', 'Super Admin · Full Access Effective')
                                : selectedEmployee.effective.enabled
                                  ? t(
                                      `当前共有 ${selectedEmployee.effective.permissions.length} 项权限生效`,
                                      `${selectedEmployee.effective.permissions.length} effective permissions`
                                    )
                                  : t('当前无任何生效权限', 'No effective permissions')}
                          </span>
                        </div>
                        {dirty && (
                          <Badge variant="warning" className="text-[10px]">
                            {t('含未保存草稿，预览可看变更', 'Unsaved draft pending preview')}
                          </Badge>
                        )}
                      </div>

                      {!departmentAccessEnabled && selectedEmployee.status === 'active' && (
                        <p className="mt-2 text-[11px] text-amber-800 dark:text-amber-300">
                          {t(
                            '注：当前组织目录已过期，来自部门的角色继承处于暂停状态。',
                            'Note: Directory is stale; department-inherited permissions are temporarily suspended.'
                          )}
                        </p>
                      )}
                      {selectedEmployee.status === 'unlisted' &&
                        selectedEmployee.effective.isSuperAdmin && (
                          <p className="mt-2 text-[11px] text-amber-800 dark:text-amber-300">
                            {t(
                              '该成员未出现在最新目录名单中，但未被标记离职，当前保留超级管理员应急访问权。',
                              'Unlisted in latest directory but not departed; emergency super administrator access remains active.'
                            )}
                          </p>
                        )}
                    </div>

                    {selectedEmployee.effective.permissions.length === 0 ? (
                      <div
                        className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] py-10 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950"
                        data-testid="employee-effective-empty"
                      >
                        {t('该员工目前没有任何生效权限', 'This employee currently has no effective permissions.')}
                      </div>
                    ) : (
                      <div
                        className="divide-y divide-[#E5E2DC] rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950"
                        data-testid="employee-effective-sources-list"
                      >
                        {selectedEmployee.effective.permissions.map(code => {
                          const sources = selectedEmployee.effective.sources[code] || []
                          return (
                            <div
                              key={code}
                              data-testid={`effective-perm-row-${code}`}
                              className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <span className="text-xs font-medium text-[#0B0B0B] dark:text-zinc-100">
                                {getPermissionLabel(code, locale)}
                              </span>
                              <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
                                {sources.length === 0 ? (
                                  <Badge variant="muted" className="text-[11px]">
                                    {t('系统授予', 'System')}
                                  </Badge>
                                ) : (
                                  sources.map((src, sIdx) => {
                                    const label = formatPermissionSourceBadge(src, {
                                      roleNameById,
                                      departmentMap,
                                      locale,
                                    })
                                    const variant =
                                      src.type === 'super_admin'
                                        ? 'default'
                                        : src.type === 'direct'
                                          ? 'info'
                                          : src.type === 'person'
                                            ? 'secondary'
                                            : 'outline'
                                    return (
                                      <Badge
                                        key={`${code}-src-${sIdx}`}
                                        variant={variant}
                                        className="text-[11px]"
                                      >
                                        {label}
                                      </Badge>
                                    )
                                  })
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </TabsContent>
                </Tabs>
              </div>

              <SheetFooter className="border-t border-[#E5E2DC] bg-[#F7F6F3] px-6 py-3.5 sm:justify-between dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex items-center gap-2">
                  {!isSelf &&
                    (draft.roleIds.length > 0 ||
                      draft.directGrant.isSuperAdmin ||
                      draft.directGrant.permissions.length > 0) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={previewing}
                        onClick={handleClearAllAccess}
                        data-testid="employee-clear-all-btn"
                        className="h-8 px-2.5 text-xs text-red-700 hover:bg-red-50 hover:text-red-800 dark:text-red-400 dark:hover:bg-red-950/60 dark:hover:text-red-300"
                      >
                        {t('清空全部个人授权', 'Clear All Personal Access')}
                      </Button>
                    )}
                </div>

                <div className="flex items-center gap-2">
                  {dirty && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={previewing}
                      onClick={handleResetDraft}
                      data-testid="employee-reset-btn"
                      className="h-8 border-border bg-background text-xs text-foreground"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t('还原', 'Reset')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      previewing ||
                      mutationsPaused ||
                      fieldConflicts.length > 0 ||
                      !dirty
                    }
                    onClick={handlePreviewAndSave}
                    data-testid="employee-save-preview-btn"
                    className="h-8 bg-[#0B0B0B] px-3.5 text-xs text-[#FFFFFF] hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    {previewing
                      ? t('正在计算影响...', 'Calculating impact...')
                      : t('预览影响并保存', 'Preview Impact & Save')}
                  </Button>
                </div>
              </SheetFooter>
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* Force Sign Out Confirmation Dialog */}
      <Dialog
        open={revokeDialogOpen}
        onOpenChange={nextOpen => {
          if (!nextOpen && !revoking) setRevokeDialogOpen(false)
        }}
      >
        <DialogContent
          className="max-w-md border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950"
          data-testid="employee-revoke-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-[#0B0B0B] dark:text-zinc-100">
              {t('强制退出员工登录会话', 'Force Sign Out Employee Sessions')}
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              {selectedEmployee
                ? t(
                    `确定立即吊销「${selectedEmployee.name}」的全部活跃登录会话吗？该员工需要重新通过飞书登录，已有权限配置保持不变。`,
                    `Revoke all active sessions for ${selectedEmployee.name}? They will need to sign in again via Feishu; their role and direct grants remain unchanged.`
                  )
                : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={revoking}
              onClick={() => setRevokeDialogOpen(false)}
              className="border-border bg-background"
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={revoking}
              onClick={() => void handleConfirmRevoke()}
              data-testid="employee-revoke-confirm-btn"
            >
              {revoking ? t('正在退出会话...', 'Revoking...') : t('确认强制退出', 'Confirm Force Sign Out')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
