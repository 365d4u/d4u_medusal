import { StaffBoundary } from '../../../lib/staff-boundary'
import PaymentConnections from '../../../lib/payment-connections'
import { defineRouteConfig } from '@medusajs/admin-sdk'
import { useEffect, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Hint,
  Input,
  Skeleton,
  StatusBadge,
  Switch,
  Table,
  Text,
  clx,
} from '@medusajs/ui'
import { ArrowDownMini, ArrowUpMini } from '@medusajs/icons'
import { useAdminI18n } from '../../../lib/admin-i18n'
import { adminApi, Fields, Frame, label, Tabs, TabPanel, FieldRow, SaveBar } from '../../../lib/management-ui'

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
    <Frame bare title={t('d4u.storeSettings.title')} subtitle={t('d4u.storeSettings.subtitle')}>
      <div className="flex flex-col gap-4">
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
          <Alert variant="error" role="alert">
            <Text size="small">{error}</Text>
          </Alert>
        )}
        {notice && (
          <Alert variant="success" role="status">
            <Text size="small">{notice}</Text>
          </Alert>
        )}

        <TabPanel id="payments" active={tab} label={t('d4u.storeSettings.tabs.payments')}>
          {settings ? (
            <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
              <Container className="divide-y p-0">
                <div className="px-6 py-4">
                  <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                    {t('d4u.storeSettings.checkoutMethodsTitle')}
                  </Heading>
                  <Text size="small" className="mt-0.5 text-ui-fg-subtle">
                    {t('d4u.storeSettings.checkoutMethodsHint')}
                  </Text>
                </div>
                <div className="overflow-x-auto">
                  <Table>
                    <Table.Header>
                      <Table.Row>
                        <Table.HeaderCell className="w-[150px]">{t('d4u.storeSettings.colEnabled')}</Table.HeaderCell>
                        <Table.HeaderCell>{t('d4u.storeSettings.colLabel')}</Table.HeaderCell>
                        <Table.HeaderCell className="w-[210px] text-right">
                          {t('d4u.storeSettings.colOrder')}
                        </Table.HeaderCell>
                      </Table.Row>
                    </Table.Header>
                    <Table.Body>
                      {settings.methods.map((m: any, i: number) => (
                        <Table.Row key={m.id}>
                          <Table.Cell className="whitespace-nowrap">
                            <div className="flex items-center gap-2.5">
                              <Switch
                                aria-label={t('d4u.storeSettings.enableMethodAria', { label: m.label })}
                                checked={Boolean(m.enabled)}
                                disabled={busy}
                                onCheckedChange={checked => {
                                  setSettings((previous: any) => ({
                                    ...previous,
                                    methods: previous.methods.map((a: any, j: number) =>
                                      j === i ? { ...a, enabled: Boolean(checked) } : a
                                    ),
                                  }))
                                  changed('payments')
                                }}
                              />
                              <StatusBadge color={m.enabled ? 'green' : 'grey'}>
                                {m.enabled ? t('d4u.common.enabled') : t('d4u.common.disabled')}
                              </StatusBadge>
                            </div>
                          </Table.Cell>
                          <Table.Cell>
                            <div className="flex max-w-md flex-col gap-1">
                              <Input
                                size="small"
                                aria-label={t('d4u.storeSettings.methodLabelAria', { id: m.id })}
                                value={m.label}
                                onChange={e => {
                                  const nextLabel = e.target.value
                                  setSettings((previous: any) => ({
                                    ...previous,
                                    methods: previous.methods.map((a: any, j: number) =>
                                      j === i ? { ...a, label: nextLabel } : a
                                    ),
                                  }))
                                  changed('payments')
                                }}
                              />
                              {m.id.includes('applepay') && (
                                <Hint className="text-ui-fg-subtle">{t('d4u.storeSettings.applePayHint')}</Hint>
                              )}
                            </div>
                          </Table.Cell>
                          <Table.Cell className="text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <Button
                                type="button"
                                variant="secondary"
                                size="small"
                                disabled={!i || busy}
                                onClick={() => {
                                  setSettings((previous: any) => {
                                    const methods = [...previous.methods]
                                    ;[methods[i - 1], methods[i]] = [methods[i], methods[i - 1]]
                                    return { ...previous, methods }
                                  })
                                  changed('payments')
                                }}
                              >
                                <ArrowUpMini className="h-3.5 w-3.5" />
                                {t('d4u.common.moveUp')}
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="small"
                                disabled={i === settings.methods.length - 1 || busy}
                                onClick={() => {
                                  setSettings((previous: any) => {
                                    const methods = [...previous.methods]
                                    ;[methods[i + 1], methods[i]] = [methods[i], methods[i + 1]]
                                    return { ...previous, methods }
                                  })
                                  changed('payments')
                                }}
                              >
                                <ArrowDownMini className="h-3.5 w-3.5" />
                                {t('d4u.common.moveDown')}
                              </Button>
                            </div>
                          </Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table>
                </div>
              </Container>

              <Container className="divide-y p-0">
                <div className="px-6 py-4">
                  <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                    {t('d4u.storeSettings.oceanLimitTitle')}
                  </Heading>
                </div>
                <div className="px-6 py-2">
                  <FieldRow title={t('d4u.storeSettings.amountLimit')}>
                    <div className="flex items-center gap-2.5 pt-1">
                      <Switch
                        checked={Boolean(settings.ocean.enabled)}
                        disabled={busy}
                        aria-label={t('d4u.storeSettings.amountLimit')}
                        onCheckedChange={checked => {
                          setSettings((previous: any) => ({
                            ...previous,
                            ocean: { ...previous.ocean, enabled: Boolean(checked) },
                          }))
                          changed('payments')
                        }}
                      />
                      <Text size="small" className="text-ui-fg-base">
                        {t('d4u.storeSettings.applyLimit')}
                      </Text>
                    </div>
                  </FieldRow>
                  <FieldRow title={t('d4u.storeSettings.limitUsd')} hint={t('d4u.storeSettings.limitUsdHint')}>
                    <Input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={settings.ocean.threshold}
                      className="max-w-xs"
                      onChange={e => {
                        const nextThreshold = Number(e.target.value)
                        setSettings((previous: any) => ({
                          ...previous,
                          ocean: { ...previous.ocean, threshold: nextThreshold },
                        }))
                        changed('payments')
                      }}
                    />
                  </FieldRow>
                  <SaveBar
                    busy={busy}
                    dirty={dirty.includes('payments')}
                    onSave={() => save('payments', settings, 'payments')}
                  />
                </div>
              </Container>
            </fieldset>
          ) : (
            <Container className="flex flex-col gap-3 p-6">
              <Text size="small" className="text-ui-fg-subtle">
                {loaded.includes('payments')
                  ? t('d4u.storeSettings.noPaymentSettings')
                  : t('d4u.storeSettings.loadingPaymentSettings')}
              </Text>
              {!loaded.includes('payments') && (
                <>
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-3/4" />
                </>
              )}
            </Container>
          )}
        </TabPanel>

        <TabPanel id="connections" active={tab} label={t('d4u.storeSettings.tabs.connections')}>
          <PaymentConnections />
        </TabPanel>

        <TabPanel id="website" active={tab} label={t('d4u.storeSettings.tabs.website')}>
          {records.length ? (
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
              <Container className="bg-ui-bg-subtle p-2">
                <nav
                  aria-label={t('d4u.storeSettings.websiteSectionsAria')}
                  className="flex flex-row gap-1 overflow-x-auto lg:flex-col"
                >
                  {records.map(r => {
                    const isSelected = selected === r.key
                    const isDirty = dirty.includes(r.key)
                    return (
                      <button
                        type="button"
                        key={r.key}
                        aria-current={isSelected}
                        onClick={() => setSelected(r.key)}
                        className={clx(
                          'flex shrink-0 items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm transition-colors lg:w-full',
                          isSelected
                            ? 'bg-ui-bg-base font-medium text-ui-fg-base shadow-elevation-card-rest'
                            : 'text-ui-fg-subtle hover:bg-ui-bg-base-hover hover:text-ui-fg-base'
                        )}
                      >
                        <span className="truncate">{sectionTitle(r.key)}</span>
                        {isDirty && (
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full bg-ui-tag-orange-icon"
                          />
                        )}
                      </button>
                    )
                  })}
                </nav>
              </Container>

              <section className="min-w-0">
                {record && (
                  <Container className="divide-y p-0">
                    <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
                      <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
                        {sectionTitle(record.key)}
                      </Heading>
                      <Badge color="grey" size="2xsmall" className="font-mono">
                        {record.key}
                      </Badge>
                    </div>
                    <div className="px-6 py-2">
                      <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
                        <Fields
                          key={record.key}
                          value={record.value}
                          onUpdate={(updater: (previousValue: any) => any) => {
                            const targetKey = record.key
                            setRecords(previous =>
                              previous.map(r => (r.key === targetKey ? { ...r, value: updater(r.value) } : r))
                            )
                            changed(targetKey)
                          }}
                        />
                        <SaveBar
                          busy={busy}
                          dirty={dirty.includes(record.key)}
                          onSave={() =>
                            save(
                              'website',
                              { key: record.key, value: record.value, revision: record.version },
                              record.key
                            )
                          }
                        />
                      </fieldset>
                    </div>
                  </Container>
                )}
              </section>
            </div>
          ) : (
            <Container className="flex flex-col gap-3 p-6">
              <Text size="small" className="text-ui-fg-subtle">
                {loaded.includes('website')
                  ? t('d4u.storeSettings.noWebsiteContent')
                  : t('d4u.storeSettings.loadingWebsiteContent')}
              </Text>
              {!loaded.includes('website') && (
                <>
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-2/3" />
                </>
              )}
            </Container>
          )}
        </TabPanel>
      </div>
    </Frame>
  )
}

export const config = defineRouteConfig({ label: 'd4u.nav.storeSettings', translationNs: 'translation' })
