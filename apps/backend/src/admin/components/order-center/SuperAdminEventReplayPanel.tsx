import { useMemo, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Input,
  Label,
  Select,
  Text,
  Textarea,
  toast,
} from '@medusajs/ui'
import { ArrowPath, ShieldCheck } from '@medusajs/icons'
import { useAdminI18n } from '../../lib/admin-i18n'
import {
  MAX_REPLAY_WINDOW_MS,
  mapOrderCenterErrorMessage,
  orderCenterApi,
  sanitizeSingleLineText,
  validateReplayRequest,
  type OrderEventEnvironment,
  type OrderEventReplayReceipt,
  type OrderEventTarget,
} from '../../lib/order-center-api'

function toDateTimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
}

function buildWindowPreset(hours: number): { from: string; to: string } {
  const now = new Date()
  const start = new Date(now.getTime() - hours * 3600 * 1000)
  return {
    from: toDateTimeLocalValue(start),
    to: toDateTimeLocalValue(now),
  }
}

export function SuperAdminEventReplayPanel({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  return isSuperAdmin === true ? <ReplayForm /> : null
}

function ReplayForm() {
  const { t, locale } = useAdminI18n()
  const initialWindow = useMemo(() => buildWindowPreset(6), [])
  const [environment, setEnvironment] = useState<OrderEventEnvironment>('production')
  const [target, setTarget] = useState<OrderEventTarget>('webhook')
  const [eventId, setEventId] = useState('')
  const [fromValue, setFromValue] = useState(initialWindow.from)
  const [toValue, setToValue] = useState(initialWindow.to)
  const [reason, setReason] = useState('')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<OrderEventReplayReceipt | null>(null)

  const windowStatus = useMemo(() => {
    const start = Date.parse(fromValue)
    const end = Date.parse(toValue)
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return { valid: false, label: t('d4u.orderCenter.replay.windowInvalid') }
    }
    const diff = end - start
    if (diff <= 0) {
      return { valid: false, label: t('d4u.orderCenter.replay.windowEndBeforeStart') }
    }
    const hours = diff / 3_600_000
    if (diff > MAX_REPLAY_WINDOW_MS) {
      return {
        valid: false,
        label: t('d4u.orderCenter.replay.windowExceeds', { hours: hours.toFixed(1) }),
      }
    }
    return {
      valid: true,
      label: t('d4u.orderCenter.replay.windowValid', { hours: hours.toFixed(1) }),
    }
  }, [fromValue, toValue, t])

  const applyPreset = (hours: number) => {
    const next = buildWindowPreset(hours)
    setFromValue(next.from)
    setToValue(next.to)
    setError(null)
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setReceipt(null)

    const validation = validateReplayRequest(
      {
        environment,
        event_id: eventId,
        target,
        from: fromValue,
        to: toValue,
        reason: sanitizeSingleLineText(reason),
      },
      locale
    )

    if (!validation.ok) {
      setError(validation.error)
      return
    }

    setSubmitting(true)
    try {
      const result = await orderCenterApi.replayOrderEvent(validation.payload)
      setReceipt(result)
      toast.success(t('d4u.orderCenter.replay.acceptedToast', { id: result.replay_id }))
    } catch (err) {
      setError(mapOrderCenterErrorMessage(err, t('d4u.orderCenter.errors.replayFailed'), locale))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Container className="space-y-4 border-amber-200/80 bg-ui-bg-base p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
              {t('d4u.orderCenter.replay.title')}
            </Heading>
            <Badge color="purple" size="2xsmall">
              <ShieldCheck className="mr-1 h-3 w-3" />
              {t('d4u.orderCenter.replay.superAdminOnly')}
            </Badge>
            <Badge color="grey" size="2xsmall">
              POST /admin/order-center/events/replay
            </Badge>
          </div>
          <Text size="small" className="mt-1 text-ui-fg-subtle">
            {t('d4u.orderCenter.replay.subtitle')}
          </Text>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="small" variant="secondary" onClick={() => applyPreset(1)}>
            {t('d4u.orderCenter.replay.preset1h')}
          </Button>
          <Button type="button" size="small" variant="secondary" onClick={() => applyPreset(6)}>
            {t('d4u.orderCenter.replay.preset6h')}
          </Button>
          <Button type="button" size="small" variant="secondary" onClick={() => applyPreset(24)}>
            {t('d4u.orderCenter.replay.preset24h')}
          </Button>
        </div>
      </div>

      <Alert variant="warning">{t('d4u.orderCenter.replay.warning')}</Alert>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="oc-replay-env">{t('d4u.orderCenter.replay.envLabel')}</Label>
            <Select
              key={'environment-' + locale}
              value={environment}
              onValueChange={value => setEnvironment(value as OrderEventEnvironment)}
            >
              <Select.Trigger id="oc-replay-env">
                <Select.Value placeholder={t('d4u.orderCenter.replay.envPlaceholder')} />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="production">{t('d4u.orderCenter.replay.envProd')}</Select.Item>
                <Select.Item value="test">{t('d4u.orderCenter.replay.envTest')}</Select.Item>
              </Select.Content>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="oc-replay-target">{t('d4u.orderCenter.replay.targetLabel')}</Label>
            <Select
              key={'target-' + locale}
              value={target}
              onValueChange={value => setTarget(value as OrderEventTarget)}
            >
              <Select.Trigger id="oc-replay-target">
                <Select.Value placeholder={t('d4u.orderCenter.replay.targetPlaceholder')} />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="webhook">webhook</Select.Item>
                <Select.Item value="amqp">amqp</Select.Item>
              </Select.Content>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="oc-replay-event-id">{t('d4u.orderCenter.replay.eventIdLabel')}</Label>
            <Input
              id="oc-replay-event-id"
              placeholder={t('d4u.orderCenter.replay.eventIdPlaceholder')}
              value={eventId}
              onPaste={e => {
                const raw = e.clipboardData.getData('text')
                if (/[\r\n]/.test(raw)) {
                  e.preventDefault()
                  setEventId('')
                  setError(t('d4u.orderCenter.replay.eventIdNewlineError'))
                }
              }}
              onChange={e => setEventId(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="oc-replay-from">{t('d4u.orderCenter.replay.fromLabel')}</Label>
            <Input
              id="oc-replay-from"
              type="datetime-local"
              value={fromValue}
              onChange={e => setFromValue(e.target.value)}
              required
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="oc-replay-to">{t('d4u.orderCenter.replay.toLabel')}</Label>
              <Badge color={windowStatus.valid ? 'green' : 'red'} size="2xsmall">
                {windowStatus.label}
              </Badge>
            </div>
            <Input
              id="oc-replay-to"
              type="datetime-local"
              value={toValue}
              onChange={e => setToValue(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="oc-replay-reason">{t('d4u.orderCenter.replay.reasonLabel')}</Label>
            <Text size="xsmall" className="text-ui-fg-muted tabular-nums">
              {reason.trim().length} / 500
            </Text>
          </div>
          <Textarea
            id="oc-replay-reason"
            rows={2}
            placeholder={t('d4u.orderCenter.replay.reasonPlaceholder')}
            value={reason}
            onChange={e => setReason(e.target.value)}
            required
          />
        </div>

        {error && <Alert variant="error">{error}</Alert>}

        {receipt && (
          <Alert variant="success">
            <div className="space-y-1 text-xs">
              <div className="font-semibold">{t('d4u.orderCenter.replay.acceptedTitle')}</div>
              <div className="font-mono">{t('d4u.orderCenter.replay.replayId', { id: receipt.replay_id })}</div>
              <div className="font-mono">
                {t('d4u.orderCenter.replay.eventInfo', { id: receipt.event_id, target: receipt.target })}
              </div>
            </div>
          </Alert>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="submit"
            size="small"
            disabled={submitting || !windowStatus.valid}
            isLoading={submitting}
          >
            <ArrowPath />
            {t('d4u.orderCenter.replay.submitButton')}
          </Button>
        </div>
      </form>
    </Container>
  )
}
