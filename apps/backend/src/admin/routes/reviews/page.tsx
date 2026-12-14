import { StaffBoundary } from '../../lib/staff-boundary'
import { StaffSessionBar } from '../../components/staff-iam/StaffSessionBar'
import { defineRouteConfig } from '@medusajs/admin-sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Checkbox,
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
} from '@medusajs/ui'
import {
  ArrowDownTray,
  ArrowPath,
  ArrowUpRightOnBox,
  ArrowUpTray,
  ArrowUturnLeft,
  CheckCircle,
  PencilSquare,
  PlaySolid,
  Plus,
  Star,
  StarSolid,
  Trash,
} from '@medusajs/icons'
import { useAdminI18n } from '../../lib/admin-i18n'
import { adminApi, MediaUpload } from '../../lib/management-ui'

const REVIEW_STATUSES = ['approved', 'pending', 'spam', 'trash'] as const
type ReviewStatus = (typeof REVIEW_STATUSES)[number]

function statusBadgeColor(status: string): 'green' | 'orange' | 'red' | 'grey' {
  switch (status) {
    case 'approved':
      return 'green'
    case 'pending':
      return 'orange'
    case 'spam':
      return 'red'
    default:
      return 'grey'
  }
}

function StarRatingDisplay({ rating }: { rating: number }) {
  const clamped = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)))
  return (
    <div className="flex items-center gap-1.5" aria-label={`${clamped} / 5`}>
      <div className="flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map(step => (
          <StarSolid
            key={step}
            className={
              step <= clamped
                ? 'h-3.5 w-3.5 text-ui-tag-orange-icon'
                : 'h-3.5 w-3.5 text-ui-fg-disabled'
            }
          />
        ))}
      </div>
      <Text size="xsmall" weight="plus" className="tabular-nums text-ui-fg-subtle">
        {clamped}.0
      </Text>
    </div>
  )
}

function DrawerMediaUploader({
  sessionId,
  activeSessionRef,
  onUploadingChange,
  onUploaded,
}: {
  sessionId: number
  activeSessionRef: { current: number }
  onUploadingChange: (uploading: boolean) => void
  onUploaded: (sessionId: number, url: string, type: 'video' | 'image') => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const verifyTimerRef = useRef<number | null>(null)

  const syncUploading = useCallback(() => {
    if (activeSessionRef.current !== sessionId) return
    const el = containerRef.current
    if (!el) return
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')
    const inFlight = Boolean(input?.disabled || el.querySelector('small[role="status"]'))
    onUploadingChange(inFlight)
  }, [activeSessionRef, sessionId, onUploadingChange])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    syncUploading()
    const observer = new MutationObserver(syncUploading)
    observer.observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled'],
    })
    return () => {
      observer.disconnect()
      if (verifyTimerRef.current !== null) {
        window.clearTimeout(verifyTimerRef.current)
        verifyTimerRef.current = null
      }
      if (activeSessionRef.current === sessionId) {
        onUploadingChange(false)
      }
    }
  }, [syncUploading, activeSessionRef, sessionId, onUploadingChange])

  return (
    <div
      ref={containerRef}
      onChangeCapture={e => {
        const target = e.target as HTMLInputElement | null
        if (target?.type === 'file' && target.files && target.files.length > 0) {
          if (activeSessionRef.current === sessionId) {
            onUploadingChange(true)
          }
          queueMicrotask(syncUploading)
          if (verifyTimerRef.current !== null) window.clearTimeout(verifyTimerRef.current)
          verifyTimerRef.current = window.setTimeout(syncUploading, 0)
        }
      }}
      className="rounded-md border border-dashed border-ui-border-strong bg-ui-bg-base p-3 [&_input[type=file]]:block [&_input[type=file]]:w-full [&_input[type=file]]:text-xs [&_input[type=file]]:text-ui-fg-subtle [&_input[type=file]]:file:mr-3 [&_input[type=file]]:file:cursor-pointer [&_input[type=file]]:file:rounded-md [&_input[type=file]]:file:border [&_input[type=file]]:file:border-ui-border-base [&_input[type=file]]:file:bg-ui-bg-subtle [&_input[type=file]]:file:px-3 [&_input[type=file]]:file:py-1.5 [&_input[type=file]]:file:text-xs [&_input[type=file]]:file:font-medium [&_input[type=file]]:file:text-ui-fg-base [&_p]:mt-2 [&_p]:text-xs [&_p]:text-ui-fg-error [&_small]:mt-2 [&_small]:block [&_small]:text-xs [&_small]:text-ui-fg-subtle"
    >
      <MediaUpload
        onChange={(url, type) => {
          if (activeSessionRef.current !== sessionId) return
          onUploadingChange(false)
          onUploaded(sessionId, url, type)
        }}
      />
    </div>
  )
}

export function ReviewManager({ productReviews = false }: { productReviews?: boolean }) {
  const { t, locale } = useAdminI18n(productReviews ? 'd4u.nav.productReviews' : 'd4u.nav.reviews')
  const endpoint = productReviews ? 'product-reviews' : 'reviews'
  const productFilter = productReviews ? new URLSearchParams(location.search).get('product_id') || '' : ''

  const [tab, setTab] = useState('reviews')
  const [data, setData] = useState<any>({ reviews: [], count: 0 })
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [edit, setEdit] = useState<any>(null)
  const [drawerError, setDrawerError] = useState('')
  const [uploadingMedia, setUploadingMedia] = useState(false)
  const drawerSessionRef = useRef(0)
  const [drawerSession, setDrawerSession] = useState(0)
  const [busy, setBusy] = useState(false)
  const [options, setOptions] = useState<any>(null)
  const [loadingOptions, setLoadingOptions] = useState(false)

  const openEditor = useCallback((draft: any) => {
    const nextSession = ++drawerSessionRef.current
    setDrawerSession(nextSession)
    setDrawerError('')
    setUploadingMedia(false)
    setEdit(draft)
  }, [])

  const closeEditor = useCallback(() => {
    const nextSession = ++drawerSessionRef.current
    setDrawerSession(nextSession)
    setDrawerError('')
    setUploadingMedia(false)
    setEdit(null)
  }, [])

  const handleUploadedMedia = useCallback(
    (sessionId: number, url: string, type: 'video' | 'image') => {
      if (drawerSessionRef.current !== sessionId) return
      setEdit((prev: any) =>
        prev ? { ...prev, media: [...(prev.media || []), { url, type }] } : prev
      )
    },
    []
  )

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await adminApi(
        `${endpoint}?product_id=${encodeURIComponent(productFilter)}&status=${encodeURIComponent(status)}&q=${encodeURIComponent(q)}&offset=${offset}`
      )
      setData(res)
      setError('')
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [endpoint, productFilter, status, q, offset])

  useEffect(() => {
    void load()
  }, [load])

  async function save(review: any, fromDrawer = false) {
    if (fromDrawer && uploadingMedia) return
    setBusy(true)
    if (fromDrawer) {
      setDrawerError('')
    } else {
      setError('')
      setNotice('')
    }
    try {
      await adminApi(endpoint, { review, revision: data.revision })
      if (fromDrawer) {
        closeEditor()
      }
      await load()
    } catch (e: any) {
      if (fromDrawer) {
        setDrawerError(e.message)
      } else {
        setError(e.message)
      }
    } finally {
      setBusy(false)
    }
  }

  async function changeTab(id: string) {
    setTab(id)
    setError('')
    setNotice('')
    if (id === 'settings' && !options) {
      setLoadingOptions(true)
      try {
        setOptions((await adminApi(endpoint + '?settings=true')).settings)
      } catch (e: any) {
        setError(e.message)
      } finally {
        setLoadingOptions(false)
      }
    }
  }

  const kindLabel = productReviews ? t('d4u.reviews.kindComment') : t('d4u.reviews.kindReview')
  const statusLabel = (s: string) =>
    REVIEW_STATUSES.includes(s as ReviewStatus) ? t(`d4u.reviews.statuses.${s}`) : s

  const totalCountLabel = productReviews
    ? t('d4u.reviews.countComments', { count: data.count ?? 0 })
    : t('d4u.reviews.countReviews', { count: data.count ?? 0 })

  const openNewEditor = () => {
    openEditor({
      reviewer_name: '',
      content: '',
      title: '',
      rating: productReviews ? null : 5,
      status: 'approved',
      product_id: productFilter,
      media: [],
    })
  }

  const drawerTitle = edit
    ? edit.id
      ? t('d4u.reviews.editTitle', { kind: kindLabel })
      : edit.parent_id
        ? t('d4u.reviews.replyTitle')
        : t('d4u.reviews.newTitle', { kind: kindLabel })
    : ''

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 pb-10">
      {/* Page Header */}
      <Container className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <Heading level="h1" className="text-xl font-semibold tracking-tight text-ui-fg-base">
                {productReviews ? t('d4u.reviews.productTitle') : t('d4u.reviews.storeTitle')}
              </Heading>
              <Badge color="grey" size="2xsmall" className="tabular-nums">
                {totalCountLabel}
              </Badge>
            </div>
            <Text size="small" className="mt-1 text-ui-fg-subtle">
              {productReviews ? t('d4u.reviews.productHint') : t('d4u.reviews.storeHint')}
            </Text>
          </div>
          <StaffSessionBar />
        </div>
      </Container>

      {/* Feedback Alerts */}
      {error && (
        <Alert variant="error" role="alert">
          <Text size="small">{error}</Text>
        </Alert>
      )}
      {notice && (
        <Alert variant="success" role="status">
          <Text size="small">{notice}</Text>
        </Alert>
      )}

      {/* Main Tabs */}
      <Tabs value={tab} onValueChange={id => void changeTab(id)}>
        <Tabs.List className="flex flex-wrap gap-1">
          <Tabs.Trigger value="reviews">
            {productReviews ? t('d4u.reviews.tabComments') : t('d4u.reviews.tabReviews')}
          </Tabs.Trigger>
          <Tabs.Trigger value="settings">{t('d4u.reviews.tabModeration')}</Tabs.Trigger>
          <Tabs.Trigger value="tools">{t('d4u.reviews.tabTools')}</Tabs.Trigger>
        </Tabs.List>

        {/* Reviews / Comments List Tab */}
        <Tabs.Content value="reviews" className="mt-4 space-y-4">
          {/* Filter & Action Toolbar */}
          <Container className="p-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="flex flex-1 flex-wrap items-center gap-2.5">
                <div className="w-full sm:w-44">
                  <Select
                    key={`review-status-${locale}-${productReviews ? 'product' : 'store'}`}
                    value={status || 'all'}
                    onValueChange={value => {
                      setStatus(value === 'all' ? '' : value)
                      setOffset(0)
                    }}
                  >
                    <Select.Trigger aria-label={t('d4u.reviews.statusAria')}>
                      <Select.Value
                        placeholder={
                          productReviews ? t('d4u.reviews.allComments') : t('d4u.reviews.allReviews')
                        }
                      />
                    </Select.Trigger>
                    <Select.Content>
                      <Select.Item value="all">
                        {productReviews ? t('d4u.reviews.allComments') : t('d4u.reviews.allReviews')}
                      </Select.Item>
                      {REVIEW_STATUSES.map(s => (
                        <Select.Item key={s} value={s}>
                          {statusLabel(s)}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                </div>

                <div className="min-w-[220px] max-w-md flex-1">
                  <Input
                    type="search"
                    placeholder={t('d4u.reviews.searchPlaceholder')}
                    aria-label={t('d4u.reviews.searchPlaceholder')}
                    value={q}
                    onChange={e => {
                      setQ(e.target.value)
                      setOffset(0)
                    }}
                  />
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={loading}
                  onClick={() => void load()}
                >
                  <ArrowPath />
                  {t('d4u.common.refresh')}
                </Button>
              </div>

              <div className="flex shrink-0 items-center justify-end">
                <Button type="button" variant="primary" size="small" onClick={openNewEditor}>
                  <Plus />
                  {productReviews ? t('d4u.reviews.addComment') : t('d4u.reviews.addReview')}
                </Button>
              </div>
            </div>
          </Container>

          {/* Table Card */}
          <Container className="overflow-hidden p-0">
            {loading && data.reviews.length === 0 ? (
              <div className="space-y-2.5 p-6">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-3/4" />
              </div>
            ) : data.reviews.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <Text size="small" className="text-ui-fg-subtle">
                  {totalCountLabel}
                </Text>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.reviews.colAuthor')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">
                        {productReviews ? t('d4u.reviews.colProductThread') : t('d4u.reviews.colRating')}
                      </Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">
                        {productReviews ? t('d4u.reviews.colComment') : t('d4u.reviews.colReview')}
                      </Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.reviews.colMedia')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.reviews.colStatus')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap">{t('d4u.reviews.colDate')}</Table.HeaderCell>
                      <Table.HeaderCell className="whitespace-nowrap text-right">{t('d4u.reviews.colActions')}</Table.HeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {data.reviews.map((r: any) => (
                      <Table.Row key={r.id}>
                        <Table.Cell className="align-top py-3.5">
                          <div className="flex flex-col gap-0.5">
                            <Text size="small" weight="plus" className="whitespace-nowrap text-ui-fg-base">
                              {r.reviewer_name}
                            </Text>
                            {r.email && (
                              <Text
                                size="xsmall"
                                title={r.email}
                                className="max-w-[220px] truncate text-ui-fg-subtle"
                              >
                                {r.email}
                              </Text>
                            )}
                          </div>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5 whitespace-nowrap">
                          {productReviews ? (
                            <div className="flex flex-col gap-1">
                              <Badge color={r.parent_id ? 'blue' : 'grey'} size="2xsmall" className="w-fit">
                                {r.parent_id ? t('d4u.reviews.typeReply') : t('d4u.reviews.typeComment')}
                              </Badge>
                              <Text size="xsmall" className="font-mono text-ui-fg-base">
                                {t('d4u.reviews.productRef', { id: r.product_id })}
                              </Text>
                              <Text size="xsmall" className="font-mono text-ui-fg-subtle">
                                {r.parent_id
                                  ? t('d4u.reviews.replyToRef', { id: r.parent_id })
                                  : t('d4u.reviews.commentRef', { id: r.id })}
                              </Text>
                            </div>
                          ) : r.rating ? (
                            <StarRatingDisplay rating={r.rating} />
                          ) : (
                            <Badge color={r.parent_id ? 'blue' : 'grey'} size="2xsmall">
                              {r.parent_id ? t('d4u.reviews.typeReply') : t('d4u.reviews.typeComment')}
                            </Badge>
                          )}
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5">
                          <div className="max-w-md space-y-1">
                            {r.title && (
                              <Text size="small" weight="plus" className="text-ui-fg-base break-words">
                                {r.title}
                              </Text>
                            )}
                            <Text
                              size="small"
                              className="whitespace-pre-wrap break-words text-ui-fg-subtle leading-relaxed"
                            >
                              {r.content}
                            </Text>
                          </div>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5">
                          {Array.isArray(r.media) && r.media.length > 0 ? (
                            <div className="flex max-w-[180px] flex-wrap gap-1.5">
                              {r.media.map((m: any, i: number) => (
                                <a
                                  key={`${m.url}-${i}`}
                                  href={m.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="group relative block h-12 w-12 overflow-hidden rounded-md border border-ui-border-base bg-ui-bg-subtle transition-colors hover:border-ui-border-interactive"
                                >
                                  {m.type === 'video' ? (
                                    <>
                                      <video
                                        src={m.url}
                                        preload="metadata"
                                        className="h-full w-full object-cover"
                                      />
                                      <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-ui-bg-overlay/40">
                                        <PlaySolid className="h-4 w-4 text-ui-fg-on-color" />
                                      </span>
                                    </>
                                  ) : (
                                    <img
                                      src={m.url}
                                      alt=""
                                      loading="lazy"
                                      className="h-full w-full object-cover transition-transform group-hover:scale-105"
                                    />
                                  )}
                                </a>
                              ))}
                            </div>
                          ) : (
                            <Text size="xsmall" className="text-ui-fg-subtle">
                              —
                            </Text>
                          )}
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5 whitespace-nowrap">
                          <StatusBadge color={statusBadgeColor(r.status)}>
                            {statusLabel(r.status)}
                          </StatusBadge>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5 whitespace-nowrap">
                          <Text size="small" className="font-mono tabular-nums text-ui-fg-subtle">
                            {String(r.review_date || '').slice(0, 10)}
                          </Text>
                        </Table.Cell>

                        <Table.Cell className="align-top py-3.5 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="secondary"
                              size="small"
                              onClick={() =>
                                openEditor({
                                  ...r,
                                  media: Array.isArray(r.media) ? [...r.media] : [],
                                })
                              }
                            >
                              <PencilSquare />
                              {t('d4u.common.edit')}
                            </Button>

                            {productReviews && (
                              <Button
                                type="button"
                                variant="secondary"
                                size="small"
                                onClick={() =>
                                  openEditor({
                                    reviewer_name: '365d4u Store',
                                    content: '',
                                    title: '',
                                    rating: null,
                                    status: 'approved',
                                    product_id: r.product_id,
                                    parent_id: r.id,
                                    media: [],
                                  })
                                }
                              >
                                <ArrowUturnLeft />
                                {t('d4u.reviews.replyAction')}
                              </Button>
                            )}

                            <Button
                              type="button"
                              variant="transparent"
                              size="small"
                              disabled={busy}
                              onClick={() =>
                                void save({
                                  ...r,
                                  status: r.status === 'approved' ? 'pending' : 'approved',
                                })
                              }
                            >
                              <CheckCircle />
                              {r.status === 'approved'
                                ? t('d4u.reviews.unpublish')
                                : t('d4u.reviews.approve')}
                            </Button>

                            <Button
                              type="button"
                              variant="danger"
                              size="small"
                              disabled={busy || r.status === 'trash'}
                              onClick={() => void save({ ...r, status: 'trash' })}
                            >
                              <Trash />
                              {t('d4u.reviews.trash')}
                            </Button>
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
                {totalCountLabel}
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

        {/* Moderation Settings Tab */}
        <Tabs.Content value="settings" className="mt-4">
          <Container className="p-6">
            <div className="mb-5 border-b border-ui-border-base pb-4">
              <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                {productReviews
                  ? t('d4u.reviews.productSettingsTitle')
                  : t('d4u.reviews.storeSettingsTitle')}
              </Heading>
              <Text size="small" className="mt-1 text-ui-fg-subtle">
                {t('d4u.reviews.settingsScopeHint')}
              </Text>
            </div>

            {loadingOptions || !options ? (
              <div className="space-y-4">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-28 w-full" />
              </div>
            ) : (
              <div className="space-y-5">
                <div className="flex items-start gap-3 rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4">
                  <Checkbox
                    id="review-require-approval"
                    checked={Boolean(options.require_approval)}
                    onCheckedChange={checked =>
                      setOptions({ ...options, require_approval: checked === true })
                    }
                    className="mt-0.5"
                  />
                  <Label
                    htmlFor="review-require-approval"
                    className="cursor-pointer text-sm text-ui-fg-base"
                  >
                    {t('d4u.reviews.requireApproval')}
                  </Label>
                </div>

                {!productReviews && (
                  <div className="space-y-2">
                    <Label htmlFor="review-blocked-words" size="small" weight="plus">
                      {t('d4u.reviews.blockedWords')}
                    </Label>
                    <Textarea
                      id="review-blocked-words"
                      rows={6}
                      className="font-mono text-xs"
                      value={Array.isArray(options.blocked_words) ? options.blocked_words.join('\n') : ''}
                      onChange={e =>
                        setOptions({ ...options, blocked_words: e.target.value.split('\n') })
                      }
                    />
                  </div>
                )}

                <div className="flex items-center justify-end border-t border-ui-border-base pt-4">
                  <Button
                    type="button"
                    variant="primary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true)
                      setError('')
                      setNotice('')
                      try {
                        const r = await adminApi(endpoint, { action: 'settings', settings: options })
                        setOptions(r.settings)
                        setNotice(t('d4u.reviews.settingsSaved'))
                      } catch (e: any) {
                        setError(e.message)
                      } finally {
                        setBusy(false)
                      }
                    }}
                  >
                    {busy ? t('d4u.common.saving') : t('d4u.reviews.saveSettings')}
                  </Button>
                </div>
              </div>
            )}
          </Container>
        </Tabs.Content>

        {/* Import / Export Tools Tab */}
        <Tabs.Content value="tools" className="mt-4">
          <Container className="p-6">
            <div className="mb-5 border-b border-ui-border-base pb-4">
              <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                {t('d4u.reviews.importExportTitle')}
              </Heading>
              <Text size="small" className="mt-1 text-ui-fg-subtle">
                {t('d4u.reviews.importExportHint')}
              </Text>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="flex flex-col justify-between gap-4 rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4">
                <div className="flex items-center gap-2">
                  <ArrowDownTray className="h-4 w-4 text-ui-fg-subtle" />
                  <Text size="small" weight="plus" className="text-ui-fg-base">
                    {t('d4u.reviews.exportJson')}
                  </Text>
                </div>
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    onClick={async () => {
                      setError('')
                      setNotice('')
                      try {
                        const all = await adminApi(endpoint + '?export=true')
                        const url = URL.createObjectURL(
                          new Blob(
                            [JSON.stringify({ kind: all.kind, reviews: all.reviews }, null, 2)],
                            { type: 'application/json' }
                          )
                        )
                        const a = document.createElement('a')
                        a.href = url
                        a.download = endpoint + '.json'
                        a.click()
                        URL.revokeObjectURL(url)
                      } catch (e: any) {
                        setError(e.message)
                      }
                    }}
                  >
                    <ArrowDownTray />
                    {t('d4u.reviews.exportJson')}
                  </Button>
                </div>
              </div>

              <div className="flex flex-col justify-between gap-4 rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4">
                <div className="flex items-center gap-2">
                  <ArrowUpTray className="h-4 w-4 text-ui-fg-subtle" />
                  <Label htmlFor="reviews-import-file" size="small" weight="plus">
                    {t('d4u.reviews.importJson')}
                  </Label>
                </div>
                <input
                  id="reviews-import-file"
                  type="file"
                  accept="application/json"
                  disabled={busy}
                  className="block w-full text-xs text-ui-fg-subtle file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-ui-border-base file:bg-ui-bg-base file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-ui-fg-base hover:file:bg-ui-bg-base-hover disabled:opacity-50"
                  onChange={async e => {
                    const inputEl = e.currentTarget
                    const f = inputEl.files?.[0]
                    if (!f) return
                    inputEl.value = ''
                    setBusy(true)
                    setError('')
                    setNotice('')
                    try {
                      const input = JSON.parse(await f.text())
                      await adminApi(endpoint, {
                        action: 'import',
                        kind: input.kind,
                        reviews: Array.isArray(input) ? input : input.reviews,
                        revision: data.revision,
                      })
                      await load()
                    } catch (e: any) {
                      setError(e.message)
                    } finally {
                      setBusy(false)
                    }
                  }}
                />
              </div>
            </div>
          </Container>
        </Tabs.Content>
      </Tabs>

      {/* Add / Edit / Reply Drawer */}
      <Drawer
        open={Boolean(edit)}
        onOpenChange={open => {
          if (!open && !busy) closeEditor()
        }}
      >
        <Drawer.Content className="max-w-xl">
          <Drawer.Header>
            <Drawer.Title className="text-base font-semibold text-ui-fg-base">
              {drawerTitle}
            </Drawer.Title>
            <Drawer.Description className="sr-only">
              {productReviews ? t('d4u.reviews.productHint') : t('d4u.reviews.storeHint')}
            </Drawer.Description>
          </Drawer.Header>

          {edit && (
            <Drawer.Body className="space-y-5 overflow-y-auto p-5">
              {productReviews && edit.parent_id && (
                <Alert variant="info">
                  <Text size="small">
                    {t('d4u.reviews.replyToComment', { id: edit.parent_id })}
                  </Text>
                </Alert>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="review-edit-reviewer" size="small" weight="plus">
                    {t('d4u.reviews.reviewer')}
                  </Label>
                  <Input
                    id="review-edit-reviewer"
                    value={edit.reviewer_name || ''}
                    onChange={e => setEdit({ ...edit, reviewer_name: e.target.value })}
                  />
                </div>

                {!productReviews && (
                  <div className="space-y-1.5">
                    <Label size="small" weight="plus">
                      {t('d4u.reviews.rating')}
                    </Label>
                    <Select
                      key={`edit-rating-${locale}`}
                      value={String(edit.rating ?? 5)}
                      onValueChange={v => setEdit({ ...edit, rating: Number(v) })}
                    >
                      <Select.Trigger aria-label={t('d4u.reviews.rating')}>
                        <Select.Value />
                      </Select.Trigger>
                      <Select.Content>
                        {[5, 4, 3, 2, 1].map(v => (
                          <Select.Item key={v} value={String(v)}>
                            {'★'.repeat(v)} ({v})
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </Select>
                  </div>
                )}

                {productReviews && (
                  <div className="space-y-1.5">
                    <Label htmlFor="review-edit-product-id" size="small" weight="plus">
                      {t('d4u.reviews.productId')}
                    </Label>
                    <Input
                      id="review-edit-product-id"
                      placeholder={t('d4u.reviews.productIdPlaceholder')}
                      readOnly={Boolean(edit.parent_id)}
                      value={edit.product_id || ''}
                      onChange={e => setEdit({ ...edit, product_id: e.target.value })}
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label size="small" weight="plus">
                    {t('d4u.reviews.status')}
                  </Label>
                  <Select
                    key={`edit-status-${locale}`}
                    value={edit.status || 'approved'}
                    onValueChange={v => setEdit({ ...edit, status: v })}
                  >
                    <Select.Trigger aria-label={t('d4u.reviews.status')}>
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Content>
                      {REVIEW_STATUSES.map(v => (
                        <Select.Item key={v} value={v}>
                          {statusLabel(v)}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="review-edit-title" size="small" weight="plus">
                  {t('d4u.reviews.fieldTitle')}
                </Label>
                <Input
                  id="review-edit-title"
                  value={edit.title || ''}
                  onChange={e => setEdit({ ...edit, title: e.target.value })}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="review-edit-content" size="small" weight="plus">
                  {t('d4u.reviews.fieldContent')}
                </Label>
                <Textarea
                  id="review-edit-content"
                  rows={5}
                  value={edit.content || ''}
                  onChange={e => setEdit({ ...edit, content: e.target.value })}
                />
              </div>

              {/* Media Attachments */}
              <div className="space-y-3 rounded-lg border border-ui-border-base bg-ui-bg-subtle p-4">
                <Label size="small" weight="plus">
                  {t('d4u.reviews.colMedia')}
                </Label>

                {Array.isArray(edit.media) && edit.media.length > 0 && (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {edit.media.map((m: any, i: number) => (
                      <div
                        key={`${m.url}-${i}`}
                        className="flex flex-col gap-2 rounded-md border border-ui-border-base bg-ui-bg-base p-2"
                      >
                        <a
                          href={m.url}
                          target="_blank"
                          rel="noreferrer"
                          className="relative block aspect-square overflow-hidden rounded border border-ui-border-base bg-ui-bg-subtle"
                        >
                          {m.type === 'video' ? (
                            <video
                              controls
                              src={m.url}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <img
                              src={m.url}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          )}
                          <span className="pointer-events-none absolute right-1 top-1 rounded bg-ui-bg-base/80 p-0.5 text-ui-fg-subtle">
                            <ArrowUpRightOnBox className="h-3 w-3" />
                          </span>
                        </a>
                        <Button
                          type="button"
                          variant="danger"
                          size="small"
                          className="w-full"
                          onClick={() =>
                            setEdit({
                              ...edit,
                              media: edit.media.filter((_: any, j: number) => i !== j),
                            })
                          }
                        >
                          {t('d4u.common.remove')}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                <DrawerMediaUploader
                  key={drawerSession}
                  sessionId={drawerSession}
                  activeSessionRef={drawerSessionRef}
                  onUploadingChange={setUploadingMedia}
                  onUploaded={handleUploadedMedia}
                />
              </div>
            </Drawer.Body>
          )}

          <Drawer.Footer className="flex flex-col items-stretch gap-3 border-t border-ui-border-base bg-ui-bg-base">
            {drawerError && (
              <Alert variant="error" role="alert" className="w-full">
                <Text size="small">{drawerError}</Text>
              </Alert>
            )}
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={closeEditor}
              >
                {t('d4u.common.cancel')}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={busy || uploadingMedia || !edit}
                onClick={() => edit && void save(edit, true)}
              >
                {busy ? t('d4u.common.saving') : t('d4u.reviews.saveReview')}
              </Button>
            </div>
          </Drawer.Footer>
        </Drawer.Content>
      </Drawer>
    </div>
  )
}

export default function Reviews() {
  return (
    <StaffBoundary>
      <ReviewManager />
    </StaffBoundary>
  )
}

export const config = defineRouteConfig({
  label: 'd4u.nav.reviews',
  translationNs: 'translation',
  icon: Star,
})
