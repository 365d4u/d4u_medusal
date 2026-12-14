import { useEffect, useMemo, useState } from 'react'
import { Outlet, useSearchParams } from 'react-router-dom'
import { Tabs } from '@medusajs/ui'
import { getIntlLocale, translateAdmin, useAdminI18n } from './admin-i18n'
import { Frame, label } from './management-ui'
import { useStaffAccess } from './staff-boundary'
import { StaffSessionBar } from '../components/staff-iam/StaffSessionBar'
import { OrderCenterWorkbench } from '../components/order-center/OrderCenterWorkbench'

export type OrdersWorkspaceView = 'center' | 'legacy'

export function resolveOrdersViewMode(params: URLSearchParams): OrdersWorkspaceView {
  const explicit = params.get('view')
  if (explicit === 'legacy') return 'legacy'
  if (explicit === 'center') return 'center'
  if (params.get('id') || params.get('source') === 'wordpress') return 'legacy'
  return 'center'
}

const LEGACY_STATUSES = ['pending', 'paid', 'refunded', 'partially_refunded', 'failed', 'draft', 'canceled'] as const

const formatLegacyDate = (v: any, locale?: string | null) =>
  v ? new Date(v).toLocaleString(getIntlLocale(locale), { timeZone: 'Asia/Shanghai' }) : '—'

const money = (n: any, c: string) => `${(c || 'USD').toUpperCase()} ${Number(n || 0).toFixed(2)}`

const formatLegacyMethod = (s: string, creditCardLabel: string) =>
  s?.includes('apple')
    ? 'Apple Pay'
    : s?.includes('ocean')
      ? creditCardLabel
      : s?.includes('paypal') || s?.includes('ppcp')
        ? 'PayPal'
        : s || '—'

async function legacyApi(query: string) {
  const r = await fetch('/admin/order-management?' + query, {
    credentials: 'include',
    cache: 'no-store',
  })
  const d = await r.json()
  if (!r.ok) throw Error(d.message || translateAdmin('d4u.orderCenter.legacy.loadError'))
  return d
}

function Address({ title, value }: any) {
  const { t } = useAdminI18n()
  return (
    <div className="card">
      <h2>{title}</h2>
      {value ? (
        <>
          <p>
            {value.first_name} {value.last_name}
          </p>
          {['company', 'address_1', 'address_2', 'city'].map(k => (
            <p key={k}>{value[k]}</p>
          ))}
          <p>
            {value.province || value.state} {value.postal_code || value.postcode}
          </p>
          <p>{value.country_code || value.country}</p>
          <p>{value.phone}</p>
        </>
      ) : (
        <p>{t('d4u.orderCenter.legacy.notProvided')}</p>
      )}
    </div>
  )
}

function LegacyDetail({ data, onBack }: any) {
  const { t, locale } = useAdminI18n()
  const o = data.order
  const creditCardLabel = t('d4u.orderCenter.legacy.methodCreditCard')
  const formatStatus = (s: string) =>
    LEGACY_STATUSES.includes(s as (typeof LEGACY_STATUSES)[number])
      ? t(`d4u.orderCenter.legacy.statuses.${s}`)
      : label(s)

  return (
    <>
      <button onClick={onBack}>{t('d4u.orderCenter.legacy.backToOrders')}</button>
      <div className="toolbar">
        <h2>{t('d4u.orderCenter.legacy.orderHeading', { id: o.display_id })}</h2>
        <a className="action" href={'/admin/order-management/pdf?id=' + encodeURIComponent(o.id)}>
          {t('d4u.orderCenter.legacy.downloadPdf')}
        </a>
        {!data.legacy && (
          <a className="action" href={'/app/orders/' + o.id}>
            {t('d4u.orderCenter.legacy.editOrderActions')}
          </a>
        )}
        {data.invoice && (
          <a className="action" href={data.invoice.payment_url} target="_blank" rel="noreferrer">
            {t('d4u.orderCenter.legacy.viewPaymentPage')}
          </a>
        )}
      </div>
      <div className="grid">
        <div className="card">
          <h2>{t('d4u.orderCenter.legacy.general')}</h2>
          <p>
            {t('d4u.orderCenter.legacy.status')}: {formatStatus(data.invoice?.status || o.status)}
          </p>
          <p>
            {t('d4u.orderCenter.legacy.created')}: {formatLegacyDate(o.created_at, locale)}
          </p>
          <p>
            {t('d4u.orderCenter.legacy.paid')}:{' '}
            {formatLegacyDate(
              data.invoice?.paid_at || data.payments?.find((p: any) => p.captured_at)?.captured_at,
              locale
            )}
          </p>
          <p>
            {t('d4u.orderCenter.legacy.email')}: {o.email || t('d4u.orderCenter.legacy.notProvided')}
          </p>
          <p>
            {t('d4u.orderCenter.legacy.total')}: {money(o.total, o.currency_code)}
          </p>
          {o.metadata?.delivery_no && (
            <p>
              {t('d4u.orderCenter.legacy.delivery')}: {o.metadata.delivery_no}
            </p>
          )}
          {data.legacy && <p className="muted">{t('d4u.orderCenter.legacy.importedNotice')}</p>}
        </div>
        <Address title={t('d4u.orderCenter.legacy.billing')} value={o.billing_address} />
        <Address title={t('d4u.orderCenter.legacy.shipping')} value={o.shipping_address} />
      </div>
      <div className="card">
        <h2>{t('d4u.orderCenter.legacy.items')}</h2>
        <table>
          <thead>
            <tr>
              <th>{t('d4u.orderCenter.legacy.colItem')}</th>
              <th>{t('d4u.orderCenter.legacy.colQuantity')}</th>
              <th>{t('d4u.orderCenter.legacy.colUnitPrice')}</th>
              <th>{t('d4u.orderCenter.legacy.colTotal')}</th>
            </tr>
          </thead>
          <tbody>
            {o.items?.map((i: any, n: number) => (
              <tr key={n}>
                <td>{i.title}</td>
                <td>{i.quantity}</td>
                <td>{money(i.unit_price, o.currency_code)}</td>
                <td>{money(i.unit_price * i.quantity, o.currency_code)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p style={{ textAlign: 'right' }}>
          {t('d4u.orderCenter.legacy.orderTotal', { amount: money(o.total, o.currency_code) })}
        </p>
        <p style={{ whiteSpace: 'pre-wrap' }}>{data.invoice?.customer_note || data.note}</p>
      </div>
      <div className="card">
        <h2>{t('d4u.orderCenter.legacy.payments')}</h2>
        {data.payments?.length ? (
          data.payments.map((p: any, i: number) => (
            <section key={i}>
              <h3>{formatLegacyMethod(p.provider_id, creditCardLabel)}</h3>
              <div className="grid">
                {Object.entries(p)
                  .filter(([k, v]) => v !== null && !['captures', 'receipt'].includes(k))
                  .map(([k, v]) => (
                    <p key={k}>
                      <strong>{label(k)}:</strong> {String(v)}
                    </p>
                  ))}
              </div>
              {p.receipt && (
                <details>
                  <summary>{t('d4u.orderCenter.legacy.gatewayReceipt')}</summary>
                  {Object.entries(p.receipt).map(([k, v]) => (
                    <p key={k}>
                      {label(k)}: {typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')}
                    </p>
                  ))}
                </details>
              )}
            </section>
          ))
        ) : (
          <p>{t('d4u.orderCenter.legacy.noCapturedPayment')}</p>
        )}
        {data.attempts?.length > 0 && (
          <details>
            <summary>{t('d4u.orderCenter.legacy.paymentAttempts', { count: data.attempts.length })}</summary>
            {data.attempts.map((p: any) => (
              <div className="card" key={p.id}>
                <p>
                  {formatLegacyMethod(p.provider_id, creditCardLabel)} · {p.status} ·{' '}
                  {formatLegacyDate(p.created_at, locale)}
                </p>
                <p>{p.id}</p>
                {p.receipt && <p>{p.receipt.details}</p>}
              </div>
            ))}
          </details>
        )}
        {data.refunds?.length > 0 && (
          <details>
            <summary>{t('d4u.orderCenter.legacy.refunds')}</summary>
            {data.refunds.map((r: any) => (
              <p key={r.id}>
                {money(r.amount, o.currency_code)} · {formatLegacyDate(r.created_at, locale)} · {r.note}
              </p>
            ))}
          </details>
        )}
      </div>
      <div className="card">
        <h2>{t('d4u.orderCenter.legacy.activityHistory')}</h2>
        {data.history?.events?.map((e: any) => (
          <details key={e.id}>
            <summary>
              {formatLegacyDate(e.occurred_at, locale)} ·{' '}
              {e.actor_name || e.actor || t('d4u.orderCenter.legacy.systemActor')} ·{' '}
              {e.source || e.operation ? label(e.source || e.operation) : t('d4u.orderCenter.legacy.orderNote')}
            </summary>
            {e.content ? (
              <p>{e.content}</p>
            ) : (
              <div className="grid">
                <div>
                  <h3>{t('d4u.orderCenter.legacy.before')}</h3>
                  <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {JSON.stringify(e.before_value, null, 2)}
                  </pre>
                </div>
                <div>
                  <h3>{t('d4u.orderCenter.legacy.after')}</h3>
                  <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {JSON.stringify(e.after_value, null, 2)}
                  </pre>
                </div>
              </div>
            )}
          </details>
        ))}
      </div>
      <a className="action" href={'/app/settings/email-log'}>
        {t('d4u.orderCenter.legacy.emailLogLink')}
      </a>
    </>
  )
}

function LegacyOrderManagementView() {
  const { t, locale } = useAdminI18n()
  const [params, setParams] = useSearchParams()
  const id = params.get('id')
  const [data, setData] = useState<any>({ orders: [], counts: {}, methods: [] })
  const [detail, setDetail] = useState<any>()
  const [selected, setSelected] = useState<string[]>([])
  const [error, setError] = useState('')
  const filter = useMemo(
    () =>
      Object.fromEntries(
        Object.entries({
          q: '',
          status: '',
          source: '',
          method: '',
          from: '',
          to: '',
          date_field: 'created',
          sort: 'created',
        }).map(([key, value]) => [key, params.get(key) || value])
      ),
    [params]
  )
  const offset = Math.max(0, Number(params.get('offset')) || 0)
  const navigate = (patch: Record<string, string | null>) =>
    setParams(previous => {
      const next = new URLSearchParams(previous)
      next.set('view', 'legacy')
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) next.delete(key)
        else next.set(key, value)
      }
      return next
    })
  const setOffset = (value: number) => {
    navigate({ offset: String(value) })
    setSelected([])
  }

  useEffect(() => {
    let active = true
    setError('')
    legacyApi(
      id
        ? 'id=' + encodeURIComponent(id)
        : new URLSearchParams({ ...filter, offset: String(offset) }).toString()
    )
      .then(d => {
        if (active) {
          if (id) setDetail(d)
          else setData(d)
        }
      })
      .catch(e => active && setError(e.message))
    return () => {
      active = false
    }
  }, [id, filter, offset])

  function change(k: string, v: string) {
    navigate({ [k]: v || null, offset: null, id: null })
    setSelected([])
  }

  const creditCardLabel = t('d4u.orderCenter.legacy.methodCreditCard')
  const formatStatus = (s: string) =>
    LEGACY_STATUSES.includes(s as (typeof LEGACY_STATUSES)[number])
      ? t(`d4u.orderCenter.legacy.statuses.${s}`)
      : label(s)

  return (
    <Frame title={t('d4u.orderCenter.legacy.title')} showLanguageSwitch={false}>
      <p className="error" role="status">
        {error}
      </p>
      {id ? (
        detail?.order?.id === id ? (
          <LegacyDetail data={detail} onBack={() => navigate({ id: null })} />
        ) : (
          <p>{t('d4u.orderCenter.legacy.loadingOrder')}</p>
        )
      ) : (
        <>
          <div className="toolbar">
            {['', ...LEGACY_STATUSES].map(s => (
              <button
                className={filter.status === s ? 'primary' : ''}
                key={s}
                onClick={() => change('status', s)}
              >
                {s ? formatStatus(s) : t('d4u.common.all')} (
                {s
                  ? data.counts[s] || 0
                  : (Object.values(data.counts).reduce((n: number, v: any) => n + Number(v), 0) as number)}
                )
              </button>
            ))}
          </div>
          <div className="toolbar">
            <input
              placeholder={t('d4u.orderCenter.legacy.searchPlaceholder')}
              value={filter.q}
              onChange={e => change('q', e.target.value)}
            />
            <select
              aria-label={t('d4u.orderCenter.legacy.sourceAria')}
              value={filter.source}
              onChange={e => change('source', e.target.value)}
            >
              <option value="">{t('d4u.orderCenter.legacy.allSources')}</option>
              <option value="medusa">{t('d4u.orderCenter.legacy.sourceNew')}</option>
              <option value="wordpress">{t('d4u.orderCenter.legacy.sourceWoo')}</option>
            </select>
            <select
              aria-label={t('d4u.orderCenter.legacy.paymentMethodAria')}
              value={filter.method}
              onChange={e => change('method', e.target.value)}
            >
              <option value="">{t('d4u.orderCenter.legacy.allPaymentMethods')}</option>
              {data.methods.map((m: string) => (
                <option key={m} value={m}>
                  {formatLegacyMethod(m, creditCardLabel)} ({m})
                </option>
              ))}
            </select>
            <select value={filter.date_field} onChange={e => change('date_field', e.target.value)}>
              <option value="created">{t('d4u.orderCenter.legacy.dateCreated')}</option>
              <option value="paid">{t('d4u.orderCenter.legacy.datePaid')}</option>
            </select>
            <input
              aria-label={t('d4u.orderCenter.legacy.fromDateAria')}
              type="date"
              value={filter.from}
              onChange={e => change('from', e.target.value)}
            />
            <input
              aria-label={t('d4u.orderCenter.legacy.toDateAria')}
              type="date"
              value={filter.to}
              onChange={e => change('to', e.target.value)}
            />
            <select
              aria-label={t('d4u.orderCenter.legacy.sortAria')}
              value={filter.sort}
              onChange={e => change('sort', e.target.value)}
            >
              <option value="paid">{t('d4u.orderCenter.legacy.sortPaid')}</option>
              <option value="created">{t('d4u.orderCenter.legacy.sortCreated')}</option>
              <option value="number">{t('d4u.orderCenter.legacy.sortNumber')}</option>
              <option value="amount">{t('d4u.orderCenter.legacy.sortAmount')}</option>
            </select>
          </div>
          <div className="toolbar">
            {selected.length > 0 && (
              <a
                className="action"
                href={'/admin/order-management/pdf?ids=' + encodeURIComponent(selected.join(','))}
              >
                {t('d4u.orderCenter.legacy.exportSelectedPdfs', { count: selected.length })}
              </a>
            )}
            <span>{t('d4u.orderCenter.legacy.ordersCountTz', { count: data.count || 0 })}</span>
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {[
                    '',
                    t('d4u.orderCenter.legacy.colOrder'),
                    t('d4u.orderCenter.legacy.colCdNo'),
                    t('d4u.orderCenter.legacy.colCreated'),
                    t('d4u.orderCenter.legacy.colStatus'),
                    t('d4u.orderCenter.legacy.colPayTime'),
                    t('d4u.orderCenter.legacy.colPaymentMethod'),
                    t('d4u.orderCenter.legacy.colTransactionId'),
                    t('d4u.orderCenter.legacy.colDeliveryNo'),
                    t('d4u.orderCenter.legacy.colTotal'),
                    t('d4u.orderCenter.legacy.colExportStatus'),
                    t('d4u.orderCenter.legacy.colOrigin'),
                  ].map((v, i) => (
                    <th key={i}>{v}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.orders.map((o: any) => (
                  <tr key={o.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={t('d4u.orderCenter.legacy.selectOrderAria', { number: o.number })}
                        checked={selected.includes(o.id)}
                        disabled={!selected.includes(o.id) && selected.length >= 20}
                        onChange={e =>
                          setSelected(
                            e.target.checked ? [...selected, o.id] : selected.filter(v => v !== o.id)
                          )
                        }
                      />
                    </td>
                    <td>
                      <button onClick={() => navigate({ id: o.id })}>#{o.number}</button>
                      <p>{o.email}</p>
                    </td>
                    <td>{o.cd_no || '—'}</td>
                    <td>{formatLegacyDate(o.created_at, locale)}</td>
                    <td>{formatStatus(o.status)}</td>
                    <td>{formatLegacyDate(o.paid_at, locale)}</td>
                    <td>{formatLegacyMethod(o.method, creditCardLabel)}</td>
                    <td>{o.transaction_id || '—'}</td>
                    <td>{o.delivery_no || '—'}</td>
                    <td>{money(o.amount, o.currency_code)}</td>
                    <td>{o.export_status || '—'}</td>
                    <td>{o.origin}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="toolbar">
            <button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 25))}>
              {t('d4u.common.previous')}
            </button>
            <span>{t('d4u.orderCenter.legacy.pageNumber', { page: Math.floor(offset / 25) + 1 })}</span>
            <button disabled={offset + 25 >= data.count} onClick={() => setOffset(offset + 25)}>
              {t('d4u.common.next')}
            </button>
          </div>
        </>
      )}
    </Frame>
  )
}

export default function Orders() {
  const { t } = useAdminI18n('d4u.nav.orderCenter')
  const [params, setParams] = useSearchParams()
  const access = useStaffAccess()
  const isSuperAdmin = access?.grant?.super_admin === true
  // A new grant replaces both the list and the drawer before the next paint.
  const accessKey = JSON.stringify([
    access?.grant,
    access?.user_id,
    access?.actor_id,
    access?.roles,
    access?.scopes,
    access?.permissions,
  ])
  const activeView = resolveOrdersViewMode(params)

  const handleViewChange = (nextView: string) => {
    const view: OrdersWorkspaceView = nextView === 'legacy' ? 'legacy' : 'center'
    setParams(prev => {
      const next = new URLSearchParams(prev)
      next.set('view', view)
      if (view === 'center') {
        next.delete('id')
      } else {
        next.delete('order_id')
      }
      return next
    })
  }

  return (
    <>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 pb-10">
        <Tabs value={activeView} onValueChange={handleViewChange}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs.List className="flex flex-wrap gap-1">
              <Tabs.Trigger value="center">{t('d4u.orderCenter.tabs.center')}</Tabs.Trigger>
              <Tabs.Trigger value="legacy">{t('d4u.orderCenter.tabs.legacy')}</Tabs.Trigger>
            </Tabs.List>
            <StaffSessionBar />
          </div>

          <Tabs.Content value="center" className="pt-4">
            <OrderCenterWorkbench key={accessKey} isSuperAdmin={isSuperAdmin} />
          </Tabs.Content>

          <Tabs.Content value="legacy" className="pt-4">
            <LegacyOrderManagementView />
          </Tabs.Content>
        </Tabs>
      </div>
      <Outlet />
    </>
  )
}
