import { Check, Entity, Index, PrimaryKey, Property, Unique } from '@medusajs/framework/mikro-orm/core'

@Entity({ tableName:'d4u_payment_refund_guard' })
@Index({ name:'idx_refund_guard_capture', properties:['business_env','capture_id','status'] })
@Unique({ name:'uq_refund_guard_psp', properties:['business_env','psp_refund_id'] })
@Check({ name:'chk_refund_guard_amount', expression:'amount_minor > 0' })
@Check({ name:'chk_refund_guard_status', expression:"status IN ('in_progress','succeeded','failed_confirmed','pending_reconciliation')" })
export default class RefundGuard {
  @PrimaryKey({ columnType:'text' })
  business_env!: string

  @PrimaryKey({ columnType:'text' })
  request_key!: string

  @Property({ columnType:'text' })
  capture_id!: string

  @Property({ columnType:'text' })
  session_id!: string

  @Property({ columnType:'bigint' })
  amount_minor!: bigint

  @Property({ columnType:'text' })
  currency_code!: string

  @Property({ columnType:'text' })
  status!: string

  @Property({ columnType:'text',nullable:true })
  psp_refund_id!: string | null

  @Property({ columnType:'timestamptz',defaultRaw:'now()' })
  created_at!: Date

  @Property({ columnType:'timestamptz',defaultRaw:'now()' })
  updated_at!: Date
}
