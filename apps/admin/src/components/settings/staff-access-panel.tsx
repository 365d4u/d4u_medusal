'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  KeyRound,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserCog,
  Users,
} from 'lucide-react'
import { AdminApiError } from '@/lib/api-client'
import type { StaffGrant, StaffRole } from '@/lib/admin-types'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  CUSTOM_ORDER_ROLES,
  buildStaffAccessSubmitPayload,
  checkSelfLockoutGuard,
  formatLocaleNumber,
  formatPhase3Error,
  phase3Api,
  sortIamIdentities,
  translateCustomOrderRole,
  translateStaffPage,
  validateStaffIamIntegrity,
  validateStaffUserIntegrity,
  type StaffAccessListResponse,
  type StaffEditorMode,
  type StaffIamIdentityRecord,
  type StaffUserRecord,
} from '@/lib/phase3-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

type StatusFilter = 'all' | 'pending' | 'bound' | 'disabled'
type ListFetchState = 'loading' | 'loaded' | 'error'

interface GrantFields {
  enabled: boolean
  super_admin: boolean
  pages: string[]
  custom_order_role: StaffRole
  create_invoices: boolean
  manage_payment_limit: boolean
}

interface EditorFormState extends GrantFields {
  mode: StaffEditorMode
  user_id: string
  iam_binding_id: string
}

function minimalCreateGrantFields(): GrantFields {
  return {
    enabled: true,
    super_admin: false,
    pages: [],
    custom_order_role: 'staff',
    create_invoices: false,
    manage_payment_limit: false,
  }
}

function grantToFields(grant: StaffGrant | null | undefined): GrantFields {
  if (!grant) return minimalCreateGrantFields()
  return {
    enabled: grant.enabled === true,
    super_admin: grant.super_admin === true,
    pages: Array.isArray(grant.pages) ? [...grant.pages] : [],
    custom_order_role: (grant.custom_order_role || 'staff') as StaffRole,
    create_invoices: grant.create_invoices === true,
    manage_payment_limit: grant.manage_payment_limit === true,
  }
}

function canonicalGrantSnapshot(grant: StaffGrant | null | undefined): string {
  if (grant === undefined) return 'corrupted:missing'
  if (grant === null) return 'null'
  if (typeof grant !== 'object' || Array.isArray(grant)) return 'corrupted:invalid'
  return JSON.stringify({
    enabled: grant.enabled === true,
    super_admin: grant.super_admin === true,
    pages: Array.isArray(grant.pages) ? [...grant.pages].sort() : [],
    custom_order_role: grant.custom_order_role || 'staff',
    create_invoices: grant.create_invoices === true,
    manage_payment_limit: grant.manage_payment_limit === true,
    updated_at: grant.updated_at ?? null,
    updated_by: grant.updated_by ?? null,
  })
}

function iamBindingFingerprint(identity: StaffIamIdentityRecord): string {
  if (!validateStaffIamIntegrity(identity).valid) return 'corrupted:iam'
  return JSON.stringify([
    identity.id,
    identity.issuer,
    identity.subject,
    identity.user_id,
    canonicalGrantSnapshot(identity.grant),
  ])
}

function userFingerprint(user: StaffUserRecord): string {
  if (!validateStaffUserIntegrity(user).valid) return 'corrupted:user'
  return JSON.stringify([user.id, canonicalGrantSnapshot(user.grant)])
}

function userDisplayName(user: StaffUserRecord): string {
  const full = [user.first_name, user.last_name]
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .join(' ')
    .trim()
  return full || user.email || user.id
}

function iamDisplayName(identity: StaffIamIdentityRecord, fallback: string): string {
  if (identity.display_name && identity.display_name.trim()) return identity.display_name.trim()
  return identity.subject || fallback
}

function initialsFrom(name: string): string {
  const clean = name.trim()
  if (!clean) return 'S'
  const parts = clean.split(/\s+/)
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  }
  return clean.slice(0, 2).toUpperCase()
}

export function StaffAccessPanel() {
  const { locale, t } = useAdminI18n()
  const localeRef = React.useRef(locale)
  localeRef.current = locale

  const [data, setData] = React.useState<StaffAccessListResponse | null>(null)
  const [listState, setListState] = React.useState<ListFetchState>('loading')
  const [loadErrorObj, setLoadErrorObj] = React.useState<unknown>(null)
  const [postSaveRefreshWarning, setPostSaveRefreshWarning] = React.useState<string | null>(null)

  const [activeTab, setActiveTab] = React.useState<'iam' | 'users'>('iam')
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all')
  const [searchQuery, setSearchQuery] = React.useState('')
  const [copiedSubject, setCopiedSubject] = React.useState<string | null>(null)

  // Sheet editor state
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const [form, setForm] = React.useState<EditorFormState | null>(null)
  // P0-1: Separate draft strictly for iam_create so switching to iam_bind & back NEVER inherits admin permissions
  const [createDraft, setCreateDraft] = React.useState<GrantFields>(minimalCreateGrantFields)
  // P1-1: Track IAM identity snapshot & target user snapshot independently
  const [iamSnapshot, setIamSnapshot] = React.useState<string | null>(null)
  const [userSnapshot, setUserSnapshot] = React.useState<string | null>(null)
  // P0 CAS: Track expected server-side preconditions for atomic backend transactional CAS
  const [expectedBindingUserId, setExpectedBindingUserId] = React.useState<string | null>(null)
  const [expectedGrantUpdatedAt, setExpectedGrantUpdatedAt] = React.useState<string | null>(null)
  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [submitting, setSubmitting] = React.useState(false)

  const submittingRef = React.useRef(false)
  const loadSeqRef = React.useRef(0)

  const loadList = React.useCallback(async (): Promise<{
    ok: boolean
    data: StaffAccessListResponse | null
    error?: unknown
  }> => {
    const seq = ++loadSeqRef.current
    setListState('loading')
    setLoadErrorObj(null)
    try {
      const res = await phase3Api.getStaffAccess()
      if (seq !== loadSeqRef.current) return { ok: false, data: null }
      setData(res)
      setListState('loaded')
      setPostSaveRefreshWarning(null)
      return { ok: true, data: res }
    } catch (err) {
      if (seq !== loadSeqRef.current) return { ok: false, data: null }
      setLoadErrorObj(err)
      setListState('error')
      return { ok: false, data: null, error: err }
    }
  }, [])

  React.useEffect(() => {
    void loadList()
    return () => {
      ++loadSeqRef.current
    }
  }, [loadList])

  const loadErrorMessage = loadErrorObj ? formatPhase3Error(loadErrorObj, locale) : null
  const isAutomaticReadOnly = Boolean(data?.automatic === true)
  const canOpenEditor = listState === 'loaded' && data !== null && !isAutomaticReadOnly && !submitting

  const sortedIam = React.useMemo(
    () => sortIamIdentities(data?.iam_identities || []),
    [data?.iam_identities]
  )

  const userById = React.useMemo(() => {
    const map = new Map<string, StaffUserRecord>()
    for (const u of data?.users || []) map.set(u.id, u)
    return map
  }, [data?.users])

  const pendingIamCount = React.useMemo(
    () => sortedIam.filter(item => !item.user_id).length,
    [sortedIam]
  )
  const boundIamCount = sortedIam.length - pendingIamCount
  const disabledUsersCount = React.useMemo(
    () =>
      (data?.users || []).filter(
        u => validateStaffUserIntegrity(u).valid && u.grant !== null && !u.grant.enabled
      ).length,
    [data?.users]
  )

  const filteredIam = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return sortedIam.filter(item => {
      const boundUser = item.user_id ? userById.get(item.user_id) : undefined
      const boundValid = boundUser ? validateStaffUserIntegrity(boundUser).valid : false
      const iamValid = validateStaffIamIntegrity(item).valid
      const effectiveGrant = boundValid ? boundUser?.grant : iamValid ? item.grant : null
      const isPending = !item.user_id
      const isDisabled = !isPending && effectiveGrant !== null && effectiveGrant !== undefined && effectiveGrant.enabled === false

      if (statusFilter === 'pending' && !isPending) return false
      if (statusFilter === 'bound' && isPending) return false
      if (statusFilter === 'disabled' && !isDisabled) return false

      if (q) {
        const hay = [
          item.display_name,
          item.email,
          item.subject,
          item.upstream_subject,
          item.user_id,
          boundUser?.email,
          boundUser?.first_name,
          boundUser?.last_name,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [sortedIam, userById, statusFilter, searchQuery])

  const filteredUsers = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return (data?.users || []).filter(u => {
      const isDisabled = validateStaffUserIntegrity(u).valid && u.grant !== null && u.grant.enabled === false
      if (statusFilter === 'disabled' && !isDisabled) return false
      if (statusFilter === 'pending') return false
      if (q) {
        const hay = [u.id, u.email, u.first_name, u.last_name].filter(Boolean).join(' ').toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [data?.users, statusFilter, searchQuery])

  const openIamEditor = (identity: StaffIamIdentityRecord) => {
    if (!canOpenEditor || !data || submittingRef.current) return
    const iamCheck = validateStaffIamIntegrity(identity)
    if (!iamCheck.valid) {
      toast.error(
        t(
          '该 365D IAM 记录权限字段不完整，已禁止编辑以防覆盖数据，请刷新重试。',
          'This IAM identity payload has incomplete grant fields; editing is blocked to prevent overwrite.'
        )
      )
      return
    }
    const boundUser = identity.user_id ? userById.get(identity.user_id) : undefined
    if (identity.user_id) {
      if (!boundUser || !validateStaffUserIntegrity(boundUser).valid) {
        toast.error(
          t(
            '关联账号的权限结构不完整或缺失 grant 字段，已禁止编辑以防覆盖。',
            'Linked user account has an incomplete or missing grant field; editing is blocked.'
          )
        )
        return
      }
      const nextForm: EditorFormState = {
        mode: 'iam_bind',
        iam_binding_id: identity.id,
        user_id: identity.user_id,
        ...grantToFields(boundUser.grant),
      }
      setCreateDraft(minimalCreateGrantFields())
      setForm(nextForm)
      setIamSnapshot(iamBindingFingerprint(identity))
      setUserSnapshot(userFingerprint(boundUser))
      setExpectedBindingUserId(identity.user_id ?? null)
      setExpectedGrantUpdatedAt(boundUser.grant?.updated_at ?? null)
    } else {
      const freshCreate = minimalCreateGrantFields()
      setCreateDraft(freshCreate)
      setForm({
        mode: 'iam_create',
        iam_binding_id: identity.id,
        user_id: '',
        ...freshCreate,
      })
      setIamSnapshot(iamBindingFingerprint(identity))
      setUserSnapshot(null)
      setExpectedBindingUserId(null)
      setExpectedGrantUpdatedAt(null)
    }
    setSubmitError(null)
    setSheetOpen(true)
  }

  const openUserEditor = (user: StaffUserRecord) => {
    if (!canOpenEditor || !data || submittingRef.current) return
    if (!validateStaffUserIntegrity(user).valid) {
      toast.error(
        t(
          '该账号响应缺失或损坏 grant 字段，已禁止保存覆盖，请刷新后重试。',
          'This account response is missing or has a corrupted grant field; saving is blocked.'
        )
      )
      return
    }
    setCreateDraft(minimalCreateGrantFields())
    setForm({
      mode: 'user_edit',
      iam_binding_id: '',
      user_id: user.id,
      ...grantToFields(user.grant),
    })
    setIamSnapshot(null)
    setUserSnapshot(userFingerprint(user))
    setExpectedBindingUserId(null)
    setExpectedGrantUpdatedAt(user.grant?.updated_at ?? null)
    setSubmitError(null)
    setSheetOpen(true)
  }

  const selectedIam = React.useMemo(() => {
    if (!form?.iam_binding_id || !data) return null
    return data.iam_identities.find(i => i.id === form.iam_binding_id) || null
  }, [data, form?.iam_binding_id])

  const selectedUser = React.useMemo(() => {
    if (!form?.user_id || !data) return null
    return data.users.find(u => u.id === form.user_id) || null
  }, [data, form?.user_id])

  const targetIntegrityValid = React.useMemo(() => {
    if (!form) return false
    if (form.mode === 'iam_create') {
      return Boolean(selectedIam && validateStaffIamIntegrity(selectedIam).valid && !selectedIam.user_id)
    }
    if (form.mode === 'iam_bind') {
      return Boolean(
        selectedIam &&
          validateStaffIamIntegrity(selectedIam).valid &&
          selectedUser &&
          validateStaffUserIntegrity(selectedUser).valid
      )
    }
    return Boolean(selectedUser && validateStaffUserIntegrity(selectedUser).valid)
  }, [form, selectedIam, selectedUser])

  const isStale = React.useMemo(() => {
    if (listState !== 'loaded' || !data || !form) return true
    if (form.iam_binding_id) {
      if (
        !selectedIam ||
        !validateStaffIamIntegrity(selectedIam).valid ||
        !iamSnapshot ||
        iamBindingFingerprint(selectedIam) !== iamSnapshot
      ) {
        return true
      }
    }
    if (form.mode === 'iam_bind' || form.mode === 'user_edit') {
      if (form.user_id) {
        if (
          !selectedUser ||
          !validateStaffUserIntegrity(selectedUser).valid ||
          !userSnapshot ||
          userFingerprint(selectedUser) !== userSnapshot
        ) {
          return true
        }
      }
    }
    return false
  }, [listState, data, form, selectedIam, selectedUser, iamSnapshot, userSnapshot])

  const selfGuard = React.useMemo(() => {
    if (!data || !form) {
      return { blocked: false, reason: null, isSelfAccount: false, isSelfIamIdentity: false }
    }
    return checkSelfLockoutGuard({
      selfUserId: data.self,
      targetUserId: form.mode === 'iam_create' ? '' : form.user_id,
      selectedIamIdentity:
        form.mode === 'iam_create' || form.mode === 'iam_bind' ? selectedIam : null,
      enabled: form.enabled,
      superAdmin: form.super_admin,
      locale,
    })
  }, [data, form, selectedIam, locale])

  const updateFormGrantFields = (patch: Partial<GrantFields>) => {
    if (submitting) return
    setForm(prev => {
      if (!prev) return prev
      const next = { ...prev, ...patch }
      // Only persist draft changes into createDraft when actively editing in iam_create mode (P0-1)
      if (prev.mode === 'iam_create') {
        setCreateDraft({
          enabled: next.enabled,
          super_admin: next.super_admin,
          pages: [...next.pages],
          custom_order_role: next.custom_order_role,
          create_invoices: next.create_invoices,
          manage_payment_limit: next.manage_payment_limit,
        })
      }
      return next
    })
    setSubmitError(null)
  }

  const switchToIamCreateMode = () => {
    if (!form || submitting) return
    // P0-1: Always restore independent createDraft (minimal defaults or self-edited create draft)
    setForm(prev =>
      prev
        ? {
            mode: 'iam_create',
            iam_binding_id: prev.iam_binding_id,
            user_id: '',
            ...createDraft,
            pages: [...createDraft.pages],
          }
        : prev
    )
    setUserSnapshot(null)
    setExpectedGrantUpdatedAt(null)
    setSubmitError(null)
  }

  const switchToIamBindMode = () => {
    if (!form || submitting) return
    // P1-1: Never auto-select users[0]; require explicit target selection before saving
    setForm(prev =>
      prev
        ? {
            mode: 'iam_bind',
            iam_binding_id: prev.iam_binding_id,
            user_id: '',
            ...minimalCreateGrantFields(),
          }
        : prev
    )
    setUserSnapshot(null)
    setExpectedGrantUpdatedAt(null)
    setSubmitError(null)
  }

  const handleSelectBindTargetUser = (nextUserId: string) => {
    if (!data || !form || submitting) return
    const targetUser = userById.get(nextUserId)
    if (!targetUser) return
    if (!validateStaffUserIntegrity(targetUser).valid) {
      setSubmitError(
        t(
          '所选目标账号缺失或损坏 grant 字段，已禁止绑定覆盖。',
          'Selected target account has a missing or corrupted grant field; binding is blocked.'
        )
      )
      setUserSnapshot(null)
      setExpectedGrantUpdatedAt(null)
      return
    }
    setForm(prev =>
      prev
        ? {
            ...prev,
            mode: 'iam_bind',
            user_id: targetUser.id,
            ...grantToFields(targetUser.grant),
          }
        : prev
    )
    // P1-1 & P0 CAS: Synchronously establish target user baseline snapshot & expected updated_at
    setUserSnapshot(userFingerprint(targetUser))
    setExpectedGrantUpdatedAt(targetUser.grant?.updated_at ?? null)
    setSubmitError(null)
  }

  const handleTogglePage = (pageId: string, checked: boolean) => {
    if (!form || submitting) return
    const pages = checked
      ? [...new Set([...form.pages, pageId])]
      : form.pages.filter(p => p !== pageId)
    updateFormGrantFields({ pages })
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!data || !form || submittingRef.current) return
    if (isAutomaticReadOnly) {
      setSubmitError(
        t('当前处于自动飞书授权模式，页面为只读，无法手动保存权限。', 'Automatic Feishu access mode is read-only.')
      )
      return
    }
    if (listState !== 'loaded') {
      setSubmitError(
        t('员工列表未处于最新已加载状态，请先刷新列表后再保存。', 'Staff list is not freshly loaded. Refresh before saving.')
      )
      return
    }
    if (!targetIntegrityValid) {
      setSubmitError(
        t('目标记录缺少完整权限结构（grant），已阻止覆盖保存。', 'Target record lacks intact grant data; save blocked.')
      )
      return
    }
    if (isStale) {
      setSubmitError(
        t('员工数据已在后台更新，请先关闭并重新打开编辑抽屉。', 'Staff data changed on server. Reopen the drawer before saving.')
      )
      return
    }

    const built = buildStaffAccessSubmitPayload({
      iamEnabled: data.iam_enabled,
      selfUserId: data.self,
      mode: form.mode,
      userId: form.user_id,
      iamBindingId: form.iam_binding_id,
      selectedIamIdentity:
        form.mode === 'iam_create' || form.mode === 'iam_bind' ? selectedIam : null,
      expectedBindingUserId:
        form.mode === 'iam_create' ? null : form.mode === 'iam_bind' ? expectedBindingUserId : undefined,
      expectedGrantUpdatedAt:
        form.mode === 'iam_bind' || form.mode === 'user_edit' ? expectedGrantUpdatedAt : undefined,
      enabled: form.enabled,
      superAdmin: form.super_admin,
      pages: form.pages,
      customOrderRole: form.custom_order_role,
      createInvoices: form.create_invoices,
      managePaymentLimit: form.manage_payment_limit,
      validPageIds: data.pages.map(p => p.id),
      locale: localeRef.current,
    })

    if (!built.ok) {
      setSubmitError(built.error)
      return
    }

    submittingRef.current = true
    setSubmitting(true)
    setSubmitError(null)

    try {
      // P0-2: Pre-flight live snapshot verification right before POST to catch concurrent bindings/edits
      const freshBeforeSave = await phase3Api.getStaffAccess()
      if (freshBeforeSave.automatic) {
        setData(freshBeforeSave)
        setListState('loaded')
        setSubmitError(
          t('后端已切换为自动飞书授权模式，已中止本次写入。', 'Backend switched to automatic mode; save aborted.')
        )
        return
      }

      if (form.mode === 'iam_create') {
        const freshIam = freshBeforeSave.iam_identities.find(i => i.id === form.iam_binding_id)
        if (!freshIam || !validateStaffIamIntegrity(freshIam).valid) {
          setData(freshBeforeSave)
          setListState('loaded')
          setSubmitError(
            t('预检发现该 IAM 身份不存在或结构异常，已中止提交并刷新列表。', 'Preflight detected missing or corrupted IAM identity; aborted.')
          )
          return
        }
        if (freshIam.user_id !== null || iamBindingFingerprint(freshIam) !== iamSnapshot) {
          setData(freshBeforeSave)
          setListState('loaded')
          setSubmitError(
            t(
              '冲突拦截：该 365D IAM 身份已被其他管理员绑定或变更，已中止本次开通并刷新最新状态，请关闭抽屉重新核对。',
              'Conflict blocked: this 365D IAM identity was already bound or changed by another admin. List refreshed; please reopen and verify.'
            )
          )
          return
        }
      } else if (form.mode === 'iam_bind') {
        const freshIam = freshBeforeSave.iam_identities.find(i => i.id === form.iam_binding_id)
        const freshUser = freshBeforeSave.users.find(u => u.id === form.user_id)
        if (
          !freshIam ||
          !validateStaffIamIntegrity(freshIam).valid ||
          !freshUser ||
          !validateStaffUserIntegrity(freshUser).valid
        ) {
          setData(freshBeforeSave)
          setListState('loaded')
          setSubmitError(
            t('预检发现目标身份或账号数据残缺，已中止提交。', 'Preflight detected incomplete target data; aborted.')
          )
          return
        }
        if (
          iamBindingFingerprint(freshIam) !== iamSnapshot ||
          userFingerprint(freshUser) !== userSnapshot
        ) {
          setData(freshBeforeSave)
          setListState('loaded')
          setSubmitError(
            t(
              '冲突拦截：目标 IAM 身份或账号权限刚刚被他人修改，已中止提交并刷新最新状态，请关闭抽屉重新核对。',
              'Conflict blocked: target IAM identity or user grant changed concurrently. List refreshed; please reopen and verify.'
            )
          )
          return
        }
      } else {
        const freshUser = freshBeforeSave.users.find(u => u.id === form.user_id)
        if (!freshUser || !validateStaffUserIntegrity(freshUser).valid) {
          setData(freshBeforeSave)
          setListState('loaded')
          setSubmitError(
            t('预检发现目标账号缺失完整 grant 数据，已中止提交。', 'Preflight detected incomplete user grant; aborted.')
          )
          return
        }
        if (userFingerprint(freshUser) !== userSnapshot) {
          setData(freshBeforeSave)
          setListState('loaded')
          setSubmitError(
            t(
              '冲突拦截：该员工权限刚刚被其他管理员修改，已中止提交并刷新最新状态，请关闭抽屉重新核对。',
              'Conflict blocked: user grant changed concurrently. List refreshed; please reopen and verify.'
            )
          )
          return
        }
      }

      const savedMode = form.mode
      await phase3Api.saveStaffAccess(built.payload)

      // P0-2: Immediately finish & close the drawer upon POST success so refresh failure NEVER allows duplicate POST
      setSheetOpen(false)
      setForm(null)
      setIamSnapshot(null)
      setUserSnapshot(null)
      setExpectedBindingUserId(null)
      setExpectedGrantUpdatedAt(null)
      setSubmitError(null)

      const refreshed = await loadList()
      if (refreshed.ok) {
        toast.success(
          savedMode === 'iam_create'
            ? t('已为该 365D IAM 员工开通运营台账号与权限', 'Provisioned staff account and permissions')
            : t('员工权限配置已保存生效', 'Staff permissions saved')
        )
      } else {
        setPostSaveRefreshWarning(
          t(
            '权限已保存成功，但后续列表刷新失败，请点击「重试刷新」获取最新状态（刷新成功前已锁定编辑）。',
            'Permissions were saved, but refreshing the list failed. Click Retry to reload latest state (editing locked until refreshed).'
          )
        )
      }
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 409) {
        // P0 CAS: Backend rejected concurrent mutation with 409 Conflict.
        // Keep drawer open (never pretend success), refresh list so stale draft is locked, and explain conflict.
        const detail = err.message && err.message !== `HTTP 409` ? ` (${err.message})` : ''
        setSubmitError(
          localeRef.current === 'en'
            ? `Conflict (409): this 365D IAM identity or staff account was modified concurrently on the server${detail}. Your save was rejected and the list has been refreshed; close and reopen to verify.`
            : `并发冲突拦截（409）：该 365D IAM 身份或账号权限刚刚在服务端被其他管理员修改或绑定${detail}，本次写入已被拒绝。列表已刷新，请关闭抽屉重新核对。`
        )
        void loadList()
      } else {
        setSubmitError(formatPhase3Error(err, localeRef.current))
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const handleCopySubject = async (subject: string) => {
    try {
      await navigator.clipboard?.writeText(subject)
      setCopiedSubject(subject)
      toast.success(t('已复制 IAM Subject', 'Copied IAM Subject'))
      setTimeout(() => setCopiedSubject(prev => (prev === subject ? null : prev)), 1500)
    } catch {
      // Ignore clipboard failures
    }
  }

  const renderGrantBadges = (grant: StaffGrant | null | undefined, intact: boolean) => {
    if (!intact) {
      return (
        <Badge variant="destructive" data-testid="staff-corrupted-grant-badge">
          <ShieldAlert className="h-3 w-3" />
          {t('权限数据残缺（禁止覆盖）', 'Corrupted Grant')}
        </Badge>
      )
    }
    if (!grant) {
      return <Badge variant="muted">{t('未配置', 'Unconfigured')}</Badge>
    }
    if (!grant.enabled) {
      return <Badge variant="destructive">{t('已停用', 'Disabled')}</Badge>
    }
    if (grant.super_admin) {
      return (
        <Badge variant="default">
          <ShieldCheck className="h-3 w-3" />
          {t('超级管理员', 'Superadmin')}
        </Badge>
      )
    }
    return (
      <div className="flex flex-wrap items-center gap-1">
        <Badge variant="success" className="tabular-nums">
          {t(
            `${formatLocaleNumber(grant.pages.length, locale)} 项页面权限`,
            `${formatLocaleNumber(grant.pages.length, locale)} pages`
          )}
        </Badge>
        {grant.custom_order_role && (
          <Badge variant="info">
            {translateCustomOrderRole(grant.custom_order_role, locale)}
          </Badge>
        )}
        {grant.create_invoices && (
          <Badge variant="outline">{t('可开发票', 'Invoices')}</Badge>
        )}
        {grant.manage_payment_limit && (
          <Badge variant="warning">{t('限额豁免', 'Limit Override')}</Badge>
        )}
      </div>
    )
  }

  const isLoaded = listState === 'loaded' && data !== null
  const isError = listState === 'error'
  const isInitialLoading = listState === 'loading' && !data

  const saveDisabled =
    submitting ||
    isAutomaticReadOnly ||
    listState !== 'loaded' ||
    selfGuard.blocked ||
    isStale ||
    !targetIntegrityValid ||
    (form?.mode === 'iam_bind' && !form.user_id)

  return (
    <div className="space-y-6" data-testid="staff-access-panel">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              {t('员工与 365D IAM 权限管理', 'Staff & 365D IAM Permissions')}
            </h1>
            {isLoaded && (
              <Badge variant={data.iam_enabled ? 'success' : 'muted'}>
                <KeyRound className="h-3 w-3" />
                {data.iam_enabled ? t('365D IAM 已启用', '365D IAM Active') : t('传统模式', 'Legacy Mode')}
              </Badge>
            )}
            {isLoaded && pendingIamCount > 0 && (
              <Badge
                variant="warning"
                className="tabular-nums cursor-pointer"
                onClick={() => {
                  setActiveTab('iam')
                  setStatusFilter('pending')
                }}
                data-testid="staff-pending-badge"
              >
                <Clock className="h-3 w-3" />
                {t(
                  `待开通 ${formatLocaleNumber(pendingIamCount, locale)} 人`,
                  `${formatLocaleNumber(pendingIamCount, locale)} Pending Access`
                )}
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            {t(
              '审核通过 365D IAM（飞书）首次登录的待开通员工，分配页面权限矩阵、定制订单角色与发票专项权限。',
              'Approve pending 365D IAM staff identities, assign page-level grants, custom order roles, and invoice/limit permissions.'
            )}
          </p>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={listState === 'loading' || submitting}
          onClick={() => void loadList()}
          data-testid="staff-refresh-btn"
        >
          <RefreshCw className={listState === 'loading' ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          {t('刷新列表', 'Refresh')}
        </Button>
      </div>

      {/* Automatic Mode Read-Only Banner (P2-3) */}
      {isLoaded && isAutomaticReadOnly && (
        <Alert variant="warning" data-testid="staff-automatic-banner">
          <Lock className="h-4 w-4" />
          <AlertTitle className="text-xs">
            {t('当前处于飞书自动授权模式（只读）', 'Automatic Feishu Access Mode (Read-Only)')}
          </AlertTitle>
          <AlertDescription>
            {t(
              '后端启用了自动飞书角色分配（automatic=true），普通员工与超管由后端白名单自动托管，页面已锁定为只读，无法手动修改授权。',
              'Backend automatic Feishu access mode is active (automatic=true). All manual permission writes are disabled.'
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Post-Save Refresh Failure Warning (P0-2) */}
      {postSaveRefreshWarning && (
        <Alert variant="warning" data-testid="staff-post-refresh-warning">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>{t('权限已保存，但列表刷新失败', 'Saved, but list refresh failed')}</AlertTitle>
              <AlertDescription>{postSaveRefreshWarning}</AlertDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="bg-background shrink-0"
              onClick={() => void loadList()}
              data-testid="staff-post-refresh-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试刷新', 'Retry Refresh')}
            </Button>
          </div>
        </Alert>
      )}

      {/* Load Error */}
      {isError && loadErrorMessage && !postSaveRefreshWarning && (
        <Alert variant="destructive" data-testid="staff-load-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>{t('加载员工权限列表失败', 'Failed to load staff access list')}</AlertTitle>
              <AlertDescription>{loadErrorMessage}</AlertDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="bg-background shrink-0"
              onClick={() => void loadList()}
              data-testid="staff-load-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </div>
        </Alert>
      )}

      {/* Pending Banner (only when loaded!) */}
      {isLoaded && pendingIamCount > 0 && (
        <Alert variant="warning" data-testid="staff-pending-banner">
          <Clock className="h-4 w-4" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>
                {t(
                  `当前有 ${formatLocaleNumber(pendingIamCount, locale)} 位 365D IAM 员工等待开通（Admin Access Pending）`,
                  `${formatLocaleNumber(pendingIamCount, locale)} 365D IAM staff member(s) awaiting Admin Access`
                )}
              </AlertTitle>
              <AlertDescription>
                {t(
                  '待开通员工已置顶高亮，点击右侧「开通授权」即可创建运营台账号或绑定已有账号。',
                  'Pending identities are pinned at the top. Click "Grant Access" to provision or bind their account.'
                )}
              </AlertDescription>
            </div>
            {statusFilter !== 'pending' && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="bg-background shrink-0"
                onClick={() => {
                  setActiveTab('iam')
                  setStatusFilter('pending')
                }}
              >
                {t('仅看待开通', 'Show Pending Only')}
              </Button>
            )}
          </div>
        </Alert>
      )}

      {/* KPI Strip (P1-6: Never shows 0 or "All provisioned" during error!) */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card data-testid="staff-kpi-total-iam">
          <CardHeader className="pb-2">
            <CardDescription>{t('365D IAM 身份总数', '365D IAM Identities')}</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {isInitialLoading ? (
                <Skeleton className="h-7 w-14" />
              ) : isLoaded ? (
                formatLocaleNumber(sortedIam.length, locale)
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground tabular-nums">
            {isLoaded
              ? t(
                  `已绑定 ${formatLocaleNumber(boundIamCount, locale)} · 待开通 ${formatLocaleNumber(pendingIamCount, locale)}`,
                  `Bound ${formatLocaleNumber(boundIamCount, locale)} · Pending ${formatLocaleNumber(pendingIamCount, locale)}`
                )
              : t('暂未获取最新统计', 'Latest count unavailable')}
          </CardContent>
        </Card>

        <Card
          className={isLoaded ? 'cursor-pointer transition-colors hover:bg-zinc-50/80' : undefined}
          onClick={() => {
            if (!isLoaded) return
            setActiveTab('iam')
            setStatusFilter(statusFilter === 'pending' ? 'all' : 'pending')
          }}
          data-testid="staff-kpi-pending"
        >
          <CardHeader className="pb-2">
            <CardDescription>{t('待开通授权', 'Admin Access Pending')}</CardDescription>
            <CardTitle
              className={
                isLoaded && pendingIamCount > 0
                  ? 'text-2xl font-semibold tabular-nums text-amber-700'
                  : 'text-2xl font-semibold tabular-nums'
              }
            >
              {isInitialLoading ? (
                <Skeleton className="h-7 w-14" />
              ) : isLoaded ? (
                formatLocaleNumber(pendingIamCount, locale)
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {!isLoaded
              ? t('等待列表刷新后显示', 'Retry to load pending count')
              : pendingIamCount > 0
                ? t('点击快速筛选待开通员工', 'Click to filter pending identities')
                : t('所有 IAM 身份均已开通', 'All IAM identities provisioned')}
          </CardContent>
        </Card>

        <Card data-testid="staff-kpi-accounts">
          <CardHeader className="pb-2">
            <CardDescription>{t('运营台账号总数', 'Admin Accounts')}</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {isInitialLoading ? (
                <Skeleton className="h-7 w-14" />
              ) : isLoaded ? (
                formatLocaleNumber(data.users.length, locale)
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground tabular-nums">
            {isLoaded
              ? t(
                  `有效 ${formatLocaleNumber(data.users.length - disabledUsersCount, locale)} · 已停用 ${formatLocaleNumber(disabledUsersCount, locale)}`,
                  `Active ${formatLocaleNumber(data.users.length - disabledUsersCount, locale)} · Disabled ${formatLocaleNumber(disabledUsersCount, locale)}`
                )
              : t('暂未获取最新统计', 'Latest count unavailable')}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t('页面权限模块', 'Permission Modules')}</CardDescription>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {isInitialLoading ? (
                <Skeleton className="h-7 w-14" />
              ) : isLoaded ? (
                formatLocaleNumber(data.pages.length, locale)
              ) : (
                '—'
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {t('细粒度页面与定制角色矩阵', 'Granular page & role matrix')}
          </CardContent>
        </Card>
      </div>

      {/* Filter & Search Toolbar */}
      <Card>
        <CardContent className="flex flex-col gap-3 pt-5 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', zh: '全部', en: 'All' },
                {
                  id: 'pending',
                  zh: isLoaded ? `待开通 (${formatLocaleNumber(pendingIamCount, locale)})` : '待开通',
                  en: isLoaded ? `Pending (${formatLocaleNumber(pendingIamCount, locale)})` : 'Pending',
                },
                {
                  id: 'bound',
                  zh: isLoaded ? `已绑定 (${formatLocaleNumber(boundIamCount, locale)})` : '已绑定',
                  en: isLoaded ? `Bound (${formatLocaleNumber(boundIamCount, locale)})` : 'Bound',
                },
                { id: 'disabled', zh: '已停用', en: 'Disabled' },
              ] as const
            ).map(f => (
              <Button
                key={f.id}
                type="button"
                size="sm"
                variant={statusFilter === f.id ? 'default' : 'outline'}
                onClick={() => setStatusFilter(f.id)}
                data-testid={`staff-filter-${f.id}`}
              >
                {t(f.zh, f.en)}
              </Button>
            ))}
          </div>

          <div className="relative w-full md:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={t('搜索姓名、邮箱或 IAM Subject...', 'Search name, email, or IAM subject...')}
              className="pl-8"
              data-testid="staff-search-input"
            />
          </div>
        </CardContent>
      </Card>

      {/* Main Lists Tabs */}
      <Tabs value={activeTab} onValueChange={v => setActiveTab(v as 'iam' | 'users')}>
        <TabsList>
          <TabsTrigger value="iam" data-testid="staff-tab-iam">
            <KeyRound className="mr-1.5 h-3.5 w-3.5" />
            {t('365D IAM 员工身份', '365D IAM Identities')}{' '}
            ({isLoaded ? formatLocaleNumber(filteredIam.length, locale) : '—'})
          </TabsTrigger>
          <TabsTrigger value="users" data-testid="staff-tab-users">
            <Users className="mr-1.5 h-3.5 w-3.5" />
            {t('运营台账号列表', 'Admin Accounts')}{' '}
            ({isLoaded ? formatLocaleNumber(filteredUsers.length, locale) : '—'})
          </TabsTrigger>
        </TabsList>

        {/* IAM Identities Table */}
        <TabsContent value="iam">
          <Card className="overflow-hidden">
            {isInitialLoading ? (
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </CardContent>
            ) : isError ? (
              <CardContent className="py-10 text-center space-y-3" data-testid="staff-iam-error-state">
                <div className="text-sm text-muted-foreground">
                  {t(
                    '列表刷新失败，为防止基于过期数据误授权，已暂停操作。请点击重试加载最新员工列表。',
                    'List unavailable; editing is paused to prevent stale overwrites. Click Retry to reload.'
                  )}
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => void loadList()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </CardContent>
            ) : filteredIam.length === 0 ? (
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                {t('当前筛选条件下暂无 365D IAM 员工记录。', 'No 365D IAM identities match the current filter.')}
              </CardContent>
            ) : (
              <Table data-testid="staff-iam-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('开通状态', 'Access State')}</TableHead>
                    <TableHead>{t('员工姓名与邮箱', 'Staff Member')}</TableHead>
                    <TableHead>{t('365D IAM Subject / 上游身份', 'IAM Subject / Upstream')}</TableHead>
                    <TableHead>{t('绑定账号与权限摘要', 'Bound Account & Grants')}</TableHead>
                    <TableHead>{t('最近登录', 'Last Sign-in')}</TableHead>
                    <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredIam.map(identity => {
                    const isPending = !identity.user_id
                    const isSelf = Boolean(identity.user_id && identity.user_id === data?.self)
                    const boundUser = identity.user_id ? userById.get(identity.user_id) : undefined
                    const iamIntact = validateStaffIamIntegrity(identity).valid
                    const boundIntact = !identity.user_id || Boolean(boundUser && validateStaffUserIntegrity(boundUser).valid)
                    const rowIntact = iamIntact && boundIntact
                    const effectiveGrant = boundUser?.grant ?? identity.grant
                    const name = iamDisplayName(identity, t('未命名员工', 'Unnamed Staff'))
                    const rowActionDisabled = !canOpenEditor || !rowIntact
                    return (
                      <TableRow
                        key={identity.id}
                        className={
                          isPending
                            ? 'cursor-pointer bg-amber-50/50 hover:bg-amber-50'
                            : 'cursor-pointer'
                        }
                        onClick={() => {
                          if (!rowActionDisabled) openIamEditor(identity)
                        }}
                        data-testid={`iam-identity-row-${identity.id}`}
                      >
                        <TableCell className="whitespace-nowrap">
                          {isPending ? (
                            <Badge variant="warning" data-testid={`iam-pending-pill-${identity.id}`}>
                              <Clock className="h-3 w-3" />
                              {t('待开通', 'Pending')}
                            </Badge>
                          ) : (
                            <Badge variant="success">
                              <UserCheck className="h-3 w-3" />
                              {t('已绑定', 'Bound')}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2.5">
                            <Avatar className="h-8 w-8">
                              <AvatarFallback className="text-xs font-semibold">
                                {initialsFrom(name)}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-foreground">{name}</span>
                                {isSelf && (
                                  <Badge variant="default" className="text-[10px]">
                                    {t('当前超管', 'Current You')}
                                  </Badge>
                                )}
                              </div>
                              <div className="truncate text-xs text-muted-foreground">
                                {identity.email || t('未返回邮箱', 'No email')}
                              </div>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <div className="flex items-center gap-1.5">
                              <code className="max-w-[180px] truncate rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                                {identity.subject}
                              </code>
                              <button
                                type="button"
                                onClick={e => {
                                  e.stopPropagation()
                                  void handleCopySubject(identity.subject)
                                }}
                                aria-label={t('复制 Subject', 'Copy Subject')}
                                className="inline-flex items-center rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer"
                              >
                                {copiedSubject === identity.subject ? (
                                  <Check className="h-3 w-3 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </div>
                            {identity.upstream_subject && (
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {identity.upstream_provider === 'feishu' ? 'Feishu: ' : ''}
                                {identity.upstream_subject}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          {isPending ? (
                            <div className="space-y-1">
                              <span className="text-xs text-amber-800">
                                {t('尚未分配运营台账号（Admin Access Pending）', 'No bound admin account yet')}
                              </span>
                              {!rowIntact && <div>{renderGrantBadges(effectiveGrant, false)}</div>}
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <div className="text-xs font-medium text-foreground">
                                {boundUser ? userDisplayName(boundUser) : identity.user_id}
                              </div>
                              {renderGrantBadges(effectiveGrant, rowIntact)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                          {formatDateTime(identity.last_login_at, locale)}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          <Button
                            type="button"
                            size="sm"
                            variant={isPending ? 'default' : 'outline'}
                            disabled={rowActionDisabled}
                            onClick={e => {
                              e.stopPropagation()
                              openIamEditor(identity)
                            }}
                            data-testid={`iam-edit-btn-${identity.id}`}
                          >
                            <UserCog className="h-3.5 w-3.5" />
                            {isPending ? t('开通授权', 'Grant Access') : t('编辑权限', 'Edit Access')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </Card>
        </TabsContent>

        {/* Direct Admin Users Table */}
        <TabsContent value="users">
          <Card className="overflow-hidden">
            {isInitialLoading ? (
              <CardContent className="space-y-3 pt-6">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </CardContent>
            ) : isError ? (
              <CardContent className="py-10 text-center space-y-3">
                <div className="text-sm text-muted-foreground">
                  {t('列表加载失败，请点击重试刷新后再进行编辑。', 'Failed to load accounts. Retry before editing.')}
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => void loadList()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </CardContent>
            ) : filteredUsers.length === 0 ? (
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                {t('暂无匹配的运营台账号。', 'No matching admin accounts.')}
              </CardContent>
            ) : (
              <Table data-testid="staff-users-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('运营台账号', 'Admin Account')}</TableHead>
                    <TableHead>{t('权限状态', 'Grant Summary')}</TableHead>
                    <TableHead>{t('定制角色', 'Custom Role')}</TableHead>
                    <TableHead>{t('最近更新', 'Updated At')}</TableHead>
                    <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredUsers.map(user => {
                    const isSelf = user.id === data?.self
                    const intact = validateStaffUserIntegrity(user).valid
                    const disabled = !canOpenEditor || !intact
                    return (
                      <TableRow
                        key={user.id}
                        className={disabled ? 'opacity-75' : 'cursor-pointer'}
                        onClick={() => {
                          if (!disabled) openUserEditor(user)
                        }}
                        data-testid={`staff-user-row-${user.id}`}
                      >
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="font-medium text-foreground">{userDisplayName(user)}</span>
                              {isSelf && (
                                <Badge variant="default" className="text-[10px]">
                                  {t('当前超管', 'Current You')}
                                </Badge>
                              )}
                            </div>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {user.email || user.id}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>{renderGrantBadges(user.grant, intact)}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {intact ? translateCustomOrderRole(user.grant?.custom_order_role, locale) : '—'}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                          {intact ? formatDateTime(user.grant?.updated_at, locale) : '—'}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={disabled}
                            onClick={e => {
                              e.stopPropagation()
                              openUserEditor(user)
                            }}
                            data-testid={`staff-user-edit-btn-${user.id}`}
                          >
                            <UserCog className="h-3.5 w-3.5" />
                            {t('编辑权限', 'Edit Access')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </Card>
        </TabsContent>
      </Tabs>

      {/* Permission Editor Sheet Drawer */}
      <Sheet
        open={sheetOpen}
        onOpenChange={open => {
          if (!submitting) {
            setSheetOpen(open)
            if (!open) {
              setForm(null)
              setSubmitError(null)
            }
          }
        }}
      >
        <SheetContent
          side="right"
          className="w-full sm:max-w-xl p-0"
          data-testid="staff-permission-sheet"
        >
          <SheetHeader>
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle>
                {form?.mode === 'iam_create'
                  ? t('开通 365D IAM 员工权限', 'Provision 365D IAM Staff')
                  : t('编辑员工权限矩阵', 'Edit Staff Permissions')}
              </SheetTitle>
              {selectedIam && !selectedIam.user_id && (
                <Badge variant="warning">{t('待开通', 'Pending')}</Badge>
              )}
              {selfGuard.isSelfAccount && (
                <Badge variant="default">{t('当前登录超管', 'Current Superadmin')}</Badge>
              )}
            </div>
            <SheetDescription>
              {selectedIam
                ? `${iamDisplayName(selectedIam, 'IAM Staff')} · ${selectedIam.email || selectedIam.subject}`
                : selectedUser
                  ? `${userDisplayName(selectedUser)} · ${selectedUser.id}`
                  : ''}
            </SheetDescription>
          </SheetHeader>

          {form && data && (
            <form onSubmit={handleSave} className="flex flex-1 flex-col overflow-hidden">
              <ScrollArea className="flex-1 px-6 py-5">
                <div className="space-y-5 pb-4">
                  {/* Self-Lockout Protection Notice */}
                  {selfGuard.isSelfAccount && (
                    <Alert variant="warning" data-testid="staff-self-lockout-warning">
                      <ShieldCheck className="h-4 w-4" />
                      <AlertTitle className="text-xs">
                        {t('当前登录超管防自锁保护已生效', 'Self-Lockout Protection Active')}
                      </AlertTitle>
                      <AlertDescription>
                        {t(
                          '为防止误锁自己，当前登录超管的「启用状态」「超级管理员」与 IAM 身份绑定已锁定；如需变更请由另一位超管操作。',
                          'Your own enabled state, super administrator status, and IAM binding are locked to prevent accidental lockout.'
                        )}
                      </AlertDescription>
                    </Alert>
                  )}

                  {submitError && (
                    <Alert variant="destructive" data-testid="staff-sheet-error">
                      <AlertTriangle className="h-4 w-4" />
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <AlertDescription>{submitError}</AlertDescription>
                        {(!targetIntegrityValid || isStale || listState === 'error') && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="bg-background shrink-0"
                            disabled={listState === 'loading' || submitting}
                            onClick={() => void loadList()}
                            data-testid="staff-sheet-retry-btn"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            {t('重试刷新', 'Retry')}
                          </Button>
                        )}
                      </div>
                    </Alert>
                  )}

                  {/* IAM Account Binding Mode Selector (for pending IAM identities) */}
                  {selectedIam && !selectedIam.user_id && (
                    <div className="space-y-2.5 rounded-lg border border-border bg-zinc-50/70 p-4">
                      <Label className="text-xs font-semibold text-foreground">
                        {t('开通方式', 'Provisioning Mode')}
                      </Label>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={form.mode === 'iam_create' ? 'default' : 'outline'}
                          onClick={switchToIamCreateMode}
                          data-testid="staff-mode-iam-create"
                        >
                          {t('创建新运营台账号', 'Create New Account')}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={form.mode === 'iam_bind' ? 'default' : 'outline'}
                          onClick={switchToIamBindMode}
                          data-testid="staff-mode-iam-bind"
                        >
                          {t('绑定已有账号', 'Bind Existing Account')}
                        </Button>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        {form.mode === 'iam_create'
                          ? t(
                              '新建账号始终使用独立最小权限草稿，不会继承任何已有账号的高级权限。',
                              'New account mode always uses its own minimal draft and never inherits another user’s grant.'
                            )
                          : t(
                              '请显式选择目标运营台账号；选择后将载入该账号的真实权限供核对或调整。',
                              'Explicitly choose an existing account to load and review its current grant.'
                            )}
                      </p>
                    </div>
                  )}

                  {/* Bind target selector when in iam_bind mode */}
                  {form.mode === 'iam_bind' && selectedIam && (
                    <div className="space-y-1.5">
                      <Label htmlFor="staff-bind-user-select" className="text-xs font-medium">
                        {t('绑定的运营台账号', 'Bound Admin Account')}
                      </Label>
                      <Select
                        value={form.user_id || '__none__'}
                        disabled={selfGuard.isSelfIamIdentity || submitting}
                        onValueChange={val => {
                          if (val === '__none__') return
                          handleSelectBindTargetUser(val)
                        }}
                      >
                        <SelectTrigger id="staff-bind-user-select" data-testid="staff-bind-user-select">
                          <SelectValue placeholder={t('请选择目标账号', 'Select an account')} />
                        </SelectTrigger>
                        <SelectContent>
                          {!form.user_id && (
                            <SelectItem value="__none__" disabled>
                              {t('请选择要绑定的已有账号...', 'Choose an existing account...')}
                            </SelectItem>
                          )}
                          {data.users.map(u => {
                            const intact = validateStaffUserIntegrity(u).valid
                            return (
                              <SelectItem key={u.id} value={u.id} disabled={!intact}>
                                {userDisplayName(u)} ({u.email || u.id})
                                {!intact ? ` [${t('权限残缺', 'Corrupted')}]` : ''}
                              </SelectItem>
                            )
                          })}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  {/* Hide/disable grant fields until a target user is explicitly picked in iam_bind */}
                  {form.mode === 'iam_bind' && !form.user_id ? (
                    <Alert>
                      <AlertDescription className="text-xs">
                        {t(
                          '请先在上方下拉框中明确选择要绑定的运营台账号，选择后将自动加载该账号当前权限矩阵。',
                          'Select a target admin account above first to load its current permissions.'
                        )}
                      </AlertDescription>
                    </Alert>
                  ) : (
                    <>
                      {/* Core Access Toggles */}
                      <div className="space-y-3 rounded-lg border border-border bg-background p-4">
                        <div className="text-xs font-semibold text-foreground">
                          {t('账号访问与最高权限', 'Access Status & Role Elevation')}
                        </div>

                        <label className="flex items-start gap-3 cursor-pointer">
                          <Checkbox
                            checked={form.enabled}
                            disabled={selfGuard.isSelfAccount || submitting}
                            onCheckedChange={checked =>
                              updateFormGrantFields({ enabled: checked === true })
                            }
                            data-testid="staff-toggle-enabled"
                          />
                          <div className="space-y-0.5 leading-tight">
                            <div className="text-sm font-medium text-foreground">
                              {t('启用运营台访问授权', 'Enable Admin Console Access')}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {t(
                                '关闭后该员工将立即被拒绝访问所有运营台 API 与页面。',
                                'Disabling immediately revokes console API and page access.'
                              )}
                            </div>
                          </div>
                        </label>

                        <Separator />

                        <label className="flex items-start gap-3 cursor-pointer">
                          <Checkbox
                            checked={form.super_admin}
                            disabled={selfGuard.isSelfAccount || submitting}
                            onCheckedChange={checked =>
                              updateFormGrantFields({ super_admin: checked === true })
                            }
                            data-testid="staff-toggle-superadmin"
                          />
                          <div className="space-y-0.5 leading-tight">
                            <div className="text-sm font-medium text-foreground">
                              {t('超级管理员（Super Administrator）', 'Super Administrator')}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {t(
                                '拥有全部页面读写、S4 特批、追踪派发与员工权限分配权。',
                                'Full access across all pages, S4 overrides, tracking writes, and staff management.'
                              )}
                            </div>
                          </div>
                        </label>
                      </div>

                      {/* Page Permission Matrix */}
                      <div className="space-y-3 rounded-lg border border-border bg-background p-4">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-xs font-semibold text-foreground">
                              {t('可访问页面权限矩阵', 'Page Permissions Matrix')}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {form.super_admin
                                ? t('超级管理员自动拥有全部页面权限', 'Super administrators automatically have all pages')
                                : t('按需勾选该员工可见并可调用的业务模块', 'Select allowed console modules')}
                            </div>
                          </div>
                          {!form.super_admin && (
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 px-2 text-xs"
                                onClick={() =>
                                  updateFormGrantFields({ pages: data.pages.map(p => p.id) })
                                }
                              >
                                {t('全选', 'All')}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 px-2 text-xs"
                                onClick={() => updateFormGrantFields({ pages: [] })}
                              >
                                {t('清空', 'Clear')}
                              </Button>
                            </div>
                          )}
                        </div>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {data.pages.map(page => {
                            const checked = form.super_admin || form.pages.includes(page.id)
                            return (
                              <label
                                key={page.id}
                                className="flex items-center gap-2.5 rounded-md border border-border bg-zinc-50/60 px-3 py-2 text-xs cursor-pointer hover:bg-zinc-50"
                                data-testid={`staff-page-checkbox-label-${page.id}`}
                              >
                                <Checkbox
                                  checked={checked}
                                  disabled={form.super_admin || submitting}
                                  onCheckedChange={v => handleTogglePage(page.id, v === true)}
                                  data-testid={`staff-page-checkbox-${page.id}`}
                                />
                                <div className="min-w-0">
                                  <div className="truncate font-medium text-foreground">
                                    {translateStaffPage(page.id, locale, page.label)}
                                  </div>
                                  <div className="truncate font-mono text-[10px] text-muted-foreground">
                                    {page.id}
                                  </div>
                                </div>
                              </label>
                            )
                          })}
                        </div>
                      </div>

                      {/* Custom Order Role & Invoice Permissions */}
                      <div className="space-y-4 rounded-lg border border-border bg-background p-4">
                        <div className="text-xs font-semibold text-foreground">
                          {t('定制履约角色与发票专项权限', 'Custom Order Role & Invoice Permissions')}
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor="staff-custom-role" className="text-xs text-muted-foreground">
                            {t('定制订单角色', 'Custom Order Role')}
                          </Label>
                          <Select
                            value={form.custom_order_role}
                            disabled={submitting}
                            onValueChange={val =>
                              updateFormGrantFields({ custom_order_role: val as StaffRole })
                            }
                          >
                            <SelectTrigger id="staff-custom-role" data-testid="staff-custom-role-select">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {CUSTOM_ORDER_ROLES.map(role => (
                                <SelectItem key={role} value={role}>
                                  {translateCustomOrderRole(role, locale)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <Separator />

                        <label className="flex items-start gap-3 cursor-pointer">
                          <Checkbox
                            checked={form.create_invoices}
                            disabled={submitting}
                            onCheckedChange={checked =>
                              updateFormGrantFields({ create_invoices: checked === true })
                            }
                            data-testid="staff-toggle-create-invoices"
                          />
                          <div className="space-y-0.5 leading-tight">
                            <div className="text-sm font-medium text-foreground">
                              {t('允许创建历史发票（create_invoices）', 'Create Invoices')}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {t('授权发票开具与账单推送能力', 'Allows creating and issuing legacy invoices')}
                            </div>
                          </div>
                        </label>

                        <label className="flex items-start gap-3 cursor-pointer">
                          <Checkbox
                            checked={form.manage_payment_limit}
                            disabled={submitting}
                            onCheckedChange={checked =>
                              updateFormGrantFields({ manage_payment_limit: checked === true })
                            }
                            data-testid="staff-toggle-payment-limit"
                          />
                          <div className="space-y-0.5 leading-tight">
                            <div className="text-sm font-medium text-foreground">
                              {t('大额收款限额管理 / 豁免（manage_payment_limit）', 'Manage Payment Limit / Exemption')}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {t(
                                '允许为大额订单申请或调整 Oceanpayment 限额策略',
                                'Allows managing Oceanpayment order thresholds and exemptions'
                              )}
                            </div>
                          </div>
                        </label>
                      </div>
                    </>
                  )}
                </div>
              </ScrollArea>

              <SheetFooter className="bg-background">
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => {
                    setSheetOpen(false)
                    setForm(null)
                    setSubmitError(null)
                  }}
                >
                  {t('取消', 'Cancel')}
                </Button>
                <Button
                  type="submit"
                  disabled={saveDisabled}
                  data-testid="staff-save-btn"
                >
                  {submitting
                    ? t('保存中...', 'Saving...')
                    : form.mode === 'iam_create'
                      ? t('确认开通并保存', 'Provision & Save')
                      : t('保存权限配置', 'Save Permissions')}
                </Button>
              </SheetFooter>
            </form>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
