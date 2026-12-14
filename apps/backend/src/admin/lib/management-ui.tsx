import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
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

// Scoped semantic Medusa tokens for default non-bare Frame callers (e.g. legacy order view, reviews, email log)
// that still render native HTML controls, tables, and helper layout classes.
const LEGACY_FRAME_BODY_CLASS = clx(
  'min-w-0 overflow-x-clip p-5 text-ui-fg-base sm:p-6',
  '[&_[hidden]]:!hidden',
  '[&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-ui-fg-base',
  '[&_h3]:mb-2 [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-ui-fg-base',
  '[&_.muted]:text-xs [&_.muted]:text-ui-fg-subtle',
  '[&_.error]:whitespace-pre-wrap [&_.error]:text-sm [&_.error]:text-ui-fg-error [&_.error:empty]:hidden',
  '[&_.notice]:my-3 [&_.notice]:rounded-lg [&_.notice]:border [&_.notice]:border-ui-border-base [&_.notice]:bg-ui-bg-subtle [&_.notice]:px-3.5 [&_.notice]:py-2.5 [&_.notice]:text-sm [&_.notice]:text-ui-fg-base [&_.notice:empty]:hidden',
  '[&_.empty]:py-7 [&_.empty]:text-center [&_.empty]:text-sm [&_.empty]:text-ui-fg-subtle',
  '[&_.toolbar]:my-3 [&_.toolbar]:flex [&_.toolbar]:flex-wrap [&_.toolbar]:items-center [&_.toolbar]:gap-2',
  '[&_.scroll]:my-4 [&_.scroll]:w-full [&_.scroll]:max-w-full [&_.scroll]:overflow-x-auto [&_.scroll]:rounded-lg [&_.scroll]:border [&_.scroll]:border-ui-border-base',
  '[&_.grid]:my-4 [&_.grid]:grid [&_.grid]:grid-cols-1 [&_.grid]:gap-4 sm:[&_.grid]:grid-cols-2 lg:[&_.grid]:grid-cols-3',
  '[&_.card]:my-4 [&_.card]:rounded-lg [&_.card]:border [&_.card]:border-ui-border-base [&_.card]:bg-ui-bg-subtle [&_.card]:p-5',
  '[&_.card>div:last-child]:mt-3 [&_.card>div:last-child]:flex [&_.card>div:last-child]:flex-wrap [&_.card>div:last-child]:items-center [&_.card>div:last-child]:gap-2',
  '[&_.settings-split]:mt-4 [&_.settings-split]:grid [&_.settings-split]:grid-cols-1 [&_.settings-split]:items-start [&_.settings-split]:gap-6 lg:[&_.settings-split]:grid-cols-[220px_minmax(0,1fr)]',
  '[&_.settings-menu]:flex [&_.settings-menu]:flex-row [&_.settings-menu]:gap-1 [&_.settings-menu]:overflow-x-auto [&_.settings-menu]:border-b [&_.settings-menu]:border-ui-border-base [&_.settings-menu]:pb-3 lg:[&_.settings-menu]:flex-col lg:[&_.settings-menu]:border-b-0 lg:[&_.settings-menu]:border-r lg:[&_.settings-menu]:pb-0 lg:[&_.settings-menu]:pr-4',
  '[&_.settings-menu_button]:justify-start [&_.settings-menu_button]:border-transparent [&_.settings-menu_button]:bg-transparent [&_.settings-menu_button]:text-left [&_.settings-menu_button]:shadow-none',
  '[&_.settings-menu_button[aria-current=true]]:border-ui-border-base [&_.settings-menu_button[aria-current=true]]:bg-ui-bg-subtle [&_.settings-menu_button[aria-current=true]]:font-semibold [&_.settings-menu_button[aria-current=true]]:text-ui-fg-base',
  '[&_table]:w-full [&_table]:border-collapse [&_table]:text-left [&_table]:text-sm [&_table]:text-ui-fg-base',
  '[&_th]:whitespace-nowrap [&_th]:border-b [&_th]:border-ui-border-base [&_th]:bg-ui-bg-subtle [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-xs [&_th]:font-semibold [&_th]:text-ui-fg-subtle',
  '[&_td]:border-b [&_td]:border-ui-border-base [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-top [&_td]:text-ui-fg-base',
  '[&_tbody_tr:hover]:bg-ui-bg-subtle-hover',
  '[&_td_button:not([data-d4u-native])]:mb-1 [&_td_button:not([data-d4u-native])]:mr-1.5',
  '[&_button:not([role=tab]):not([data-d4u-native])]:inline-flex [&_button:not([role=tab]):not([data-d4u-native])]:min-h-[32px] [&_button:not([role=tab]):not([data-d4u-native])]:cursor-pointer [&_button:not([role=tab]):not([data-d4u-native])]:items-center [&_button:not([role=tab]):not([data-d4u-native])]:justify-center [&_button:not([role=tab]):not([data-d4u-native])]:gap-1.5 [&_button:not([role=tab]):not([data-d4u-native])]:rounded-md [&_button:not([role=tab]):not([data-d4u-native])]:border [&_button:not([role=tab]):not([data-d4u-native])]:px-3 [&_button:not([role=tab]):not([data-d4u-native])]:py-1.5 [&_button:not([role=tab]):not([data-d4u-native])]:text-xs [&_button:not([role=tab]):not([data-d4u-native])]:font-medium [&_button:not([role=tab]):not([data-d4u-native])]:transition-colors [&_button:not([role=tab]):not([data-d4u-native])]:disabled:cursor-not-allowed [&_button:not([role=tab]):not([data-d4u-native])]:disabled:opacity-45',
  '[&_button:not([role=tab]):not([data-d4u-native]):not(.primary)]:border-ui-border-base [&_button:not([role=tab]):not([data-d4u-native]):not(.primary)]:bg-ui-bg-base [&_button:not([role=tab]):not([data-d4u-native]):not(.primary)]:text-ui-fg-base [&_button:not([role=tab]):not([data-d4u-native]):not(.primary)]:hover:bg-ui-bg-base-hover',
  '[&_button.primary:not([role=tab]):not([data-d4u-native])]:border-ui-button-inverted [&_button.primary:not([role=tab]):not([data-d4u-native])]:bg-ui-button-inverted [&_button.primary:not([role=tab]):not([data-d4u-native])]:text-ui-contrast-fg-primary [&_button.primary:not([role=tab]):not([data-d4u-native])]:shadow-buttons-inverted [&_button.primary:not([role=tab]):not([data-d4u-native])]:hover:bg-ui-button-inverted-hover',
  '[&_a.action:not([data-d4u-native])]:inline-flex [&_a.action:not([data-d4u-native])]:min-h-[32px] [&_a.action:not([data-d4u-native])]:items-center [&_a.action:not([data-d4u-native])]:justify-center [&_a.action:not([data-d4u-native])]:gap-1.5 [&_a.action:not([data-d4u-native])]:rounded-md [&_a.action:not([data-d4u-native])]:border [&_a.action:not([data-d4u-native])]:border-ui-border-base [&_a.action:not([data-d4u-native])]:bg-ui-bg-base [&_a.action:not([data-d4u-native])]:px-3 [&_a.action:not([data-d4u-native])]:py-1.5 [&_a.action:not([data-d4u-native])]:text-xs [&_a.action:not([data-d4u-native])]:font-medium [&_a.action:not([data-d4u-native])]:text-ui-fg-base [&_a.action:not([data-d4u-native])]:no-underline [&_a.action:not([data-d4u-native])]:transition-colors [&_a.action:not([data-d4u-native])]:hover:bg-ui-bg-base-hover',
  '[&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:min-h-[34px] [&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:max-w-full [&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:rounded-md [&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:border [&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:border-ui-border-base [&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:bg-ui-bg-field [&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:px-2.5 [&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:py-1.5 [&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:text-sm [&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([data-d4u-native])]:text-ui-fg-base',
  '[&_select:not([data-d4u-native])]:min-h-[34px] [&_select:not([data-d4u-native])]:max-w-full [&_select:not([data-d4u-native])]:rounded-md [&_select:not([data-d4u-native])]:border [&_select:not([data-d4u-native])]:border-ui-border-base [&_select:not([data-d4u-native])]:bg-ui-bg-field [&_select:not([data-d4u-native])]:px-2.5 [&_select:not([data-d4u-native])]:py-1.5 [&_select:not([data-d4u-native])]:text-sm [&_select:not([data-d4u-native])]:text-ui-fg-base',
  '[&_textarea:not([data-d4u-native])]:min-h-[104px] [&_textarea:not([data-d4u-native])]:w-full [&_textarea:not([data-d4u-native])]:resize-y [&_textarea:not([data-d4u-native])]:rounded-md [&_textarea:not([data-d4u-native])]:border [&_textarea:not([data-d4u-native])]:border-ui-border-base [&_textarea:not([data-d4u-native])]:bg-ui-bg-field [&_textarea:not([data-d4u-native])]:px-3 [&_textarea:not([data-d4u-native])]:py-2 [&_textarea:not([data-d4u-native])]:text-sm [&_textarea:not([data-d4u-native])]:text-ui-fg-base',
  '[&_.grid_input:not([type=checkbox]):not([type=radio]):not([type=file])]:w-full [&_.grid_select]:w-full',
  '[&_label:not([data-d4u-native])]:my-2 [&_label:not([data-d4u-native])]:block [&_label:not([data-d4u-native])>span]:mb-1 [&_label:not([data-d4u-native])>span]:block [&_label:not([data-d4u-native])>span]:text-sm [&_label:not([data-d4u-native])>span]:font-medium [&_label:not([data-d4u-native])>span]:text-ui-fg-base',
  '[&_input[type=checkbox]:not([data-d4u-native])]:mr-1.5 [&_input[type=checkbox]:not([data-d4u-native])]:h-4 [&_input[type=checkbox]:not([data-d4u-native])]:w-4 [&_input[type=checkbox]:not([data-d4u-native])]:align-middle',
  '[&_img:not([data-d4u-native])]:max-h-[80px] [&_img:not([data-d4u-native])]:max-w-[100px] [&_img:not([data-d4u-native])]:rounded',
  '[&_video:not([data-d4u-native])]:max-h-[80px] [&_video:not([data-d4u-native])]:max-w-[100px] [&_video:not([data-d4u-native])]:rounded'
)

interface LegacyUploadEntry {
  cancel: () => void
  isInsideScope: (target: EventTarget | null) => boolean
}

interface LegacyFrameUploadContextValue {
  registerUpload: (entry: LegacyUploadEntry) => () => void
}

const LegacyFrameUploadContext = createContext<LegacyFrameUploadContextValue | null>(null)

export function Frame({ title, subtitle, showLanguageSwitch = true, actions, bare = false, children }: any) {
  const access = useStaffAccess()
  const uploadEntriesRef = useRef(new Set<LegacyUploadEntry>())

  const registerUpload = useCallback((entry: LegacyUploadEntry) => {
    uploadEntriesRef.current.add(entry)
    return () => {
      uploadEntriesRef.current.delete(entry)
    }
  }, [])

  const invalidateOutsideUploads = useCallback((target: EventTarget | null) => {
    if (uploadEntriesRef.current.size === 0) return
    if (!(target instanceof Element)) return
    // Invalidate in-flight legacy editor uploads when user activates a control outside the upload's editor scope
    // (e.g., clicking Edit/Reply on another review row, Add Review, switching tabs, or changing list filters).
    if (!target.closest('button, a, [role="tab"], select, input')) return
    for (const entry of uploadEntriesRef.current) {
      if (!entry.isInsideScope(target)) {
        entry.cancel()
      }
    }
  }, [])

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
      {bare ? (
        children
      ) : (
        <LegacyFrameUploadContext.Provider value={{ registerUpload }}>
          <Container
            className={LEGACY_FRAME_BODY_CLASS}
            onClickCapture={e => invalidateOutsideUploads(e.target)}
            onChangeCapture={e => invalidateOutsideUploads(e.target)}
          >
            {children}
          </Container>
        </LegacyFrameUploadContext.Provider>
      )}
    </div>
  )
}

// Track mounted TabPanel DOM IDs so Tabs only emits aria-controls when the target panel exists.
const mountedPanelCounts = new Map<string, number>()
const mountedPanelListeners = new Set<() => void>()
let mountedPanelVersion = 0

function registerTabPanel(domId: string) {
  mountedPanelCounts.set(domId, (mountedPanelCounts.get(domId) || 0) + 1)
  mountedPanelVersion += 1
  for (const listener of mountedPanelListeners) listener()
  return () => {
    const next = (mountedPanelCounts.get(domId) || 1) - 1
    if (next <= 0) mountedPanelCounts.delete(domId)
    else mountedPanelCounts.set(domId, next)
    mountedPanelVersion += 1
    for (const listener of mountedPanelListeners) listener()
  }
}

function subscribeMountedPanels(listener: () => void) {
  mountedPanelListeners.add(listener)
  return () => {
    mountedPanelListeners.delete(listener)
  }
}

function getMountedPanelsVersion() {
  return mountedPanelVersion
}

const DEFAULT_PANEL_PREFIX = 'd4u-tabpanel-'

export function Tabs({
  items,
  value,
  onChange,
  label: ariaLabel,
  panelPrefix = DEFAULT_PANEL_PREFIX,
}: {
  items: { id: string; label: string }[]
  value: string
  onChange: (id: string) => void
  label?: string
  panelPrefix?: string
}) {
  const { t } = useAdminI18n()
  const baseId = useId()
  useSyncExternalStore(subscribeMountedPanels, getMountedPanelsVersion, getMountedPanelsVersion)

  return (
    <div
      role="tablist"
      aria-label={ariaLabel || t('d4u.common.sections')}
      className="flex flex-wrap items-center gap-2 overflow-x-auto"
    >
      {items.map((item, index) => {
        const isActive = value === item.id
        const panelDomId = `${panelPrefix}${item.id}`
        const hasPanel = (mountedPanelCounts.get(panelDomId) || 0) > 0
        return (
          <button
            type="button"
            role="tab"
            key={item.id}
            id={`${baseId}-${item.id}`}
            data-state={isActive ? 'active' : 'inactive'}
            aria-selected={isActive}
            aria-controls={hasPanel ? panelDomId : undefined}
            tabIndex={isActive ? 0 : -1}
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
              ;(e.currentTarget.parentElement?.children[target] as HTMLElement | undefined)?.focus()
            }}
            className={clx(
              'txt-compact-small-plus inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full border border-transparent bg-transparent px-2.5 py-1 text-ui-fg-subtle outline-none transition-fg',
              'hover:text-ui-fg-base',
              'focus-visible:border-ui-border-interactive focus-visible:bg-ui-bg-base focus-visible:!shadow-borders-focus',
              isActive && 'bg-ui-bg-base text-ui-fg-base shadow-elevation-card-rest'
            )}
          >
            {item.label}
          </button>
        )
      })}
    </div>
  )
}

export function TabPanel({ id, active, label: ariaLabel, panelPrefix = DEFAULT_PANEL_PREFIX, children }: any) {
  const isHidden = id !== active
  const panelDomId = `${panelPrefix}${id}`

  useEffect(() => registerTabPanel(panelDomId), [panelDomId])

  return (
    <section
      id={panelDomId}
      role="tabpanel"
      aria-label={ariaLabel || label(id)}
      hidden={isHidden}
      className={clx('min-w-0', isHidden && 'hidden')}
    >
      {children}
    </section>
  )
}

export function FieldRow({ title, hint, htmlFor, children }: any) {
  const generatedId = useId()
  const labelId = `${generatedId}-label`
  const fallbackControlId = `${generatedId}-control`

  let resolvedFor: string | undefined = htmlFor
  const enhancedChildren = Children.map(children, child => {
    if (!isValidElement<any>(child)) return child
    const isNativeControl = typeof child.type === 'string' && ['input', 'select', 'textarea'].includes(child.type)
    const isUiControl = child.type === Input || child.type === Textarea
    if (!isNativeControl && !isUiControl) return child

    const nextProps: Record<string, any> = {}
    if (!resolvedFor) {
      if (typeof child.props?.id === 'string' && child.props.id) {
        resolvedFor = child.props.id
      } else {
        resolvedFor = fallbackControlId
        nextProps.id = fallbackControlId
      }
    }
    if (!child.props?.['aria-label'] && !child.props?.['aria-labelledby']) {
      nextProps['aria-labelledby'] = labelId
    }
    return Object.keys(nextProps).length > 0 ? cloneElement(child, nextProps) : child
  })

  return (
    <div className="grid grid-cols-1 gap-2 border-b border-ui-border-base py-4 last:border-b-0 md:grid-cols-[200px_minmax(0,1fr)] md:items-start md:gap-6">
      <Label
        id={labelId}
        htmlFor={resolvedFor}
        data-d4u-native="true"
        size="small"
        weight="plus"
        className="text-ui-fg-base md:pt-1.5"
      >
        {title}
      </Label>
      <div className="flex min-w-0 flex-col gap-1.5">
        {enhancedChildren}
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
          data-d4u-native="true"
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
  const legacyFrameUploads = useContext(LegacyFrameUploadContext)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const requestSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const lastValueRef = useRef(value)
  const justEmittedValueRef = useRef<string | undefined>(undefined)

  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  const invalidateInFlight = useCallback(() => {
    requestSeqRef.current += 1
    setStatus('')
    setError('')
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestSeqRef.current += 1
    }
  }, [])

  // Invalidate any in-flight upload if the controlled URL value is edited externally (e.g., manual URL input).
  useEffect(() => {
    if (value === undefined) return
    if (value === lastValueRef.current) return
    lastValueRef.current = value
    if (justEmittedValueRef.current === value) {
      justEmittedValueRef.current = undefined
      return
    }
    invalidateInFlight()
  }, [value, invalidateInFlight])

  // Inside default non-bare Frame callers (e.g., legacy review editor), cancel in-flight uploads when
  // the user interacts with a control outside this upload's enclosing editor card.
  useEffect(() => {
    if (!legacyFrameUploads || !status) return
    return legacyFrameUploads.registerUpload({
      cancel: invalidateInFlight,
      isInsideScope: target => {
        if (!(target instanceof Node)) return false
        const root = rootRef.current
        if (!root) return false
        const scope = root.closest('.card, form, fieldset') || root
        return scope.contains(target)
      },
    })
  }, [legacyFrameUploads, status, invalidateInFlight])

  const mediaUrl = typeof value === 'string' ? value.trim() : ''
  const isVideoPreview = Boolean(mediaUrl && (video || /\.(mp4|m4v|mov|webm)(\?|$)/i.test(mediaUrl)))
  const buttonLabel = video ? t('d4u.management.uploadVideoAria') : t('d4u.management.uploadMediaAria')

  const isCurrentRequest = (seq: number) => mountedRef.current && seq === requestSeqRef.current

  return (
    <div ref={rootRef} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2.5">
        <input
          ref={inputRef}
          data-d4u-native="true"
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
            const seq = ++requestSeqRef.current
            setStatus(t('d4u.management.preparingMedia'))
            setError('')
            try {
              if (file.size > 50 * 1024 * 1024) throw Error(t('d4u.management.maxSize50Mb'))
              if (video || file.type.startsWith('video/') || /\.(mp4|m4v|mov)$/i.test(file.name)) {
                const { uploadR2Video } = await import('./r2-video-upload-client.js')
                const result = await uploadR2Video(file, {
                  endpoint: '/admin/r2-video-upload',
                  maxBytes: 50 * 1024 * 1024,
                  onStatus: nextStatus => {
                    if (isCurrentRequest(seq)) setStatus(nextStatus)
                  },
                })
                if (!isCurrentRequest(seq)) return
                justEmittedValueRef.current = result.url
                onChangeRef.current(result.url, result.type)
                return
              }
              if (isCurrentRequest(seq)) setStatus(t('d4u.management.uploadingImage'))
              const body = new FormData()
              body.append('files', file)
              const response = await fetch('/admin/uploads', { method: 'POST', credentials: 'include', body })
              const result = await response.json()
              const url = result.files?.[0]?.url
              if (!response.ok || typeof url !== 'string' || !url) {
                throw Error(result.message || t('d4u.management.uploadFailed'))
              }
              if (!isCurrentRequest(seq)) return
              justEmittedValueRef.current = url
              onChangeRef.current(url, 'image')
            } catch (e: any) {
              if (isCurrentRequest(seq)) setError(e.message)
            } finally {
              if (isCurrentRequest(seq)) setStatus('')
            }
          }}
        />
        <Button
          type="button"
          data-d4u-native="true"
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
              data-d4u-native="true"
              controls
              preload="metadata"
              src={mediaUrl}
              className="h-20 w-36 shrink-0 rounded border border-ui-border-base bg-ui-bg-component object-cover"
            />
          ) : (
            <img
              data-d4u-native="true"
              src={mediaUrl}
              alt=""
              className="h-16 w-16 shrink-0 rounded border border-ui-border-base bg-ui-bg-component object-cover"
            />
          )}
          <Text size="xsmall" className="min-w-0 flex-1 truncate font-mono text-ui-fg-subtle">
            {mediaUrl}
          </Text>
          {onClear && (
            <Button
              type="button"
              data-d4u-native="true"
              variant="secondary"
              size="small"
              onClick={() => {
                invalidateInFlight()
                justEmittedValueRef.current = ''
                onClear()
              }}
            >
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
          data-d4u-native="true"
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
      {/* Keep subtree mounted when collapsed so in-flight MediaUpload state is preserved. */}
      <div
        hidden={!open}
        className={clx('border-t border-ui-border-base bg-ui-bg-base px-4 py-3', !open && 'hidden')}
      >
        {children}
      </div>
    </div>
  )
}

type FieldUpdater = (previous: any) => any
type ApplyFieldUpdate = (updater: FieldUpdater) => void

function ArrayFieldsNode({
  value,
  displayName,
  isRoot,
  apply,
}: {
  value: any[]
  displayName: string
  isRoot: boolean
  apply: ApplyFieldUpdate
}) {
  const { t } = useAdminI18n()
  const keysRef = useRef<string[]>([])
  const nextKeyIdRef = useRef(0)

  while (keysRef.current.length < value.length) {
    keysRef.current.push(`item-${++nextKeyIdRef.current}`)
  }
  if (keysRef.current.length > value.length) {
    keysRef.current = keysRef.current.slice(0, value.length)
  }

  return (
    <CollapsibleGroup title={displayName} count={value.length} defaultOpen={isRoot}>
      <div className="flex flex-col gap-2">
        {value.map((item, i) => {
          const itemKey = keysRef.current[i]
          return (
            <CollapsibleGroup
              key={itemKey}
              nested
              title={`${i + 1}. ${item?.title || item?.name || item?.label || t('d4u.common.item')}`}
              actions={
                <>
                  <Button
                    type="button"
                    data-d4u-native="true"
                    variant="secondary"
                    size="small"
                    disabled={!i}
                    onClick={() => {
                      if (i > 0 && i < keysRef.current.length) {
                        ;[keysRef.current[i - 1], keysRef.current[i]] = [
                          keysRef.current[i],
                          keysRef.current[i - 1],
                        ]
                      }
                      apply(previous => {
                        if (!Array.isArray(previous) || i <= 0 || i >= previous.length) return previous
                        const next = [...previous]
                        ;[next[i - 1], next[i]] = [next[i], next[i - 1]]
                        return next
                      })
                    }}
                  >
                    <ArrowUpMini className="h-3.5 w-3.5" />
                    {t('d4u.common.moveUp')}
                  </Button>
                  <Button
                    type="button"
                    data-d4u-native="true"
                    variant="secondary"
                    size="small"
                    onClick={() => {
                      if (i >= 0 && i < keysRef.current.length) {
                        keysRef.current.splice(i, 1)
                      }
                      apply(previous => (Array.isArray(previous) ? previous.filter((_, j) => j !== i) : previous))
                    }}
                  >
                    <Trash className="h-3.5 w-3.5" />
                    {t('d4u.common.remove')}
                  </Button>
                </>
              }
            >
              <FieldsNode
                name="__root__"
                value={item}
                apply={itemUpdater =>
                  apply(previous =>
                    Array.isArray(previous)
                      ? previous.map((entry, j) => (j === i ? itemUpdater(entry) : entry))
                      : previous
                  )
                }
              />
            </CollapsibleGroup>
          )
        })}
        <div className="pt-1">
          <Button
            type="button"
            data-d4u-native="true"
            variant="secondary"
            size="small"
            onClick={() => {
              keysRef.current.push(`item-${++nextKeyIdRef.current}`)
              apply(previous => {
                const list = Array.isArray(previous) ? previous : []
                return [...list, list[0] ? JSON.parse(JSON.stringify(list[0])) : {}]
              })
            }}
          >
            <PlusMini className="h-3.5 w-3.5" />
            {t('d4u.common.addItem')}
          </Button>
        </div>
      </div>
    </CollapsibleGroup>
  )
}

function FieldsNode({ value, name, apply }: { value: any; name?: string; apply: ApplyFieldUpdate }) {
  const { t } = useAdminI18n()
  const isRoot = !name || name === '__root__'
  const displayName = isRoot
    ? t('d4u.common.content')
    : Object.prototype.hasOwnProperty.call(fieldLabels, name)
      ? t(fieldLabels[name])
      : label(name)

  if (Array.isArray(value)) {
    return <ArrayFieldsNode value={value} displayName={displayName} isRoot={isRoot} apply={apply} />
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([key]) => !key.startsWith('_'))
    const renderEntries = () => (
      <div className="flex flex-col">
        {entries.map(([key, v]) => (
          <FieldsNode
            key={key}
            name={key}
            value={v}
            apply={childUpdater =>
              apply(previous => {
                const base = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {}
                return { ...base, [key]: childUpdater(base[key]) }
              })
            }
          />
        ))}
      </div>
    )
    if (isRoot) return renderEntries()
    return (
      <CollapsibleGroup title={displayName} defaultOpen={false}>
        {renderEntries()}
      </CollapsibleGroup>
    )
  }

  if (typeof value === 'boolean') {
    return (
      <FieldRow title={displayName}>
        <div className="flex items-center gap-2.5 pt-1">
          <Switch
            checked={value}
            onCheckedChange={checked => apply(() => Boolean(checked))}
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
        <Textarea
          data-d4u-native="true"
          rows={4}
          value={value}
          onChange={e => {
            const next = e.target.value
            apply(() => next)
          }}
        />
      ) : (
        <Input
          data-d4u-native="true"
          type={typeof value === 'number' ? 'number' : 'text'}
          value={value ?? ''}
          onChange={e => {
            const next = typeof value === 'number' ? Number(e.target.value) : e.target.value
            apply(() => next)
          }}
        />
      )}
      {isMediaField && (
        <MediaUpload
          video={name.includes('video')}
          value={typeof value === 'string' ? value : ''}
          onChange={nextUrl => apply(() => nextUrl)}
          onClear={() => apply(() => '')}
        />
      )}
    </FieldRow>
  )
}

export function Fields({ value, onChange, onUpdate, name }: any) {
  const latestValueRef = useRef(value)
  latestValueRef.current = value
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onUpdateRef = useRef(onUpdate)
  onUpdateRef.current = onUpdate

  const rootApply = useCallback<ApplyFieldUpdate>(updater => {
    if (typeof onUpdateRef.current === 'function') {
      onUpdateRef.current(updater)
      return
    }
    const next = updater(latestValueRef.current)
    latestValueRef.current = next
    onChangeRef.current?.(next)
  }, [])

  return <FieldsNode value={value} name={name} apply={rootApply} />
}
