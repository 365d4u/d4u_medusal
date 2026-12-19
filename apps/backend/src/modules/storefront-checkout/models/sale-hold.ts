import { Check, Entity, Index, PrimaryKey, Property, Unique } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_catalog_sale_hold' })
@Unique({ name: 'uq_sale_hold_attempt_id_variant_id', properties: ['attempt_id', 'variant_id'] })
@Index({ name: 'idx_sale_hold_product_id_status_expires_at', properties: ['product_id', 'status', 'expires_at'] })
@Check({ name: 'chk_sale_hold_status', expression: "status IN ('held','converted','released','expired')" })
@Index({ name: 'idx_hold_expiry', expression: "CREATE INDEX idx_hold_expiry ON d4u_catalog_sale_hold (expires_at,id) WHERE status='held' AND deleted_at IS NULL" })
export default class SaleHold {
  @PrimaryKey({ columnType: 'text' })
  id!: string

  @Property({ columnType: 'text' })
  product_id!: string

  @Property({ columnType: 'text' })
  variant_id!: string

  @Property({ columnType: 'text' })
  sale_version!: string

  @Property({ columnType: 'text' })
  cart_id!: string

  @Property({ columnType: 'text' })
  attempt_id!: string

  @Property({ columnType: 'integer' })
  quantity!: number

  @Property({ columnType: 'text' })
  status!: string

  @Property({ columnType: 'timestamptz' })
  expires_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: 'now()' })
  created_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: 'now()' })
  updated_at!: Date

  @Property({ columnType: 'timestamptz', nullable: true })
  deleted_at!: Date | null
}
