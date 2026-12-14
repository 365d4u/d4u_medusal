import { StaffBoundary } from '../../../lib/staff-boundary'
import { StaffSessionBar } from '../../../components/staff-iam/StaffSessionBar'
import { defineRouteConfig } from '@medusajs/admin-sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Drawer,
  Heading,
  Input,
  Label,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  Tabs,
  Text,
  Textarea,
  clx,
} from '@medusajs/ui'
import { ArrowPath, Eye } from '@medusajs/icons'
import { getIntlLocale, translateAdmin, useAdminI18n } from '../../../lib/admin-i18n'

const EMAIL_STATES = ['pending', 'sending', 'sent', 'retry', 'failed', 'canceled', 'skipped'] as const
type EmailState = (typeof EMAIL_STATES)[number]

interface EmailPreviewState {
  subject: string
  html: string
  recipient?: string
  orderId?: string
  orderNumber?: string | number
  state?: string
  type?: string
  channel?: string
  createdAt?: string
  sentAt?: string
  lastError?: string
  messageId?: string
  attempts?: number
}

function emailStateColor(state: string): 'green' | 'orange' | 'blue' | 'red' | 'grey' {
  switch (state) {
    case 'sent':
      return 'green'
    case 'pending':
    case 'retry':
      return 'orange'
    case 'sending':
      return 'blue'
    case 'failed':
      return 'red'
    default:
      return 'grey'
  }
}

async function api(query = '', body?: any) {
  const r = await fetch('/admin/email-management' + query, {
    credentials: 'include',
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
  })
  const d = await r.json()
  if (!r.ok) throw Error(d.message || translateAdmin('d4u.common.requestFailed'))
  return d
}

export default function EmailLogRoute() {
  return (
    <StaffBoundary>
      <EmailLog />
    </StaffBoundary>
  )
}

function EmailLog() {
  const { t, locale } = useAdminI18n('d4u.nav.emailLog')
  const [selected, setSelected] = useState('')
  const [dirty, setDirty] = useState(false)
  const [tab, setTab] = useState('log')
  const [data, setData] = useState<any>({ emails: [], count: 0 })
  const [loadingLog, setLoadingLog] = useState(true)
  const [templates, setTemplates] = useState<any>()
  const [loadingTemplates, setLoadingTemplates] = useState(true)
  const [q, setQ] = useState('')
  const [state, setState] = useState('')
  const [offset, setOffset] = useState(0)
  const [logError, setLogError] = useState('')
  const [templateLoadError, setTemplateLoadError] = useState('')
  const [templateActionError, setTemplateActionError] = useState('')
  const [templateSyncError, setTemplateSyncError] = useState('')
  const [templateNotice, setTemplateNotice] = useState('')
  const [preview, setPreview] = useState<EmailPreviewState | null>(null)
  const [busy, setBusy] = useState(false)
  const templateReqSeqRef = useRef(0)
  const templateRevisionRef = useRef(0)
  const templateDirtyRef = useRef(false)
  const templatesLoadedRef = useRef(false)

  const loadLog = useCallback(async () => {
    setLoadingLog(true)
    try {
      const res = await api(
        `?q=${encodeURIComponent(q)}&state=${encodeURIComponent(state)}&offset=${offset}`
      )
      setData(res)
      setLogError('')
    } catch (e: any) {
      setLogError(e.message)
    } finally {
      setLoadingLog(false)
    }
  }, [q, state, offset])

  const loadTemplates = useCallback(async (mode: 'initial' | 'sync' = 'initial') => {
    const reqSeq = ++templateReqSeqRef.current
    setLoadingTemplates(true)
    try {
      const d = await api('?templates=true')
      if (reqSeq !== templateReqSeqRef.current) return null
      const incomingRevision = Number(d?.revision || 0)
      if (templatesLoadedRef.current && incomingRevision < templateRevisionRef.current) {
        return null
      }
      if (templateDirtyRef.current) {
        return null
      }
      templateRevisionRef.current = incomingRevision
      templatesLoadedRef.current = true
      setTemplates(d)
      setSelected(previous => previous || d.templates?.[0]?.id || '')
      setTemplateLoadError('')
      setTemplateSyncError('')
      return d
    } catch (e: any) {
      if (reqSeq !== templateReqSeqRef.current) return null
      if (mode === 'sync' || templatesLoadedRef.current) {
        setTemplateSyncError(e.message)
      } else {
        setTemplateLoadError(e.message)
      }
      return null
    } finally {
      if (reqSeq === templateReqSeqRef.current) {
        setLoadingTemplates(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadLog()
  }, [loadLog])

  useEffect(() => {
    void loadTemplates('initial')
  }, [loadTemplates])

  const current = templates?.templates?.find((tpl: any) => tpl.id === selected)

  const update = (field: string, value: string) => {
    if (busy || loadingTemplates) return
    ++templateReqSeqRef.current
    templateDirtyRef.current = true
    setTemplates((prev: any) =>
      prev
        ? {
            ...prev,
            templates: prev.templates.map((tpl: any) =>
              tpl.id === selected ? { ...tpl, [field]: value } : tpl
            ),
          }
        : prev
    )
    setDirty(true)
    setTemplateActionError('')
    setTemplateSyncError('')
    setTemplateNotice('')
  }

  const stateLabel = (s: string) =>
    EMAIL_STATES.includes(s as EmailState) ? t(`d4u.emailLog.states.${s}`) : s

  // Translate the delivery rules without changing the customer-facing email or save payload.
  const templateInfo = (id: string, field: 'name' | 'recipient' | 'trigger', fallback: string) => {
    const i18nKey = `d4u.emailLog.templates.${id}.${field}`
    const text = t(i18nKey)
    return text === i18nKey ? fallback : text
  }

  const intlLocale = getIntlLocale(locale)
  const formatTime = (value?: string) =>
    value ? new Date(value).toLocaleString(intlLocale, { timeZone: 'Asia/Shanghai' }) : '—'

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 pb-10">
      {/* Page Header */}
      <Container className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <Heading level="h1" className="text-xl font-semibold tracking-tight text-ui-fg-base">
                {t('d4u.emailLog.title')}
              </Heading>
              <Badge color="grey" size="2xsmall" className="tabular-nums">
                {t('d4u.emailLog.countEmails', { count: data.count ?? 0 })}
              </Badge>
            </div>
            <Text size="small" className="mt-1 text-ui-fg-subtle">
              {tab === 'log' ? t('d4u.emailLog.smtpHint') : t('d4u.emailLog.templatesHint')}
            </Text>
          </div>
          <StaffSessionBar />
        </div>
      </Container>

      {/* Main Tabs */}
      <Tabs value={tab} onValueChange={setTab}>
        <Tabs.List className="flex flex-wrap gap-1">
          <Tabs.Trigger value="log">{t('d4u.emailLog.tabLog')}</Tabs.Trigger>
          <Tabs.Trigger value="templates">{t('d4u.emailLog.tabTemplates')}</Tabs.Trigger>
        </Tabs.List>

        {/* Delivery Log Tab */}
        <Tabs.Content value="log" className="mt-4 space-y-4">
          {logError && (
            <Alert variant="error" role="alert">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Text size="small">{logError}</Text>
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={loadingLog}
                  onClick={() => void loadLog()}
                >
                  <ArrowPath />
                  {t('d4u.common.retry')}
                </Button>
              </div>
            </Alert>
          )}

          {/* Toolbar */}
          <Container className="p-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="flex flex-1 flex-wrap items-center gap-2.5">
                <div className="min-w-[240px] max-w-md flex-1">
                  <Input
                    type="search"
                    aria-label={t('d4u.emailLog.searchAria')}
                    placeholder={t('d4u.emailLog.searchPlaceholder')}
                    value={q}
                    onChange={e => {
                      setQ(e.target.value)
                      setOffset(0)
                    }}
                  />
                </div>

                <div className="w-full sm:w-44">
                  <Select
                    key={`email-state-${locale}`}
                    value={state || 'all'}
                    onValueChange={value => {
                      setState(value === 'all' ? '' : value)
                      setOffset(0)
                    }}
                  >
                    <Select.Trigger aria-label={t('d4u.emailLog.colState')}>
                      <Select.Value placeholder={t('d4u.emailLog.allStates')} />
                    </Select.Trigger>
                    <Select.Content>
                      <Select.Item value="all">{t('d4u.emailLog.allStates')}</Select.Item>
                      {EMAIL_STATES.map(v => (
                        <Select.Item key={v} value={v}>
                          {stateLabel(v)}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                </div>
              </div>

              <div className="flex shrink-0 items-center justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={loadingLog}
                  onClick={() => void loadLog()}
                >
                  <ArrowPath />
                  {t('d4u.common.refresh')}
                </Button>
              </div>
            </div>
          </Container>

          {/* Delivery Log Table */}
          <Container className="overflow-hidden p-0">
            {loadingLog && data.emails.length === 0 ? (
              <div className="space-y-2.5 p-6">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-3/4" />
              </div>
            ) : data.emails.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <Text size="small" className="text-ui-fg-subtle">
                  {t('d4u.emailLog.countEmails', { count: data.count ?? 0 })}
                </Text>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.emailLog.colCreated')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.emailLog.colType')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.emailLog.colOrder')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.emailLog.colRecipient')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.emailLog.colSubject')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.emailLog.colState')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.emailLog.colAttempts')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap text-right">
                        {t('d4u.emailLog.colActions')}
                      </Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {data.emails.map((e: any) => (
                      <Table.Row key={e.id}>
                        <Table.Cell className="align-top py-3.5 whitespace-nowrap">
                          <Text size="xsmall" className="font-mono tabular-nums text-ui-fg-subtle">
                            {formatTime(e.created_at)}
                          </Text>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5">
                          <div className="flex flex-col gap-1">
                            <Text size="small" weight="plus" className="whitespace-nowrap text-ui-fg-base">
                              {templateInfo(e.type, 'name', e.type)}
                            </Text>
                            {e.channel && (
                              <Badge color="grey" size="2xsmall" className="w-fit font-mono">
                                {e.channel}
                              </Badge>
                            )}
                          </div>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5 whitespace-nowrap">
                          {e.order_id ? (
                            <a
                              href={'/app/order-center?id=' + encodeURIComponent(e.order_id)}
                              className="font-mono text-sm font-medium text-ui-tag-blue-text underline underline-offset-2 decoration-ui-tag-blue-text/40 hover:decoration-ui-tag-blue-text"
                            >
                              #{e.order_number}
                            </a>
                          ) : e.order_number ? (
                            <Text size="small" className="font-mono text-ui-fg-base">
                              #{e.order_number}
                            </Text>
                          ) : (
                            <Text size="xsmall" className="text-ui-fg-subtle">
                              —
                            </Text>
                          )}
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5">
                          <Text
                            size="small"
                            title={e.recipient}
                            className="max-w-[220px] truncate text-ui-fg-base"
                          >
                            {e.recipient}
                          </Text>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5">
                          <Text
                            size="small"
                            className="max-w-xs break-words text-ui-fg-base"
                          >
                            {e.mail?.subject || '—'}
                          </Text>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5">
                          <div className="flex flex-col gap-1">
                            <StatusBadge color={emailStateColor(e.state)}>
                              {stateLabel(e.state)}
                            </StatusBadge>
                            {e.last_error && (
                              <Text size="xsmall" className="max-w-xs break-words text-ui-fg-error">
                                {e.last_error}
                              </Text>
                            )}
                            {e.sent_at && (
                              <Text size="xsmall" className="font-mono tabular-nums text-ui-fg-subtle">
                                {formatTime(e.sent_at)}
                              </Text>
                            )}
                          </div>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5 whitespace-nowrap">
                          <Text size="small" className="tabular-nums text-ui-fg-subtle">
                            {e.attempts ?? 0}
                          </Text>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5 text-right whitespace-nowrap">
                          <div className="flex flex-col items-end gap-1.5">
                            <Button
                              type="button"
                              variant="secondary"
                              size="small"
                              onClick={() =>
                                setPreview({
                                  subject: e.mail?.subject || '',
                                  html: e.mail?.html || '',
                                  recipient: e.recipient,
                                  orderId: e.order_id,
                                  orderNumber: e.order_number,
                                  state: e.state,
                                  type: e.type,
                                  channel: e.channel,
                                  createdAt: e.created_at,
                                  sentAt: e.sent_at,
                                  lastError: e.last_error,
                                  messageId: e.message_id,
                                  attempts: e.attempts,
                                })
                              }
                            >
                              <Eye />
                              {t('d4u.emailLog.viewEmail')}
                            </Button>

                            {e.message_id && (
                              <details className="text-right">
                                <summary className="cursor-pointer text-xs text-ui-fg-subtle hover:text-ui-fg-base">
                                  {t('d4u.emailLog.messageId')}
                                </summary>
                                <code className="mt-1 block max-w-[220px] break-all rounded border border-ui-border-base bg-ui-bg-subtle px-2 py-1 font-mono text-[11px] text-ui-fg-subtle">
                                  {e.message_id}
                                </code>
                              </details>
                            )}
                          </div>
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </div>
            )}

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ui-border-base bg-ui-bg-base px-4 py-3">
              <Text size="small" className="tabular-nums text-ui-fg-subtle">
                {t('d4u.emailLog.countEmails', { count: data.count ?? 0 })}
              </Text>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={!offset}
                  onClick={() => setOffset(Math.max(0, offset - 25))}
                >
                  {t('d4u.common.previous')}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={offset + 25 >= (data.count ?? 0)}
                  onClick={() => setOffset(offset + 25)}
                >
                  {t('d4u.common.next')}
                </Button>
              </div>
            </div>
          </Container>
        </Tabs.Content>

        {/* Email Templates Tab */}
        <Tabs.Content value="templates" className="mt-4 space-y-4">
          {!templates && templateLoadError && (
            <Alert variant="error" role="alert">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Text size="small">{templateLoadError}</Text>
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={loadingTemplates || busy}
                  onClick={() => void loadTemplates('initial')}
                >
                  <ArrowPath />
                  {t('d4u.common.retry')}
                </Button>
              </div>
            </Alert>
          )}
          {templates && templateActionError && (
            <Alert variant="error" role="alert">
              <Text size="small">{templateActionError}</Text>
            </Alert>
          )}
          {templates && templateNotice && (
            <Alert variant="success" role="status">
              <Text size="small">{templateNotice}</Text>
            </Alert>
          )}
          {templates && templateSyncError && (
            <Alert variant="warning" role="alert">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Text size="small">{templateSyncError}</Text>
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={loadingTemplates || busy}
                  onClick={() => void loadTemplates('sync')}
                >
                  <ArrowPath />
                  {t('d4u.common.retry')}
                </Button>
              </div>
            </Alert>
          )}

          {loadingTemplates && !templates ? (
            <Container className="space-y-4 p-6">
              <Skeleton className="h-8 w-64" />
              <Skeleton className="h-64 w-full" />
            </Container>
          ) : !templates ? null : (
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
              {/* Left Sidebar Navigation */}
              <Container className="p-3">
                <nav
                  aria-label={t('d4u.emailLog.templatesNavAria')}
                  className="flex flex-col gap-1"
                >
                  {templates?.templates?.map((tpl: any) => {
                    const isActive = selected === tpl.id
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        aria-current={isActive ? 'true' : undefined}
                        onClick={() => setSelected(tpl.id)}
                        className={clx(
                          'flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors',
                          isActive
                            ? 'border-ui-border-strong bg-ui-bg-component font-medium text-ui-fg-base'
                            : 'border-transparent bg-transparent text-ui-fg-subtle hover:bg-ui-bg-base-hover hover:text-ui-fg-base'
                        )}
                      >
                        <span className="truncate">
                          {templateInfo(tpl.id, 'name', tpl.name)}
                        </span>
                        <span
                          aria-hidden="true"
                          className={clx(
                            'h-2 w-2 shrink-0 rounded-full',
                            tpl.enabled ? 'bg-ui-tag-green-icon' : 'bg-ui-tag-neutral-icon'
                          )}
                        />
                      </button>
                    )
                  })}
                </nav>
              </Container>

              {/* Right Template Editor */}
              <Container className="p-0">
                {current && (
                  <fieldset disabled={busy || loadingTemplates} className="m-0 min-w-0 border-0 p-0">
                    {/* Template Header & Delivery Rules */}
                    <div className="rounded-t-lg border-b border-ui-border-base bg-ui-bg-subtle/40 p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                          {templateInfo(current.id, 'name', current.name)}
                        </Heading>
                        <StatusBadge color={current.enabled ? 'green' : 'grey'}>
                          {current.enabled ? t('d4u.common.enabled') : t('d4u.common.disabled')}
                        </StatusBadge>
                      </div>
                      <div className="mt-2.5 flex flex-col gap-1">
                        <Text size="small" className="text-ui-fg-subtle">
                          {templateInfo(current.id, 'recipient', current.recipient)}
                        </Text>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {templateInfo(current.id, 'trigger', current.trigger)}
                        </Text>
                      </div>
                    </div>

                    {/* Template Form Fields */}
                    <div className="space-y-5 p-5">
                      <div className="space-y-1.5">
                        <Label htmlFor="email-template-subject" size="small" weight="plus">
                          {t('d4u.emailLog.subject')}
                        </Label>
                        <Input
                          id="email-template-subject"
                          value={current.subject}
                          onChange={e => update('subject', e.target.value)}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="email-template-html" size="small" weight="plus">
                          {t('d4u.emailLog.htmlBody')}
                        </Label>
                        <Textarea
                          id="email-template-html"
                          rows={14}
                          className="min-h-[280px] font-mono text-xs leading-relaxed"
                          value={current.html}
                          onChange={e => update('html', e.target.value)}
                        />
                      </div>

                      <details className="rounded-lg border border-ui-border-base bg-ui-bg-subtle p-3.5">
                        <summary className="cursor-pointer text-xs font-medium text-ui-fg-base">
                          {t('d4u.emailLog.placeholdersSummary')}
                        </summary>
                        <Text size="xsmall" className="mt-2 font-mono text-ui-fg-subtle leading-relaxed">
                          {t('d4u.emailLog.placeholdersHint', { example: '{{ORDER_ID}}' })}
                        </Text>
                      </details>
                    </div>

                    {/* Sticky Bottom Action Bar */}
                    <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 rounded-b-lg border-t border-ui-border-base bg-ui-bg-base px-5 py-3.5">
                      <div className="flex items-center gap-2">
                        {dirty && (
                          <Badge color="orange" size="2xsmall">
                            {t('d4u.common.unsavedChanges')}
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="small"
                          disabled={busy || loadingTemplates}
                          onClick={async () => {
                            if (busy || loadingTemplates) return
                            setTemplateActionError('')
                            try {
                              const sample = await api('', { preview: current })
                              setPreview({
                                subject: sample.subject || '',
                                html: sample.html || '',
                                type: current.id,
                              })
                            } catch (e: any) {
                              setTemplateActionError(e.message)
                            }
                          }}
                        >
                          <Eye />
                          {t('d4u.emailLog.previewSample')}
                        </Button>

                        <Button
                          type="button"
                          variant="primary"
                          size="small"
                          disabled={busy || loadingTemplates}
                          onClick={async () => {
                            if (busy || loadingTemplates) return
                            ++templateReqSeqRef.current
                            setBusy(true)
                            setTemplateActionError('')
                            setTemplateSyncError('')
                            setTemplateNotice('')
                            try {
                              const payload = {
                                ...templates,
                                revision: Math.max(
                                  Number(templates?.revision || 0),
                                  templateRevisionRef.current
                                ),
                              }
                              const saved = await api('', payload)
                              const nextRevision =
                                typeof saved?.revision === 'number'
                                  ? saved.revision
                                  : payload.revision + 1
                              templateRevisionRef.current = Math.max(
                                templateRevisionRef.current,
                                nextRevision
                              )
                              templateDirtyRef.current = false
                              setTemplates((prev: any) =>
                                prev
                                  ? {
                                      ...prev,
                                      revision: nextRevision,
                                      templates: prev.templates.map((tpl: any) => {
                                        const updated = saved?.templates?.find(
                                          (item: any) => item.id === tpl.id
                                        )
                                        return updated
                                          ? { ...tpl, subject: updated.subject, html: updated.html }
                                          : tpl
                                      }),
                                    }
                                  : prev
                              )
                              setDirty(false)
                              setTemplateNotice(t('d4u.emailLog.templatesSaved'))
                              await loadTemplates('sync')
                            } catch (e: any) {
                              setTemplateActionError(e.message)
                            } finally {
                              setBusy(false)
                            }
                          }}
                        >
                          {busy ? t('d4u.common.saving') : t('d4u.emailLog.saveTemplates')}
                        </Button>
                      </div>
                    </div>
                  </fieldset>
                )}
              </Container>
            </div>
          )}
        </Tabs.Content>
      </Tabs>

      {/* Email Detail & Preview Drawer */}
      <Drawer
        open={Boolean(preview)}
        onOpenChange={open => {
          if (!open) setPreview(null)
        }}
      >
        <Drawer.Content className="max-w-3xl">
          <Drawer.Header>
            <Drawer.Title className="truncate pr-6 text-base font-semibold text-ui-fg-base">
              {preview?.subject || t('d4u.emailLog.previewFrameTitle')}
            </Drawer.Title>
            <Drawer.Description className="sr-only">
              {t('d4u.emailLog.previewFrameTitle')}
            </Drawer.Description>
          </Drawer.Header>

          {preview && (
            <Drawer.Body className="space-y-4 overflow-y-auto p-5">
              {(preview.recipient || preview.state || preview.messageId || preview.createdAt) && (
                <div className="grid grid-cols-1 gap-3 rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4 sm:grid-cols-2">
                  {preview.recipient && (
                    <div className="space-y-0.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.emailLog.colRecipient')}
                      </Text>
                      <Text size="small" weight="plus" className="break-all text-ui-fg-base">
                        {preview.recipient}
                      </Text>
                    </div>
                  )}

                  {preview.state && (
                    <div className="space-y-1">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.emailLog.colState')}
                      </Text>
                      <div>
                        <StatusBadge color={emailStateColor(preview.state)}>
                          {stateLabel(preview.state)}
                        </StatusBadge>
                      </div>
                    </div>
                  )}

                  {preview.createdAt && (
                    <div className="space-y-0.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.emailLog.colCreated')}
                      </Text>
                      <Text size="xsmall" className="font-mono tabular-nums text-ui-fg-base">
                        {formatTime(preview.createdAt)}
                      </Text>
                    </div>
                  )}

                  {preview.messageId && (
                    <div className="space-y-0.5">
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        {t('d4u.emailLog.messageId')}
                      </Text>
                      <code className="block break-all font-mono text-xs text-ui-fg-subtle">
                        {preview.messageId}
                      </code>
                    </div>
                  )}
                </div>
              )}

              {preview.lastError && (
                <Alert variant="error" role="alert">
                  <Text size="small">{preview.lastError}</Text>
                </Alert>
              )}

              <div className="shrink-0 rounded-lg border border-ui-border-base">
                <iframe
                  title={t('d4u.emailLog.previewFrameTitle')}
                  sandbox=""
                  referrerPolicy="no-referrer"
                  srcDoc={preview.html}
                  style={{ backgroundColor: 'white', colorScheme: 'light' }}
                  className="block h-[580px] w-full rounded-lg border-0"
                />
              </div>
            </Drawer.Body>
          )}

          <Drawer.Footer className="border-t border-ui-border-base bg-ui-bg-base">
            <Button type="button" variant="secondary" onClick={() => setPreview(null)}>
              {t('d4u.emailLog.closePreview')}
            </Button>
          </Drawer.Footer>
        </Drawer.Content>
      </Drawer>
    </div>
  )
}

export const config = defineRouteConfig({ label: 'd4u.nav.emailLog', translationNs: 'translation' })
