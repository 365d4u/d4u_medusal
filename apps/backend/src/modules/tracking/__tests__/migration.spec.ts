import { PGlite } from '@electric-sql/pglite'
import { Migration20261215100000 } from '../migrations/Migration20261215100000'
import { mergeAttribution, attribution } from '../service'

test('tracking migration is reversible and merges touches without regressing source dimensions',async ()=>{
  const db = new PGlite()
  const migrate = async (direction: 'up'|'down')=>{
    const migration = new Migration20261215100000(null!,null!)
    await migration[direction]()
    for (const sql of migration.getQueries()) await db.query(String(sql))
  }
  try {
    await migrate('up')
    await migrate('down')
    await migrate('up')
    const target = {entity_type:'cart' as const,entity_id:'cart_1'}
    const first = {utm_source:'social',ad_id:'1',captured_at:'2026-01-01T00:00:00.000Z',gclid:'click'}
    await mergeAttribution(db,target,{first_touch:first})
    const latest = {utm_source:'search',utm_medium:'ppc',ad_id:'2',captured_at:'2026-01-03T00:00:00.000Z'}
    await mergeAttribution(db,target,{first_touch:latest,last_touch:latest})
    await mergeAttribution(db,target,{last_touch:first,crm_contact_id:'forged'})
    expect(await attribution(db,'cart','cart_1')).toMatchObject({first_touch_json:first,last_touch_json:latest,
      first_utm_source:'social',last_utm_source:'search',last_utm_medium:'ppc',first_ad_id:'1',last_ad_id:'2',
      gclid:'click',source_locked:true,crm_contact_id:null})
  } finally { await db.close() }
},30000)
