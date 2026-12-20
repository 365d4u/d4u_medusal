'use client'

import * as React from 'react'
import {
  AlertTriangle,
  Building2,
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
  validateRoleDraft,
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
  conflictBanner: string | null
  onReloadWorkspace: () => void
  onRequestSaveRole: (params: {
    mode: 'create' | 'update'
    roleId?: string
    draft: StaffRoleInput
  }) => void
  onRequestDeleteRole: (role: StaffRole) => void
  /** Incremented whenever a save/delete succeeds so the tab can sync its draft cleanly. */
  lastSavedRoleId: string | null
  saveSuccessNonce: number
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
  conflictBanner,
  onReloadWorkspace,
  onRequestSaveRole,
  onRequestDeleteRole,
  lastSavedRoleId,
  saveSuccessNonce,
}: RoleManagementTabProps) {
  const { locale, t } = useAdminI18n()
  const [roleSearch, setRoleSearch] = React.useState('')
  const [isCreating, setIsCreating] = React.useState<boolean>(() => roles.length === 0)
  const [selectedRoleId, setSelectedRoleId] = React.useState<string | null>(
    () => roles[0]?.id ?? null
  )
  const [draft, setDraft] = React.useState<StaffRoleInput>(() =>
    roles[0] ? roleToDraft(roles[0]) : emptyRoleDraft()
  )
  const [subTab, setSubTab] = React.useState<'permissions' | 'subjects'>('permissions')
  const [validationError, setValidationError] = React.useState<string | null>(null)

  const selectedRole = React.useMemo(
    () => (selectedRoleId ? roles.find(r => r.id === selectedRoleId) || null : null),
    [roles, selectedRoleId]
  )

  // Sync after a successful save/delete
  const prevNonceRef = React.useRef(saveSuccessNonce)
  React.useEffect(() => {
    if (saveSuccessNonce === prevNonceRef.current) return
    prevNonceRef.current = saveSuccessNonce
    setValidationError(null)
    if (lastSavedRoleId) {
      const saved = roles.find(r => r.id === lastSavedRoleId)
      if (saved) {
        setIsCreating(false)
        setSelectedRoleId(saved.id)
        setDraft(roleToDraft(saved))
        return
      }
    }
    if (roles.length > 0) {
      setIsCreating(false)
      setSelectedRoleId(roles[0].id)
      setDraft(roleToDraft(roles[0]))
    } else {
      setIsCreating(true)
      setSelectedRoleId(null)
      setDraft(emptyRoleDraft())
    }
  }, [saveSuccessNonce, lastSavedRoleId, roles])

  // If currently selected role disappears externally (e.g. deleted by another admin) and user is not creating
  React.useEffect(() => {
    if (isCreating) return
    if (selectedRoleId && !roles.some(r => r.id === selectedRoleId)) {
      if (roles.length > 0) {
        setSelectedRoleId(roles[0].id)
        setDraft(roleToDraft(roles[0]))
      } else {
        setIsCreating(true)
        setSelectedRoleId(null)
        setDraft(emptyRoleDraft())
      }
    } else if (!selectedRoleId && roles.length > 0) {
      setSelectedRoleId(roles[0].id)
      setDraft(roleToDraft(roles[0]))
    }
  }, [isCreating, roles, selectedRoleId])

  const filteredRoles = React.useMemo(() => {
    const q = roleSearch.trim().toLowerCase()
    if (!q) return roles
    return roles.filter(role => {
      const hay = `${role.name} ${role.description}`.toLowerCase()
      return hay.includes(q)
    })
  }, [roles, roleSearch])

  const dirty = React.useMemo(
    () => isRoleDraftDirty(draft, isCreating ? null : selectedRole ? roleToDraft(selectedRole) : null),
    [draft, isCreating, selectedRole]
  )

  const handleSelectRole = (role: StaffRole) => {
    setIsCreating(false)
    setSelectedRoleId(role.id)
    setDraft(roleToDraft(role))
    setValidationError(null)
  }

  const handleStartCreate = () => {
    setIsCreating(true)
    setSelectedRoleId(null)
    setDraft(emptyRoleDraft())
    setSubTab('permissions')
    setValidationError(null)
  }

  const handleResetDraft = () => {
    setValidationError(null)
    if (isCreating) {
      if (roles.length > 0) {
        setIsCreating(false)
        setSelectedRoleId(roles[0].id)
        setDraft(roleToDraft(roles[0]))
      } else {
        setDraft(emptyRoleDraft())
      }
      return
    }
    if (selectedRole) {
      setDraft(roleToDraft(selectedRole))
    }
  }

  const handlePreviewAndSave = () => {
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

      {/* Right Workspace: Selected / New Role Editor with Dual Tabs */}
      <section className="flex flex-col rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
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
                  disabled={previewing}
                  onClick={() => onRequestDeleteRole(selectedRole)}
                  data-testid="role-delete-btn"
                  className="h-8 border-red-200 bg-[#FFFFFF] text-xs text-red-700 hover:bg-red-50 hover:text-red-800 dark:border-red-900/60 dark:bg-zinc-950 dark:text-red-400"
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
                  className="h-8 border-[#E5E2DC] bg-[#FFFFFF] text-xs text-[#0B0B0B] hover:bg-[#F7F6F3]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('还原', 'Reset')}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                disabled={previewing || (!isCreating && !dirty)}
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
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>{conflictBanner}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onReloadWorkspace}
                data-testid="role-conflict-refresh-btn"
                className="h-7 shrink-0 border-amber-400 bg-[#FFFFFF] text-xs text-amber-950 hover:bg-amber-100"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t('刷新最新数据', 'Refresh Latest')}
              </Button>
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
      </section>
    </div>
  )
}
