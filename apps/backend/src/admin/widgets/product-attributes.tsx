import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useEffect, useState } from 'react'
import { useAdminI18n } from '../lib/admin-i18n'
import { adminApi, Frame, MediaUpload, label, FieldRow, SaveBar, Tabs, TabPanel } from '../lib/management-ui'

export default function ProductAttributes({ data }: any) {
  const { t } = useAdminI18n()
  const [tab, setTab] = useState('descriptions')
  const [dirty, setDirty] = useState(false)
  const [value, setValue] = useState<any>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const text = ['specifications', 'short_description', 'personal_summary', 'checkout_summary', 'cd_no']
  const flags = ['is_semi', 'is_ready_to_ship', 'semi_deposit', 'full_payment_only', 'show_on_checkout']

  useEffect(() => {
    if (data?.id) {
      adminApi('product-attributes?id=' + encodeURIComponent(data.id))
        .then(d => {
          const attrs = d.attributes || {}
          const fullPaymentOnly =
            attrs.semi_full_payment_only !== undefined ? Boolean(attrs.semi_full_payment_only) : Boolean(attrs.full_payment_only)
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
        .catch(e => setMessage(e.message))
    }
  }, [data?.id])

  const update = (key: string, next: any) => {
    setValue(
      key === 'full_payment_only'
        ? { ...value, full_payment_only: Boolean(next), semi_full_payment_only: Boolean(next) }
        : { ...value, [key]: next }
    )
    setDirty(true)
    setMessage('')
  }

  const fieldLabel = (key: string) => {
    const i18nKey = `d4u.widgets.productAttributes.fields.${key}`
    const translated = t(i18nKey)
    return translated !== i18nKey ? translated : label(key)
  }

  return (
    <Frame title={t('d4u.widgets.productAttributes.title')} showLanguageSwitch={false}>
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { id: 'descriptions', label: t('d4u.widgets.productAttributes.tabDescriptions') },
          { id: 'selling', label: t('d4u.widgets.productAttributes.tabSelling') },
          { id: 'video', label: t('d4u.widgets.productAttributes.tabVideo') },
        ]}
      />
      <p className="notice" role="status">
        {message}
      </p>
      {value && (
        <fieldset disabled={busy}>
          <TabPanel id="descriptions" active={tab} label={t('d4u.widgets.productAttributes.tabDescriptions')}>
            {text.map(k => (
              <FieldRow key={k} title={fieldLabel(k)}>
                {k === 'cd_no' ? (
                  <input value={value[k]} onChange={e => update(k, e.target.value)} />
                ) : (
                  <textarea rows={k === 'specifications' ? 5 : 3} value={value[k]} onChange={e => update(k, e.target.value)} />
                )}
              </FieldRow>
            ))}
          </TabPanel>
          <TabPanel id="selling" active={tab} label={t('d4u.widgets.productAttributes.tabSelling')}>
            {flags.map(k => (
              <FieldRow key={k} title={fieldLabel(k)}>
                <input type="checkbox" checked={!!value[k]} onChange={e => update(k, e.target.checked)} />
              </FieldRow>
            ))}
            <FieldRow title={t('d4u.widgets.productAttributes.sortOrder')}>
              <input type="number" value={value.sort} onChange={e => update('sort', Number(e.target.value))} />
            </FieldRow>
          </TabPanel>
          <TabPanel id="video" active={tab} label={t('d4u.widgets.productAttributes.tabVideo')}>
            <FieldRow title={t('d4u.widgets.productAttributes.videoUrl')}>
              <input value={value.video || ''} onChange={e => update('video', e.target.value)} />
            </FieldRow>
            <FieldRow title={t('d4u.widgets.productAttributes.uploadVideo')}>
              <MediaUpload video onChange={(url: string) => update('video', url)} />
            </FieldRow>
          </TabPanel>
          <SaveBar
            busy={busy}
            dirty={dirty}
            onSave={async () => {
              setBusy(true)
              try {
                await adminApi('product-attributes', { id: data.id, attributes: value })
                setDirty(false)
                setMessage(t('d4u.widgets.productAttributes.saved'))
              } catch (e: any) {
                setMessage(e.message)
              } finally {
                setBusy(false)
              }
            }}
          >
            <a className="action" href={'/app/product-reviews?product_id=' + encodeURIComponent(data.metadata?.legacy?.id || data.id)}>
              {t('d4u.widgets.productAttributes.productComments')}
            </a>
          </SaveBar>
        </fieldset>
      )}
    </Frame>
  )
}

export const config = defineWidgetConfig({ zone: 'product.details.after' })
