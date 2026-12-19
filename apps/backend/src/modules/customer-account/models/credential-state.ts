import { Check, Entity, PrimaryKey, Property } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_customer_credential_state' })
@Check({ name: 'chk_customer_password_source', expression: "password_verified_source IN ('none','account_verified','wp_imported')" })
export default class CredentialState {
  @PrimaryKey({ columnType: 'text' })
  customer_id!: string

  @Property({ columnType: 'text', defaultRaw: "'none'" })
  password_verified_source!: string

  @Property({ columnType: 'timestamptz', nullable: true })
  password_verified_at!: Date | null

  @Property({ columnType: 'timestamptz', nullable: true })
  wp_password_retired_at!: Date | null

  @Property({ columnType: 'integer', defaultRaw: "1" })
  session_version!: number

  @Property({ columnType: 'timestamptz', nullable: true })
  tokens_revoked_before!: Date | null

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  created_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  updated_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  deleted_at!: Date | null
}
