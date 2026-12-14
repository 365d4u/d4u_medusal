import { StaffBoundary } from '../../lib/staff-boundary'
import { defineRouteConfig } from '@medusajs/admin-sdk'
import { useEffect, useState } from 'react'
import { getIntlLocale, translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
import { Frame, Tabs, FieldRow, SaveBar } from '../../lib/management-ui'

const EMAIL_STATES = ['pending', 'sending', 'sent', 'retry', 'failed', 'canceled', 'skipped'] as const

async function api(query = '', body?: any) {
  const r = await fetch('/admin/email-management' + query, {
    credentials: 'include',
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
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
  const [templates, setTemplates] = useState<any>()
  const [q, setQ] = useState('')
  const [state, setState] = useState('')
  const [offset, setOffset] = useState(0)
  const [message, setMessage] = useState('')
  const [preview, setPreview] = useState<any>()
  const [busy, setBusy] = useState(false)

  const loadLog = () =>
    api(`?q=${encodeURIComponent(q)}&state=${state}&offset=${offset}`)
      .then(setData)
      .catch(e => setMessage(e.message))

  const loadTemplates = () =>
    api('?templates=true')
      .then(d => {
        setTemplates(d)
        setSelected(previous => previous || d.templates[0]?.id || '')
      })
      .catch(e => setMessage(e.message))

  useEffect(() => {
    void loadLog()
  }, [q, state, offset])

  useEffect(() => {
    void loadTemplates()
  }, [])

  const current = templates?.templates.find((tpl: any) => tpl.id === selected)
  const update = (field: string, value: string) => {
    setTemplates({
      ...templates,
      templates: templates.templates.map((tpl: any) => (tpl.id === selected ? { ...tpl, [field]: value } : tpl)),
    })
    setDirty(true)
    setMessage('')
  }

  const stateLabel = (s: string) =>
    EMAIL_STATES.includes(s as (typeof EMAIL_STATES)[number])
      ? t(`d4u.emailLog.states.${s}`)
      : s

  // Translate the delivery rules without changing the customer-facing email or save payload.
  const templateInfo = (id: string, field: 'name' | 'recipient' | 'trigger', fallback: string) => {
    const i18nKey = `d4u.emailLog.templates.${id}.${field}`
    const text = t(i18nKey)
    return text === i18nKey ? fallback : text
  }
  const intlLocale = getIntlLocale(locale)

  return (
    <Frame title={t('d4u.emailLog.title')}>
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { id: 'log', label: t('d4u.emailLog.tabLog') },
          { id: 'templates', label: t('d4u.emailLog.tabTemplates') },
        ]}
      />
      <p className="notice" role="status">
        {message}
      </p>
      {tab === 'log' ? (
        <>
          <p className="muted">{t('d4u.emailLog.smtpHint')}</p>
          <div className="toolbar">
            <button onClick={loadLog}>{t('d4u.common.refresh')}</button>
            <input
              aria-label={t('d4u.emailLog.searchAria')}
              placeholder={t('d4u.emailLog.searchPlaceholder')}
              value={q}
              onChange={e => {
                setQ(e.target.value)
                setOffset(0)
              }}
            />
            <select
              value={state}
              onChange={e => {
                setState(e.target.value)
                setOffset(0)
              }}
            >
              <option value="">{t('d4u.emailLog.allStates')}</option>
              {EMAIL_STATES.map(v => (
                <option key={v} value={v}>
                  {stateLabel(v)}
                </option>
              ))}
            </select>
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {[
                    t('d4u.emailLog.colCreated'),
                    t('d4u.emailLog.colType'),
                    t('d4u.emailLog.colOrder'),
                    t('d4u.emailLog.colRecipient'),
                    t('d4u.emailLog.colSubject'),
                    t('d4u.emailLog.colState'),
                    t('d4u.emailLog.colAttempts'),
                    t('d4u.emailLog.colActions'),
                  ].map(v => (
                    <th key={v}>{v}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.emails.map((e: any) => (
                  <tr key={e.id}>
                    <td>{new Date(e.created_at).toLocaleString(intlLocale, { timeZone: 'Asia/Shanghai' })}</td>
                    <td>
                      {templateInfo(e.type, 'name', e.type)}
                      <p>{e.channel}</p>
                    </td>
                    <td>
                      <a href={'/app/order-center?id=' + encodeURIComponent(e.order_id)}>#{e.order_number}</a>
                    </td>
                    <td>{e.recipient}</td>
                    <td>{e.mail?.subject}</td>
                    <td>
                      {stateLabel(e.state)}
                      <p className="error">{e.last_error}</p>
                      {e.sent_at && (
                        <small>{new Date(e.sent_at).toLocaleString(intlLocale, { timeZone: 'Asia/Shanghai' })}</small>
                      )}
                    </td>
                    <td>{e.attempts}</td>
                    <td>
                      <button onClick={() => setPreview(e.mail)}>{t('d4u.emailLog.viewEmail')}</button>
                      <details>
                        <summary>{t('d4u.emailLog.messageId')}</summary>
                        {e.message_id}
                      </details>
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
            <span>{t('d4u.emailLog.countEmails', { count: data.count })}</span>
            <button disabled={offset + 25 >= data.count} onClick={() => setOffset(offset + 25)}>
              {t('d4u.common.next')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">{t('d4u.emailLog.templatesHint')}</p>
          <div className="settings-split">
            <nav className="settings-menu" aria-label={t('d4u.emailLog.templatesNavAria')}>
              {templates?.templates.map((tpl: any) => (
                <button key={tpl.id} aria-current={selected === tpl.id} onClick={() => setSelected(tpl.id)}>
                  {templateInfo(tpl.id, 'name', tpl.name)}
                </button>
              ))}
            </nav>
            <section style={{ minWidth: 0 }}>
              {current && (
                <fieldset disabled={busy}>
                  <h2>{templateInfo(current.id, 'name', current.name)}</h2>
                  <p className="muted">
                    {current.enabled ? t('d4u.common.enabled') : t('d4u.common.disabled')} · {templateInfo(current.id, 'recipient', current.recipient)}
                    <br />
                    {templateInfo(current.id, 'trigger', current.trigger)}
                  </p>
                  <FieldRow title={t('d4u.emailLog.subject')}>
                    <input value={current.subject} onChange={e => update('subject', e.target.value)} />
                  </FieldRow>
                  <FieldRow title={t('d4u.emailLog.htmlBody')}>
                    <textarea
                      style={{ minHeight: 280, fontFamily: 'monospace' }}
                      value={current.html}
                      onChange={e => update('html', e.target.value)}
                    />
                  </FieldRow>
                  <details>
                    <summary>{t('d4u.emailLog.placeholdersSummary')}</summary>
                    <p className="muted">{t('d4u.emailLog.placeholdersHint', { example: '{{ORDER_ID}}' })}</p>
                  </details>
                  <SaveBar
                    busy={busy}
                    dirty={dirty}
                    label={t('d4u.emailLog.saveTemplates')}
                    onSave={async () => {
                      setBusy(true)
                      try {
                        await api('', templates)
                        await loadTemplates()
                        setDirty(false)
                        setMessage(t('d4u.emailLog.templatesSaved'))
                      } catch (e: any) {
                        setMessage(e.message)
                      } finally {
                        setBusy(false)
                      }
                    }}
                  >
                    <button
                      onClick={async () => {
                        try {
                          setPreview(await api('', { preview: current }))
                        } catch (e: any) {
                          setMessage(e.message)
                        }
                      }}
                    >
                      {t('d4u.emailLog.previewSample')}
                    </button>
                  </SaveBar>
                </fieldset>
              )}
            </section>
          </div>
        </>
      )}
      {preview && (
        <div className="card">
          <h2>{preview.subject}</h2>
          <button onClick={() => setPreview(null)}>{t('d4u.emailLog.closePreview')}</button>
          <iframe
            title={t('d4u.emailLog.previewFrameTitle')}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={preview.html}
            style={{ width: '100%', height: 650, border: '1px solid #ddd' }}
          />
        </div>
      )}
    </Frame>
  )
}

export const config = defineRouteConfig({ label: 'd4u.nav.emailLog', translationNs: 'translation' })
