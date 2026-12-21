import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFeishuDailyShipments, recentShipments, shipmentLabel } from '../src/lib/daily-shipments.ts'

test('toast timing respects the 24-hour and 30-day boundaries, without pruning Timeline',()=>{
  const now=Date.UTC(2026,11,21)
  const day=86400000
  const items=parseFeishuDailyShipments([-1,0,day-1,day,30*day-1,30*day].map((age,i)=>({
    fields:{产品编号:'ID'+i,时间:now-age,每日出货素材:[{media_url:'https://example.com/p.jpg'}]},
  })))
  const toast=recentShipments(items,now)
  assert.deepEqual(toast.map(item=>item.id),['ID1','ID2','ID3','ID4'])
  assert.deepEqual(toast.map(item=>shipmentLabel(item,now)),[
    'JUST COMPLETED','JUST COMPLETED','RECENTLY COMPLETED','RECENTLY COMPLETED',
  ])
  assert.equal(shipmentLabel({...toast[0],status:'processing'},now),'IN STUDIO QC')
  assert.equal(items.length,6)
})
