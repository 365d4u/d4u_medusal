import { Children, cloneElement, isValidElement, useId, useRef, useState, type ReactNode } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Hint,
  Input,
  Label,
  Switch,
  Tabs as MedusaTabs,
  Text,
  Textarea,
  clx,
} from '@medusajs/ui'
import {
  ArrowUpMini,
  ArrowUpTray,
  ChevronDownMini,
  ChevronRightMini,
  PlusMini,
  Trash,
} from '@medusajs/icons'
import { AdminLanguageSwitch } from '../components/AdminLanguageSwitch'
import { StaffSessionBar } from '../components/staff-iam/StaffSessionBar'
import { translateAdmin, useAdminI18n } from './admin-i18n'
import { useStaffAccess } from './staff-boundary'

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

export function Frame({ title, subtitle, showLanguageSwitch = true, actions, bare = false, children }: any) {
  const access = useStaffAccess()
  return (
    <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-5 pb-10">
      <Container className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <Heading level="h1" className="text-xl font-semibold tracking-tight text-ui-fg-base">
              {title}
            </Heading>
            {subtitle && (
              <Text size="small" className="mt-1 text-ui-fg-subtle">
                {subtitle}
              </Text>
            )}
          </div>
          {(actions || showLanguageSwitch) && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {actions}
              {showLanguageSwitch && (access ? <StaffSessionBar /> : <AdminLanguageSwitch compact />)}
            </div>
          )}
        </div>
      </Container>
      {bare ? children : <Container className="min-w-0 p-5 sm:p-6">{children}</Container>}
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
  const { t } = useAdminI18n()
  return (
    <MedusaTabs value={value} onValueChange={onChange}>
      <MedusaTabs.List
        aria-label={ariaLabel || t('d4u.common.sections')}
        className="flex flex-wrap items-center gap-1 overflow-x-auto"
      >
        {items.map(item => (
          <MedusaTabs.Trigger key={item.id} value={item.id}>
            {item.label}
          </MedusaTabs.Trigger>
        ))}
      </MedusaTabs.List>
    </MedusaTabs>
  )
}

export function TabPanel({ id, active, label: ariaLabel, children }: any) {
  const isHidden = id !== active
  return (
    <section
      role="tabpanel"
      aria-label={ariaLabel || label(id)}
      hidden={isHidden}
      className={clx('min-w-0', isHidden && 'hidden')}
    >
      {children}
    </section>
  )
}

export function FieldRow({ title, hint, children }: any) {
  const id = useId()
  return (
    <div className="grid grid-cols-1 gap-2 border-b border-ui-border-base py-4 last:border-b-0 md:grid-cols-[200px_minmax(0,1fr)] md:items-start md:gap-6">
      <Label id={id} size="small" weight="plus" className="text-ui-fg-base md:pt-1.5">
        {title}
      </Label>
      <div className="flex min-w-0 flex-col gap-1.5">
        {Children.map(children, child => {
          if (!isValidElement<any>(child)) return child
          const isNativeControl = typeof child.type === 'string' && ['input', 'select', 'textarea'].includes(child.type)
          const isUiControl = child.type === Input || child.type === Textarea
          if (
            (isNativeControl || isUiControl) &&
            !child.props?.['aria-label'] &&
            !child.props?.['aria-labelledby']
          ) {
            return cloneElement(child, { 'aria-labelledby': id })
          }
          return child
        })}
        {hint && <Hint className="text-ui-fg-subtle">{hint}</Hint>}
      </div>
    </div>
  )
}

export function SaveBar({ busy, dirty, onSave, children, label: text }: any) {
  const { t } = useAdminI18n()
  return (
    <div className="sticky bottom-0 z-10 mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-ui-border-base bg-ui-bg-base py-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type={onSave ? 'button' : 'submit'}
          variant="primary"
          size="small"
          isLoading={busy}
          disabled={busy}
          onClick={onSave}
        >
          {busy ? t('d4u.common.saving') : text || t('d4u.common.saveChanges')}
        </Button>
        {children}
      </div>
      {dirty && (
        <Badge color="orange" size="2xsmall" className="shrink-0">
          {t('d4u.common.unsavedChanges')}
        </Badge>
      )}
    </div>
  )
}

export function MediaUpload({
  onChange,
  video = false,
  value,
  onClear,
}: {
  onChange: (url: string, type: 'video' | 'image') => void
  video?: boolean
  value?: string
  onClear?: () => void
}) {
  const { t } = useAdminI18n()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const mediaUrl = typeof value === 'string' ? value.trim() : ''
  const isVideoPreview = Boolean(mediaUrl && (video || /\.(mp4|m4v|mov|webm)(\?|$)/i.test(mediaUrl)))
  const buttonLabel = video ? t('d4u.management.uploadVideoAria') : t('d4u.management.uploadMediaAria')

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2.5">
        <input
          ref={inputRef}
          className="sr-only"
          aria-label={buttonLabel}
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
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={!!status}
          isLoading={!!status}
          onClick={() => inputRef.current?.click()}
        >
          <ArrowUpTray className="h-3.5 w-3.5" />
          {buttonLabel}
        </Button>
        {status && (
          <Text size="xsmall" role="status" className="text-ui-fg-subtle">
            {status}
          </Text>
        )}
      </div>

      {mediaUrl && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-ui-border-base bg-ui-bg-subtle p-2.5">
          {isVideoPreview ? (
            <video
              controls
              preload="metadata"
              src={mediaUrl}
              className="h-20 w-36 shrink-0 rounded border border-ui-border-base bg-ui-bg-component object-cover"
            />
          ) : (
            <img
              src={mediaUrl}
              alt=""
              className="h-16 w-16 shrink-0 rounded border border-ui-border-base bg-ui-bg-component object-cover"
            />
          )}
          <Text size="xsmall" className="min-w-0 flex-1 truncate font-mono text-ui-fg-subtle">
            {mediaUrl}
          </Text>
          {onClear && (
            <Button type="button" variant="secondary" size="small" onClick={onClear}>
              <Trash className="h-3.5 w-3.5" />
              {t('d4u.common.remove')}
            </Button>
          )}
        </div>
      )}

      {error && (
        <Alert variant="error" role="alert">
          <Text size="xsmall">{error}</Text>
        </Alert>
      )}
    </div>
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

function CollapsibleGroup({
  title,
  count,
  defaultOpen = false,
  actions,
  nested = false,
  children,
}: {
  title: string
  count?: number
  defaultOpen?: boolean
  actions?: ReactNode
  nested?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div
      className={clx(
        'my-3 overflow-hidden rounded-lg border border-ui-border-base',
        nested ? 'bg-ui-bg-base' : 'bg-ui-bg-subtle'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(previous => !previous)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-ui-fg-base transition-colors hover:text-ui-fg-interactive"
        >
          {open ? (
            <ChevronDownMini className="h-4 w-4 shrink-0 text-ui-fg-subtle" />
          ) : (
            <ChevronRightMini className="h-4 w-4 shrink-0 text-ui-fg-subtle" />
          )}
          <Text size="small" weight="plus" className="truncate text-ui-fg-base">
            {title}
          </Text>
          {typeof count === 'number' && (
            <Badge color="grey" size="2xsmall" className="shrink-0">
              {count}
            </Badge>
          )}
        </button>
        {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
      </div>
      {open && (
        <div className="border-t border-ui-border-base bg-ui-bg-base px-4 py-3">{children}</div>
      )}
    </div>
  )
}

export function Fields({ value, onChange, name }: any) {
  const { t } = useAdminI18n()
  const isRoot = !name || name === '__root__'
  const displayName = isRoot
    ? t('d4u.common.content')
    : Object.prototype.hasOwnProperty.call(fieldLabels, name)
      ? t(fieldLabels[name])
      : label(name)

  if (Array.isArray(value)) {
    return (
      <CollapsibleGroup title={displayName} count={value.length} defaultOpen={isRoot}>
        <div className="flex flex-col gap-2">
          {value.map((item, i) => (
            <CollapsibleGroup
              key={i}
              nested
              title={`${i + 1}. ${item?.title || item?.name || item?.label || t('d4u.common.item')}`}
              actions={
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    disabled={!i}
                    onClick={() => {
                      const a = [...value]
                      ;[a[i - 1], a[i]] = [a[i], a[i - 1]]
                      onChange(a)
                    }}
                  >
                    <ArrowUpMini className="h-3.5 w-3.5" />
                    {t('d4u.common.moveUp')}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    onClick={() => onChange(value.filter((_, j) => j !== i))}
                  >
                    <Trash className="h-3.5 w-3.5" />
                    {t('d4u.common.remove')}
                  </Button>
                </>
              }
            >
              <Fields
                name="__root__"
                value={item}
                onChange={(v: any) => onChange(value.map((a, j) => (j === i ? v : a)))}
              />
            </CollapsibleGroup>
          ))}
          <div className="pt-1">
            <Button
              type="button"
              variant="secondary"
              size="small"
              onClick={() => onChange([...value, value[0] ? JSON.parse(JSON.stringify(value[0])) : {}])}
            >
              <PlusMini className="h-3.5 w-3.5" />
              {t('d4u.common.addItem')}
            </Button>
          </div>
        </div>
      </CollapsibleGroup>
    )
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([key]) => !key.startsWith('_'))
    if (isRoot) {
      return (
        <div className="flex flex-col">
          {entries.map(([key, v]) => (
            <Fields key={key} name={key} value={v} onChange={(x: any) => onChange({ ...value, [key]: x })} />
          ))}
        </div>
      )
    }
    return (
      <CollapsibleGroup title={displayName} defaultOpen={false}>
        <div className="flex flex-col">
          {entries.map(([key, v]) => (
            <Fields key={key} name={key} value={v} onChange={(x: any) => onChange({ ...value, [key]: x })} />
          ))}
        </div>
      </CollapsibleGroup>
    )
  }

  if (typeof value === 'boolean') {
    return (
      <FieldRow title={displayName}>
        <div className="flex items-center gap-2.5 pt-1">
          <Switch
            checked={value}
            onCheckedChange={checked => onChange(Boolean(checked))}
            aria-label={displayName}
          />
          <Text size="small" className="text-ui-fg-subtle">
            {value ? t('d4u.common.enabled') : t('d4u.common.disabled')}
          </Text>
        </div>
      </FieldRow>
    )
  }

  const isMediaField = typeof name === 'string' && /(image|video|poster).*url|^(image|video|poster)$/.test(name)
  return (
    <FieldRow title={displayName}>
      {typeof value === 'string' && value.length > 150 ? (
        <Textarea rows={4} value={value} onChange={e => onChange(e.target.value)} />
      ) : (
        <Input
          type={typeof value === 'number' ? 'number' : 'text'}
          value={value ?? ''}
          onChange={e => onChange(typeof value === 'number' ? Number(e.target.value) : e.target.value)}
        />
      )}
      {isMediaField && (
        <MediaUpload
          video={name.includes('video')}
          value={typeof value === 'string' ? value : ''}
          onChange={onChange}
          onClear={() => onChange('')}
        />
      )}
    </FieldRow>
  )
}
