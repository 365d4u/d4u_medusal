import { Entity, Index, PrimaryKey, Property } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_customer_google_challenge' })
@Index({ name: 'idx_customer_google_expiry', properties: ['expires_at'] })
export default class GoogleChallenge {
  @PrimaryKey({ columnType: 'text' })
  token_hash!: string

  @Property({ columnType: 'text' })
  nonce_hash!: string

  @Property({ columnType: 'text', nullable: true })
  pending_id_token_hash!: string | null

  @Property({ columnType: 'timestamptz' })
  expires_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  consumed_at!: Date | null
}
