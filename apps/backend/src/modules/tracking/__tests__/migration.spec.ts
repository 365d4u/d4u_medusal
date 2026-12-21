import { PGlite } from '@electric-sql/pglite'
import { Migration20261215100000 } from '../migrations/Migration20261215100000'
import { mergeAttribution, attribution, inheritRegistrationAttribution, snapshot } from '../service'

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

    const ids = {fbp:'browser',fbc:'fb.1.1767484800000.meta',fbclid:'meta',gclid:'google',ttclid:'tiktok'}
    await mergeAttribution(db,target,{last_touch:{...ids,captured_at:'2026-01-04T00:00:00.000Z'}})
    const direct = {utm_source:'direct',captured_at:'2026-01-05T00:00:00.000Z'}
    await mergeAttribution(db,target,{last_touch:direct})
    await mergeAttribution(db,target,{last_touch:first})
    const saved = await attribution(db,'cart','cart_1')
    expect(saved).toMatchObject({...ids,last_utm_source:'direct'})
    expect(snapshot(saved).last_touch).toEqual({...direct,...ids})
    expect(saved.last_touch_json).toEqual(direct)
    const next = await mergeAttribution(db,target,{last_touch:{fbp:'new',captured_at:'2026-01-06T00:00:00.000Z'}})
    expect(next).toMatchObject({...ids,fbp:'new'})
    const captured_at = '2026-01-07T00:00:00.123Z'
    const fbclid = 'IwY2xjawAbCdEf123-_XYZ'
    const touch = {utm_source:'meta',fbclid,captured_at}
    await mergeAttribution(db,target,{last_touch:{...touch,fbc:ids.fbc}})
    await mergeAttribution(db,target,{last_touch:{...touch,fbp:'late'}})
    await mergeAttribution(db,target,{last_touch:{...touch,fbclid:'other',utm_source:'other'}})
    const click = await attribution(db,'cart','cart_1')
    expect(click).toMatchObject({fbp:'late',fbclid,fbc:'fb.1.'+Date.parse(captured_at)+'.'+fbclid,last_utm_source:'meta'})
    const ga = {ga_client_id:'123.456',ga_session_id:'1767225600'}
    await mergeAttribution(db,target,{last_touch:{...touch,fbp:'late',...ga}})
    const enriched = snapshot(await attribution(db,'cart','cart_1'))
    expect(enriched.last_touch).toMatchObject({...touch,...ga})
    expect(enriched.first_touch).toEqual(first)
  } finally { await db.close() }
},30000)

test('registration claims one owner and copies retained IDs without replacing any existing customer',async ()=>{
  const db = new PGlite()
  try {
    const migration = new Migration20261215100000(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await db.query(String(sql))
    const session = {entity_type:'session' as const,entity_id:'shared'}
    const first = {utm_source:'first',captured_at:'2026-01-01T00:00:00.000Z'}
    const last = {utm_source:'direct',captured_at:'2026-01-03T00:00:00.000Z'}
    const ids = {fbclid:'click',gclid:'google',fbp:'browser',fbc:'fb.1.1767312000000.click'}
    await mergeAttribution(db,session,{anonymous_id:'shared',first_touch:first,
      last_touch:{...ids,captured_at:'2026-01-02T00:00:00.000Z'}})
    await mergeAttribution(db,session,{last_touch:last})
    await inheritRegistrationAttribution(db,'shared','owner')
    await inheritRegistrationAttribution(db,'shared','other')
    expect((await attribution(db,'session','shared')).customer_id).toBe('owner')
    expect(await attribution(db,'customer','other')).toBeUndefined()
    const saved = await attribution(db,'customer','owner')
    expect(saved).toMatchObject({...ids,anonymous_id:'shared',first_touch_json:first,last_touch_json:last})
    expect(snapshot(saved).last_touch).toEqual({...last,...ids})

    for (const locked of [false,true]) {
      const id = locked ? 'locked' : 'unlocked'
      const existing = await mergeAttribution(db,{entity_type:'customer',entity_id:id,customer_id:id},
        locked ? {first_touch:{utm_source:'crm'},crm_contact_id:'original'} : {last_touch:{utm_source:'saved'}})
      await mergeAttribution(db,{...session,entity_id:id,customer_id:id},{anonymous_id:id,first_touch:first})
      await inheritRegistrationAttribution(db,id,id)
      expect(await attribution(db,'customer',id)).toEqual(existing)
    }
  } finally { await db.close() }
},30000)
