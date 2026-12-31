'use client'

import * as React from 'react'
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Trash2,
  Users,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAdminI18n } from '@/lib/i18n'
import {
  isRoleDraftDirty,
  mergeRoleDraftOnRefresh,
  validateRoleDraft,
  type MergeFieldConflict,
  type StaffDepartmentNode,
  type StaffDirectoryPerson,
  type StaffEmployee,
  type StaffPermission,
  type StaffRole,
  type StaffRoleInput,
  type StaffRoleSubject,
} from '@/lib/staff-access-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { PermissionMatrix } from './permission-matrix'
import { RoleSubjectTransfer } from './role-subject-transfer'

export interface RoleManagementTabProps {
  roles: readonly StaffRole[]
  permissionCodes: readonly StaffPermission[]
  departments: readonly StaffDepartmentNode[]
  departmentMap: ReadonlyMap<string, StaffDepartmentNode>
  activePeople: readonly StaffDirectoryPerson[]
  employeeByOpenId: ReadonlyMap<string, StaffEmployee>
  departmentAccessEnabled: boolean
  previewing: boolean
  mutationsPaused?: boolean
  conflictBanner: string | null
  onReloadWorkspace: () => void
  onRequestSaveRole: (params: {
    mode: 'create' | 'update'
    roleId?: string
    draft: StaffRoleInput
  }) => void
  onRequestDeleteRole: (role: StaffRole) => void
  onDirtyChange?: (dirty: boolean) => void
  onEditingRoleIdChange?: (roleId: string | null) => void
  /** Incremented ONLY when a role create/update/delete succeeds (never on employee save). */
  lastSavedRoleId: string | null
  roleSaveVersion: number
  /** Incremented whenever server data is refreshed (409 reload, manual sync, refresh button, or employee save) for baseline-aware 3-way merge. */
  refreshMergeNonce: number
}

function emptyRoleDraft(): StaffRoleInput {
  return {
    name: '',
    description: '',
    permissions: [],
    subjects: [],
  }
}

function roleToDraft(role: StaffRole): StaffRoleInput {
  return {
    name: role.name,
    description: role.description,
    permissions: [...role.permissions],
    subjects: role.subjects.map(s => ({ type: s.type, id: s.id })),
  }
}

export function RoleManagementTab({
  roles,
  permissionCodes,
  departments,
  departmentMap,
  activePeople,
  employeeByOpenId,
  departmentAccessEnabled,
  previewing,
  mutationsPaused = false,
  conflictBanner,
  onReloadWorkspace,
  onRequestSaveRole,
  onRequestDeleteRole,
  onDirtyChange,
  onEditingRoleIdChange,
  lastSavedRoleId,
  roleSaveVersion,
  refreshMergeNonce,
}: RoleManagementTabProps) {
  const { locale, t } = useAdminI18n()
  const [roleSearch, setRoleSearch] = React.useState('')
  const [isCreating, setIsCreating] = React.useState<boolean>(() => roles.length === 0)
  const [selectedRoleId, setSelectedRoleId] = React.useState<string | null>(
    () => roles[0]?.id ?? null
  )
  const [baseline, setBaseline] = React.useState<StaffRoleInput | null>(() =>
    roles[0] ? roleToDraft(roles[0]) : null
  )
  const [draft, setDraft] = React.useState<StaffRoleInput>(() =>
    roles[0] ? roleToDraft(roles[0]) : emptyRoleDraft()
  )
  const [subTab, setSubTab] = React.useState<'permissions' | 'subjects'>('permissions')
  const [validationError, setValidationError] = React.useState<string | null>(null)
  const [mergeNotice, setMergeNotice] = React.useState<string | null>(null)
  const [fieldConflicts, setFieldConflicts] = React.useState<MergeFieldConflict[]>([])
  const [deletedRoleNotice, setDeletedRoleNotice] = React.useState<string | null>(null)

  const draftRef = React.useRef(draft)
  draftRef.current = draft
  const baselineRef = React.useRef(baseline)
  baselineRef.current = baseline
  const fieldConflictsRef = React.useRef(fieldConflicts)
  fieldConflictsRef.current = fieldConflicts
  const isCreatingRef = React.useRef(isCreating)
  isCreatingRef.current = isCreating
  const selectedRoleIdRef = React.useRef(selectedRoleId)
  selectedRoleIdRef.current = selectedRoleId

  const selectedRole = React.useMemo(
    () => (selectedRoleId ? roles.find(r => r.id === selectedRoleId) || null : null),
    [roles, selectedRoleId]
  )

  React.useEffect(() => {
    onEditingRoleIdChange?.(isCreating ? null : selectedRoleId)
  }, [isCreating, selectedRoleId, onEditingRoleIdChange])

  // Sync ONLY after a confirmed role save or delete (never triggered by employee saves!)
  const prevRoleSaveVersionRef = React.useRef(roleSaveVersion)
  React.useEffect(() => {
    if (roleSaveVersion === prevRoleSaveVersionRef.current) return
    prevRoleSaveVersionRef.current = roleSaveVersion
    setValidationError(null)
    setMergeNotice(null)
    setFieldConflicts([])
    fieldConflictsRef.current = []
    setDeletedRoleNotice(null)
    if (lastSavedRoleId) {
      const saved = roles.find(r => r.id === lastSavedRoleId)
      if (saved) {
        const snap = roleToDraft(saved)
        isCreatingRef.current = false
        selectedRoleIdRef.current = saved.id
        baselineRef.current = snap
        draftRef.current = snap
        setIsCreating(false)
        setSelectedRoleId(saved.id)
        setBaseline(snap)
        setDraft(snap)
        return
      }
    }
    if (roles.length > 0) {
      const snap = roleToDraft(roles[0])
      isCreatingRef.current = false
      selectedRoleIdRef.current = roles[0].id
      baselineRef.current = snap
      draftRef.current = snap
      setIsCreating(false)
      setSelectedRoleId(roles[0].id)
      setBaseline(snap)
      setDraft(snap)
    } else {
      const empty = emptyRoleDraft()
      isCreatingRef.current = true
      selectedRoleIdRef.current = null
      baselineRef.current = null
      draftRef.current = empty
      setIsCreating(true)
      setSelectedRoleId(null)
      setBaseline(null)
      setDraft(empty)
    }
  }, [roleSaveVersion, lastSavedRoleId, roles])

  // Baseline-aware 3-way merge on server refresh / 409 conflict reload
  const prevRefreshNonceRef = React.useRef(refreshMergeNonce)
  React.useEffect(() => {
    if (refreshMergeNonce === prevRefreshNonceRef.current) return
    prevRefreshNonceRef.current = refreshMergeNonce

    if (isCreatingRef.current) {
      // Keep new-role draft untouched when server refreshes
      return
    }
    const editingId = selectedRoleIdRef.current
    if (!editingId) {
      return
    }

    const freshRole = roles.find(r => r.id === editingId)
    if (!freshRole) {
      // P2-1 ①: Currently edited role was deleted by another admin -> exit edit mode clearly!
      const prevName = baselineRef.current?.name || draftRef.current.name || ''
      setSelectedRoleId(null)
      setBaseline(null)
      setDraft(emptyRoleDraft())
      setFieldConflicts([])
      setMergeNotice(null)
      setValidationError(null)
      setDeletedRoleNotice(
        locale === 'en'
          ? `The role "${prevName || 'Selected Role'}" was deleted by another administrator. Exited the previous editing state.`
          : `您正在编辑的角色「${prevName || '该角色'}」已被其他管理员删除，已退出原编辑状态。`
      )
      return
    }

    const remoteSnap = roleToDraft(freshRole)
    const baseSnap = baselineRef.current
    const currentDraft = draftRef.current
    const existingConflicts = fieldConflictsRef.current
    if (
      (!baseSnap || !isRoleDraftDirty(currentDraft, baseSnap)) &&
      existingConflicts.length === 0
    ) {
      setBaseline(remoteSnap)
      setDraft(remoteSnap)
      setFieldConflicts([])
      setMergeNotice(null)
      return
    }

    const merged = mergeRoleDraftOnRefresh({
      baseline: baseSnap || remoteSnap,
      draft: currentDraft,
      remote: remoteSnap,
      existingConflicts,
      locale,
    })
    setBaseline(merged.newBaseline)
    setDraft(merged.merged)
    setFieldConflicts(merged.conflicts)
    if (merged.conflicts.length > 0) {
      setMergeNotice(null)
    } else if (merged.remoteChanges.length > 0) {
      setMergeNotice(
        locale === 'en'
          ? `Merged server updates (${merged.remoteChanges.join('; ')}) with your local changes. Review and preview again before saving.`
          : `已按字段增量合并服务端最新变更（${merged.remoteChanges.join('；')}），您的本地修改已保留。请核对后重新点击「预览影响并保存」。`
      )
    }
  }, [refreshMergeNonce, roles, locale])

  const filteredRoles = React.useMemo(() => {
    const q = roleSearch.trim().toLowerCase()
    if (!q) return roles
    return roles.filter(role => {
      const hay = `${role.name} ${role.description}`.toLowerCase()
      return hay.includes(q)
    })
  }, [roles, roleSearch])

  const dirty = React.useMemo(
    () => (isCreating || selectedRoleId !== null ? isRoleDraftDirty(draft, isCreating ? null : baseline) : false),
    [draft, isCreating, baseline, selectedRoleId]
  )

  React.useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  const handleSelectRole = (role: StaffRole) => {
    const snap = roleToDraft(role)
    setIsCreating(false)
    setSelectedRoleId(role.id)
    setBaseline(snap)
    setDraft(snap)
    setValidationError(null)
    setMergeNotice(null)
    setFieldConflicts([])
    setDeletedRoleNotice(null)
  }

  const handleStartCreate = () => {
    setIsCreating(true)
    setSelectedRoleId(null)
    setBaseline(null)
    setDraft(emptyRoleDraft())
    setSubTab('permissions')
    setValidationError(null)
    setMergeNotice(null)
    setFieldConflicts([])
    setDeletedRoleNotice(null)
  }

  const handleResetDraft = () => {
    setValidationError(null)
    setMergeNotice(null)
    setFieldConflicts([])
    if (isCreating) {
      if (roles.length > 0) {
        const snap = roleToDraft(roles[0])
        setIsCreating(false)
        setSelectedRoleId(roles[0].id)
        setBaseline(snap)
        setDraft(snap)
      } else {
        setDraft(emptyRoleDraft())
      }
      return
    }
    if (selectedRole) {
      const snap = roleToDraft(selectedRole)
      setBaseline(snap)
      setDraft(snap)
    } else if (baseline) {
      setDraft({
        name: baseline.name,
        description: baseline.description,
        permissions: [...baseline.permissions],
        subjects: baseline.subjects.map(s => ({ type: s.type, id: s.id })),
      })
    }
  }

  const handleResolveConflict = (field: MergeFieldConflict['field'], choice: 'local' | 'remote') => {
    const conflict = fieldConflicts.find(c => c.field === field)
    if (!conflict) return
    if (field === 'name' && typeof conflict.remoteValue === 'string') {
      const remoteVal = conflict.remoteValue
      setBaseline(prev => (prev ? { ...prev, name: remoteVal } : prev))
      if (choice === 'remote') {
        setDraft(prev => ({ ...prev, name: remoteVal }))
      }
    } else if (field === 'description' && typeof conflict.remoteValue === 'string') {
      const remoteVal = conflict.remoteValue
      setBaseline(prev => (prev ? { ...prev, description: remoteVal } : prev))
      if (choice === 'remote') {
        setDraft(prev => ({ ...prev, description: remoteVal }))
      }
    }
    setFieldConflicts(prev => prev.filter(c => c.field !== field))
  }

  const handlePreviewAndSave = () => {
    if (fieldConflicts.length > 0 || mutationsPaused) return
    const err = validateRoleDraft({
      draft,
      existingRoles: roles,
      editingRoleId: isCreating ? null : selectedRoleId,
      locale,
    })
    if (err) {
      setValidationError(err)
      return
    }
    setValidationError(null)
    onRequestSaveRole({
      mode: isCreating ? 'create' : 'update',
      roleId: isCreating ? undefined : selectedRoleId || undefined,
      draft,
    })
  }

  const deptSubjectCount = draft.subjects.filter(s => s.type === 'department').length
  const personSubjectCount = draft.subjects.filter(s => s.type === 'person').length

  return (
    <div
      className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)]"
      data-testid="role-management-tab"
    >
      {/* Left Rail: Role List */}
      <aside className="flex flex-col rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex items-center justify-between gap-2 border-b border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="h-4 w-4 shrink-0 text-[#0B0B0B] dark:text-zinc-200" />
            <span className="text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
              {t('角色列表', 'Roles')}
            </span>
            <span className="rounded-full border border-[#E5E2DC] bg-[#FFFFFF] px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 tabular-nums dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400">
              {roles.length}
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={handleStartCreate}
            data-testid="role-create-btn"
            className="h-7 bg-[#0B0B0B] px-2.5 text-xs text-[#FFFFFF] hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('新建角色', 'New Role')}
          </Button>
        </div>

        <div className="p-3 space-y-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" />
            <Input
              value={roleSearch}
              onChange={e => setRoleSearch(e.target.value)}
              placeholder={t('搜索角色名称...', 'Search roles...')}
              data-testid="role-list-search"
              className="h-8 border-[#E5E2DC] bg-[#FFFFFF] pl-8 text-xs dark:border-zinc-800 dark:bg-zinc-950"
            />
          </div>

          <div className="max-h-[540px] space-y-1 overflow-y-auto pr-0.5" data-testid="role-list">
            {isCreating && (
              <div
                className="rounded-lg border border-[#0B0B0B] bg-[#F7F6F3] px-3 py-2.5 dark:border-zinc-200 dark:bg-zinc-900"
                data-testid="role-list-draft-item"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                    {draft.name.trim() || t('新建自定义角色（草稿）', 'New Custom Role (Draft)')}
                  </span>
                  <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                    {t('新建', 'New')}
                  </Badge>
                </div>
                <div className="mt-1 text-[11px] text-zinc-500 tabular-nums">
                  {t(
                    `${draft.permissions.length} 项权限 · ${deptSubjectCount} 部门 · ${personSubjectCount} 成员`,
                    `${draft.permissions.length} perms · ${deptSubjectCount} depts · ${personSubjectCount} people`
                  )}
                </div>
              </div>
            )}

            {filteredRoles.length === 0 && !isCreating ? (
              <div className="py-8 text-center text-xs text-zinc-500">
                {roleSearch.trim()
                  ? t('未找到匹配的角色', 'No matching roles')
                  : t('暂无自定义角色，点击右上角新建', 'No roles yet. Click New Role above.')}
              </div>
            ) : (
              filteredRoles.map(role => {
                const isSelected = !isCreating && selectedRoleId === role.id
                const deptCount = role.subjects.filter(s => s.type === 'department').length
                const personCount = role.subjects.filter(s => s.type === 'person').length
                return (
                  <button
                    key={role.id}
                    type="button"
                    onClick={() => handleSelectRole(role)}
                    data-testid={`role-item-${role.id}`}
                    className={cn(
                      'w-full rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer',
                      isSelected
                        ? 'border-[#0B0B0B] bg-[#F7F6F3] dark:border-zinc-200 dark:bg-zinc-900'
                        : 'border-transparent hover:border-[#E5E2DC] hover:bg-[#F7F6F3]/60 dark:hover:border-zinc-800 dark:hover:bg-zinc-900/50'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-[#0B0B0B] dark:text-zinc-100">
                        {role.name}
                      </span>
                      <span className="shrink-0 text-[11px] text-zinc-500 tabular-nums">
                        {t(`${role.permissions.length} 项`, `${role.permissions.length}`)}
                      </span>
                    </div>
                    {role.description && (
                      <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                        {role.description}
                      </p>
                    )}
                    <div className="mt-1.5 flex items-center gap-2 text-[11px] text-zinc-500 tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Building2 className="h-3 w-3" />
                        {t(`${deptCount} 部门`, `${deptCount} depts`)}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Users className="h-3 w-3" />
                        {t(`${personCount} 成员`, `${personCount} staff`)}
                      </span>
                    </div>
                  </button>
                )
              })
            )}
          </div>
        </div>
      </aside>

      {/* Right Workspace: Selected / New Role Editor or Deleted Notice */}
      <section className="flex flex-col rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
        {!isCreating && !selectedRole ? (
          <div
            className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center"
            data-testid="role-deleted-empty-state"
          >
            {deletedRoleNotice ? (
              <div
                className="max-w-lg rounded-xl border border-amber-300 bg-amber-50 p-4 text-left text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
                data-testid="role-deleted-notice"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      {t('该角色已被他人删除', 'Role Was Deleted')}
                    </div>
                    <p className="leading-relaxed">{deletedRoleNotice}</p>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-zinc-500">
                {t('请从左侧选择一个角色或新建自定义角色。', 'Select a role on the left or create a new one.')}
              </p>
            )}
            <div className="flex items-center gap-2">
              {roles.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleSelectRole(roles[0])}
                  className="border-border bg-background text-xs"
                >
                  {t(`查看「${roles[0].name}」`, `Open "${roles[0].name}"`)}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                onClick={handleStartCreate}
                className="bg-primary text-xs text-primary-foreground hover:bg-primary/90"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('新建自定义角色', 'Create Custom Role')}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* Role Metadata Header */}
            <div className="space-y-3 border-b border-[#E5E2DC] p-4 dark:border-zinc-800">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-[#0B0B0B] dark:text-zinc-100">
                    {isCreating
                      ? t('新建自定义角色', 'Create Custom Role')
                      : t('角色配置与授权', 'Role Configuration & Assignments')}
                  </h2>
                  {dirty && (
                    <Badge variant="warning" className="text-[10px]" data-testid="role-dirty-badge">
                      {t('有未保存修改', 'Unsaved changes')}
                    </Badge>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!isCreating && selectedRole && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={previewing || mutationsPaused}
                      onClick={() => onRequestDeleteRole(selectedRole)}
                      data-testid="role-delete-btn"
                      className="h-8 border-red-200 bg-background text-xs text-red-700 hover:bg-red-50 hover:text-red-800 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60 dark:hover:text-red-200"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t('删除角色', 'Delete')}
                    </Button>
                  )}
                  {dirty && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={previewing}
                      onClick={handleResetDraft}
                      data-testid="role-reset-btn"
                      className="h-8 border-border bg-background text-xs text-foreground hover:bg-muted"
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
                      (!isCreating && !dirty)
                    }
                    onClick={handlePreviewAndSave}
                    data-testid="role-save-preview-btn"
                    className="h-8 bg-[#0B0B0B] px-3.5 text-xs text-[#FFFFFF] hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    {previewing
                      ? t('正在计算影响人数...', 'Calculating impact...')
                      : t('预览影响并保存', 'Preview Impact & Save')}
                  </Button>
                </div>
              </div>

              {conflictBanner && (
                <div
                  className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
                  data-testid="role-conflict-banner"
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
                    data-testid="role-conflict-refresh-btn"
                    className="h-7 shrink-0 border-amber-400 bg-background text-xs text-amber-950 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-200 dark:hover:bg-amber-950"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('刷新并合并最新数据', 'Refresh & Merge')}
                  </Button>
                </div>
              )}

              {fieldConflicts.length > 0 && (
                <div
                  className="space-y-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-950 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200"
                  data-testid="role-merge-conflicts"
                >
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-red-700" />
                    {t(
                      '检测到同字段重叠冲突，请逐项确认保留远端或本地修改后再预览保存：',
                      'Overlapping field conflicts detected. Resolve each item before previewing:'
                    )}
                  </div>
                  <div className="space-y-2">
                    {fieldConflicts.map(conflict => (
                      <div
                        key={conflict.field}
                        data-testid={`role-field-conflict-${conflict.field}`}
                        className="rounded-lg border border-red-200 bg-[#FFFFFF] p-2.5 space-y-2 dark:border-red-900/50 dark:bg-zinc-950"
                      >
                        <div className="font-semibold text-[#0B0B0B] dark:text-zinc-100">
                          {conflict.label}
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-[11px]">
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
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => handleResolveConflict(conflict.field, 'remote')}
                            data-testid={`role-conflict-use-remote-${conflict.field}`}
                            className="h-7 border-border bg-background text-[11px]"
                          >
                            {t('采用远端最新', 'Use Server Value')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => handleResolveConflict(conflict.field, 'local')}
                            data-testid={`role-conflict-keep-local-${conflict.field}`}
                            className="h-7 bg-primary text-[11px] text-primary-foreground hover:bg-primary/90"
                          >
                            {t('保留我的修改', 'Keep My Edit')}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {mergeNotice && fieldConflicts.length === 0 && (
                <div
                  className="flex items-start gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs text-[#0B0B0B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
                  data-testid="role-merge-notice"
                >
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" />
                  <span>{mergeNotice}</span>
                </div>
              )}

              {validationError && (
                <div
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
                  data-testid="role-validation-error"
                >
                  {validationError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-[260px_minmax(0,1fr)]">
                <div className="space-y-1">
                  <Label htmlFor="role-name-input" className="text-xs text-zinc-700 dark:text-zinc-300">
                    {t('角色名称', 'Role Name')} *
                  </Label>
                  <Input
                    id="role-name-input"
                    value={draft.name}
                    maxLength={100}
                    onChange={e => {
                      setDraft(prev => ({ ...prev, name: e.target.value }))
                      setValidationError(null)
                    }}
                    placeholder={t('例如：财务审核、客服主管', 'e.g. Finance Reviewer, Support Lead')}
                    data-testid="role-name-input"
                    className="h-9 border-[#E5E2DC] bg-[#FFFFFF] text-xs dark:border-zinc-800 dark:bg-zinc-950"
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="role-desc-input"
                    className="text-xs text-zinc-700 dark:text-zinc-300"
                  >
                    {t('角色职责说明', 'Description')}
                  </Label>
                  <Textarea
                    id="role-desc-input"
                    value={draft.description}
                    maxLength={1000}
                    rows={1}
                    onChange={e => {
                      setDraft(prev => ({ ...prev, description: e.target.value }))
                      setValidationError(null)
                    }}
                    placeholder={t(
                      '简述该角色适用的岗位范围与业务权限...',
                      'Describe who should receive this role and its intended scope...'
                    )}
                    data-testid="role-desc-input"
                    className="min-h-[36px] h-9 resize-none border-[#E5E2DC] bg-[#FFFFFF] py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                  />
                </div>
              </div>
            </div>

            {/* Dual Sub-Tabs: Role Permissions + Assigned Subjects (Shuttle) */}
            <div className="p-4">
              <Tabs
                value={subTab}
                onValueChange={val => setSubTab(val as 'permissions' | 'subjects')}
              >
                <TabsList className="bg-[#F7F6F3] border border-[#E5E2DC] dark:bg-zinc-900 dark:border-zinc-800">
                  <TabsTrigger
                    value="permissions"
                    data-testid="role-subtab-permissions"
                    className="gap-1.5 text-xs"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    {t('角色权限', 'Role Permissions')}
                    <span className="rounded-full bg-[#E5E2DC] px-1.5 py-0 text-[10px] font-semibold text-[#0B0B0B] tabular-nums dark:bg-zinc-800 dark:text-zinc-200">
                      {draft.permissions.length}
                    </span>
                  </TabsTrigger>
                  <TabsTrigger
                    value="subjects"
                    data-testid="role-subtab-subjects"
                    className="gap-1.5 text-xs"
                  >
                    <Users className="h-3.5 w-3.5" />
                    {t('授权对象', 'Assigned Subjects')}
                    <span className="rounded-full bg-[#E5E2DC] px-1.5 py-0 text-[10px] font-semibold text-[#0B0B0B] tabular-nums dark:bg-zinc-800 dark:text-zinc-200">
                      {draft.subjects.length}
                    </span>
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="permissions" className="mt-4">
                  <PermissionMatrix
                    permissionCodes={permissionCodes}
                    selected={draft.permissions}
                    onChange={(next: StaffPermission[]) =>
                      setDraft(prev => ({ ...prev, permissions: next }))
                    }
                    disabled={previewing}
                    testIdPrefix="role-perm"
                  />
                </TabsContent>

                <TabsContent value="subjects" className="mt-4">
                  <RoleSubjectTransfer
                    departments={departments}
                    departmentMap={departmentMap}
                    activePeople={activePeople}
                    employeeByOpenId={employeeByOpenId}
                    subjects={draft.subjects}
                    onChange={(next: StaffRoleSubject[]) =>
                      setDraft(prev => ({ ...prev, subjects: next }))
                    }
                    departmentAccessEnabled={departmentAccessEnabled}
                    disabled={previewing}
                  />
                </TabsContent>
              </Tabs>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
