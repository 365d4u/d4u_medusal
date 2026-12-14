import { Children, cloneElement, isValidElement, useId, useState } from 'react'
import './admin-ui.css'
import { AdminLanguageSwitch } from '../components/AdminLanguageSwitch'
import { translateAdmin, useAdminI18n } from './admin-i18n'

export async function adminApi(section: string, body?: any) {
  const r = await fetch('/admin/store-management/' + section, {
    credentials: 'include',
    cache: 'no-store',
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  const data = await r.json()
  if (!r.ok) throw Error(data.message || translateAdmin('d4u.common.requestFailed'))
  return data
}

export const label = (key: string) => key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())

export function AdminStyles() {
  return null
}

export function Frame({ title, subtitle, showLanguageSwitch = true, children }: any) {
  return (
    <div className="d4u-admin">
      <header className="d4u-admin-heading">
        <div>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {showLanguageSwitch && <AdminLanguageSwitch compact />}
      </header>
      {children}
    </div>
  )
}

export function Tabs({
  items,
  value,
  onChange,
  label: ariaLabel,
}: {
  items: { id: string; label: string }[]
  value: string
  onChange: (id: string) => void
  label?: string
}) {
  const id = useId()
  const { t } = useAdminI18n()
  return (
    <div role="tablist" aria-label={ariaLabel || t('d4u.common.sections')} className="d4u-tabs">
      {items.map((item, index) => (
        <button
          type="button"
          role="tab"
          key={item.id}
          id={`${id}-${item.id}`}
          aria-selected={value === item.id}
          tabIndex={value === item.id ? 0 : -1}
          onClick={() => onChange(item.id)}
          onKeyDown={e => {
            let target = index
            if (e.key === 'ArrowRight') target = (index + 1) % items.length
            else if (e.key === 'ArrowLeft') target = (index + items.length - 1) % items.length
            else if (e.key === 'Home') target = 0
            else if (e.key === 'End') target = items.length - 1
            else return
            e.preventDefault()
            onChange(items[target].id)
            ;(e.currentTarget.parentElement?.children[target] as HTMLElement)?.focus()
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

export function TabPanel({ id, active, label: ariaLabel, children }: any) {
  return (
    <section role="tabpanel" aria-label={ariaLabel || label(id)} className="d4u-tab-panel" hidden={id !== active}>
      {children}
    </section>
  )
}

export function FieldRow({ title, hint, children }: any) {
  const id = useId()
  return (
    <label className="form-row">
      <span id={id}>{title}</span>
      <div>
        {Children.map(children, child =>
          isValidElement<any>(child) && typeof child.type === 'string' && ['input', 'select', 'textarea'].includes(child.type)
            ? cloneElement(child, { 'aria-labelledby': id })
            : child
        )}
        {hint && <small className="muted">{hint}</small>}
      </div>
    </label>
  )
}

export function SaveBar({ busy, dirty, onSave, children, label: text }: any) {
  const { t } = useAdminI18n()
  return (
    <div className="save-bar">
      <button type={onSave ? 'button' : 'submit'} className="primary" disabled={busy} onClick={onSave}>
        {busy ? t('d4u.common.saving') : text || t('d4u.common.saveChanges')}
      </button>
      {children}
      {dirty && <small>{t('d4u.common.unsavedChanges')}</small>}
    </div>
  )
}

export function MediaUpload({
  onChange,
  video = false,
}: {
  onChange: (url: string, type: 'video' | 'image') => void
  video?: boolean
}) {
  const { t } = useAdminI18n()
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  return (
    <>
      <input
        aria-label={video ? t('d4u.management.uploadVideoAria') : t('d4u.management.uploadMediaAria')}
        type="file"
        accept={(video ? '' : 'image/jpeg,image/png,image/webp,image/gif,') + 'video/mp4,video/quicktime,.mp4,.m4v,.mov'}
        disabled={!!status}
        onChange={async e => {
          const input = e.currentTarget
          const file = input.files?.[0]
          if (!file) return
          input.value = ''
          setStatus(t('d4u.management.preparingMedia'))
          setError('')
          try {
            if (file.size > 50 * 1024 * 1024) throw Error(t('d4u.management.maxSize50Mb'))
            if (video || file.type.startsWith('video/') || /\.(mp4|m4v|mov)$/i.test(file.name)) {
              const { uploadR2Video } = await import('./r2-video-upload-client.js')
              const result = await uploadR2Video(file, {
                endpoint: '/admin/r2-video-upload',
                maxBytes: 50 * 1024 * 1024,
                onStatus: setStatus,
              })
              onChange(result.url, result.type)
              return
            }
            setStatus(t('d4u.management.uploadingImage'))
            const body = new FormData()
            body.append('files', file)
            const response = await fetch('/admin/uploads', { method: 'POST', credentials: 'include', body })
            const result = await response.json()
            const url = result.files?.[0]?.url
            if (!response.ok || typeof url !== 'string' || !url) {
              throw Error(result.message || t('d4u.management.uploadFailed'))
            }
            onChange(url, 'image')
          } catch (e: any) {
            setError(e.message)
          } finally {
            setStatus('')
          }
        }}
      />
      {status && <small role="status">{status}</small>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

const fieldLabels: Record<string, string> = {
  title: 'd4u.storeSettings.fields.title',
  name: 'd4u.storeSettings.fields.name',
  label: 'd4u.storeSettings.fields.label',
  description: 'd4u.storeSettings.fields.description',
  url: 'd4u.storeSettings.fields.url',
  image: 'd4u.storeSettings.fields.image',
  image_url: 'd4u.storeSettings.fields.image_url',
  video: 'd4u.storeSettings.fields.video',
  video_url: 'd4u.storeSettings.fields.video_url',
  poster: 'd4u.storeSettings.fields.poster',
  poster_url: 'd4u.storeSettings.fields.poster_url',
  link: 'd4u.storeSettings.fields.link',
  enabled: 'd4u.storeSettings.fields.enabled',
  sort: 'd4u.storeSettings.fields.sort',
  data: 'd4u.storeSettings.fields.data',
  children: 'd4u.storeSettings.fields.children',
  top_ads: 'd4u.storeSettings.fields.top_ads',
  slug: 'd4u.storeSettings.fields.slug',
  id: 'd4u.storeSettings.fields.id',
}

export function Fields({ value, onChange, name }: any) {
  const { t } = useAdminI18n()
  const isRoot = !name || name === '__root__'
  const displayName = isRoot ? t('d4u.common.content')
    : Object.prototype.hasOwnProperty.call(fieldLabels, name) ? t(fieldLabels[name]) : label(name)
  if (Array.isArray(value)) {
    return (
      <details open={isRoot}>
        <summary>
          {displayName} ({value.length})
        </summary>
        {value.map((item, i) => (
          <details className="array-item" key={i}>
            <summary>
              {i + 1}. {item?.title || item?.name || item?.label || t('d4u.common.item')}
            </summary>
            <Fields
              name="__root__"
              value={item}
              onChange={(v: any) => onChange(value.map((a, j) => (j === i ? v : a)))}
            />
            <button
              type="button"
              disabled={!i}
              onClick={() => {
                const a = [...value]
                ;[a[i - 1], a[i]] = [a[i], a[i - 1]]
                onChange(a)
              }}
            >
              {t('d4u.common.moveUp')}
            </button>
            <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))}>
              {t('d4u.common.remove')}
            </button>
          </details>
        ))}
        <button
          type="button"
          onClick={() => onChange([...value, value[0] ? JSON.parse(JSON.stringify(value[0])) : {}])}
        >
          {t('d4u.common.addItem')}
        </button>
      </details>
    )
  }
  if (value && typeof value === 'object') {
    return (
      <details open={isRoot}>
        <summary>{displayName}</summary>
        {Object.entries(value)
          .filter(([key]) => !key.startsWith('_'))
          .map(([key, v]) => (
            <Fields key={key} name={key} value={v} onChange={(x: any) => onChange({ ...value, [key]: x })} />
          ))}
      </details>
    )
  }
  if (typeof value === 'boolean') {
    return (
      <label>
        <input type="checkbox" checked={value} onChange={e => onChange(e.target.checked)} /> {displayName}
      </label>
    )
  }
  return (
    <FieldRow title={displayName}>
      {typeof value === 'string' && value.length > 150 ? (
        <textarea value={value} onChange={e => onChange(e.target.value)} />
      ) : (
        <input
          type={typeof value === 'number' ? 'number' : 'text'}
          value={value ?? ''}
          onChange={e => onChange(typeof value === 'number' ? Number(e.target.value) : e.target.value)}
        />
      )}{' '}
      {typeof name === 'string' && /(image|video|poster).*url|^(image|video|poster)$/.test(name) && (
        <MediaUpload video={name.includes('video')} onChange={onChange} />
      )}
    </FieldRow>
  )
}
