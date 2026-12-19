import { Check, Entity, Index, PrimaryKey, Property } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_customer_auth_otp' })
@Index({ name: 'idx_customer_otp_lookup', expression: 'CREATE INDEX idx_customer_otp_lookup ON d4u_customer_auth_otp (email_normalized, purpose, created_at DESC)' })
@Check({ name: 'chk_customer_otp_purpose', expression: "purpose IN ('login','password_reset','set_password')" })
export default class AuthOtp {
  @PrimaryKey({ columnType: 'text' })
  id!: string

  @Property({ columnType: 'text' })
  email_normalized!: string

  @Property({ columnType: 'text' })
  purpose!: string

  @Property({ columnType: 'text' })
  code_hash!: string

  @Property({ columnType: 'integer', defaultRaw: "0" })
  attempt_count!: number

  @Property({ columnType: 'integer', defaultRaw: "5" })
  max_attempts!: number

  @Property({ columnType: 'timestamptz' })
  expires_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  consumed_at!: Date | null

  @Property({ columnType: 'text', nullable: true })
  request_ip_hash!: string | null

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  created_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  deleted_at!: Date | null
}
