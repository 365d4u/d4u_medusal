'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { AlertTriangle, RefreshCw, Shield, Users } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import {
  flattenDepartmentMap,
  formatStaffAccessError,
  isDirectorySyncRateLimitError,
  isStaffConflictError,
  loadStaffWorkspaceSnapshot,
  staffAccessApi,
  type StaffChange,
  type StaffEmployee,
  type StaffEmployeeInput,
  type StaffPreview,
  type StaffRole,
  type StaffRoleInput,
  type StaffWorkspaceSnapshot,
} from '@/lib/staff-access-api'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DirectorySyncBar } from './staff/directory-sync-bar'
import { EmployeePermissionsTab } from './staff/employee-permissions-tab'
import { ImpactPreviewDialog } from './staff/impact-preview-dialog'
import { RoleManagementTab } from './staff/role-management-tab'

type LoadState = 'loading' | 'loaded' | 'error'

interface PendingMutation {
  change: StaffChange
  title: string
  description: string
  confirmLabel: string
  destructive?: boolean
  roleName?: string
  employeeName?: string
}

export function StaffAccessPanel() {
  const { locale, t } = useAdminI18n()
  const localeRef = React.useRef(locale)
  localeRef.current = locale

  const [snapshot, setSnapshot] = React.useState<StaffWorkspaceSnapshot | null>(null)
  const [loadState, setLoadState] = React.useState<LoadState>('loading')
  const [loadError, setLoadError] = React.useState<unknown>(null)
  const [refreshing, setRefreshing] = React.useState(false)

  const [activeView, setActiveView] = React.useState<'roles' | 'employees'>('roles')

  // Sync state
  const [syncing, setSyncing] = React.useState(false)
  const syncingRef = React.useRef(false)
  const [cooldownUntilMs, setCooldownUntilMs] = React.useState<number | null>(null)
  const [syncNotice, setSyncNotice] = React.useState<{
    type: 'info' | 'warning' | 'error'
    message: string
  } | null>(null)

  // Preview & optimistic locking conflict state
  const [previewing, setPreviewing] = React.useState(false)
  const previewingRef = React.useRef(false)
  const [submitting, setSubmitting] = React.useState(false)
  const submittingRef = React.useRef(false)
  const [revoking, setRevoking] = React.useState(false)

  const [pendingMutation, setPendingMutation] = React.useState<PendingMutation | null>(null)
  const [previewResult, setPreviewResult] = React.useState<StaffPreview | null>(null)
  const [previewDialogOpen, setPreviewDialogOpen] = React.useState(false)
  const [previewConflictMsg, setPreviewConflictMsg] = React.useState<string | null>(null)
  const [previewErrorMsg, setPreviewErrorMsg] = React.useState<string | null>(null)

  const [roleConflictBanner, setRoleConflictBanner] = React.useState<string | null>(null)
  const [employeeConflictBanner, setEmployeeConflictBanner] = React.useState<string | null>(null)

  const [saveSuccessNonce, setSaveSuccessNonce] = React.useState(0)
  const [lastSavedRoleId, setLastSavedRoleId] = React.useState<string | null>(null)

  const loadSeqRef = React.useRef(0)

  const loadWorkspace = React.useCallback(async (options: { silent?: boolean } = {}) => {
    const seq = ++loadSeqRef.current
    if (options.silent) {
      setRefreshing(true)
    } else {
      setLoadState('loading')
      setLoadError(null)
    }
    try {
      const data = await loadStaffWorkspaceSnapshot()
      if (seq !== loadSeqRef.current) return null
      setSnapshot(data)
      setLoadState('loaded')
      setLoadError(null)
      setRoleConflictBanner(null)
      setEmployeeConflictBanner(null)
      return data
    } catch (err) {
      if (seq !== loadSeqRef.current) return null
      if (!options.silent) {
        setLoadError(err)
        setLoadState('error')
      } else {
        toast.error(formatStaffAccessError(err, localeRef.current))
      }
      return null
    } finally {
      if (seq === loadSeqRef.current) {
        setRefreshing(false)
      }
    }
  }, [])

  React.useEffect(() => {
    void loadWorkspace()
    return () => {
      ++loadSeqRef.current
    }
  }, [loadWorkspace])

  const departmentMap = React.useMemo(
    () => flattenDepartmentMap(snapshot?.directory.departments || []),
    [snapshot?.directory.departments]
  )

  const roleNameById = React.useMemo(() => {
    const map = new Map<string, string>()
    for (const role of snapshot?.roles || []) {
      map.set(role.id, role.name)
    }
    return map
  }, [snapshot?.roles])

  const employeeByOpenId = React.useMemo(() => {
    const map = new Map<string, StaffEmployee>()
    for (const emp of snapshot?.employees || []) {
      map.set(emp.openId, emp)
    }
    return map
  }, [snapshot?.employees])

  // Manual directory sync
  const handleManualSync = async () => {
    if (syncingRef.current) return
    syncingRef.current = true
    setSyncing(true)
    setSyncNotice(null)
    try {
      const result = await staffAccessApi.syncDirectory()
      if (result.sync.manualSyncAfter) {
        const parsed = Date.parse(result.sync.manualSyncAfter)
        if (Number.isFinite(parsed)) setCooldownUntilMs(parsed)
      }
      await loadWorkspace({ silent: true })
      const msg = result.changed
        ? t('组织架构同步完成，目录与成员信息已更新。', 'Organization directory synced with updates.')
        : t('组织架构同步完成，当前目录已是最新状态。', 'Organization directory synced; already up to date.')
      setSyncNotice({ type: 'info', message: msg })
      toast.success(msg)
    } catch (err) {
      const message = formatStaffAccessError(err, localeRef.current)
      if (isDirectorySyncRateLimitError(err)) {
        const waitSeconds = err.retryAfterSeconds ?? 60
        setCooldownUntilMs(Date.now() + waitSeconds * 1000)
        setSyncNotice({ type: 'warning', message })
        toast.warning(message)
      } else {
        setSyncNotice({ type: 'error', message })
        toast.error(message)
      }
    } finally {
      syncingRef.current = false
      setSyncing(false)
    }
  }

  // Trigger preview for any role/employee mutation
  const triggerPreview = async (
    mutation: PendingMutation,
    targetTab: 'roles' | 'employees'
  ) => {
    if (previewingRef.current || submittingRef.current) return
    previewingRef.current = true
    setPreviewing(true)
    setPreviewConflictMsg(null)
    setPreviewErrorMsg(null)
    if (targetTab === 'roles') setRoleConflictBanner(null)
    else setEmployeeConflictBanner(null)

    try {
      const preview = await staffAccessApi.previewChange(mutation.change)
      setPendingMutation(mutation)
      setPreviewResult(preview)
      setPreviewDialogOpen(true)
    } catch (err) {
      const msg = formatStaffAccessError(err, localeRef.current)
      if (isStaffConflictError(err)) {
        if (targetTab === 'roles') setRoleConflictBanner(msg)
        else setEmployeeConflictBanner(msg)
        toast.warning(msg)
      } else {
        toast.error(msg)
      }
    } finally {
      previewingRef.current = false
      setPreviewing(false)
    }
  }

  const handleRequestSaveRole = (params: {
    mode: 'create' | 'update'
    roleId?: string
    draft: StaffRoleInput
  }) => {
    if (!snapshot) return
    const trimmedName = params.draft.name.trim()
    const change: StaffChange =
      params.mode === 'create'
        ? { action: 'createRole', revision: snapshot.revision, role: params.draft }
        : {
            action: 'updateRole',
            roleId: params.roleId!,
            revision: snapshot.revision,
            role: params.draft,
          }

    void triggerPreview(
      {
        change,
        title:
          params.mode === 'create'
            ? t(`预览影响：新建角色「${trimmedName}」`, `Preview Impact: Create Role "${trimmedName}"`)
            : t(`预览影响：保存角色「${trimmedName}」`, `Preview Impact: Save Role "${trimmedName}"`),
        description: t(
          '以下为本次变更对在职员工最终生效权限的净增减预估，确认无误后将立即生效。',
          'Review net permission changes across active staff before committing.'
        ),
        confirmLabel: t('确认并保存角色', 'Confirm & Save Role'),
        roleName: trimmedName,
      },
      'roles'
    )
  }

  const handleRequestDeleteRole = (role: StaffRole) => {
    if (!snapshot) return
    const change: StaffChange = {
      action: 'deleteRole',
      roleId: role.id,
      revision: snapshot.revision,
    }
    void triggerPreview(
      {
        change,
        title: t(`预览影响：删除角色「${role.name}」`, `Preview Impact: Delete Role "${role.name}"`),
        description: t(
          '删除角色将移除其全部部门与成员授权，请核对受影响的员工净减权清单。',
          'Deleting this role removes all department and personal assignments. Verify affected staff below.'
        ),
        confirmLabel: t('确认删除角色', 'Confirm Delete Role'),
        destructive: true,
        roleName: role.name,
      },
      'roles'
    )
  }

  const handleRequestSaveEmployee = (params: {
    employee: StaffEmployee
    draft: StaffEmployeeInput
  }) => {
    if (!snapshot) return
    const change: StaffChange = {
      action: 'updateEmployee',
      revision: snapshot.revision,
      openId: params.employee.openId,
      employee: params.draft,
    }
    void triggerPreview(
      {
        change,
        title: t(
          `预览影响：更新「${params.employee.name}」的授权`,
          `Preview Impact: Update Access for ${params.employee.name}`
        ),
        description: t(
          '本次修改仅更新该员工的个人角色分配与个人直接授权，不影响部门角色配置。',
          'Updates only personal role assignments and direct grants for this employee.'
        ),
        confirmLabel: t('确认并保存授权', 'Confirm & Save Access'),
        employeeName: params.employee.name,
      },
      'employees'
    )
  }

  const handleConfirmMutation = async () => {
    if (!pendingMutation || submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setPreviewConflictMsg(null)
    setPreviewErrorMsg(null)

    const { change } = pendingMutation
    try {
      let savedRoleId: string | null = null
      if (change.action === 'createRole') {
        const res = await staffAccessApi.createRole(change.revision, change.role)
        savedRoleId = res.role.id
      } else if (change.action === 'updateRole') {
        const res = await staffAccessApi.updateRole(change.roleId, change.revision, change.role)
        savedRoleId = res.role.id
      } else if (change.action === 'deleteRole') {
        await staffAccessApi.deleteRole(change.roleId, change.revision)
        savedRoleId = null
      } else {
        await staffAccessApi.updateEmployee(change.revision, change.openId, change.employee)
      }

      setPreviewDialogOpen(false)
      setPendingMutation(null)
      setPreviewResult(null)
      setLastSavedRoleId(savedRoleId)
      await loadWorkspace({ silent: true })
      setSaveSuccessNonce(n => n + 1)

      toast.success(
        change.action === 'deleteRole'
          ? t('角色已删除，员工权限已同步更新', 'Role deleted and staff permissions updated')
          : change.action === 'updateEmployee'
            ? t('员工权限配置已保存生效', 'Employee access saved')
            : t('角色权限与授权对象已保存生效', 'Role permissions and subjects saved')
      )
    } catch (err) {
      const msg = formatStaffAccessError(err, localeRef.current)
      if (isStaffConflictError(err)) {
        // Optimistic lock 409: keep draft intact, never auto-retry with newer revision!
        setPreviewConflictMsg(msg)
        if (change.action === 'updateEmployee') {
          setEmployeeConflictBanner(msg)
        } else {
          setRoleConflictBanner(msg)
        }
      } else {
        setPreviewErrorMsg(msg)
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const handleReloadAfterConflict = async () => {
    setPreviewDialogOpen(false)
    setPendingMutation(null)
    setPreviewResult(null)
    setPreviewConflictMsg(null)
    setPreviewErrorMsg(null)
    const fresh = await loadWorkspace({ silent: true })
    if (fresh) {
      toast.info(
        t(
          '已刷新最新目录与权限数据，您的草稿已保留，请核对后重新点击「预览影响并保存」。',
          'Latest data reloaded with your draft preserved. Please review and preview again before saving.'
        )
      )
    }
  }

  const handleLoadEmployeeDetail = React.useCallback(
    async (openId: string): Promise<StaffEmployee | null> => {
      try {
        const res = await staffAccessApi.getEmployeeDetail(openId)
        return res.employee
      } catch (err) {
        toast.error(formatStaffAccessError(err, localeRef.current))
        return null
      }
    },
    []
  )

  const handleRevokeEmployee = async (employee: StaffEmployee): Promise<boolean> => {
    if (!snapshot || revoking) return false
    setRevoking(true)
    try {
      const res = await staffAccessApi.revokeEmployeeSessions(snapshot.revision, employee.openId)
      await loadWorkspace({ silent: true })
      toast.success(
        res.revoked > 0
          ? t(
              `已强制退出「${employee.name}」的 ${res.revoked} 个活跃会话`,
              `Signed out ${res.revoked} active session(s) for ${employee.name}`
            )
          : t(
              `「${employee.name}」当前无活跃登录会话，状态已刷新`,
              `${employee.name} had no active sessions; status refreshed`
            )
      )
      return true
    } catch (err) {
      const msg = formatStaffAccessError(err, localeRef.current)
      if (isStaffConflictError(err)) {
        setEmployeeConflictBanner(msg)
        toast.warning(msg)
      } else {
        toast.error(msg)
      }
      return false
    } finally {
      setRevoking(false)
    }
  }

  if (loadState === 'loading' && !snapshot) {
    return (
      <div className="space-y-4" data-testid="staff-access-loading">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-24 w-full rounded-xl" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
          <Skeleton className="h-[460px] w-full rounded-xl" />
          <Skeleton className="h-[460px] w-full rounded-xl" />
        </div>
      </div>
    )
  }

  if (loadState === 'error' && !snapshot) {
    return (
      <div
        className="mx-auto max-w-xl rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-6 space-y-4 dark:border-zinc-800 dark:bg-zinc-950"
        data-testid="staff-load-error"
      >
        <div className="flex items-center gap-2 text-red-700 dark:text-red-400">
          <AlertTriangle className="h-5 w-5" />
          <h2 className="text-sm font-semibold">
            {t('无法加载员工与权限工作台', 'Unable to Load Staff & Permissions')}
          </h2>
        </div>
        <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          {formatStaffAccessError(loadError, locale)}
        </p>
        <Button
          type="button"
          size="sm"
          onClick={() => void loadWorkspace()}
          data-testid="staff-error-retry-btn"
          className="bg-[#0B0B0B] text-[#FFFFFF] hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t('重试加载', 'Retry')}
        </Button>
      </div>
    )
  }

  if (!snapshot) return null

  return (
    <div className="space-y-5" data-testid="staff-access-panel">
      {/* Page Title */}
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold tracking-tight text-[#0B0B0B] dark:text-zinc-100">
          {t('员工与权限', 'Staff & Permissions')}
        </h1>
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          {t(
            '基于飞书组织架构统一管理角色权限、部门授权对象与员工个人访问权限，保存前自动核算受影响人数。',
            'Manage roles, department assignments, and individual employee access from the synced Feishu directory with pre-save impact previews.'
          )}
        </p>
      </div>

      {/* Top Directory Sync Status Bar */}
      <DirectorySyncBar
        sync={snapshot.directory.sync}
        totalDepartments={departmentMap.size}
        activeEmployees={snapshot.directory.people.length}
        syncing={syncing}
        cooldownUntilMs={cooldownUntilMs}
        syncNotice={syncNotice}
        onManualSync={() => void handleManualSync()}
        onRefreshView={() => void loadWorkspace({ silent: true })}
        refreshingView={refreshing}
      />

      {/* Two Main View Tabs: Role Management + Employee Permissions */}
      <Tabs
        value={activeView}
        onValueChange={val => setActiveView(val as 'roles' | 'employees')}
      >
        <TabsList className="h-10 bg-[#F7F6F3] border border-[#E5E2DC] p-1 dark:bg-zinc-900 dark:border-zinc-800">
          <TabsTrigger
            value="roles"
            data-testid="staff-main-tab-roles"
            className="gap-2 px-4 text-xs font-medium data-[state=active]:bg-[#FFFFFF] data-[state=active]:text-[#0B0B0B] dark:data-[state=active]:bg-zinc-950 dark:data-[state=active]:text-zinc-100"
          >
            <Shield className="h-3.5 w-3.5" />
            {t('角色管理', 'Role Management')}
            <span className="rounded-full bg-[#E5E2DC] px-1.5 py-0 text-[10px] font-semibold text-[#0B0B0B] tabular-nums dark:bg-zinc-800 dark:text-zinc-200">
              {snapshot.roles.length}
            </span>
          </TabsTrigger>
          <TabsTrigger
            value="employees"
            data-testid="staff-main-tab-employees"
            className="gap-2 px-4 text-xs font-medium data-[state=active]:bg-[#FFFFFF] data-[state=active]:text-[#0B0B0B] dark:data-[state=active]:bg-zinc-950 dark:data-[state=active]:text-zinc-100"
          >
            <Users className="h-3.5 w-3.5" />
            {t('员工权限', 'Employee Permissions')}
            <span className="rounded-full bg-[#E5E2DC] px-1.5 py-0 text-[10px] font-semibold text-[#0B0B0B] tabular-nums dark:bg-zinc-800 dark:text-zinc-200">
              {snapshot.employees.length}
            </span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="roles" className="mt-4">
          <RoleManagementTab
            roles={snapshot.roles}
            permissionCodes={snapshot.permissionCodes}
            departments={snapshot.directory.departments}
            departmentMap={departmentMap}
            activePeople={snapshot.directory.people}
            employeeByOpenId={employeeByOpenId}
            departmentAccessEnabled={snapshot.directory.sync.departmentAccessEnabled}
            previewing={previewing}
            conflictBanner={roleConflictBanner}
            onReloadWorkspace={() => void loadWorkspace({ silent: true })}
            onRequestSaveRole={handleRequestSaveRole}
            onRequestDeleteRole={handleRequestDeleteRole}
            lastSavedRoleId={lastSavedRoleId}
            saveSuccessNonce={saveSuccessNonce}
          />
        </TabsContent>

        <TabsContent value="employees" className="mt-4">
          <EmployeePermissionsTab
            departments={snapshot.directory.departments}
            departmentMap={departmentMap}
            roles={snapshot.roles}
            roleNameById={roleNameById}
            permissionCodes={snapshot.permissionCodes}
            employees={snapshot.employees}
            selfUserId={snapshot.selfUserId}
            departmentAccessEnabled={snapshot.directory.sync.departmentAccessEnabled}
            previewing={previewing}
            revoking={revoking}
            conflictBanner={employeeConflictBanner}
            onReloadWorkspace={() => void loadWorkspace({ silent: true })}
            onLoadEmployeeDetail={handleLoadEmployeeDetail}
            onRequestSaveEmployee={handleRequestSaveEmployee}
            onRevokeEmployee={handleRevokeEmployee}
            saveSuccessNonce={saveSuccessNonce}
          />
        </TabsContent>
      </Tabs>

      {/* Pre-save Impact Preview & Optimistic Lock 409 Modal */}
      <ImpactPreviewDialog
        open={previewDialogOpen}
        title={pendingMutation?.title || t('变更影响预览', 'Change Impact Preview')}
        description={pendingMutation?.description || ''}
        confirmLabel={pendingMutation?.confirmLabel || t('确认保存', 'Confirm Save')}
        destructive={pendingMutation?.destructive}
        preview={previewResult}
        submitting={submitting}
        conflictMessage={previewConflictMsg}
        errorMessage={previewErrorMsg}
        onClose={() => {
          setPreviewDialogOpen(false)
          setPreviewConflictMsg(null)
          setPreviewErrorMsg(null)
        }}
        onConfirm={() => void handleConfirmMutation()}
        onReloadAfterConflict={() => void handleReloadAfterConflict()}
      />
    </div>
  )
}
