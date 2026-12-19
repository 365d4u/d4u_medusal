import { Entity, Index, PrimaryKey, Property } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_customer_refresh_session' })
@Index({ name: 'idx_customer_refresh_hash', expression: 'CREATE UNIQUE INDEX idx_customer_refresh_hash ON d4u_customer_refresh_session (token_hash)' })
@Index({ name: 'idx_customer_refresh_owner', properties: ['customer_id', 'revoked_at'] })
@Index({ name: 'idx_customer_refresh_receipt_due', expression: 'CREATE INDEX idx_customer_refresh_receipt_due ON d4u_customer_refresh_session (rotation_grace_until) WHERE rotation_grace_until IS NOT NULL' })
@Index({ name: 'idx_customer_refresh_family', properties: ['family_id'] })
export default class RefreshSession {
  @PrimaryKey({ columnType: 'text' })
  id!: string

  @Property({ columnType: 'text' })
  customer_id!: string

  @Property({ columnType: 'text' })
  family_id!: string

  @Property({ columnType: 'text' })
  token_hash!: string

  @Property({ columnType: 'timestamptz', nullable: true })
  rotated_at!: Date | null

  @Property({ columnType: 'timestamptz', nullable: true })
  revoked_at!: Date | null

  @Property({ columnType: 'text', nullable: true })
  revoke_reason!: string | null

  @Property({ columnType: 'text', nullable: true })
  device_label!: string | null

  @Property({ columnType: 'timestamptz', defaultRaw: "now() + interval '30 days'" })
  expires_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  last_used_at!: Date | null

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  created_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  deleted_at!: Date | null

  @Property({ columnType: 'text', nullable: true })
  device_id_hash!: string | null

  @Property({ columnType: 'text', nullable: true })
  rotation_receipt_ciphertext!: string | null

  @Property({ columnType: 'timestamptz', nullable: true })
  rotation_grace_until!: Date | null
}
