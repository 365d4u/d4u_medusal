import { StaffBoundary } from '../../../lib/staff-boundary'
import { defineRouteConfig } from '@medusajs/admin-sdk'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Skeleton,
  StatusBadge,
  Table,
  Text,
} from '@medusajs/ui'
import {
  ArrowPath,
  CheckMini,
  Key,
  ShieldCheck,
  Users,
} from '@medusajs/icons'
import { StaffSessionBar } from '../../../components/staff-iam/StaffSessionBar'
import { translateAdmin, useAdminI18n, type AdminTranslateFn } from '../../../lib/admin-i18n'
import {
  buildStaffAccessSubmitPayload,
  checkSelfLockoutGuard,
  formatIamIdentityDisplay,
  formatStaffDateTime,
  formatStaffUserDisplay,
  getCustomOrderRoleOptions,
  getStaffPageLabel,
  mapStaffAccessErrorMessage,
  sortIamIdentities,
  type CustomOrderRole,
  type StaffAccessListResponse,
  type StaffGrant,
  type StaffIamIdentityRecord,
  type StaffUserRecord,
} from '../../../lib/staff-iam'

type EditorMode = 'iam_create' | 'iam_bind' | 'user_edit' | 'legacy_feishu_create'

interface EditorFormState {
  mode: EditorMode
  user_id: string
  iam_binding_id: string
  legacy_identity: string
  enabled: boolean
  super_admin: boolean
  pages: string[]
  create_invoices: boolean
  manage_payment_limit: boolean
  custom_order_role: CustomOrderRole
}

const DEFAULT_FORM: EditorFormState = {
  mode: 'user_edit',
  user_id: '',
  iam_binding_id: '',
  legacy_identity: '',
  ...grantToFormFields(null),
}

function grantToFormFields(grant: StaffGrant | null | undefined) {
  return {
    enabled: grant ? grant.enabled === true : true,
    super_admin: grant?.super_admin === true,
    pages: Array.isArray(grant?.pages) ? [...grant.pages] : [],
    create_invoices: grant?.create_invoices === true,
    manage_payment_limit: grant?.manage_payment_limit === true,
    custom_order_role: (grant?.custom_order_role || 'staff') as CustomOrderRole,
  }
}

interface EditContext {
  editVersion: number
  targetKey: string
}

function targetKey(form: EditorFormState) {
  return JSON.stringify([form.mode, form.iam_binding_id, form.user_id, form.legacy_identity])
}

function grantSnapshot(grant: StaffGrant | null | undefined) {
  return grant && { ...grantToFormFields(grant), updated_at: grant.updated_at, updated_by: grant.updated_by }
}

// Compare server state only. Local field edits and changes to display names or last login
// must not invalidate an otherwise unchanged draft.
function targetSnapshot(data: StaffAccessListResponse, form: EditorFormState) {
  const iam = data.iam_identities.find(item => item.id === form.iam_binding_id)
  const user = data.users.find(item => item.id === form.user_id)
  const legacy = data.identities.find(item => item.identity === form.legacy_identity)
  if ((form.iam_binding_id && !iam) || (form.user_id && !user) || (form.legacy_identity && !legacy)) {
    return null
  }
  return JSON.stringify([
    data.self, data.iam_enabled, data.automatic,
    iam && [iam.issuer, iam.subject, iam.user_id, grantSnapshot(iam.grant)],
    grantSnapshot(user?.grant),
    legacy?.binding,
  ])
}

function CopySubjectButton({ value }: { value: string }) {
  const { t } = useAdminI18n()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const handleCopy = async () => {
    if (!value) return
    try {
      await navigator.clipboard?.writeText(value)
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // Ignore clipboard failures in restricted contexts.
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={t('d4u.staffAccess.copySubjectAria', { value })}
      title={t('d4u.staffAccess.copySubjectTitle')}
      className="border-ui-border-base bg-ui-bg-base text-ui-fg-subtle hover:bg-ui-bg-base-hover hover:text-ui-fg-base inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] transition-colors"
    >
      {copied ? <CheckMini className="text-ui-fg-interactive h-3 w-3" /> : null}
      {copied ? t('d4u.common.copied') : t('d4u.common.copy')}
    </button>
  )
}

function renderGrantSummaryBadges(grant: StaffGrant | null | undefined, t: AdminTranslateFn) {
  if (!grant) {
    return (
      <Badge color="grey" size="2xsmall">
        {t('d4u.staffAccess.badges.unconfigured')}
      </Badge>
    )
  }
  if (!grant.enabled) {
    return (
      <Badge color="red" size="2xsmall">
        {t('d4u.staffAccess.badges.disabled')}
      </Badge>
    )
  }
  if (grant.super_admin) {
    return (
      <Badge color="purple" size="2xsmall">
        {t('d4u.staffAccess.badges.superAdmin')}
      </Badge>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Badge color="green" size="2xsmall">
        {t('d4u.staffAccess.badges.enabledPages', { count: grant.pages.length })}
      </Badge>
      {grant.custom_order_role && (
        <Badge color="blue" size="2xsmall">
          {t('d4u.staffAccess.badges.customRole', { role: grant.custom_order_role })}
        </Badge>
      )}
      {grant.create_invoices && (
        <Badge color="grey" size="2xsmall">
          {t('d4u.staffAccess.badges.canInvoice')}
        </Badge>
      )}
      {grant.manage_payment_limit && (
        <Badge color="orange" size="2xsmall">
          {t('d4u.staffAccess.badges.paymentLimit')}
        </Badge>
      )}
    </div>
  )
}

export default function StaffAccessRoute() {
  return <StaffBoundary><StaffAccessPage /></StaffBoundary>
}

function StaffAccessPage() {
  const { t, locale } = useAdminI18n('d4u.nav.staffAccess')
  const [data, setData] = useState<StaffAccessListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<{ status: number; message: string } | null>(null)
  const [form, setForm] = useState<EditorFormState>(DEFAULT_FORM)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const submittingRef = useRef(false)
  const loadSeqRef = useRef(0)
  const loadingRef = useRef(false)
  const editRef = useRef<EditContext>({ editVersion: 0, targetKey: '' })
  const [snapshot, setSnapshot] = useState<string | null>(null)
  const stale = !!data && (!snapshot || snapshot !== targetSnapshot(data, form))
  const editorRef = useRef<HTMLDivElement | null>(null)

  const roleOptions = useMemo(() => getCustomOrderRoleOptions(locale), [locale])

  // Once invalidated, a later GET that happens to match the original values
  // must not revive the draft. Only an explicit selection can start it again.
  useEffect(() => {
    if (stale && !submitting) setSnapshot(null)
  }, [stale, submitting])

  const openEditor = useCallback((
    next: EditorFormState,
    list: StaffAccessListResponse,
    message: string | null = null
  ) => {
    editRef.current = { editVersion: editRef.current.editVersion + 1, targetKey: targetKey(next) }
    setSnapshot(targetSnapshot(list, next))
    setForm(next)
    setStatusMessage(message)
    setSubmitError(null)
  }, [])

  const isCurrentEdit = useCallback(
    (edit: EditContext) =>
      editRef.current.editVersion === edit.editVersion && editRef.current.targetKey === edit.targetKey,
    []
  )

  const load = useCallback(async (savedEdit?: EditContext) => {
    if (submittingRef.current && !savedEdit) return
    const seq = ++loadSeqRef.current
    const current = () => seq === loadSeqRef.current && (!savedEdit || isCurrentEdit(savedEdit))
    loadingRef.current = true
    setLoading(true)
    setLoadError(null)
    try {
      const response = await fetch('/admin/staff-access', {
        credentials: 'include',
        cache: 'no-store',
      })
      const body = (await response.json().catch(() => null)) as
        | (StaffAccessListResponse & { code?: string; message?: string })
        | null
      if (!current()) return
      if (!response.ok || !body) {
        setLoadError({
          status: response.status,
          message: mapStaffAccessErrorMessage(
            response.status,
            body,
            translateAdmin('d4u.staffAccess.messages.loadOnlySuperAdmin')
          ),
        })
        return
      }
      setData(body)

      if (!editRef.current.targetKey) {
        const sortedIam = sortIamIdentities(body.iam_identities || [])
        const firstPending = sortedIam.find(item => !item.user_id)
        if ((body.iam_enabled || sortedIam.length > 0) && firstPending) {
          openEditor({ ...DEFAULT_FORM, mode: 'iam_create', iam_binding_id: firstPending.id }, body)
        } else if (body.users?.length > 0) {
          const initialUser = body.users.find(u => u.id !== body.self) || body.users[0]
          openEditor({
            ...DEFAULT_FORM,
            user_id: initialUser.id,
            ...grantToFormFields(initialUser.grant),
          }, body)
        } else {
          openEditor(DEFAULT_FORM, body)
        }
      }
      return body
    } catch {
      if (!current()) return
      setLoadError({
        status: 503,
        message: translateAdmin('d4u.staffAccess.messages.loadUnavailable503'),
      })
    } finally {
      if (current()) {
        loadingRef.current = false
        setLoading(false)
      }
    }
  }, [openEditor, isCurrentEdit])

  useEffect(() => {
    void load()
    return () => {
      ++loadSeqRef.current
      ++editRef.current.editVersion
      editRef.current.targetKey = ''
    }
  }, [load])

  const sortedIamIdentities = useMemo(
    () => sortIamIdentities(data?.iam_identities || []),
    [data?.iam_identities]
  )

  const pendingIamCount = useMemo(
    () => sortedIamIdentities.filter(item => !item.user_id).length,
    [sortedIamIdentities]
  )
  const boundIamCount = sortedIamIdentities.length - pendingIamCount

  const userById = useMemo(() => {
    const map = new Map<string, StaffUserRecord>()
    for (const user of data?.users || []) {
      map.set(user.id, user)
    }
    return map
  }, [data?.users])

  const iamByUserId = useMemo(() => {
    const map = new Map<string, StaffIamIdentityRecord[]>()
    for (const identity of sortedIamIdentities) {
      if (!identity.user_id) continue
      const list = map.get(identity.user_id) || []
      list.push(identity)
      map.set(identity.user_id, list)
    }
    return map
  }, [sortedIamIdentities])

  const selectedIamIdentity = useMemo(
    () => sortedIamIdentities.find(item => item.id === form.iam_binding_id) || null,
    [sortedIamIdentities, form.iam_binding_id]
  )

  const selfGuard = useMemo(
    () =>
      checkSelfLockoutGuard({
        selfUserId: data?.self || '',
        targetUserId: form.mode === 'iam_create' ? '' : form.user_id,
        selectedIamIdentity:
          form.mode === 'iam_create' || form.mode === 'iam_bind' ? selectedIamIdentity : null,
        enabled: form.enabled,
        superAdmin: form.super_admin,
        locale,
      }),
    [data?.self, form.mode, form.user_id, form.enabled, form.super_admin, selectedIamIdentity, locale]
  )

  const selectTarget = (next: EditorFormState, scroll = true) => {
    if (!data || submittingRef.current) return
    openEditor(next, data)
    if (scroll) editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  const selectIamCreate = (identity: StaffIamIdentityRecord) => {
    if (identity.user_id) return
    selectTarget({ ...DEFAULT_FORM, mode: 'iam_create', iam_binding_id: identity.id })
  }

  const selectIamBind = (identity: StaffIamIdentityRecord) => {
    const boundUser = identity.user_id ? userById.get(identity.user_id) : undefined
    selectTarget({
      ...DEFAULT_FORM,
      mode: 'iam_bind',
      iam_binding_id: identity.id,
      user_id: boundUser?.id || '',
      ...grantToFormFields(boundUser?.grant),
    })
  }

  const selectMedusaUser = (userId: string) => {
    selectTarget({
      ...DEFAULT_FORM,
      mode: !userId && !data?.iam_enabled ? 'legacy_feishu_create' : 'user_edit',
      user_id: userId,
      ...grantToFormFields(userById.get(userId)?.grant),
    })
  }

  const targetExists = form.iam_binding_id ? !!selectedIamIdentity : userById.has(form.user_id)
  const reloadTarget = () => {
    if (selectedIamIdentity) {
      if (selectedIamIdentity.user_id) selectIamBind(selectedIamIdentity)
      else selectIamCreate(selectedIamIdentity)
    } else if (targetExists) {
      selectMedusaUser(form.user_id)
    }
  }

  const handleBindTargetUserChange = (nextUserId: string) => {
    const targetUser = userById.get(nextUserId)
    selectTarget({ ...form, user_id: nextUserId, ...grantToFormFields(targetUser?.grant) }, false)
  }

  const updateFields = (fields: Partial<ReturnType<typeof grantToFormFields>>) => {
    if (submittingRef.current || stale) return
    setForm(prev => ({ ...prev, ...fields }))
    setStatusMessage(null)
    setSubmitError(null)
  }

  const togglePage = (pageId: string, checked: boolean) => {
    updateFields({
      pages: checked
        ? [...new Set([...form.pages, pageId])]
        : form.pages.filter(item => item !== pageId),
    })
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const edit = { ...editRef.current }
    if (!data || stale || loading || loadingRef.current || submittingRef.current) return
    if (edit.targetKey !== targetKey(form)) return

    setSubmitError(null)
    setStatusMessage(null)

    const built = buildStaffAccessSubmitPayload({
      iamEnabled: data.iam_enabled,
      selfUserId: data.self,
      mode: form.mode,
      userId: form.user_id,
      iamBindingId: form.iam_binding_id,
      selectedIamIdentity:
        form.mode === 'iam_create' || form.mode === 'iam_bind' ? selectedIamIdentity : null,
      legacyIdentity: form.legacy_identity,
      enabled: form.enabled,
      superAdmin: form.super_admin,
      pages: form.pages,
      customOrderRole: form.custom_order_role,
      createInvoices: form.create_invoices,
      managePaymentLimit: form.manage_payment_limit,
      validPageIds: data.pages.map(p => p.id),
      locale,
    })

    if (!built.ok) {
      setSubmitError(built.error)
      return
    }

    submittingRef.current = true
    setSubmitting(true)
    try {
      const response = await fetch('/admin/staff-access', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(built.payload),
      })
      const body = (await response.json().catch(() => null)) as {
        user_id?: string
        grant?: StaffGrant
        code?: string
        message?: string
      } | null

      if (!isCurrentEdit(edit)) return
      if (!response.ok || !body?.user_id || !body.grant) {
        setSubmitError(
          mapStaffAccessErrorMessage(
            response.status,
            body,
            translateAdmin('d4u.staffAccess.messages.saveFailed'),
            locale
          )
        )
        return
      }

      const latest = await load(edit)
      if (!isCurrentEdit(edit)) return
      const iam = form.mode === 'iam_create' || form.mode === 'iam_bind'
      const saved: EditorFormState = {
        ...DEFAULT_FORM,
        mode: iam ? 'iam_bind' : 'user_edit',
        iam_binding_id: form.iam_binding_id,
        user_id: body.user_id,
        ...grantToFormFields(body.grant),
      }
      // The endpoint may reuse an existing binding even if the request omitted user_id.
      const message =
        form.mode === 'iam_create'
          ? translateAdmin('d4u.staffAccess.messages.savedIamCreate', { userId: saved.user_id })
          : iam
            ? translateAdmin('d4u.staffAccess.messages.savedIamBind')
            : translateAdmin('d4u.staffAccess.messages.savedUserEdit')
      if (!latest) {
        // The previous list predates the successful POST. Require a fresh GET before editing.
        setStatusMessage(message)
        setData(null)
        editRef.current.targetKey = ''
        return
      }

      const identity = latest.iam_identities.find(item => item.id === form.iam_binding_id)
      const user = latest.users.find(item => item.id === saved.user_id)
      const matchesGrant = (grant?: StaffGrant | null) =>
        JSON.stringify(grantSnapshot(grant)) === JSON.stringify(grantSnapshot(body.grant))
      const sameBinding = identity?.user_id === saved.user_id &&
        identity.subject === selectedIamIdentity?.subject &&
        identity.issuer === selectedIamIdentity?.issuer &&
        matchesGrant(identity.grant)
      if (
        latest.self !== data.self ||
        (form.user_id && form.user_id !== saved.user_id) ||
        !matchesGrant(user?.grant) ||
        (iam && !sameBinding)
      ) {
        setSnapshot(null)
        return
      }
      openEditor(saved, latest, message)
    } catch {
      if (!isCurrentEdit(edit)) return
      setSubmitError(translateAdmin('d4u.staffAccess.messages.saveUnavailable503'))
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  if (data?.automatic) {
    return (
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5 pb-10">
        <Container className="p-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <Heading level="h1" className="text-xl font-semibold text-ui-fg-base">
                {t('d4u.staffAccess.title')}
              </Heading>
              <Text size="small" className="mt-1 text-ui-fg-subtle">
                {t('d4u.staffAccess.automaticSubtitle')}
              </Text>
            </div>
            <StaffSessionBar />
          </div>
        </Container>
        <Container className="p-5">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>{t('d4u.staffAccess.automaticTable.account')}</Table.HeaderCell>
                <Table.HeaderCell>{t('d4u.staffAccess.automaticTable.status')}</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {data.users.map(user => {
                const display = formatStaffUserDisplay(user, locale)
                return (
                  <Table.Row key={user.id}>
                    <Table.Cell>{display.name}</Table.Cell>
                    <Table.Cell>
                      {user.grant?.enabled
                        ? user.grant.super_admin
                          ? t('d4u.staffAccess.automaticTable.superAdmin')
                          : t('d4u.staffAccess.automaticTable.viewAndInvoice')
                        : t('d4u.staffAccess.automaticTable.disabled')}
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table>
        </Container>
      </div>
    )
  }

  const showIamSection = Boolean(
    data && (data.iam_enabled === true || sortedIamIdentities.length > 0)
  )
  const isRebindingDifferentUser = Boolean(
    form.mode === 'iam_bind' &&
      selectedIamIdentity?.user_id &&
      form.user_id &&
      selectedIamIdentity.user_id !== form.user_id
  )
  const lockSelfAccountToggles = selfGuard.isSelfAccount
  const lockSelfIamRebind = form.mode === 'iam_bind' && selfGuard.isSelfIamIdentity

  return (
    <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-5 pb-10">
      {/* Header */}
      <Container className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Heading level="h1" className="text-xl font-semibold tracking-tight text-ui-fg-base">
                {t('d4u.staffAccess.title')}
              </Heading>
              {data && (
                <Badge color={data.iam_enabled ? 'green' : 'grey'} size="2xsmall">
                  <ShieldCheck className="mr-1 h-3 w-3" />
                  {data.iam_enabled ? t('d4u.staffAccess.iamEnabledBadge') : t('d4u.staffAccess.legacyModeBadge')}
                </Badge>
              )}
              {showIamSection && pendingIamCount > 0 && (
                <Badge color="orange" size="2xsmall">
                  {t('d4u.staffAccess.pendingCountBadge', { count: pendingIamCount })}
                </Badge>
              )}
            </div>
            <Text size="small" className="mt-1 text-ui-fg-subtle">
              {t('d4u.staffAccess.subtitle')}
            </Text>
          </div>

          <div className="flex flex-col items-end gap-2">
            <StaffSessionBar />
            <Button
              type="button"
              variant="secondary"
              size="small"
              disabled={loading || submitting}
              onClick={() => void load()}
            >
              <ArrowPath className="h-3.5 w-3.5" />
              {loading ? t('d4u.common.refreshing') : t('d4u.staffAccess.refreshList')}
            </Button>
          </div>
        </div>
      </Container>

      {/* Load error */}
      {loadError && (
        <Alert variant={loadError.status === 503 ? 'warning' : 'error'} role="alert">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Text size="small">{loadError.message}</Text>
            <Button type="button" variant="secondary" size="small" disabled={loading || submitting} onClick={() => void load()}>
              {t('d4u.staffAccess.reload')}
            </Button>
          </div>
        </Alert>
      )}

      {/* Save feedback */}
      {statusMessage && !stale && (
        <Alert variant="success" role="status" data-testid="staff-access-status">
          <Text size="small">{statusMessage}</Text>
        </Alert>
      )}
      {submitError && !stale && (
        <Alert variant="error" role="alert" data-testid="staff-access-error">
          <Text size="small">{submitError}</Text>
        </Alert>
      )}

      {/* Initial loading skeleton */}
      {loading && !data && (
        <Container className="flex flex-col gap-3 p-5">
          <Skeleton className="h-6 w-52" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </Container>
      )}

      {/* Section 1: 365D IAM Identities */}
      {data && showIamSection && (
        <Container className="p-5" data-testid="staff-iam-identities-section">
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Key className="text-ui-fg-interactive h-4 w-4" />
                <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                  {t('d4u.staffAccess.iamSection.title')}
                </Heading>
                <Badge color={pendingIamCount > 0 ? 'orange' : 'grey'} size="2xsmall">
                  {t('d4u.staffAccess.iamSection.pendingBadge', { count: pendingIamCount })}
                </Badge>
                <Badge color="green" size="2xsmall">
                  {t('d4u.staffAccess.iamSection.boundBadge', { count: boundIamCount })}
                </Badge>
              </div>
              <Text size="small" className="mt-0.5 text-ui-fg-subtle">
                {t('d4u.staffAccess.iamSection.subtitle')}
              </Text>
            </div>
          </div>

          {pendingIamCount > 0 && (
            <Alert variant="warning" className="mb-4" data-testid="staff-iam-pending-banner">
              <Text size="small">
                {t('d4u.staffAccess.iamSection.pendingBanner', { count: pendingIamCount })}
              </Text>
            </Alert>
          )}

          {sortedIamIdentities.length === 0 ? (
            <div className="border-ui-border-base bg-ui-bg-subtle rounded-lg border border-dashed p-6 text-center">
              <Text size="small" className="text-ui-fg-subtle">
                {t('d4u.staffAccess.iamSection.empty')}
              </Text>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>{t('d4u.staffAccess.iamSection.colStatus')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.staffAccess.iamSection.colNameEmail')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.staffAccess.iamSection.colSubject')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.staffAccess.iamSection.colAccount')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.staffAccess.iamSection.colLastLogin')}</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">{t('d4u.staffAccess.iamSection.colActions')}</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {sortedIamIdentities.map(identity => {
                    const display = formatIamIdentityDisplay(identity, locale)
                    const isPending = !identity.user_id
                    const isSelfRow = Boolean(identity.user_id && identity.user_id === data.self)
                    const boundUser = identity.user_id ? userById.get(identity.user_id) : undefined
                    const effectiveGrant = boundUser?.grant ?? identity.grant
                    const isSelected =
                      (form.mode === 'iam_create' || form.mode === 'iam_bind') &&
                      form.iam_binding_id === identity.id

                    return (
                      <Table.Row
                        key={identity.id}
                        data-testid={`iam-identity-row-${identity.id}`}
                        className={
                          isSelected
                            ? 'bg-ui-bg-highlight'
                            : isPending
                              ? 'bg-ui-bg-subtle'
                              : undefined
                        }
                      >
                        <Table.Cell className="whitespace-nowrap">
                          {isPending ? (
                            <StatusBadge color="orange">{t('d4u.staffAccess.iamSection.statusPending')}</StatusBadge>
                          ) : (
                            <StatusBadge color="green">{t('d4u.staffAccess.iamSection.statusBound')}</StatusBadge>
                          )}
                        </Table.Cell>

                        <Table.Cell>
                          <div className="flex flex-col gap-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Text size="small" weight="plus" className="text-ui-fg-base">
                                {display.name}
                              </Text>
                              {isSelfRow && (
                                <Badge color="purple" size="2xsmall">
                                  {t('d4u.staffAccess.iamSection.currentSuperAdmin')}
                                </Badge>
                              )}
                            </div>
                            <Text
                              size="xsmall"
                              className={
                                display.hasEmail ? 'text-ui-fg-subtle' : 'text-ui-fg-muted italic'
                              }
                            >
                              {display.emailLabel}
                            </Text>
                          </div>
                        </Table.Cell>

                        <Table.Cell>
                          <div className="flex flex-col gap-1">
                            <div className="flex items-center gap-1.5">
                              <code className="bg-ui-bg-field text-ui-fg-base max-w-[240px] truncate rounded px-1.5 py-0.5 font-mono text-xs">
                                {display.subject}
                              </code>
                              <CopySubjectButton value={display.subject} />
                            </div>
                            {identity.upstream_subject && (
                              <Text size="xsmall" className="text-ui-fg-subtle font-mono">
                                {identity.upstream_provider === 'feishu'
                                  ? t('d4u.staffAccess.iamSection.upstreamFeishu')
                                  : t('d4u.staffAccess.iamSection.upstreamGeneric')}
                                {identity.upstream_subject}
                              </Text>
                            )}
                          </div>
                        </Table.Cell>

                        <Table.Cell>
                          {isPending ? (
                            <Text size="xsmall" className="text-ui-fg-muted">
                              {t('d4u.staffAccess.iamSection.unboundAccount')}
                            </Text>
                          ) : (
                            <div className="flex flex-col gap-1">
                              <Text size="xsmall" weight="plus" className="text-ui-fg-base">
                                {boundUser
                                  ? formatStaffUserDisplay(boundUser, locale).name
                                  : identity.user_id}
                              </Text>
                              {renderGrantSummaryBadges(effectiveGrant, t)}
                            </div>
                          )}
                        </Table.Cell>

                        <Table.Cell className="whitespace-nowrap">
                          <Text size="xsmall" className="text-ui-fg-subtle tabular-nums">
                            {formatStaffDateTime(identity.last_login_at, locale)}
                          </Text>
                        </Table.Cell>

                        <Table.Cell className="text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1.5">
                            {isPending ? (
                              <>
                                <Button
                                  type="button"
                                  variant="primary"
                                  size="small"
                                  disabled={submitting}
                                  onClick={() => selectIamCreate(identity)}
                                >
                                  {t('d4u.staffAccess.iamSection.createAndGrant')}
                                </Button>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="small"
                                  disabled={submitting}
                                  onClick={() => selectIamBind(identity)}
                                >
                                  {t('d4u.staffAccess.iamSection.bindExisting')}
                                </Button>
                              </>
                            ) : (
                              <Button
                                type="button"
                                variant="secondary"
                                size="small"
                                disabled={submitting}
                                onClick={() => selectIamBind(identity)}
                              >
                                {isSelfRow
                                  ? t('d4u.staffAccess.iamSection.viewAdjust')
                                  : t('d4u.staffAccess.iamSection.manageRebind')}
                              </Button>
                            )}
                          </div>
                        </Table.Cell>
                      </Table.Row>
                    )
                  })}
                </Table.Body>
              </Table>
            </div>
          )}
        </Container>
      )}

      {/* Section 2: Allocation & Permission Editor */}
      {data && stale && (
        <Container className="p-5" data-testid="staff-access-editor">
          <Alert variant="warning" role="alert" data-testid="staff-access-stale">
            <Text size="small">
              {targetExists ? t('d4u.staffAccess.editor.staleChanged') : t('d4u.staffAccess.editor.staleMissing')}
            </Text>
            {targetExists && (
              <Button type="button" size="small" disabled={submitting || loading} onClick={reloadTarget}>
                {t('d4u.staffAccess.editor.loadLatest')}
              </Button>
            )}
          </Alert>
          <Button type="button" disabled data-testid="staff-access-submit">
            {t('d4u.staffAccess.editor.draftStale')}
          </Button>
        </Container>
      )}
      {data && !stale && (
        <div ref={editorRef}>
          <Container className="p-5" data-testid="staff-access-editor">
            <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                  {form.mode === 'iam_create'
                    ? t('d4u.staffAccess.editor.modeIamCreate')
                    : form.mode === 'iam_bind'
                      ? t('d4u.staffAccess.editor.modeIamBind')
                      : form.mode === 'legacy_feishu_create'
                        ? t('d4u.staffAccess.editor.modeLegacyCreate')
                        : t('d4u.staffAccess.editor.modeUserEdit')}
                </Heading>
                <Text size="small" className="mt-0.5 text-ui-fg-subtle">
                  {t('d4u.staffAccess.editor.subtitle')}
                </Text>
              </div>

              {(form.mode === 'iam_create' || form.mode === 'iam_bind') && selectedIamIdentity && (
                <div className="flex flex-wrap items-center gap-2">
                  {!selectedIamIdentity.user_id && (
                    <Button
                      type="button"
                      variant={form.mode === 'iam_create' ? 'primary' : 'secondary'}
                      size="small"
                      disabled={submitting || form.mode === 'iam_create'}
                      onClick={() => selectIamCreate(selectedIamIdentity)}
                    >
                      {t('d4u.staffAccess.editor.btnCreateSso')}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant={form.mode === 'iam_bind' ? 'primary' : 'secondary'}
                    size="small"
                    disabled={submitting || form.mode === 'iam_bind'}
                    onClick={() => selectIamBind(selectedIamIdentity)}
                  >
                    {t('d4u.staffAccess.editor.btnBindExisting')}
                  </Button>
                  <Button
                    type="button"
                    variant="transparent"
                    size="small"
                    disabled={submitting}
                    onClick={() => {
                      const fallbackUser = data.users.find(u => u.id !== data.self) || data.users[0]
                      if (fallbackUser) selectMedusaUser(fallbackUser.id)
                    }}
                  >
                    {t('d4u.staffAccess.editor.btnSwitchToUsers')}
                  </Button>
                </div>
              )}
            </div>

            <form onSubmit={e => void handleSubmit(e)} className="flex flex-col gap-5">
              {/* Target Context: IAM Identity */}
              {(form.mode === 'iam_create' || form.mode === 'iam_bind') && selectedIamIdentity && (
                <div className="border-ui-border-base bg-ui-bg-subtle flex flex-col gap-2 rounded-lg border p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge color="blue" size="2xsmall">
                        {t('d4u.staffAccess.editor.iamIdentityBadge')}
                      </Badge>
                      <Text size="small" weight="plus" className="text-ui-fg-base">
                        {formatIamIdentityDisplay(selectedIamIdentity, locale).name}
                      </Text>
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {formatIamIdentityDisplay(selectedIamIdentity, locale).emailLabel}
                      </Text>
                    </div>
                    <code className="text-ui-fg-subtle font-mono text-xs">
                      {selectedIamIdentity.subject}
                    </code>
                  </div>

                  {form.mode === 'iam_create' ? (
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.staffAccess.editor.iamCreateDesc')}
                    </Text>
                  ) : (
                    <div className="mt-1 flex flex-col gap-2">
                      <label className="flex flex-col gap-1.5">
                        <Text size="small" weight="plus" className="text-ui-fg-base">
                          {t('d4u.staffAccess.editor.targetAccountLabel')}
                        </Text>
                        <select
                          aria-label={t('d4u.staffAccess.editor.targetAccountLabel')}
                          className="border-ui-border-base bg-ui-bg-field text-ui-fg-base max-w-xl rounded-md border px-3 py-2 text-sm disabled:opacity-60"
                          value={form.user_id}
                          disabled={submitting || lockSelfIamRebind}
                          onChange={e => handleBindTargetUserChange(e.target.value)}
                        >
                          <option value="">{t('d4u.staffAccess.editor.targetAccountPlaceholder')}</option>
                          {data.users.map(user => {
                            const display = formatStaffUserDisplay(user, locale)
                            const isSelf = user.id === data.self
                            return (
                              <option key={user.id} value={user.id}>
                                {display.name} ({display.emailLabel})
                                {isSelf ? t('d4u.staffAccess.editor.optionSelf') : ''}
                                {user.grant?.enabled
                                  ? t('d4u.staffAccess.editor.optionEnabled')
                                  : t('d4u.staffAccess.editor.optionNotEnabled')}
                              </option>
                            )
                          })}
                        </select>
                      </label>

                      <Alert
                        variant={isRebindingDifferentUser ? 'warning' : 'info'}
                        data-testid="staff-iam-rebind-notice"
                      >
                        <Text size="xsmall">
                          {lockSelfIamRebind
                            ? t('d4u.staffAccess.editor.rebindSelfBlocked')
                            : t('d4u.staffAccess.editor.rebindWarning')}
                        </Text>
                      </Alert>
                    </div>
                  )}
                </div>
              )}

              {/* Target Context: Direct Store User / Legacy Feishu */}
              {(form.mode === 'user_edit' || form.mode === 'legacy_feishu_create') && (
                <div className="grid gap-4 md:grid-cols-2">
                  <label className="flex flex-col gap-1.5">
                    <Text size="small" weight="plus" className="text-ui-fg-base">
                      {t('d4u.staffAccess.editor.storeAccountLabel')}
                    </Text>
                    <select
                      aria-label={t('d4u.staffAccess.editor.storeAccountLabel')}
                      className="border-ui-border-base bg-ui-bg-field text-ui-fg-base rounded-md border px-3 py-2 text-sm"
                      value={form.mode === 'legacy_feishu_create' ? '' : form.user_id}
                      disabled={submitting}
                      onChange={e => selectMedusaUser(e.target.value)}
                    >
                      {!data.iam_enabled && (
                        <option value="">{t('d4u.staffAccess.editor.allocateLegacyOption')}</option>
                      )}
                      {data.users.map(user => {
                        const display = formatStaffUserDisplay(user, locale)
                        return (
                          <option key={user.id} value={user.id}>
                            {display.name} ({display.emailLabel})
                            {user.id === data.self ? t('d4u.staffAccess.editor.optionSelf') : ''}
                            {user.grant?.enabled
                              ? t('d4u.staffAccess.editor.optionEnabled')
                              : t('d4u.staffAccess.editor.optionDisabledOrUnauth')}
                          </option>
                        )
                      })}
                    </select>
                  </label>

                  {!data.iam_enabled && (
                    <label className="flex flex-col gap-1.5">
                      <Text size="small" weight="plus" className="text-ui-fg-base">
                        {t('d4u.staffAccess.editor.legacyFeishuLabel')}
                      </Text>
                      <select
                        aria-label={t('d4u.staffAccess.editor.legacyFeishuLabel')}
                        className="border-ui-border-base bg-ui-bg-field text-ui-fg-base rounded-md border px-3 py-2 text-sm"
                        value={form.legacy_identity}
                        disabled={submitting}
                        onChange={e => selectTarget({
                          ...form,
                          ...(form.mode === 'legacy_feishu_create' ? grantToFormFields(null) : {}),
                          legacy_identity: e.target.value,
                        }, false)}
                      >
                        <option value="">{t('d4u.staffAccess.editor.keepCurrentBinding')}</option>
                        {data.identities.map(item => (
                          <option key={item.identity} value={item.identity}>
                            {item.user.name || item.identity} · {item.user.open_id || ''}
                            {item.binding?.user_id ? t('d4u.staffAccess.editor.optionBound') : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}

              {/* Self-lockout guard banner */}
              {(selfGuard.isSelfAccount || selfGuard.blocked) && (
                <Alert variant="warning" data-testid="staff-access-self-guard">
                  <Text size="small">
                    {selfGuard.reason || t('d4u.staffAccess.editor.selfGuardDefault')}
                  </Text>
                </Alert>
              )}

              {/* Account status & Super Admin toggles */}
              <div className="border-ui-border-base flex flex-wrap gap-6 rounded-lg border p-4">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    disabled={submitting || lockSelfAccountToggles}
                    onChange={e => updateFields({ enabled: e.target.checked })}
                  />
                  <span className="text-ui-fg-base font-medium">{t('d4u.staffAccess.editor.accountEnabled')}</span>
                </label>

                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.super_admin}
                    disabled={submitting || lockSelfAccountToggles}
                    onChange={e => updateFields({ super_admin: e.target.checked })}
                  />
                  <span className="text-ui-fg-base font-medium">
                    {t('d4u.staffAccess.editor.superAdminToggle')}
                  </span>
                </label>
              </div>

              {/* Pages multi-select */}
              <fieldset className="border-ui-border-base rounded-lg border p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <legend className="text-ui-fg-base text-sm font-medium">
                    {t('d4u.staffAccess.editor.pagesLegend')}
                  </legend>
                  {!form.super_admin && (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="transparent"
                        size="small"
                        disabled={submitting}
                        onClick={() => updateFields({ pages: data.pages.map(p => p.id) })}
                      >
                        {t('d4u.staffAccess.editor.selectAll')}
                      </Button>
                      <Button
                        type="button"
                        variant="transparent"
                        size="small"
                        disabled={submitting}
                        onClick={() => updateFields({ pages: [] })}
                      >
                        {t('d4u.staffAccess.editor.clearAll')}
                      </Button>
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {data.pages.map(page => (
                    <label
                      key={page.id}
                      className="border-ui-border-base bg-ui-bg-subtle flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={form.super_admin || form.pages.includes(page.id)}
                        disabled={submitting || form.super_admin}
                        onChange={e => togglePage(page.id, e.target.checked)}
                      />
                      <span className="text-ui-fg-base">{getStaffPageLabel(page.id, page.label, locale)}</span>
                      <code className="text-ui-fg-muted ml-auto font-mono text-[11px]">
                        {page.id}
                      </code>
                    </label>
                  ))}
                </div>
              </fieldset>

              {/* Invoice & Custom Order permissions */}
              <fieldset className="border-ui-border-base flex flex-col gap-3 rounded-lg border p-4">
                <legend className="text-ui-fg-base px-1 text-sm font-medium">
                  {t('d4u.staffAccess.editor.specialLegend')}
                </legend>

                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    disabled={submitting}
                    checked={form.create_invoices}
                    onChange={e => updateFields({ create_invoices: e.target.checked })}
                  />
                  <span className="text-ui-fg-base">{t('d4u.staffAccess.editor.createInvoices')}</span>
                </label>

                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    disabled={submitting}
                    checked={form.manage_payment_limit}
                    onChange={e => updateFields({ manage_payment_limit: e.target.checked })}
                  />
                  <span className="text-ui-fg-base">
                    {t('d4u.staffAccess.editor.managePaymentLimit')}
                  </span>
                </label>

                <label className="mt-1 flex flex-col gap-1.5">
                  <Text size="small" weight="plus" className="text-ui-fg-base">
                    {t('d4u.staffAccess.editor.customOrderRoleLabel')}
                  </Text>
                  <select
                    aria-label={t('d4u.staffAccess.editor.customOrderRoleLabel')}
                    className="border-ui-border-base bg-ui-bg-field text-ui-fg-base max-w-xl rounded-md border px-3 py-2 text-sm disabled:opacity-60"
                    value={form.custom_order_role}
                    disabled={submitting || form.super_admin}
                    onChange={e => updateFields({ custom_order_role: e.target.value as CustomOrderRole })}
                  >
                    {roleOptions.map(option => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              </fieldset>

              {/* Submit Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {t('d4u.staffAccess.editor.auditFooter')}
                </Text>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={submitting || loading || selfGuard.blocked}
                  data-testid="staff-access-submit"
                >
                  {submitting
                    ? t('d4u.staffAccess.editor.submitting')
                    : form.mode === 'iam_create'
                      ? t('d4u.staffAccess.editor.submitIamCreate')
                      : form.mode === 'iam_bind'
                        ? t('d4u.staffAccess.editor.submitIamBind')
                        : t('d4u.staffAccess.editor.submitUserEdit')}
                </Button>
              </div>
            </form>
          </Container>
        </div>
      )}

      {/* Section 3: Existing 365d4u Store Staff Users */}
      {data && (
        <Container className="p-5" data-testid="staff-medusa-users-section">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="text-ui-fg-subtle h-4 w-4" />
              <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                {t('d4u.staffAccess.usersSection.title', { count: data.users.length })}
              </Heading>
            </div>
            <Text size="xsmall" className="text-ui-fg-subtle">
              {t('d4u.staffAccess.usersSection.subtitle')}
            </Text>
          </div>

          <div className="overflow-x-auto">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>{t('d4u.staffAccess.usersSection.colAccount')}</Table.HeaderCell>
                  {showIamSection && (
                    <Table.HeaderCell>{t('d4u.staffAccess.usersSection.colIam')}</Table.HeaderCell>
                  )}
                  <Table.HeaderCell>{t('d4u.staffAccess.usersSection.colStatus')}</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">{t('d4u.staffAccess.usersSection.colActions')}</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {data.users.map(user => {
                  const display = formatStaffUserDisplay(user, locale)
                  const isSelf = user.id === data.self
                  const boundIams = iamByUserId.get(user.id) || []
                  const isEditingThisUser = form.mode === 'user_edit' && form.user_id === user.id

                  return (
                    <Table.Row
                      key={user.id}
                      className={isEditingThisUser ? 'bg-ui-bg-highlight' : undefined}
                    >
                      <Table.Cell>
                        <div className="flex flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Text size="small" weight="plus" className="text-ui-fg-base">
                              {display.name}
                            </Text>
                            {isSelf && (
                              <Badge color="purple" size="2xsmall">
                                {t('d4u.staffAccess.iamSection.currentSuperAdmin')}
                              </Badge>
                            )}
                          </div>
                          <Text size="xsmall" className="text-ui-fg-subtle font-mono">
                            {display.emailLabel} · {user.id}
                          </Text>
                        </div>
                      </Table.Cell>

                      {showIamSection && (
                        <Table.Cell>
                          {boundIams.length === 0 ? (
                            <Text size="xsmall" className="text-ui-fg-muted">
                              {t('d4u.staffAccess.usersSection.unboundIam')}
                            </Text>
                          ) : (
                            <div className="flex flex-col gap-1">
                              {boundIams.map(iam => (
                                <div key={iam.id} className="flex items-center gap-1.5">
                                  <Badge color="blue" size="2xsmall">
                                    {formatIamIdentityDisplay(iam, locale).name}
                                  </Badge>
                                  <code className="text-ui-fg-subtle font-mono text-[11px]">
                                    {iam.subject}
                                  </code>
                                </div>
                              ))}
                            </div>
                          )}
                        </Table.Cell>
                      )}

                      <Table.Cell>{renderGrantSummaryBadges(user.grant, t)}</Table.Cell>

                      <Table.Cell className="text-right">
                        <Button
                          type="button"
                          variant="secondary"
                          size="small"
                          disabled={submitting}
                          onClick={() => selectMedusaUser(user.id)}
                        >
                          {t('d4u.staffAccess.usersSection.configure')}
                        </Button>
                      </Table.Cell>
                    </Table.Row>
                  )
                })}
              </Table.Body>
            </Table>
          </div>
        </Container>
      )}

      {/* Section 4: Collapsed Legacy Feishu History when IAM is enabled */}
      {data && data.iam_enabled && data.identities.length > 0 && (
        <Container className="p-4" data-testid="legacy-feishu-history-section">
          <details>
            <summary className="text-ui-fg-subtle hover:text-ui-fg-base cursor-pointer text-sm font-medium select-none">
              {t('d4u.staffAccess.legacySection.summary', { count: data.identities.length })}
            </summary>
            <Text size="xsmall" className="mt-2 mb-3 text-ui-fg-subtle">
              {t('d4u.staffAccess.legacySection.subtitle')}
            </Text>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>{t('d4u.staffAccess.legacySection.colName')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.staffAccess.legacySection.colOpenId')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.staffAccess.legacySection.colBoundAccount')}</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {data.identities.map(item => (
                    <Table.Row key={item.identity}>
                      <Table.Cell>{item.user.name || '—'}</Table.Cell>
                      <Table.Cell className="font-mono text-xs">
                        {item.user.open_id || item.identity}
                      </Table.Cell>
                      <Table.Cell className="font-mono text-xs">
                        {item.binding?.user_id || t('d4u.staffAccess.legacySection.unbound')}
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          </details>
        </Container>
      )}
    </div>
  )
}

export const config = defineRouteConfig({ label: 'd4u.nav.staffAccess', translationNs: 'translation' })
