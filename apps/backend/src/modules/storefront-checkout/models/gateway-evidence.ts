import { Check, Entity, Index, PrimaryKey, Property } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName:'d4u_payment_gateway_evidence' })
@Index({ name:'idx_gateway_session', properties:['session_id','allocation_status'] })
@Index({ name:'idx_gateway_anomalies', properties:['business_env','allocation_status','created_at'] })
@Index({ name:'uq_gateway_paid_target', expression:"CREATE UNIQUE INDEX uq_gateway_paid_target ON d4u_payment_gateway_evidence (business_env,target_type,target_ref) WHERE target_type <> 'custom_order' AND allocation_status IN ('allocated','manual_resolution_required')" })
@Check({ name:'chk_gateway_amount', expression:'amount_minor > 0' })
@Check({ name:'chk_gateway_family', expression:"gateway_family IN ('ocean','paypal')" })
@Check({ name:'chk_gateway_target', expression:"target_type IN ('storefront_checkout','invoice','custom_order')" })
@Check({ name:'chk_gateway_status', expression:"allocation_status IN ('allocated','unallocated_extra_capture','manual_resolution_required','resolved')" })
export default class GatewayEvidence {
  @PrimaryKey({ columnType:'text' })
  business_env!: string

  @PrimaryKey({ columnType:'text' })
  gateway_family!: string

  @PrimaryKey({ columnType:'text' })
  psp_transaction_id!: string

  @Property({ columnType:'text' })
  target_type!: string

  @Property({ columnType:'text' })
  target_ref!: string

  @Property({ columnType:'text' })
  session_id!: string

  @Property({ columnType:'bigint' })
  amount_minor!: bigint

  @Property({ columnType:'text' })
  currency_code!: string

  @Property({ columnType:'text' })
  allocation_status!: string

  @Property({ columnType:'text',nullable:true })
  note!: string | null

  @Property({ columnType:'timestamptz',defaultRaw:'now()' })
  created_at!: Date

  @Property({ columnType:'timestamptz',defaultRaw:'now()' })
  updated_at!: Date
}
