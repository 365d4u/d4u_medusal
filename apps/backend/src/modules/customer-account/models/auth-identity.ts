import { Check, Entity, Index, PrimaryKey, Property } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_customer_auth_identity' })
@Index({ name: 'idx_customer_identity_subject', expression: 'CREATE UNIQUE INDEX idx_customer_identity_subject ON d4u_customer_auth_identity (provider, provider_subject) WHERE deleted_at IS NULL' })
@Index({ name: 'idx_customer_identity_owner', properties: ['customer_id'] })
@Check({ name: 'chk_customer_identity_provider', expression: "provider IN ('google','apple')" })
export default class AuthIdentity {
  @PrimaryKey({ columnType: 'text' })
  id!: string

  @Property({ columnType: 'text' })
  customer_id!: string

  @Property({ columnType: 'text' })
  provider!: string

  @Property({ columnType: 'text' })
  provider_subject!: string

  @Property({ columnType: 'text' })
  email_normalized!: string

  @Property({ columnType: 'boolean', defaultRaw: "true" })
  email_verified!: boolean

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  linked_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  updated_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  created_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  deleted_at!: Date | null
}
