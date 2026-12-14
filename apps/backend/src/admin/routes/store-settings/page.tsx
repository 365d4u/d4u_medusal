import { StaffBoundary } from '../../lib/staff-boundary'
import PaymentConnections from '../../lib/payment-connections'
import { defineRouteConfig } from '@medusajs/admin-sdk'
import { useEffect, useState } from 'react'
import { useAdminI18n } from '../../lib/admin-i18n'
import { adminApi, Fields, Frame, label, Tabs, TabPanel, FieldRow, SaveBar } from '../../lib/management-ui'

export default function SettingsRoute() {
  return (
    <StaffBoundary>
      <Settings />
    </StaffBoundary>
  )
}

function Settings() {
  const { t } = useAdminI18n('d4u.nav.storeSettings')
  const [tab, setTab] = useState('payments')
  const [settings, setSettings] = useState<any>()
  const [records, setRecords] = useState<any[]>([])
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState<string[]>([])
  const [loaded, setLoaded] = useState<string[]>([])

  async function load(section: string) {
    try {
      const d = await adminApi(section)
      if (section === 'payments') setSettings(d.settings)
      else {
        setRecords(d.records)
        setSelected(previous => previous || d.records[0]?.key || '')
      }
      setLoaded(previous => [...previous, section])
      setError('')
    } catch (e: any) {
      setError(e.message)
    }
  }

  useEffect(() => {
    void load('payments')
    void load('website')
  }, [])

  const changed = (key: string) => {
    setDirty(previous => [...new Set([...previous, key])])
    setNotice('')
  }

  async function save(section: string, body: any, key: string) {
    setBusy(true)
    setError('')
    try {
      await adminApi(section, body)
      const fresh = await adminApi(section)
      if (section === 'payments') setSettings(fresh.settings)
      else
        setRecords(previous =>
          previous.map(record => (record.key === key ? fresh.records.find((r: any) => r.key === key) || record : record))
        )
      setDirty(previous => previous.filter(v => v !== key))
      setNotice(t('d4u.storeSettings.saved'))
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const sectionTitle = (key: string) => {
    const i18nKey = `d4u.storeSettings.sections.${key}`
    const title = t(i18nKey)
    return title === i18nKey ? label(key) : title
  }
  const record = records.find(r => r.key === selected)

  return (
    <Frame title={t('d4u.storeSettings.title')} subtitle={t('d4u.storeSettings.subtitle')}>
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { id: 'payments', label: t('d4u.storeSettings.tabs.payments') },
          { id: 'connections', label: t('d4u.storeSettings.tabs.connections') },
          { id: 'website', label: t('d4u.storeSettings.tabs.website') },
        ]}
      />
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <TabPanel id="payments" active={tab} label={t('d4u.storeSettings.tabs.payments')}>
        {settings ? (
          <>
            <h2>{t('d4u.storeSettings.checkoutMethodsTitle')}</h2>
            <p className="muted">{t('d4u.storeSettings.checkoutMethodsHint')}</p>
            <fieldset disabled={busy}>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{t('d4u.storeSettings.colEnabled')}</th>
                      <th>{t('d4u.storeSettings.colLabel')}</th>
                      <th>{t('d4u.storeSettings.colOrder')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {settings.methods.map((m: any, i: number) => (
                      <tr key={m.id}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={t('d4u.storeSettings.enableMethodAria', { label: m.label })}
                            checked={m.enabled}
                            onChange={e => {
                              setSettings({
                                ...settings,
                                methods: settings.methods.map((a: any, j: number) =>
                                  j === i ? { ...a, enabled: e.target.checked } : a
                                ),
                              })
                              changed('payments')
                            }}
                          />
                        </td>
                        <td>
                          <input
                            aria-label={t('d4u.storeSettings.methodLabelAria', { id: m.id })}
                            value={m.label}
                            onChange={e => {
                              setSettings({
                                ...settings,
                                methods: settings.methods.map((a: any, j: number) =>
                                  j === i ? { ...a, label: e.target.value } : a
                                ),
                              })
                              changed('payments')
                            }}
                          />
                          {m.id.includes('applepay') && (
                            <small className="muted" style={{ display: 'block' }}>
                              {t('d4u.storeSettings.applePayHint')}
                            </small>
                          )}
                        </td>
                        <td>
                          <button
                            disabled={!i}
                            onClick={() => {
                              const methods = [...settings.methods]
                              ;[methods[i - 1], methods[i]] = [methods[i], methods[i - 1]]
                              setSettings({ ...settings, methods })
                              changed('payments')
                            }}
                          >
                            {t('d4u.common.moveUp')}
                          </button>
                          <button
                            disabled={i === settings.methods.length - 1}
                            onClick={() => {
                              const methods = [...settings.methods]
                              ;[methods[i + 1], methods[i]] = [methods[i], methods[i + 1]]
                              setSettings({ ...settings, methods })
                              changed('payments')
                            }}
                          >
                            {t('d4u.common.moveDown')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <h2>{t('d4u.storeSettings.oceanLimitTitle')}</h2>
              <FieldRow title={t('d4u.storeSettings.amountLimit')}>
                <input
                  type="checkbox"
                  checked={settings.ocean.enabled}
                  onChange={e => {
                    setSettings({ ...settings, ocean: { ...settings.ocean, enabled: e.target.checked } })
                    changed('payments')
                  }}
                />{' '}
                {t('d4u.storeSettings.applyLimit')}
              </FieldRow>
              <FieldRow title={t('d4u.storeSettings.limitUsd')} hint={t('d4u.storeSettings.limitUsdHint')}>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={settings.ocean.threshold}
                  onChange={e => {
                    setSettings({ ...settings, ocean: { ...settings.ocean, threshold: Number(e.target.value) } })
                    changed('payments')
                  }}
                />
              </FieldRow>
              <SaveBar busy={busy} dirty={dirty.includes('payments')} onSave={() => save('payments', settings, 'payments')} />
            </fieldset>
          </>
        ) : (
          <p>{loaded.includes('payments') ? t('d4u.storeSettings.noPaymentSettings') : t('d4u.storeSettings.loadingPaymentSettings')}</p>
        )}
      </TabPanel>
      <TabPanel id="connections" active={tab} label={t('d4u.storeSettings.tabs.connections')}>
        <PaymentConnections />
      </TabPanel>
      <TabPanel id="website" active={tab} label={t('d4u.storeSettings.tabs.website')}>
        {records.length ? (
          <div className="settings-split">
            <nav aria-label={t('d4u.storeSettings.websiteSectionsAria')} className="settings-menu">
              {records.map(r => (
                <button key={r.key} aria-current={selected === r.key} onClick={() => setSelected(r.key)}>
                  {sectionTitle(r.key)}
                  {dirty.includes(r.key) ? ' *' : ''}
                </button>
              ))}
            </nav>
            <section style={{ minWidth: 0 }}>
              {record && (
                <>
                  <h2>{sectionTitle(record.key)}</h2>
                  <fieldset disabled={busy}>
                    <Fields
                      key={record.key}
                      value={record.value}
                      onChange={(value: any) => {
                        setRecords(previous => previous.map(r => (r.key === record.key ? { ...r, value } : r)))
                        changed(record.key)
                      }}
                    />
                    <SaveBar
                      busy={busy}
                      dirty={dirty.includes(record.key)}
                      onSave={() => save('website', { key: record.key, value: record.value, revision: record.version }, record.key)}
                    />
                  </fieldset>
                </>
              )}
            </section>
          </div>
        ) : (
          <p>{loaded.includes('website') ? t('d4u.storeSettings.noWebsiteContent') : t('d4u.storeSettings.loadingWebsiteContent')}</p>
        )}
      </TabPanel>
    </Frame>
  )
}

export const config = defineRouteConfig({ label: 'd4u.nav.storeSettings', translationNs: 'translation' })
