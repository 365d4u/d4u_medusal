import { Check, Entity, Index, PrimaryKey, Property, Unique } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName: 'd4u_attribution_record' })
@Check({ name: 'chk_attribution_record_entity_type', expression: "entity_type IN ('cart','order','custom_order','invoice','customer','session')" })
@Unique({ name: 'idx_attribution_record_entity_type_entity_id', properties: ['entity_type','entity_id'] })
@Index({ name: 'idx_attribution_record_anonymous_id', properties: ['anonymous_id'] })
@Index({ name: 'idx_attribution_record_customer_id', properties: ['customer_id'] })
@Index({ name: 'idx_attribution_record_first_utm_source', properties: ['first_utm_source'] })
@Index({ name: 'idx_attribution_record_first_utm_campaign', properties: ['first_utm_campaign'] })
@Index({ name: 'idx_attribution_record_first_ad_id', properties: ['first_ad_id'] })
@Index({ name: 'idx_attribution_record_last_utm_source', properties: ['last_utm_source'] })
@Index({ name: 'idx_attribution_record_last_utm_medium', properties: ['last_utm_medium'] })
@Index({ name: 'idx_attribution_record_last_utm_campaign', properties: ['last_utm_campaign'] })
@Index({ name: 'idx_attribution_record_last_ad_id', properties: ['last_ad_id'] })
@Index({ name: 'idx_attribution_record_last_adset_id', properties: ['last_adset_id'] })
@Index({ name: 'idx_attribution_record_last_campaign_id', properties: ['last_campaign_id'] })
@Index({ name: 'idx_attribution_record_fbclid', properties: ['fbclid'] })
@Index({ name: 'idx_attribution_record_gclid', properties: ['gclid'] })
@Index({ name: 'idx_attribution_record_ttclid', properties: ['ttclid'] })
@Index({ name: 'idx_attribution_record_fbp', properties: ['fbp'] })
@Index({ name: 'idx_attribution_record_fbc', properties: ['fbc'] })
@Index({ name: 'idx_attribution_record_epik', properties: ['epik'] })
@Index({ name: 'idx_attribution_record_platform', properties: ['platform'] })
@Index({ name: 'idx_attribution_record_ad_account_id', properties: ['ad_account_id'] })
@Index({ name: 'idx_attribution_record_ad_id', properties: ['ad_id'] })
export default class AttributionRecord {
  @PrimaryKey({ columnType: 'text' })
  id!: string

  @Property({ columnType: 'text' })
  entity_type!: string

  @Property({ columnType: 'text' })
  entity_id!: string

  @Property({ columnType: 'text', nullable: true })
  customer_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  anonymous_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  crm_contact_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  zernio_visitor_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  first_utm_source!: string | null

  @Property({ columnType: 'text', nullable: true })
  first_utm_campaign!: string | null

  @Property({ columnType: 'text', nullable: true })
  first_ad_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  last_utm_source!: string | null

  @Property({ columnType: 'text', nullable: true })
  last_utm_medium!: string | null

  @Property({ columnType: 'text', nullable: true })
  last_utm_campaign!: string | null

  @Property({ columnType: 'text', nullable: true })
  last_ad_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  last_adset_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  last_campaign_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  fbclid!: string | null

  @Property({ columnType: 'text', nullable: true })
  gclid!: string | null

  @Property({ columnType: 'text', nullable: true })
  ttclid!: string | null

  @Property({ columnType: 'text', nullable: true })
  fbp!: string | null

  @Property({ columnType: 'text', nullable: true })
  fbc!: string | null

  @Property({ columnType: 'text', nullable: true })
  epik!: string | null

  @Property({ columnType: 'text', nullable: true })
  platform!: string | null

  @Property({ columnType: 'text', nullable: true })
  ad_account_id!: string | null

  @Property({ columnType: 'text', nullable: true })
  ad_id!: string | null

  @Property({ columnType: 'jsonb', nullable: true })
  first_touch_json!: Record<string,unknown> | null

  @Property({ columnType: 'jsonb', nullable: true })
  last_touch_json!: Record<string,unknown> | null

  @Property({ columnType: 'boolean', defaultRaw: "false" })
  source_locked!: boolean

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  created_at!: Date

  @Property({ columnType: 'timestamptz', defaultRaw: "now()" })
  updated_at!: Date
}
