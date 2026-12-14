import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Container,
  Heading,
  Input,
  Skeleton,
  Switch,
  Text,
  Textarea,
} from '@medusajs/ui'
import { ArrowUpRightOnBox } from '@medusajs/icons'
import { useAdminI18n } from '../lib/admin-i18n'
import { adminApi, MediaUpload, label, FieldRow, SaveBar, Tabs, TabPanel } from '../lib/management-ui'

export default function ProductAttributes({ data }: any) {
  const { t } = useAdminI18n()
  const [tab, setTab] = useState('descriptions')
  const [dirty, setDirty] = useState(false)
  const [value, setValue] = useState<any>()
  const [message, setMessage] = useState('')
  const [isError, setIsError] = useState(false)
  const [busy, setBusy] = useState(false)
  const text = ['specifications', 'short_description', 'personal_summary', 'checkout_summary', 'cd_no']
  const flags = ['is_semi', 'is_ready_to_ship', 'semi_deposit', 'full_payment_only', 'show_on_checkout']

  useEffect(() => {
    if (data?.id) {
      setIsError(false)
      setMessage('')
      adminApi('product-attributes?id=' + encodeURIComponent(data.id))
        .then(d => {
          const attrs = d.attributes || {}
          const fullPaymentOnly =
            attrs.semi_full_payment_only !== undefined
              ? Boolean(attrs.semi_full_payment_only)
              : Boolean(attrs.full_payment_only)
          setValue({
            ...Object.fromEntries(text.map(k => [k, ''])),
            ...Object.fromEntries(flags.map(k => [k, false])),
            sort: 0,
            video: '',
            ...attrs,
            full_payment_only: fullPaymentOnly,
            semi_full_payment_only: fullPaymentOnly,
          })
        })
        .catch(e => {
          setIsError(true)
          setMessage(e.message)
        })
    }
  }, [data?.id])

  const update = (key: string, next: any) => {
    setValue((previous: any) =>
      key === 'full_payment_only'
        ? { ...previous, full_payment_only: Boolean(next), semi_full_payment_only: Boolean(next) }
        : { ...previous, [key]: next }
    )
    setDirty(true)
    setMessage('')
    setIsError(false)
  }

  const fieldLabel = (key: string) => {
    const i18nKey = `d4u.widgets.productAttributes.fields.${key}`
    const translated = t(i18nKey)
    return translated !== i18nKey ? translated : label(key)
  }

  const commentsHref =
    '/app/product-reviews?product_id=' + encodeURIComponent(data?.metadata?.legacy?.id || data?.id || '')

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
          {t('d4u.widgets.productAttributes.title')}
        </Heading>
        <Button variant="secondary" size="small" asChild>
          <a href={commentsHref}>
            <ArrowUpRightOnBox className="h-3.5 w-3.5" />
            {t('d4u.widgets.productAttributes.productComments')}
          </a>
        </Button>
      </div>

      <div className="px-6 py-3">
        <Tabs
          value={tab}
          onChange={setTab}
          items={[
            { id: 'descriptions', label: t('d4u.widgets.productAttributes.tabDescriptions') },
            { id: 'selling', label: t('d4u.widgets.productAttributes.tabSelling') },
            { id: 'video', label: t('d4u.widgets.productAttributes.tabVideo') },
          ]}
        />
      </div>

      <div className="px-6 py-4">
        {message && (
          <div className="mb-4">
            <Alert variant={isError ? 'error' : 'success'} role={isError ? 'alert' : 'status'}>
              <Text size="small">{message}</Text>
            </Alert>
          </div>
        )}

        {value ? (
          <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
            <TabPanel id="descriptions" active={tab} label={t('d4u.widgets.productAttributes.tabDescriptions')}>
              {text.map(k => (
                <FieldRow key={k} title={fieldLabel(k)}>
                  {k === 'cd_no' ? (
                    <Input
                      value={value[k] ?? ''}
                      className="max-w-sm"
                      onChange={e => update(k, e.target.value)}
                    />
                  ) : (
                    <Textarea
                      rows={k === 'specifications' ? 5 : 3}
                      value={value[k] ?? ''}
                      onChange={e => update(k, e.target.value)}
                    />
                  )}
                </FieldRow>
              ))}
            </TabPanel>

            <TabPanel id="selling" active={tab} label={t('d4u.widgets.productAttributes.tabSelling')}>
              {flags.map(k => (
                <FieldRow key={k} title={fieldLabel(k)}>
                  <div className="flex items-center gap-2.5 pt-1">
                    <Switch
                      checked={!!value[k]}
                      disabled={busy}
                      aria-label={fieldLabel(k)}
                      onCheckedChange={checked => update(k, Boolean(checked))}
                    />
                    <Text size="small" className="text-ui-fg-subtle">
                      {value[k] ? t('d4u.common.enabled') : t('d4u.common.disabled')}
                    </Text>
                  </div>
                </FieldRow>
              ))}
              <FieldRow title={t('d4u.widgets.productAttributes.sortOrder')}>
                <Input
                  type="number"
                  value={value.sort}
                  className="max-w-[160px]"
                  onChange={e => update('sort', Number(e.target.value))}
                />
              </FieldRow>
            </TabPanel>

            <TabPanel id="video" active={tab} label={t('d4u.widgets.productAttributes.tabVideo')}>
              <FieldRow title={t('d4u.widgets.productAttributes.videoUrl')}>
                <Input value={value.video || ''} onChange={e => update('video', e.target.value)} />
              </FieldRow>
              <FieldRow title={t('d4u.widgets.productAttributes.uploadVideo')}>
                <MediaUpload
                  video
                  value={value.video || ''}
                  onChange={(url: string) => update('video', url)}
                  onClear={() => update('video', '')}
                />
              </FieldRow>
            </TabPanel>

            <SaveBar
              busy={busy}
              dirty={dirty}
              onSave={async () => {
                setBusy(true)
                setIsError(false)
                setMessage('')
                try {
                  await adminApi('product-attributes', { id: data.id, attributes: value })
                  setDirty(false)
                  setMessage(t('d4u.widgets.productAttributes.saved'))
                } catch (e: any) {
                  setIsError(true)
                  setMessage(e.message)
                } finally {
                  setBusy(false)
                }
              }}
            />
          </fieldset>
        ) : !isError ? (
          <div className="flex flex-col gap-3 py-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-9 w-1/2" />
          </div>
        ) : null}
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({ zone: 'product.details.after' })
