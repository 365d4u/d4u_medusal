import { useState } from 'react'
import { Alert, Badge, Button, Drawer, Text, toast } from '@medusajs/ui'
import { Check, ChevronDown, ChevronRight, LockClosedSolid, SquareTwoStack } from '@medusajs/icons'
import { useAdminI18n } from '../../lib/admin-i18n'
import {
  TRACKING_ENTITY_COLOR,
  collectClickIds,
  copyToClipboard,
  formatJsonPretty,
  formatTrackingDateTime,
  getAttributionProtectionKind,
  getTrackingEntityLabel,
  touchEntries,
} from '../../lib/tracking-api'
import type {
  AttributionTouch,
  TrackingAttributionRecord,
} from '../../../shared/contracts/tracking'

interface TrackingAttributionDrawerProps {
  record: TrackingAttributionRecord | null
  onClose: () => void
}

function TouchCard({
  title,
  touch,
  emptyLabel,
  testId,
}: {
  title: string
  touch: AttributionTouch | null
  emptyLabel: string
  testId: string
}) {
  const { t } = useAdminI18n()
  const [showRaw, setShowRaw] = useState(false)
  const [copied, setCopied] = useState(false)
  const entries = touchEntries(touch)
  const pretty = formatJsonPretty(touch ?? {})

  const handleCopy = async () => {
    const ok = await copyToClipboard(pretty)
    if (ok) {
      setCopied(true)
      toast.success(t('d4u.common.copied'))
      setTimeout(() => setCopied(false), 1500)
    } else {
      toast.error(t('d4u.tracking.toasts.copyFailed'))
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-ui-border-base bg-ui-bg-base p-4" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="small" weight="plus" className="text-ui-fg-base">
          {title}
        </Text>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="small"
            variant="transparent"
            onClick={() => setShowRaw(prev => !prev)}
          >
            {showRaw ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            {t('d4u.tracking.attributionDrawer.rawJsonToggle')}
          </Button>
          <Button type="button" size="small" variant="transparent" onClick={() => void handleCopy()}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <SquareTwoStack className="h-3.5 w-3.5" />}
            {copied ? t('d4u.common.copied') : t('d4u.common.copy')}
          </Button>
        </div>
      </div>

      {entries.length === 0 ? (
        <Text size="xsmall" className="text-ui-fg-muted">
          {emptyLabel}
        </Text>
      ) : (
        <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
          {entries.map(([key, value]) => (
            <div key={key} className="rounded-md bg-ui-bg-subtle/50 px-2.5 py-1.5">
              <div className="text-[11px] text-ui-fg-subtle">{key}</div>
              <div className="mt-0.5 break-all font-mono text-ui-fg-base">{value}</div>
            </div>
          ))}
        </div>
      )}

      {showRaw && (
        <pre className="max-h-64 overflow-auto rounded-md border border-ui-border-base bg-ui-bg-subtle/40 p-3 font-mono text-[11px] leading-relaxed text-ui-fg-base">
          {pretty}
        </pre>
      )}
    </div>
  )
}

export function TrackingAttributionDrawer({
  record,
  onClose,
}: TrackingAttributionDrawerProps) {
  const { t, locale } = useAdminI18n()

  const clickIds = record ? collectClickIds(record) : []
  const protectionKind = record ? getAttributionProtectionKind(record) : 'unlocked'

  const copyField = async (value: string) => {
    const ok = await copyToClipboard(value)
    if (ok) {
      toast.success(t('d4u.common.copied'))
    } else {
      toast.error(t('d4u.tracking.toasts.copyFailed'))
    }
  }

  return (
    <Drawer
      open={Boolean(record)}
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <Drawer.Content className="w-full max-w-3xl" data-testid="tracking-attribution-drawer">
        <Drawer.Header className="border-b border-ui-border-base">
          <div className="flex w-full flex-wrap items-start justify-between gap-2 pr-6">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Drawer.Title className="text-base font-semibold text-ui-fg-base">
                  {t('d4u.tracking.attributionDrawer.title')}
                </Drawer.Title>
                {record && (
                  <>
                    <Badge color={TRACKING_ENTITY_COLOR[record.entity_type]} size="2xsmall">
                      {getTrackingEntityLabel(record.entity_type, locale)}
                    </Badge>
                    <Badge
                      color={
                        protectionKind === 'crm_locked'
                          ? 'purple'
                          : protectionKind === 'unlocked'
                            ? 'grey'
                            : 'blue'
                      }
                      size="2xsmall"
                      data-testid="tracking-attr-drawer-lock-badge"
                    >
                      {protectionKind !== 'unlocked' && (
                        <LockClosedSolid className="mr-1 h-3 w-3" />
                      )}
                      {protectionKind === 'crm_locked'
                        ? t('d4u.tracking.attributions.crmLockedBadge')
                        : protectionKind === 'session_first_touch_locked'
                          ? t('d4u.tracking.attributions.sessionFirstTouchLockedBadge')
                          : protectionKind === 'source_locked'
                            ? t('d4u.tracking.attributions.sourceLockedBadge')
                            : t('d4u.tracking.attributions.unlockedBadge')}
                    </Badge>
                  </>
                )}
              </div>
              {record && (
                <div className="flex items-center gap-1.5 text-xs text-ui-fg-subtle">
                  <span className="break-all font-mono">{record.entity_id}</span>
                  <Button
                    type="button"
                    size="small"
                    variant="transparent"
                    onClick={() => void copyField(record.entity_id)}
                  >
                    <SquareTwoStack className="h-3.5 w-3.5" />
                    {t('d4u.common.copy')}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </Drawer.Header>

        <Drawer.Body className="space-y-5 overflow-y-auto p-5">
          {record && (
            <>
              {protectionKind === 'crm_locked' && (
                <Alert variant="info" data-testid="tracking-attr-drawer-lock-notice">
                  <Text size="xsmall">{t('d4u.tracking.attributionDrawer.crmLockedNotice')}</Text>
                </Alert>
              )}
              {protectionKind === 'source_locked' && (
                <Alert variant="info" data-testid="tracking-attr-drawer-lock-notice">
                  <Text size="xsmall">{t('d4u.tracking.attributionDrawer.sourceLockedNotice')}</Text>
                </Alert>
              )}
              {protectionKind === 'session_first_touch_locked' && (
                <Alert variant="info" data-testid="tracking-attr-drawer-lock-notice">
                  <Text size="xsmall">
                    {t('d4u.tracking.attributionDrawer.sessionFirstTouchLockedNotice')}
                  </Text>
                </Alert>
              )}

              {/* Identity & Hierarchy Summary */}
              <section className="space-y-2">
                <Text size="small" weight="plus" className="text-ui-fg-base">
                  {t('d4u.tracking.attributionDrawer.identityHeading')}
                </Text>
                <div className="grid grid-cols-1 gap-3 rounded-lg border border-ui-border-base bg-ui-bg-subtle/30 p-4 text-xs sm:grid-cols-2">
                  <div>
                    <div className="text-ui-fg-subtle">{t('d4u.tracking.attributionDrawer.fields.recordId')}</div>
                    <div className="mt-0.5 break-all font-mono text-ui-fg-base">{record.id}</div>
                  </div>
                  <div>
                    <div className="text-ui-fg-subtle">{t('d4u.tracking.attributionDrawer.fields.customerId')}</div>
                    <div className="mt-0.5 break-all font-mono text-ui-fg-base">
                      {record.customer_id || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-ui-fg-subtle">{t('d4u.tracking.attributionDrawer.fields.anonymousId')}</div>
                    <div className="mt-0.5 break-all font-mono text-ui-fg-base">
                      {record.anonymous_id || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-ui-fg-subtle">{t('d4u.tracking.attributionDrawer.fields.crmContactId')}</div>
                    <div className="mt-0.5 break-all font-mono text-ui-fg-base">
                      {record.crm_contact_id || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-ui-fg-subtle">
                      {t('d4u.tracking.attributionDrawer.fields.zernioVisitorId')}
                    </div>
                    <div className="mt-0.5 break-all font-mono text-ui-fg-base">
                      {record.zernio_visitor_id || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-ui-fg-subtle">{t('d4u.tracking.attributionDrawer.fields.timestamps')}</div>
                    <div className="mt-0.5 text-ui-fg-base tabular-nums">
                      {formatTrackingDateTime(record.created_at, locale)} /{' '}
                      {formatTrackingDateTime(record.updated_at, locale)}
                    </div>
                  </div>
                </div>
              </section>

              {/* Click IDs & Browser Cookies */}
              <section className="space-y-2">
                <Text size="small" weight="plus" className="text-ui-fg-base">
                  {t('d4u.tracking.attributionDrawer.clickIdsHeading')}
                </Text>
                {clickIds.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-ui-border-base px-4 py-3 text-xs text-ui-fg-muted">
                    {t('d4u.tracking.attributionDrawer.noClickIds')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {clickIds.map(item => (
                      <div
                        key={item.key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-ui-border-base bg-ui-bg-subtle/30 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <Badge color="blue" size="2xsmall" className="mr-2 font-mono">
                            {item.key}
                          </Badge>
                          <span className="break-all font-mono text-ui-fg-base">{item.value}</span>
                        </div>
                        <Button
                          type="button"
                          size="small"
                          variant="transparent"
                          onClick={() => void copyField(item.value)}
                        >
                          <SquareTwoStack className="h-3.5 w-3.5" />
                          {t('d4u.common.copy')}
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* First Touch & Last Touch JSON */}
              <TouchCard
                title={t('d4u.tracking.attributionDrawer.firstTouchTitle')}
                touch={record.first_touch_json}
                emptyLabel={t('d4u.tracking.attributionDrawer.emptyTouch')}
                testId="tracking-attribution-first-touch"
              />

              <TouchCard
                title={t('d4u.tracking.attributionDrawer.lastTouchTitle')}
                touch={record.last_touch_json}
                emptyLabel={t('d4u.tracking.attributionDrawer.emptyTouch')}
                testId="tracking-attribution-last-touch"
              />
            </>
          )}
        </Drawer.Body>
      </Drawer.Content>
    </Drawer>
  )
}
