'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { AlertTriangle, ClipboardList, RefreshCw, Shield, Users } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { canViewStaffAuditTab } from '@/lib/staff-audit-api'
import {
  flattenDepartmentMap,
  formatStaffAccessError,
  isDirectorySyncRateLimitError,
  isStaffConflictError,
  loadStaffWorkspaceSnapshot,
  staffAccessApi,
  type StaffChange,
  type StaffEmployee,
  type StaffEmployeeDetail,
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
import { StaffAuditLogTab } from './staff/staff-audit-log-tab'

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

export interface StaffAccessPanelProps {
  isSuperAdmin?: boolean
}

export function StaffAccessPanel({ isSuperAdmin = false }: StaffAccessPanelProps) {
  const { locale, t } = useAdminI18n()
  const showAuditTab = canViewStaffAuditTab(isSuperAdmin)
  const localeRef = React.useRef(locale)
  localeRef.current = locale

  const [snapshot, setSnapshot] = React.useState<StaffWorkspaceSnapshot | null>(null)
  const [loadState, setLoadState] = React.useState<LoadState>('loading')
  const [loadError, setLoadError] = React.useState<unknown>(null)
  const [refreshing, setRefreshing] = React.useState(false)
  const [postSaveRefreshWarning, setPostSaveRefreshWarning] = React.useState<string | null>(null)
  // P1-2: When manual sync succeeded but full directory/roles/employees refresh failed (503),
  // pause preview & save until a complete consistent snapshot is re-read and merged!
  const [workspaceRefreshRequired, setWorkspaceRefreshRequired] = React.useState(false)

  const [activeView, setActiveView] = React.useState<'roles' | 'employees' | 'audit'>('roles')
  const effectiveActiveView = !showAuditTab && activeView === 'audit' ? 'roles' : activeView
  const [roleDirty, setRoleDirty] = React.useState(false)
  const [employeeDirty, setEmployeeDirty] = React.useState(false)
  const editingRoleIdRef = React.useRef<string | null>(null)

  // P1-1: Track superseded revisions & employee save epochs synchronously to reject any late pre-save detail response
  const latestRevisionRef = React.useRef<string | null>(null)
  const supersededRevisionsRef = React.useRef<Set<string>>(new Set())
  const employeeSaveSeqRef = React.useRef(0)

  const recordRevisionTransition = React.useCallback((nextRevision: string) => {
    const prev = latestRevisionRef.current
    if (prev && prev !== nextRevision) {
      supersededRevisionsRef.current.add(prev)
    }
    latestRevisionRef.current = nextRevision
  }, [])

  // Sync state
  const [syncing, setSyncing] = React.useState(false)
  const syncingRef = React.useRef(false)
  const [cooldownUntilMs, setCooldownUntilMs] = React.useState<number | null>(null)
  const [syncNotice, setSyncNotice] = React.useState<{
    type: 'info' | 'warning' | 'error'
    message: string
  } | null>(null)

  // Preview, submit & revoke synchronous locks
  const [previewing, setPreviewing] = React.useState(false)
  const previewingRef = React.useRef(false)
  const [submitting, setSubmitting] = React.useState(false)
  const submittingRef = React.useRef(false)
  const [revoking, setRevoking] = React.useState(false)
  const revokingRef = React.useRef(false)

  const [pendingMutation, setPendingMutation] = React.useState<PendingMutation | null>(null)
  const [previewResult, setPreviewResult] = React.useState<StaffPreview | null>(null)
  const [previewDialogOpen, setPreviewDialogOpen] = React.useState(false)
  const [previewConflictMsg, setPreviewConflictMsg] = React.useState<string | null>(null)
  const [previewErrorMsg, setPreviewErrorMsg] = React.useState<string | null>(null)

  const [roleConflictBanner, setRoleConflictBanner] = React.useState<string | null>(null)
  const [employeeConflictBanner, setEmployeeConflictBanner] = React.useState<string | null>(null)

  // P2-1: Separate save counters so saving an employee NEVER resets RoleManagementTab drafts!
  const [roleSaveVersion, setRoleSaveVersion] = React.useState(0)
  const [employeeSaveVersion, setEmployeeSaveVersion] = React.useState(0)
  const [refreshMergeNonce, setRefreshMergeNonce] = React.useState(0)
  const [lastSavedRoleId, setLastSavedRoleId] = React.useState<string | null>(null)

  const loadSeqRef = React.useRef(0)

  const loadWorkspace = React.useCallback(
    async (options: {
      silent?: boolean
      triggerMerge?: boolean
      suppressErrorToast?: boolean
    } = {}) => {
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
        recordRevisionTransition(data.revision)
        setSnapshot(data)
        setLoadState('loaded')
        setLoadError(null)
        setRoleConflictBanner(null)
        setEmployeeConflictBanner(null)
        setPostSaveRefreshWarning(null)
        setWorkspaceRefreshRequired(false)
        setSyncNotice(prev => (prev && prev.type !== 'info' ? null : prev))
        if (options.triggerMerge) {
          setRefreshMergeNonce(n => n + 1)
        }
        return data
      } catch (err) {
        if (seq !== loadSeqRef.current) return null
        if (!options.silent) {
          setLoadError(err)
          setLoadState('error')
        } else if (!options.suppressErrorToast) {
          toast.error(formatStaffAccessError(err, localeRef.current))
        }
        return null
      } finally {
        if (seq === loadSeqRef.current) {
          setRefreshing(false)
        }
      }
    },
    []
  )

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
      // P1-2: Do NOT advance snapshot.revision until full directory + roles + employees snapshot is re-read!
      // Update only sync status metadata so cooldown & sync timestamps display accurately.
      setSnapshot(prev =>
        prev
          ? {
              ...prev,
              directory: { ...prev.directory, sync: result.sync },
            }
          : prev
      )
      const refreshed = await loadWorkspace({
        silent: true,
        triggerMerge: true,
        suppressErrorToast: true,
      })
      if (refreshed) {
        const msg = result.changed
          ? t('组织架构同步完成，目录与成员信息已更新。', 'Organization directory synced with updates.')
          : t('组织架构同步完成，当前目录已是最新状态。', 'Organization directory synced; already up to date.')
        setSyncNotice({ type: 'info', message: msg })
        toast.success(msg)
      } else {
        // Pause preview & save until full directory/roles/employees refresh succeeds so stale drafts cannot overwrite concurrent edits!
        setWorkspaceRefreshRequired(true)
        const warnMsg = t(
          '组织架构同步已完成，但最新目录与角色回读失败，已暂停保存以防覆盖并发修改。请点击「立即刷新」完成回读。',
          'Directory sync completed, but refreshing directory and roles failed. Saving is paused until a full refresh succeeds.'
        )
        setPostSaveRefreshWarning(warnMsg)
        setSyncNotice({ type: 'warning', message: warnMsg })
        toast.warning(warnMsg)
      }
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
    if (previewingRef.current || submittingRef.current || workspaceRefreshRequired) return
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
      const isEmployeeSave = change.action === 'updateEmployee'

      if (change.action === 'createRole') {
        const res = await staffAccessApi.createRole(change.revision, change.role)
        recordRevisionTransition(res.revision)
        savedRoleId = res.role.id
        // P2-1 ③: Immediately commit confirmed server result into local snapshot before background refresh!
        setSnapshot(prev =>
          prev
            ? {
                ...prev,
                revision: res.revision,
                roles: [...prev.roles, res.role],
              }
            : prev
        )
      } else if (change.action === 'updateRole') {
        const res = await staffAccessApi.updateRole(change.roleId, change.revision, change.role)
        recordRevisionTransition(res.revision)
        savedRoleId = res.role.id
        setSnapshot(prev =>
          prev
            ? {
                ...prev,
                revision: res.revision,
                roles: prev.roles.map(r => (r.id === res.role.id ? res.role : r)),
              }
            : prev
        )
      } else if (change.action === 'deleteRole') {
        const res = await staffAccessApi.deleteRole(change.roleId, change.revision)
        recordRevisionTransition(res.revision)
        savedRoleId = null
        setSnapshot(prev =>
          prev
            ? {
                ...prev,
                revision: res.revision,
                roles: prev.roles.filter(r => r.id !== change.roleId),
              }
            : prev
        )
      } else {
        const res = await staffAccessApi.updateEmployee(
          change.revision,
          change.openId,
          change.employee
        )
        // P1-1: Synchronously advance employee save epoch & record old revision superseded so ANY late pre-save detail response is dropped!
        employeeSaveSeqRef.current++
        recordRevisionTransition(res.revision)
        setSnapshot(prev =>
          prev
            ? {
                ...prev,
                revision: res.revision,
                employees: prev.employees.map(e =>
                  e.openId === res.employee.openId ? res.employee : e
                ),
                roles: prev.roles.map(r => {
                  const withoutPerson = r.subjects.filter(
                    s => !(s.type === 'person' && s.id === res.employee.openId)
                  )
                  if (res.employee.roleIds.includes(r.id)) {
                    withoutPerson.push({ type: 'person', id: res.employee.openId })
                  }
                  return { ...r, subjects: withoutPerson }
                }),
              }
            : prev
        )
      }

      setPreviewDialogOpen(false)
      setPendingMutation(null)
      setPreviewResult(null)
      if (isEmployeeSave) {
        // P2-1: Increment ONLY employeeSaveVersion; gently trigger 3-way merge on roles so RoleManagementTab keeps its selection & unsaved draft!
        setEmployeeSaveVersion(v => v + 1)
        setRefreshMergeNonce(n => n + 1)
      } else {
        setLastSavedRoleId(savedRoleId)
        setRoleSaveVersion(v => v + 1)
      }

      // Attempt full refresh & 3-way merge for BOTH role and employee saves so concurrent edits (e.g. PUT v3 -> readback v4)
      // are immediately merged into the editor & baseline rather than silently overwritten on the next save!
      const refreshed = await loadWorkspace({
        silent: true,
        triggerMerge: true,
        suppressErrorToast: true,
      })

      if (refreshed) {
        toast.success(
          change.action === 'deleteRole'
            ? t('角色已删除，员工权限已同步更新', 'Role deleted and staff permissions updated')
            : change.action === 'updateEmployee'
              ? t('员工权限配置已保存生效', 'Employee access saved')
              : t('角色权限与授权对象已保存生效', 'Role permissions and subjects saved')
        )
      } else {
        const warnMsg = t(
          '保存已生效，但最新列表刷新失败，请点击「刷新列表」同步完整数据。',
          'Saved successfully, but refreshing the full list failed. Click Refresh to sync latest state.'
        )
        setPostSaveRefreshWarning(warnMsg)
        toast.warning(warnMsg)
      }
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

  const handleReloadAndMerge = async (source: 'conflict_dialog' | 'banner' | 'toolbar') => {
    const prevEditingRoleId = editingRoleIdRef.current
    if (source === 'conflict_dialog') {
      setPreviewDialogOpen(false)
      setPendingMutation(null)
      setPreviewResult(null)
      setPreviewConflictMsg(null)
      setPreviewErrorMsg(null)
    }
    const fresh = await loadWorkspace({
      silent: true,
      triggerMerge: true,
    })
    if (!fresh) return

    if (source === 'conflict_dialog' || source === 'banner') {
      // P2-1 ①: Check if the role being edited was deleted on the server!
      if (
        activeView === 'roles' &&
        prevEditingRoleId &&
        !fresh.roles.some(r => r.id === prevEditingRoleId)
      ) {
        toast.warning(
          t(
            '正在编辑的角色已被其他管理员删除，已退出原编辑状态。',
            'The role you were editing was deleted by another administrator.'
          )
        )
      } else {
        toast.info(
          t(
            '已刷新最新数据并按字段增量合并您的草稿，请核对后重新预览保存。',
            'Latest data reloaded and merged with your draft. Please review and preview again before saving.'
          )
        )
      }
    }
  }

  const handleLoadEmployeeDetail = React.useCallback(
    async (openId: string): Promise<StaffEmployeeDetail | null> => {
      const startedSaveSeq = employeeSaveSeqRef.current
      try {
        const res = await staffAccessApi.getEmployeeDetail(openId)
        // P1-1: Discard any late response whose save epoch was superseded OR whose revision is already superseded!
        if (
          employeeSaveSeqRef.current !== startedSaveSeq ||
          supersededRevisionsRef.current.has(res.revision)
        ) {
          return null
        }
        return res
      } catch (err) {
        toast.error(formatStaffAccessError(err, localeRef.current))
        return null
      }
    },
    []
  )

  // P3: Synchronous useRef lock prevents duplicate revoke POSTs on rapid/same-tick clicks
  const handleRevokeEmployee = async (employee: StaffEmployee): Promise<boolean> => {
    if (!snapshot || revokingRef.current) return false
    revokingRef.current = true
    setRevoking(true)
    try {
      const res = await staffAccessApi.revokeEmployeeSessions(snapshot.revision, employee.openId)
      recordRevisionTransition(res.revision)
      setSnapshot(prev => (prev ? { ...prev, revision: res.revision } : prev))
      const refreshed = await loadWorkspace({
        silent: true,
        triggerMerge: true,
        suppressErrorToast: true,
      })
      if (refreshed) {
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
      } else {
        const warnMsg = t(
          '强制退出已生效，但最新列表刷新失败，请点击「刷新列表」重试。',
          'Sessions revoked, but refreshing the list failed. Click Refresh to reload.'
        )
        setPostSaveRefreshWarning(warnMsg)
        toast.warning(warnMsg)
      }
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
      revokingRef.current = false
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
          className="bg-primary text-primary-foreground hover:bg-primary/90"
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
        onRefreshView={() => void handleReloadAndMerge('toolbar')}
        refreshingView={refreshing}
      />

      {/* P2-1 ③: Distinct Post-Save Refresh Failure Banner */}
      {postSaveRefreshWarning && (
        <div
          className="flex flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
          data-testid="staff-post-save-refresh-warning"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <span>{postSaveRefreshWarning}</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={refreshing}
            onClick={() => void handleReloadAndMerge('toolbar')}
            data-testid="staff-post-save-retry-btn"
            className="h-7 shrink-0 border-amber-400 bg-background text-xs text-amber-950 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-200 dark:hover:bg-amber-950"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {t('立即刷新', 'Refresh Now')}
          </Button>
        </div>
      )}

      {/* View Tabs: keep roles & employees mounted (forceMount) so switching tabs NEVER drops unsaved drafts (P2-1 ②) */}
      <Tabs
        value={effectiveActiveView}
        onValueChange={val => {
          if (val === 'audit' && !showAuditTab) return
          setActiveView(val as 'roles' | 'employees' | 'audit')
        }}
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
            {roleDirty && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-amber-600"
                title={t('有未保存的角色草稿', 'Unsaved role draft')}
                data-testid="staff-tab-roles-dirty-dot"
              />
            )}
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
            {employeeDirty && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-amber-600"
                title={t('有未保存的员工授权草稿', 'Unsaved employee draft')}
                data-testid="staff-tab-employees-dirty-dot"
              />
            )}
          </TabsTrigger>
          {showAuditTab && (
            <TabsTrigger
              value="audit"
              data-testid="staff-main-tab-audit"
              className="gap-2 px-4 text-xs font-medium data-[state=active]:bg-[#FFFFFF] data-[state=active]:text-[#0B0B0B] dark:data-[state=active]:bg-zinc-950 dark:data-[state=active]:text-zinc-100"
            >
              <ClipboardList className="h-3.5 w-3.5" />
              {t('操作审计', 'Audit Log')}
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent
          value="roles"
          forceMount
          className="mt-4 data-[state=inactive]:hidden"
        >
          <RoleManagementTab
            roles={snapshot.roles}
            permissionCodes={snapshot.permissionCodes}
            departments={snapshot.directory.departments}
            departmentMap={departmentMap}
            activePeople={snapshot.directory.people}
            employeeByOpenId={employeeByOpenId}
            departmentAccessEnabled={snapshot.directory.sync.departmentAccessEnabled}
            previewing={previewing}
            mutationsPaused={workspaceRefreshRequired}
            conflictBanner={roleConflictBanner}
            onReloadWorkspace={() => void handleReloadAndMerge('banner')}
            onRequestSaveRole={handleRequestSaveRole}
            onRequestDeleteRole={handleRequestDeleteRole}
            onDirtyChange={setRoleDirty}
            onEditingRoleIdChange={id => {
              editingRoleIdRef.current = id
            }}
            lastSavedRoleId={lastSavedRoleId}
            roleSaveVersion={roleSaveVersion}
            refreshMergeNonce={refreshMergeNonce}
          />
        </TabsContent>

        <TabsContent
          value="employees"
          forceMount
          className="mt-4 data-[state=inactive]:hidden"
        >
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
            mutationsPaused={workspaceRefreshRequired}
            conflictBanner={employeeConflictBanner}
            onReloadWorkspace={() => void handleReloadAndMerge('banner')}
            onLoadEmployeeDetail={handleLoadEmployeeDetail}
            onRequestSaveEmployee={handleRequestSaveEmployee}
            onRevokeEmployee={handleRevokeEmployee}
            onDirtyChange={setEmployeeDirty}
            employeeSaveVersion={employeeSaveVersion}
            refreshMergeNonce={refreshMergeNonce}
          />
        </TabsContent>

        {showAuditTab && (
          <TabsContent value="audit" className="mt-4">
            <StaffAuditLogTab
              active={effectiveActiveView === 'audit'}
              isSuperAdmin={showAuditTab}
            />
          </TabsContent>
        )}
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
        onReloadAfterConflict={() => void handleReloadAndMerge('conflict_dialog')}
      />
    </div>
  )
}
