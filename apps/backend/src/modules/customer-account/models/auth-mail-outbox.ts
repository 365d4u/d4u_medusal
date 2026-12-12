import { Check, Entity, Index, PrimaryKey, Property } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_customer_auth_mail_outbox' })
@Index({ name: 'idx_customer_mail_due', properties: ['status', 'next_retry_at'] })
@Index({ name: 'idx_customer_mail_expiry', properties: ['expires_at'] })
@Check({ name: 'chk_customer_mail_purpose', expression: "purpose IN ('login','password_reset','set_password')" })
@Check({ name: 'chk_customer_mail_status', expression: "status IN ('pending','sending','sent','failed','expired','skipped')" })
export default class AuthMailOutbox {
  @PrimaryKey({ columnType: 'text' })
  id!: string

  @Property({ columnType: 'text' })
  purpose!: string

  @Property({ columnType: 'text' })
  email_normalized!: string

  @Property({ columnType: 'text', nullable: true })
  payload_ciphertext!: string | null

  @Property({ columnType: 'text', defaultRaw: "'pending'" })
  status!: string

  @Property({ columnType: 'integer', defaultRaw: "0" })
  attempts!: number

  @Property({ columnType: 'integer', defaultRaw: "3" })
  max_attempts!: number

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  next_retry_at!: Date

  @Property({ columnType: 'timestamptz' })
  expires_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  sent_at!: Date | null

  @Property({ columnType: 'text', nullable: true })
  last_error_code!: string | null

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  created_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  updated_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  deleted_at!: Date | null
}
