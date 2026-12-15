import { Check, Entity, Index, PrimaryKey, Property, Unique } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_tracking_outbox_event' })
@Check({ name: 'chk_tracking_outbox_event_source', expression: "source IN ('web','app','server')" })
@Check({ name: 'chk_tracking_outbox_event_status', expression: "status IN ('pending','sent','failed','partial_failed','skipped_dry_run')" })
@Check({ name: 'chk_tracking_outbox_event_value', expression: "value_cents >= 0 AND value_cents <= 9007199254740991" })
@Unique({ name: 'idx_tracking_outbox_event_event_id', properties: ['event_id'] })
@Index({ name: 'idx_tracking_outbox_event_status_next_retry_at', properties: ['status','next_retry_at'] })
@Index({ name: 'idx_tracking_outbox_event_entity_id', properties: ['entity_id'] })
@Index({ name: 'idx_tracking_outbox_event_event_name', properties: ['event_name'] })
@Index({ name: 'idx_tracking_outbox_event_created_at', properties: ['created_at'] })
export default class TrackingOutboxEvent {
  @PrimaryKey({ columnType: 'text' })
  id!: string

  @Property({ columnType: 'text' })
  event_id!: string

  @Property({ columnType: 'text' })
  event_name!: string

  @Property({ columnType: 'text' })
  source!: string

  @Property({ columnType: 'text' })
  entity_type!: string

  @Property({ columnType: 'text' })
  entity_id!: string

  @Property({ columnType: 'text', nullable: true })
  customer_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  order_type!: string | null

  @Property({ columnType: 'text', nullable: true })
  payment_stage!: string | null

  @Property({ columnType: 'text', nullable: true })
  currency!: string | null

  @Property({ columnType: 'bigint', nullable: true })
  value_cents!: string | null

  @Property({ columnType: 'jsonb' })
  payload_json!: Record<string,unknown>

  @Property({ columnType: 'text', defaultRaw: "'pending'" })
  status!: string

  @Property({ columnType: 'integer', defaultRaw: "0" })
  retry_count!: number

  @Property({ columnType: 'integer', defaultRaw: "6" })
  max_retries!: number

  @Property({ columnType: 'timestamptz', nullable: true, defaultRaw: "now()" })
  next_retry_at!: Date | null

  @Property({ columnType: 'text', nullable: true })
  last_error!: string | null

  @Property({ columnType: 'timestamptz', nullable: true })
  dispatched_at!: Date | null

  @Property({ columnType: 'text', nullable: true })
  lease_token!: string | null

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  created_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  updated_at!: Date
}
