import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  Switch,
  Text,
  clx,
} from '@medusajs/ui'
import {
  CheckMini,
  ChevronDownMini,
  ChevronRightMini,
  CreditCard,
  Globe,
  Key,
  Link as LinkIcon,
} from '@medusajs/icons'
import { useAdminI18n } from './admin-i18n'
import { adminApi, FieldRow, SaveBar } from './management-ui'

type ProviderId = 'paypal' | 'ocean' | 'applepay'

function CopyableReadOnlyField({ id, value }: { id: string; value: string }) {
  const { t } = useAdminI18n()
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timerRef = useRef<number | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const selectFallback = () => {
    const el = inputRef.current
    if (el && typeof el.focus === 'function' && typeof el.select === 'function') {
      el.focus()
      el.select()
    }
  }

  const scheduleReset = (delayMs: number) => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setCopyState('idle'), delayMs)
  }

  const handleCopy = async () => {
    if (!value) return
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      selectFallback()
      setCopyState('failed')
      scheduleReset(3500)
      return
    }
    try {
      await clipboard.writeText(value)
      setCopyState('copied')
      scheduleReset(1600)
    } catch {
      selectFallback()
      setCopyState('failed')
      scheduleReset(3500)
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          id={id}
          readOnly
          value={value}
          className="font-mono text-xs text-ui-fg-subtle"
        />
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={!value}
          onClick={() => void handleCopy()}
          className="shrink-0"
        >
          {copyState === 'copied' ? <CheckMini className="h-3.5 w-3.5 text-ui-fg-interactive" /> : null}
          {copyState === 'copied' ? t('d4u.common.copied') : t('d4u.common.copy')}
        </Button>
      </div>
      {copyState === 'failed' && (
        <Text size="xsmall" role="status" className="text-ui-fg-subtle">
          {t('d4u.orderCenter.drawer.copyFailedToast')}
        </Text>
      )}
    </div>
  )
}

export default function PaymentConnections() {
  const { t } = useAdminI18n()
  const [provider, setProvider] = useState<ProviderId>('paypal')
  const [webhooksOpen, setWebhooksOpen] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [data, setData] = useState<any>()
  const [form, setForm] = useState<any>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const reset = (connections: any) =>
    setForm({
      ...connections,
      paypal: { ...(connections?.paypal || {}), client_secret: '' },
      ocean: { ...(connections?.ocean || {}), secure_code: '' },
      applepay: { ...(connections?.applepay || {}), secure_code: '' },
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

  function change(group: ProviderId, key: string, value: any) {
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

  const readOnly = Boolean(data && !data.can_edit)

  function field(group: ProviderId, key: string, title: string, secret = false, required = false) {
    const saved = !!data?.connections?.[group]?.[key + '_configured']
    const inputId = `payment-conn-${group}-${key}`
    return (
      <FieldRow
        htmlFor={inputId}
        title={title + (required ? ' *' : '')}
        hint={secret ? t('d4u.storeSettings.connections.secretHint') : undefined}
      >
        <div className="flex flex-col gap-1.5">
          <Input
            id={inputId}
            type={secret ? 'password' : 'text'}
            value={form[group]?.[key] ?? ''}
            onChange={e => change(group, key, e.target.value)}
            autoComplete={secret ? 'new-password' : 'off'}
            spellCheck={false}
            required={required && Boolean(form[group]?.enabled) && (!secret || !saved)}
            maxLength={8192}
            disabled={busy || readOnly}
            placeholder={
              secret
                ? saved
                  ? t('d4u.storeSettings.connections.secretConfigured')
                  : t('d4u.storeSettings.connections.notConfigured')
                : undefined
            }
          />
          {secret && (
            <div className="flex items-center gap-1.5">
              <StatusBadge color={saved ? 'green' : 'grey'}>
                {saved
                  ? t('d4u.storeSettings.connections.secretConfigured')
                  : t('d4u.storeSettings.connections.notConfigured')}
              </StatusBadge>
            </div>
          )}
        </div>
      </FieldRow>
    )
  }

  function enabled(group: ProviderId, title: string) {
    const isEnabled = Boolean(form[group]?.enabled)
    return (
      <FieldRow title={t('d4u.storeSettings.connections.connection')}>
        <div className="flex items-center gap-2.5 pt-1">
          <Switch
            checked={isEnabled}
            disabled={busy || readOnly}
            aria-label={t('d4u.storeSettings.connections.enableProvider', { title })}
            onCheckedChange={checked => change(group, 'enabled', Boolean(checked))}
          />
          <Text size="small" className="text-ui-fg-base">
            {t('d4u.storeSettings.connections.enableProvider', { title })}
          </Text>
        </div>
      </FieldRow>
    )
  }

  function environment(group: ProviderId) {
    const envValue = form[group]?.environment === 'production' ? 'production' : 'sandbox'
    return (
      <FieldRow title={t('d4u.storeSettings.connections.environment')}>
        <div className="max-w-xs">
          <Select
            value={envValue}
            disabled={busy || readOnly}
            onValueChange={value => change(group, 'environment', value)}
          >
            <Select.Trigger aria-label={t('d4u.storeSettings.connections.environment')}>
              <Select.Value />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="sandbox">{t('d4u.storeSettings.connections.sandbox')}</Select.Item>
              <Select.Item value="production">{t('d4u.storeSettings.connections.production')}</Select.Item>
            </Select.Content>
          </Select>
        </div>
      </FieldRow>
    )
  }

  const providers: { id: ProviderId; label: string; icon: typeof CreditCard }[] = [
    {
      id: 'paypal',
      label: t('d4u.storeSettings.connections.providerPaypal'),
      icon: Globe,
    },
    {
      id: 'ocean',
      label: t('d4u.storeSettings.connections.providerOcean'),
      icon: CreditCard,
    },
    {
      id: 'applepay',
      label: t('d4u.storeSettings.connections.providerApplePay'),
      icon: Key,
    },
  ]

  const activeEnv = (id: ProviderId) => {
    const env = id === 'applepay' ? form?.ocean?.environment : form?.[id]?.environment
    return env === 'production' ? 'production' : 'sandbox'
  }

  const activeHeading =
    provider === 'paypal'
      ? t('d4u.storeSettings.connections.providerPaypal')
      : provider === 'ocean'
        ? t('d4u.storeSettings.connections.oceanTitle')
        : t('d4u.storeSettings.connections.providerApplePay')

  return (
    <section aria-label={t('d4u.storeSettings.connections.sectionAria')} className="flex flex-col gap-4">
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

      {!form ? (
        <Container className="flex flex-col gap-3 p-6">
          {busy ? (
            <>
              <Text size="small" className="text-ui-fg-subtle">
                {t('d4u.storeSettings.connections.loading')}
              </Text>
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-3/4" />
            </>
          ) : (
            <div>
              <Button type="button" variant="secondary" size="small" onClick={() => void load()}>
                {t('d4u.common.retry')}
              </Button>
            </div>
          )}
        </Container>
      ) : (
        <form onSubmit={save} className="flex flex-col gap-4">
          {readOnly && (
            <Alert variant="info">
              <Text size="small">{t('d4u.storeSettings.connections.readOnly')}</Text>
            </Alert>
          )}

          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
            <Container className="bg-ui-bg-subtle p-2">
              <nav
                aria-label={t('d4u.storeSettings.connections.providersAria')}
                className="flex flex-row gap-1.5 overflow-x-auto lg:flex-col"
              >
                {providers.map(item => {
                  const Icon = item.icon
                  const isActive = provider === item.id
                  const isEnabled = Boolean(form[item.id]?.enabled)
                  const env = activeEnv(item.id)
                  return (
                    <button
                      type="button"
                      key={item.id}
                      aria-current={isActive}
                      onClick={() => setProvider(item.id)}
                      className={clx(
                        'flex shrink-0 flex-col gap-2 rounded-lg px-3 py-2.5 text-left transition-colors lg:w-full',
                        isActive
                          ? 'bg-ui-bg-base text-ui-fg-base shadow-elevation-card-rest'
                          : 'text-ui-fg-subtle hover:bg-ui-bg-base-hover hover:text-ui-fg-base'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-sm font-medium">
                          <Icon className="h-4 w-4 shrink-0 text-ui-fg-subtle" />
                          <span>{item.label}</span>
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge color={isEnabled ? 'green' : 'grey'}>
                          {isEnabled ? t('d4u.common.enabled') : t('d4u.common.disabled')}
                        </StatusBadge>
                        <Badge color={env === 'production' ? 'green' : 'orange'} size="2xsmall">
                          {env === 'production'
                            ? t('d4u.storeSettings.connections.production')
                            : t('d4u.storeSettings.connections.sandbox')}
                        </Badge>
                      </div>
                    </button>
                  )
                })}
              </nav>
            </Container>

            <div className="flex min-w-0 flex-col gap-5">
              <Container className="divide-y p-0">
                <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
                  <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                    {activeHeading}
                  </Heading>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge color={form[provider]?.enabled ? 'green' : 'grey'}>
                      {form[provider]?.enabled ? t('d4u.common.enabled') : t('d4u.common.disabled')}
                    </StatusBadge>
                    <Badge color={activeEnv(provider) === 'production' ? 'green' : 'orange'} size="2xsmall">
                      {activeEnv(provider) === 'production'
                        ? t('d4u.storeSettings.connections.production')
                        : t('d4u.storeSettings.connections.sandbox')}
                    </Badge>
                  </div>
                </div>

                <div className="px-6 py-2">
                  <fieldset disabled={busy || readOnly} className="m-0 min-w-0 border-0 p-0">
                    {provider === 'paypal' && (
                      <>
                        {enabled('paypal', t('d4u.storeSettings.connections.providerPaypal'))}
                        {environment('paypal')}
                        {field('paypal', 'app_name', t('d4u.storeSettings.connections.appName'))}
                        {field('paypal', 'client_id', t('d4u.storeSettings.connections.clientId'), false, true)}
                        {field('paypal', 'client_secret', t('d4u.storeSettings.connections.clientSecret'), true, true)}
                        {field('paypal', 'webhook_id', t('d4u.storeSettings.connections.webhookId'), false, true)}
                        <div className="py-3">
                          <Alert variant="info">
                            <Text size="small">{t('d4u.storeSettings.connections.paypalHint')}</Text>
                          </Alert>
                        </div>
                      </>
                    )}

                    {provider === 'ocean' && (
                      <>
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
                        {enabled('applepay', t('d4u.storeSettings.connections.providerApplePay'))}
                        <div className="py-3">
                          <Alert variant="info">
                            <Text size="small">{t('d4u.storeSettings.connections.applePayInheritedHint')}</Text>
                          </Alert>
                        </div>
                        <FieldRow
                          htmlFor="payment-conn-applepay-account"
                          title={t('d4u.storeSettings.connections.merchantAccount')}
                        >
                          <Input
                            id="payment-conn-applepay-account"
                            readOnly
                            value={form.ocean?.account || t('d4u.storeSettings.connections.notConfigured')}
                            className="bg-ui-bg-subtle text-ui-fg-subtle"
                          />
                        </FieldRow>
                        <FieldRow
                          htmlFor="payment-conn-applepay-environment"
                          title={t('d4u.storeSettings.connections.environment')}
                        >
                          <Input
                            id="payment-conn-applepay-environment"
                            readOnly
                            value={
                              form.ocean?.environment === 'production'
                                ? t('d4u.storeSettings.connections.production')
                                : t('d4u.storeSettings.connections.sandbox')
                            }
                            className="bg-ui-bg-subtle text-ui-fg-subtle"
                          />
                        </FieldRow>
                        {field('applepay', 'terminal', t('d4u.storeSettings.connections.applePayTerminal'), false, true)}
                        {field('applepay', 'secure_code', t('d4u.storeSettings.connections.secureCode'), true, true)}
                        <div className="py-3">
                          <Alert variant="info">
                            <Text size="small">{t('d4u.storeSettings.connections.applePayDomainHint')}</Text>
                          </Alert>
                        </div>
                      </>
                    )}

                    <SaveBar busy={busy} dirty={dirty} label={t('d4u.storeSettings.connections.saveButton')}>
                      <Button
                        type="button"
                        variant="secondary"
                        size="small"
                        disabled={busy || readOnly}
                        onClick={() => {
                          reset(data.connections)
                          setDirty(false)
                          setError('')
                          setNotice(t('d4u.storeSettings.connections.discarded'))
                        }}
                      >
                        {t('d4u.storeSettings.connections.discardButton')}
                      </Button>
                    </SaveBar>
                  </fieldset>
                </div>
              </Container>

              <Container className="p-0">
                <button
                  type="button"
                  aria-expanded={webhooksOpen}
                  onClick={() => setWebhooksOpen(previous => !previous)}
                  className="flex w-full items-center justify-between gap-3 px-6 py-4 text-left transition-colors hover:bg-ui-bg-base-hover"
                >
                  <div className="flex items-center gap-2">
                    <LinkIcon className="h-4 w-4 text-ui-fg-subtle" />
                    <Heading level="h3" className="text-sm font-semibold text-ui-fg-base">
                      {t('d4u.storeSettings.connections.webhooksSummary')}
                    </Heading>
                  </div>
                  {webhooksOpen ? (
                    <ChevronDownMini className="h-4 w-4 text-ui-fg-subtle" />
                  ) : (
                    <ChevronRightMini className="h-4 w-4 text-ui-fg-subtle" />
                  )}
                </button>
                {webhooksOpen && (
                  <div className="border-t border-ui-border-base px-6 py-4">
                    <Text size="small" className="mb-3 text-ui-fg-subtle">
                      {t('d4u.storeSettings.connections.webhooksHint')}
                    </Text>
                    <FieldRow
                      htmlFor="payment-conn-webhook-paypal"
                      title={t('d4u.storeSettings.connections.paypalWebhook')}
                      hint={t('d4u.storeSettings.connections.paypalWebhookHint')}
                    >
                      <CopyableReadOnlyField
                        id="payment-conn-webhook-paypal"
                        value={data.webhooks?.paypal || ''}
                      />
                    </FieldRow>
                    <FieldRow
                      htmlFor="payment-conn-webhook-ocean"
                      title={t('d4u.storeSettings.connections.oceanCallback')}
                    >
                      <CopyableReadOnlyField
                        id="payment-conn-webhook-ocean"
                        value={data.webhooks?.ocean || ''}
                      />
                    </FieldRow>
                    <FieldRow
                      htmlFor="payment-conn-webhook-storefront"
                      title={t('d4u.storeSettings.connections.websiteUrl')}
                    >
                      <CopyableReadOnlyField
                        id="payment-conn-webhook-storefront"
                        value={data.storefront_url || ''}
                      />
                    </FieldRow>
                  </div>
                )}
              </Container>
            </div>
          </div>
        </form>
      )}
    </section>
  )
}
