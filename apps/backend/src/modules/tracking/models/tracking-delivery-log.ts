import { Check, Entity, Index, PrimaryKey, Property } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_tracking_delivery_log' })
@Check({ name: 'chk_tracking_delivery_log_mode', expression: "mode IN ('dry_run','test','production')" })
@Check({ name: 'chk_tracking_delivery_log_status', expression: "status IN ('sent','failed','partial_failed','skipped_dry_run','not_supported_by_platform')" })
@Index({ name: 'idx_tracking_delivery_log_outbox_event_id_created_at', properties: ['outbox_event_id','created_at'] })
@Index({ name: 'idx_tracking_delivery_log_event_id', properties: ['event_id'] })
@Index({ name: 'idx_tracking_delivery_log_created_at', properties: ['created_at'] })
export default class TrackingDeliveryLog {
  @PrimaryKey({ columnType: 'text' })
  id!: string

  @Property({ columnType: 'text' })
  outbox_event_id!: string

  @Property({ columnType: 'text' })
  event_id!: string

  @Property({ columnType: 'text' })
  adapter!: string

  @Property({ columnType: 'text' })
  mode!: string

  @Property({ columnType: 'text' })
  status!: string

  @Property({ columnType: 'integer', nullable: true })
  http_status!: number | null

  @Property({ columnType: 'jsonb' })
  request_summary_json!: Record<string,unknown>

  @Property({ columnType: 'jsonb' })
  response_summary_json!: Record<string,unknown>

  @Property({ columnType: 'text', nullable: true })
  error_message!: string | null

  @Property({ columnType: 'integer' })
  duration_ms!: number

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  created_at!: Date
}
