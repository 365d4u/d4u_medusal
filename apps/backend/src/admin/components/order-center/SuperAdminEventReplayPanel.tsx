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
      return { valid: false, label: '请输入有效的起止时间' }
    }
    const diff = end - start
    if (diff <= 0) {
      return { valid: false, label: '结束时间必须晚于开始时间' }
    }
    const hours = diff / 3_600_000
    if (diff > MAX_REPLAY_WINDOW_MS) {
      return {
        valid: false,
        label: `当前时间窗 ${hours.toFixed(1)}h，超出 24h 上限`,
      }
    }
    return {
      valid: true,
      label: `当前时间窗 ${hours.toFixed(1)}h（符合 ≤ 24h 约束）`,
    }
  }, [fromValue, toValue])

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

    const validation = validateReplayRequest({
      environment,
      event_id: eventId,
      target,
      from: fromValue,
      to: toValue,
      reason: sanitizeSingleLineText(reason),
    })

    if (!validation.ok) {
      setError(validation.error)
      return
    }

    setSubmitting(true)
    try {
      const result = await orderCenterApi.replayOrderEvent(validation.payload)
      setReceipt(result)
      toast.success(`受控重放已受理：${result.replay_id}`)
    } catch (err) {
      setError(mapOrderCenterErrorMessage(err, '事件受控重放提交失败'))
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
              超管专属 · 单事件受控重放
            </Heading>
            <Badge color="purple" size="2xsmall">
              <ShieldCheck className="mr-1 h-3 w-3" />
              Super Admin Only
            </Badge>
            <Badge color="grey" size="2xsmall">
              POST /admin/order-center/events/replay
            </Badge>
          </div>
          <Text size="small" className="mt-1 text-ui-fg-subtle">
            仅限对已处于 held / dead_letter 状态的单条出站事件执行单一目标、有界时间窗（≤ 24 小时）审计重放；系统严禁全量重发。
          </Text>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="small" variant="secondary" onClick={() => applyPreset(1)}>
            近 1 小时
          </Button>
          <Button type="button" size="small" variant="secondary" onClick={() => applyPreset(6)}>
            近 6 小时
          </Button>
          <Button type="button" size="small" variant="secondary" onClick={() => applyPreset(24)}>
            近 24 小时
          </Button>
        </div>
      </div>

      <Alert variant="warning">
        操作前须知：若目标记录为 DELIVERY_OUTCOME_UNKNOWN，请务必先按 event_id 向目标消费方核对回执，确认未受理后再填写审计原因提交；标记为 UNKNOWN_OCCURRENCE 的事件禁止直接重放。
      </Alert>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="oc-replay-env">目标环境 (environment)</Label>
            <Select
              value={environment}
              onValueChange={value => setEnvironment(value as OrderEventEnvironment)}
            >
              <Select.Trigger id="oc-replay-env">
                <Select.Value placeholder="选择环境" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="production">production（生产环境）</Select.Item>
                <Select.Item value="test">test（测试环境）</Select.Item>
              </Select.Content>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="oc-replay-target">投递目标 (target)</Label>
            <Select
              value={target}
              onValueChange={value => setTarget(value as OrderEventTarget)}
            >
              <Select.Trigger id="oc-replay-target">
                <Select.Value placeholder="选择通道" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="webhook">webhook</Select.Item>
                <Select.Item value="amqp">amqp</Select.Item>
              </Select.Content>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="oc-replay-event-id">事件 ID (event_id)</Label>
            <Input
              id="oc-replay-event-id"
              placeholder="例如：order-v1:production:order_01...:fully_paid:1"
              value={eventId}
              onPaste={e => {
                const raw = e.clipboardData.getData('text')
                if (/[\r\n]/.test(raw)) {
                  e.preventDefault()
                  setEventId('')
                  setError('请粘贴单一事件 ID，不能包含换行。')
                }
              }}
              onChange={e => setEventId(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="oc-replay-from">窗口起点 (from)</Label>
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
              <Label htmlFor="oc-replay-to">窗口终点 (to)</Label>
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
            <Label htmlFor="oc-replay-reason">审计原因 (reason，必填，≤ 500 字)</Label>
            <Text size="xsmall" className="text-ui-fg-muted tabular-nums">
              {reason.trim().length} / 500
            </Text>
          </div>
          <Textarea
            id="oc-replay-reason"
            rows={2}
            placeholder="请记录核对回执结果与本次单事件重放原因（将写入 d4u_order_replay 审计表）"
            value={reason}
            onChange={e => setReason(e.target.value)}
            required
          />
        </div>

        {error && <Alert variant="error">{error}</Alert>}

        {receipt && (
          <Alert variant="success">
            <div className="space-y-1 text-xs">
              <div className="font-semibold">单事件受控重放已受理（HTTP 202）</div>
              <div className="font-mono">replay_id: {receipt.replay_id}</div>
              <div className="font-mono">
                event_id: {receipt.event_id} · target: {receipt.target}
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
            提交单事件审计重放
          </Button>
        </div>
      </form>
    </Container>
  )
}
