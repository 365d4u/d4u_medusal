import { assertCustomOrderDomainWebhookEvent, type CustomOrderDomainWebhookEvent, type CustomOrderWebhookEventType,
  type CustomOrderStageUnlockedEvent } from '../../shared/contracts'
import { domainStatus } from './queries'
import { newId, type CustomOrder } from './store'
import type { StageGateStatus } from '../../shared/customization-core'

type Payload<T> = Extract<CustomOrderDomainWebhookEvent, { event_type: T }>['payload']
export function domainEvent<T extends CustomOrderWebhookEventType>(o: CustomOrder, event_type: T, idempotency_key: string, payload: Payload<T>) {
  return assertCustomOrderDomainWebhookEvent({ event_type, idempotency_key, payload, event_id: newId('evt'), event_schema_version: '1.0',
    occurred_at: new Date().toISOString(), custom_order_id: o.id, custom_order_no: o.order_no, customer_email: o.customer_email })
}
export function stageEvent(o: CustomOrder, stage: StageGateStatus, paid: number,
  approval: Pick<CustomOrderStageUnlockedEvent['payload'], 'release_mode' | 'override_id' | 'approved_by_staff_id' | 'override_reason'>) {
  return domainEvent(o, 'custom_order.stage_unlocked', 'release:' + o.id + ':' + stage.stage_no, {
    unlocked_stage_no: stage.stage_no, unlocked_stage_code: stage.stage_code,
    new_order_status: domainStatus({ ...o, status: 'active', current_stage: stage.stage_no, stage_started: true }),
    threshold_cents: stage.unlock_threshold_cents, total_paid_cents: paid, ...approval })
}
