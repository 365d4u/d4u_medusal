import { useEffect, useState } from 'react'
import { useAdminI18n } from './admin-i18n'
import { adminApi, FieldRow, SaveBar } from './management-ui'

export default function PaymentConnections() {
  const { t } = useAdminI18n()
  const [provider, setProvider] = useState('paypal')
  const [dirty, setDirty] = useState(false)
  const [data, setData] = useState<any>()
  const [form, setForm] = useState<any>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const reset = (connections: any) =>
    setForm({
      ...connections,
      paypal: { ...connections.paypal, client_secret: '' },
      ocean: { ...connections.ocean, secure_code: '' },
      applepay: { ...connections.applepay, secure_code: '' },
    })

  async function load() {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await adminApi('payment-connections')
      setData(result)
      reset(result.connections)
      setDirty(false)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  function change(group: string, key: string, value: any) {
    setForm((previous: any) => ({ ...previous, [group]: { ...previous[group], [key]: value } }))
    setNotice('')
    setDirty(true)
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await adminApi('payment-connections', form)
      setData((previous: any) => ({ ...previous, connections: result.connections }))
      reset(result.connections)
      setDirty(false)
      setNotice(t('d4u.storeSettings.connections.saved'))
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  function field(group: string, key: string, title: string, secret = false, required = false) {
    const saved = !!data.connections[group][key + '_configured']
    return (
      <FieldRow
        title={title + (required ? ' *' : '')}
        hint={secret ? t('d4u.storeSettings.connections.secretHint') : undefined}
      >
        <input
          style={{ width: '100%' }}
          type={secret ? 'password' : 'text'}
          value={form[group][key]}
          onChange={e => change(group, key, e.target.value)}
          autoComplete={secret ? 'new-password' : 'off'}
          spellCheck={false}
          required={required && form[group].enabled && (!secret || !saved)}
          maxLength={8192}
          placeholder={
            secret
              ? saved
                ? t('d4u.storeSettings.connections.secretConfigured')
                : t('d4u.storeSettings.connections.notConfigured')
              : undefined
          }
        />
      </FieldRow>
    )
  }

  function enabled(group: string, title: string) {
    return (
      <FieldRow title={t('d4u.storeSettings.connections.connection')}>
        <input
          type="checkbox"
          checked={form[group].enabled}
          onChange={e => change(group, 'enabled', e.target.checked)}
        />{' '}
        {t('d4u.storeSettings.connections.enableProvider', { title })}
      </FieldRow>
    )
  }

  function environment(group: string) {
    return (
      <FieldRow title={t('d4u.storeSettings.connections.environment')}>
        <select value={form[group].environment} onChange={e => change(group, 'environment', e.target.value)}>
          <option value="sandbox">{t('d4u.storeSettings.connections.sandbox')}</option>
          <option value="production">{t('d4u.storeSettings.connections.production')}</option>
        </select>
      </FieldRow>
    )
  }

  return (
    <section aria-label={t('d4u.storeSettings.connections.sectionAria')}>
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {!form ? (
        <p>{busy ? t('d4u.storeSettings.connections.loading') : <button onClick={load}>{t('d4u.common.retry')}</button>}</p>
      ) : (
        <form onSubmit={save}>
          {!data.can_edit && <p className="notice">{t('d4u.storeSettings.connections.readOnly')}</p>}
          <div className="settings-split">
            <nav aria-label={t('d4u.storeSettings.connections.providersAria')} className="settings-menu">
              {[
                { id: 'paypal', label: t('d4u.storeSettings.connections.providerPaypal') },
                { id: 'ocean', label: t('d4u.storeSettings.connections.providerOcean') },
                { id: 'applepay', label: t('d4u.storeSettings.connections.providerApplePay') },
              ].map(item => (
                <button
                  type="button"
                  key={item.id}
                  aria-current={provider === item.id}
                  onClick={() => setProvider(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </nav>
            <section style={{ minWidth: 0 }}>
              <fieldset disabled={busy || !data.can_edit}>
                {provider === 'paypal' && (
                  <>
                    <h2>{t('d4u.storeSettings.connections.providerPaypal')}</h2>
                    {enabled('paypal', t('d4u.storeSettings.connections.providerPaypal'))}
                    {environment('paypal')}
                    {field('paypal', 'app_name', t('d4u.storeSettings.connections.appName'))}
                    {field('paypal', 'client_id', t('d4u.storeSettings.connections.clientId'), false, true)}
                    {field('paypal', 'client_secret', t('d4u.storeSettings.connections.clientSecret'), true, true)}
                    {field('paypal', 'webhook_id', t('d4u.storeSettings.connections.webhookId'), false, true)}
                    <p className="muted">{t('d4u.storeSettings.connections.paypalHint')}</p>
                  </>
                )}
                {provider === 'ocean' && (
                  <>
                    <h2>{t('d4u.storeSettings.connections.oceanTitle')}</h2>
                    {enabled('ocean', t('d4u.storeSettings.connections.creditCardPayments'))}
                    {environment('ocean')}
                    {field('ocean', 'account', t('d4u.storeSettings.connections.merchantAccount'), false, true)}
                    {field('ocean', 'terminal', t('d4u.storeSettings.connections.terminal'), false, true)}
                    {field('ocean', 'secure_code', t('d4u.storeSettings.connections.secureCode'), true, true)}
                    {field('ocean', 'public_key', t('d4u.storeSettings.connections.publicKey'))}
                  </>
                )}
                {provider === 'applepay' && (
                  <>
                    <h2>{t('d4u.storeSettings.connections.providerApplePay')}</h2>
                    {enabled('applepay', t('d4u.storeSettings.connections.providerApplePay'))}
                    <p className="muted">{t('d4u.storeSettings.connections.applePayInheritedHint')}</p>
                    <FieldRow title={t('d4u.storeSettings.connections.merchantAccount')}>
                      <input readOnly value={form.ocean.account || t('d4u.storeSettings.connections.notConfigured')} />
                    </FieldRow>
                    <FieldRow title={t('d4u.storeSettings.connections.environment')}>
                      <input
                        readOnly
                        value={
                          form.ocean.environment === 'production'
                            ? t('d4u.storeSettings.connections.production')
                            : t('d4u.storeSettings.connections.sandbox')
                        }
                      />
                    </FieldRow>
                    {field('applepay', 'terminal', t('d4u.storeSettings.connections.applePayTerminal'), false, true)}
                    {field('applepay', 'secure_code', t('d4u.storeSettings.connections.secureCode'), true, true)}
                    <p className="muted">{t('d4u.storeSettings.connections.applePayDomainHint')}</p>
                  </>
                )}
                <SaveBar busy={busy} dirty={dirty} label={t('d4u.storeSettings.connections.saveButton')}>
                  <button
                    type="button"
                    onClick={() => {
                      reset(data.connections)
                      setDirty(false)
                      setError('')
                      setNotice(t('d4u.storeSettings.connections.discarded'))
                    }}
                  >
                    {t('d4u.storeSettings.connections.discardButton')}
                  </button>
                </SaveBar>
              </fieldset>
              <details>
                <summary>{t('d4u.storeSettings.connections.webhooksSummary')}</summary>
                <p className="muted">{t('d4u.storeSettings.connections.webhooksHint')}</p>
                <FieldRow
                  title={t('d4u.storeSettings.connections.paypalWebhook')}
                  hint={t('d4u.storeSettings.connections.paypalWebhookHint')}
                >
                  <input readOnly value={data.webhooks.paypal} />
                </FieldRow>
                <FieldRow title={t('d4u.storeSettings.connections.oceanCallback')}>
                  <input readOnly value={data.webhooks.ocean} />
                </FieldRow>
                <FieldRow title={t('d4u.storeSettings.connections.websiteUrl')}>
                  <input readOnly value={data.storefront_url} />
                </FieldRow>
              </details>
            </section>
          </div>
        </form>
      )}
    </section>
  )
}
