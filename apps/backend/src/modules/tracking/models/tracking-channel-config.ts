import { Check, Entity, PrimaryKey, Property } from '@medusajs/framework/mikro-orm/core'
import type { TrackingChannelKey, TrackingDeliveryEngine, TrackingDeliveryMode } from '../../../shared/contracts'

@Entity({ tableName:'d4u_tracking_channel_config' })
@Check({ name:'chk_tracking_engine', expression:"delivery_engine IN ('direct','zernio')" })
@Check({ name:'chk_tracking_mode', expression:"mode IN ('disabled','dry_run','test','production')" })
export default class TrackingChannelConfig {
  @PrimaryKey({ columnType:'text' })
  channel!: TrackingChannelKey

  @Property({ columnType:'jsonb',defaultRaw:"'{}'::jsonb" })
  public_config_json!: unknown

  @Property({ columnType:'text',nullable:true })
  secret_config_enc!: string|null

  @Property({ columnType:'text',defaultRaw:"'direct'" })
  delivery_engine!: TrackingDeliveryEngine

  @Property({ columnType:'text',defaultRaw:"'disabled'" })
  mode!: TrackingDeliveryMode

  @Property({ columnType:'text',nullable:true })
  test_event_code!: string|null

  @Property({ columnType:'integer',defaultRaw:'1' })
  version!: number

  @Property({ columnType:'text',nullable:true })
  updated_by_open_id!: string|null

  @Property({ columnType:'timestamptz',defaultRaw:'now()' })
  created_at!: Date

  @Property({ columnType:'timestamptz',defaultRaw:'now()' })
  updated_at!: Date
}
