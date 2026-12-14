import { StaffBoundary } from '../../lib/staff-boundary'
import { defineRouteConfig } from '@medusajs/admin-sdk'
import { useEffect, useState } from 'react'
import { useAdminI18n } from '../../lib/admin-i18n'
import { adminApi, Frame, MediaUpload, Tabs, TabPanel } from '../../lib/management-ui'

const REVIEW_STATUSES = ['approved', 'pending', 'spam', 'trash'] as const

export function ReviewManager({ productReviews = false }: { productReviews?: boolean }) {
  const { t } = useAdminI18n(productReviews ? 'd4u.nav.productReviews' : 'd4u.nav.reviews')
  const endpoint = productReviews ? 'product-reviews' : 'reviews'
  const productFilter = productReviews ? new URLSearchParams(location.search).get('product_id') || '' : ''
  const [tab, setTab] = useState('reviews')
  const [data, setData] = useState<any>({ reviews: [], count: 0 })
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState('')
  const [edit, setEdit] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [options, setOptions] = useState<any>(null)

  const load = () =>
    adminApi(`${endpoint}?product_id=${encodeURIComponent(productFilter)}&status=${status}&q=${encodeURIComponent(q)}&offset=${offset}`)
      .then(setData)
      .catch(e => setError(e.message))

  useEffect(() => {
    void load()
  }, [status, q, offset])

  async function save(review: any) {
    setBusy(true)
    setError('')
    try {
      await adminApi(endpoint, { review, revision: data.revision })
      setEdit(null)
      await load()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function changeTab(id: string) {
    setTab(id)
    if (id === 'settings' && !options) {
      try {
        setOptions((await adminApi(endpoint + '?settings=true')).settings)
      } catch (e: any) {
        setError(e.message)
      }
    }
  }

  const kindLabel = productReviews ? t('d4u.reviews.kindComment') : t('d4u.reviews.kindReview')
  const statusLabel = (s: string) =>
    REVIEW_STATUSES.includes(s as (typeof REVIEW_STATUSES)[number])
      ? t(`d4u.reviews.statuses.${s}`)
      : s

  return (
    <Frame title={productReviews ? t('d4u.reviews.productTitle') : t('d4u.reviews.storeTitle')}>
      <Tabs
        value={tab}
        onChange={changeTab}
        items={[
          { id: 'reviews', label: productReviews ? t('d4u.reviews.tabComments') : t('d4u.reviews.tabReviews') },
          { id: 'settings', label: t('d4u.reviews.tabModeration') },
          { id: 'tools', label: t('d4u.reviews.tabTools') },
        ]}
      />
      <p className="muted">{productReviews ? t('d4u.reviews.productHint') : t('d4u.reviews.storeHint')}</p>
      <div className="toolbar" hidden={tab !== 'reviews'}>
        <select
          aria-label={t('d4u.reviews.statusAria')}
          value={status}
          onChange={e => {
            setStatus(e.target.value)
            setOffset(0)
          }}
        >
          <option value="">{productReviews ? t('d4u.reviews.allComments') : t('d4u.reviews.allReviews')}</option>
          {REVIEW_STATUSES.map(s => (
            <option key={s} value={s}>
              {statusLabel(s)}
            </option>
          ))}
        </select>
        <input
          placeholder={t('d4u.reviews.searchPlaceholder')}
          value={q}
          onChange={e => {
            setQ(e.target.value)
            setOffset(0)
          }}
        />
        <button
          onClick={() =>
            setEdit({
              reviewer_name: '',
              content: '',
              rating: productReviews ? null : 5,
              status: 'approved',
              product_id: productFilter,
              media: [],
            })
          }
        >
          {productReviews ? t('d4u.reviews.addComment') : t('d4u.reviews.addReview')}
        </button>
      </div>
      <p role="status" className="error">
        {error}
      </p>
      <TabPanel id="tools" active={tab} label={t('d4u.reviews.tabTools')}>
        <h2>{t('d4u.reviews.importExportTitle')}</h2>
        <p className="muted">{t('d4u.reviews.importExportHint')}</p>
        <div className="toolbar">
          <button
            onClick={async () => {
              try {
                const all = await adminApi(endpoint + '?export=true')
                const url = URL.createObjectURL(
                  new Blob([JSON.stringify({ kind: all.kind, reviews: all.reviews }, null, 2)], {
                    type: 'application/json',
                  })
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
            {t('d4u.reviews.exportJson')}
          </button>
          <label>
            {t('d4u.reviews.importJson')}{' '}
            <input
              type="file"
              accept="application/json"
              disabled={busy}
              onChange={async e => {
                const f = e.target.files?.[0]
                if (!f) return
                setBusy(true)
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
          </label>
        </div>
      </TabPanel>
      {tab === 'settings' && options && (
        <div className="card">
          <h2>{productReviews ? t('d4u.reviews.productSettingsTitle') : t('d4u.reviews.storeSettingsTitle')}</h2>
          <p>{t('d4u.reviews.settingsScopeHint')}</p>
          <label>
            <input
              type="checkbox"
              checked={options.require_approval}
              onChange={e => setOptions({ ...options, require_approval: e.target.checked })}
            />{' '}
            {t('d4u.reviews.requireApproval')}
          </label>
          {!productReviews && (
            <label>
              <span>{t('d4u.reviews.blockedWords')}</span>
              <textarea
                value={options.blocked_words.join('\n')}
                onChange={e => setOptions({ ...options, blocked_words: e.target.value.split('\n') })}
              />
            </label>
          )}
          <button
            className="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                const r = await adminApi(endpoint, { action: 'settings', settings: options })
                setOptions(r.settings)
                setError(t('d4u.reviews.settingsSaved'))
              } catch (e: any) {
                setError(e.message)
              } finally {
                setBusy(false)
              }
            }}
          >
            {t('d4u.reviews.saveSettings')}
          </button>
        </div>
      )}
      <TabPanel
        id="reviews"
        active={tab}
        label={productReviews ? t('d4u.reviews.tabComments') : t('d4u.reviews.tabReviews')}
      >
        {edit && (
          <div className="card">
            <h2>
              {edit.id
                ? t('d4u.reviews.editTitle', { kind: kindLabel })
                : edit.parent_id
                  ? t('d4u.reviews.replyTitle')
                  : t('d4u.reviews.newTitle', { kind: kindLabel })}
            </h2>
            <div className="grid">
              <label>
                <span>{t('d4u.reviews.reviewer')}</span>
                <input
                  value={edit.reviewer_name}
                  onChange={e => setEdit({ ...edit, reviewer_name: e.target.value })}
                />
              </label>
              {!productReviews && (
                <label>
                  <span>{t('d4u.reviews.rating')}</span>
                  <select
                    value={edit.rating}
                    onChange={e => setEdit({ ...edit, rating: Number(e.target.value) })}
                  >
                    {[5, 4, 3, 2, 1].map(v => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
              )}
              {productReviews && (
                <label>
                  <span>{t('d4u.reviews.productId')}</span>
                  <input
                    placeholder={t('d4u.reviews.productIdPlaceholder')}
                    readOnly={!!edit.parent_id}
                    value={edit.product_id || ''}
                    onChange={e => setEdit({ ...edit, product_id: e.target.value })}
                  />
                </label>
              )}
              {productReviews && edit.parent_id && (
                <p className="muted">{t('d4u.reviews.replyToComment', { id: edit.parent_id })}</p>
              )}
              <label>
                <span>{t('d4u.reviews.status')}</span>
                <select value={edit.status} onChange={e => setEdit({ ...edit, status: e.target.value })}>
                  {REVIEW_STATUSES.map(v => (
                    <option key={v} value={v}>
                      {statusLabel(v)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              <span>{t('d4u.reviews.fieldTitle')}</span>
              <input value={edit.title || ''} onChange={e => setEdit({ ...edit, title: e.target.value })} />
            </label>
            <label>
              <span>{t('d4u.reviews.fieldContent')}</span>
              <textarea value={edit.content} onChange={e => setEdit({ ...edit, content: e.target.value })} />
            </label>
            <div className="toolbar">
              {edit.media?.map((m: any, i: number) => (
                <div key={i}>
                  {m.type === 'video' ? <video controls src={m.url} /> : <img src={m.url} />}
                  <button onClick={() => setEdit({ ...edit, media: edit.media.filter((_: any, j: number) => i !== j) })}>
                    {t('d4u.common.remove')}
                  </button>
                </div>
              ))}
            </div>
            <MediaUpload onChange={(url: string, type: string) => setEdit({ ...edit, media: [...(edit.media || []), { url, type }] })} />
            <div>
              <button className="primary" disabled={busy} onClick={() => save(edit)}>
                {t('d4u.reviews.saveReview')}
              </button>
              <button onClick={() => setEdit(null)}>{t('d4u.common.cancel')}</button>
            </div>
          </div>
        )}
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {[
                  t('d4u.reviews.colAuthor'),
                  productReviews ? t('d4u.reviews.colProductThread') : t('d4u.reviews.colRating'),
                  productReviews ? t('d4u.reviews.colComment') : t('d4u.reviews.colReview'),
                  t('d4u.reviews.colMedia'),
                  t('d4u.reviews.colStatus'),
                  t('d4u.reviews.colDate'),
                  t('d4u.reviews.colActions'),
                ].map(x => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.reviews.map((r: any) => (
                <tr key={r.id}>
                  <td>
                    {r.reviewer_name}
                    <p className="muted">{r.email}</p>
                  </td>
                  <td>
                    {r.rating ? '★'.repeat(r.rating) : r.parent_id ? t('d4u.reviews.typeReply') : t('d4u.reviews.typeComment')}
                    {productReviews && (
                      <>
                        <p>{t('d4u.reviews.productRef', { id: r.product_id })}</p>
                        <small>
                          {r.parent_id
                            ? t('d4u.reviews.replyToRef', { id: r.parent_id })
                            : t('d4u.reviews.commentRef', { id: r.id })}
                        </small>
                      </>
                    )}
                  </td>
                  <td style={{ maxWidth: 400, whiteSpace: 'pre-wrap' }}>{r.content}</td>
                  <td>
                    {r.media?.map((m: any, i: number) => (
                      <a key={i} href={m.url} target="_blank" rel="noreferrer">
                        {m.type === 'video' ? <video src={m.url} preload="metadata" /> : <img src={m.url} loading="lazy" />}
                      </a>
                    ))}
                  </td>
                  <td>{statusLabel(r.status)}</td>
                  <td>{String(r.review_date).slice(0, 10)}</td>
                  <td>
                    <button onClick={() => setEdit(r)}>{t('d4u.common.edit')}</button>
                    {productReviews && (
                      <button
                        onClick={() =>
                          setEdit({
                            reviewer_name: '365d4u Store',
                            content: '',
                            rating: null,
                            status: 'approved',
                            product_id: r.product_id,
                            parent_id: r.id,
                            media: [],
                          })
                        }
                      >
                        {t('d4u.reviews.replyAction')}
                      </button>
                    )}
                    <button disabled={busy} onClick={() => save({ ...r, status: r.status === 'approved' ? 'pending' : 'approved' })}>
                      {r.status === 'approved' ? t('d4u.reviews.unpublish') : t('d4u.reviews.approve')}
                    </button>
                    <button disabled={busy || r.status === 'trash'} onClick={() => save({ ...r, status: 'trash' })}>
                      {t('d4u.reviews.trash')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="toolbar">
          <button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 25))}>
            {t('d4u.common.previous')}
          </button>
          <span>
            {productReviews
              ? t('d4u.reviews.countComments', { count: data.count })
              : t('d4u.reviews.countReviews', { count: data.count })}
          </span>
          <button disabled={offset + 25 >= data.count} onClick={() => setOffset(offset + 25)}>
            {t('d4u.common.next')}
          </button>
        </div>
      </TabPanel>
    </Frame>
  )
}

export default function Reviews() {
  return (
    <StaffBoundary>
      <ReviewManager />
    </StaffBoundary>
  )
}

export const config = defineRouteConfig({ label: 'd4u.nav.reviews', translationNs: 'translation' })
