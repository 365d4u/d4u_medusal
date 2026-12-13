import { Entity, Index, PrimaryKey, Property, Unique } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_storefront_checkout_attempt' })
@Unique({ name: 'uq_checkout_attempt_attempt_ref', properties: ['attempt_ref'] })
@Unique({ name: 'uq_checkout_attempt_cart_id_idempotency_key', properties: ['cart_id', 'idempotency_key'] })
@Index({ name: 'idx_checkout_attempt_cart_id_state', properties: ['cart_id', 'state'] })
@Index({ name: 'idx_checkout_attempt_payment_session_id', properties: ['payment_session_id'] })
@Index({ name: 'idx_checkout_recovery', expression: "CREATE INDEX idx_checkout_recovery ON d4u_storefront_checkout_attempt (next_recovery_at NULLS FIRST,id) WHERE state='captured_order_pending' AND recovery_status='pending' AND deleted_at IS NULL AND order_id IS NULL" })
@Index({ name: 'idx_checkout_expiry', expression: "CREATE INDEX idx_checkout_expiry ON d4u_storefront_checkout_attempt (expires_at,id) WHERE state IN ('initiating','awaiting_provider','verifying') AND deleted_at IS NULL" })
export default class CheckoutAttempt {
  @PrimaryKey({ columnType: 'text' })
  id!: string

  @Property({ columnType: 'text' })
  attempt_ref!: string

  @Property({ columnType: 'text' })
  capability_hash!: string

  @Property({ columnType: 'text' })
  idempotency_key!: string

  @Property({ columnType: 'text' })
  fingerprint_hash!: string

  @Property({ columnType: 'jsonb', defaultRaw: "'[]'::jsonb" })
  idempotency_aliases!: string[]

  @Property({ columnType: 'text' })
  cart_id!: string

  @Property({ columnType: 'text' })
  cart_revision!: string

  @Property({ columnType: 'text', nullable: true })
  customer_id!: string | null

  @Property({ columnType: 'text' })
  provider_id!: string

  @Property({ columnType: 'text' })
  return_profile!: string

  @Property({ columnType: 'text', nullable: true })
  payment_collection_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  payment_session_id!: string | null

  @Property({ columnType: 'text' })
  amount_major!: string

  @Property({ columnType: 'text' })
  currency_code!: string

  @Property({ columnType: 'text' })
  state!: string

  @Property({ columnType: 'text', nullable: true })
  order_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  failure_code!: string | null

  @Property({ columnType: 'text', nullable: true })
  action_ciphertext!: string | null

  @Property({ columnType: 'jsonb', nullable: true })
  gateway_binding!: Record<string,unknown> | null

  @Property({ columnType: 'text', nullable: true })
  recovery_lease_token!: string | null

  @Property({ columnType: 'timestamptz', nullable: true })
  recovery_lease_until!: Date | null

  @Property({ columnType: 'integer', default: 0 })
  recovery_attempts!: number

  @Property({ columnType: 'timestamptz', nullable: true })
  next_recovery_at!: Date | null

  @Property({ columnType: 'text', default: 'pending' })
  recovery_status!: string

  @Property({ columnType: 'timestamptz' })
  expires_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: 'now()' })
  created_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: 'now()' })
  updated_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  deleted_at!: Date | null
}
