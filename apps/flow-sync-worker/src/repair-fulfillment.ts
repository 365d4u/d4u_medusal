import { integer, type apiClient } from './api'
import { flowProductType, repairReasons, type RepairReport, type FlowProductType } from './flow-product-type'
import { key } from './projection'

export async function repairFulfillment(rows:{product_no:string,product_type:string|null}[],
  expected_watermark:string|null,apply:boolean,api:ReturnType<typeof apiClient>) {
  const size=integer('BATCH_SIZE',100,250)
  const copies=new Map<string,number>()
  for (const row of rows) {
    const no=key(row.product_no)
    if (no) copies.set(no,(copies.get(no)??0)+1)
  }
  const counts={...Object.fromEntries(repairReasons.map(r=>[r,0])) as RepairReport['counts'],
    skipped_source_duplicate:0,skipped_source_key:0}
  const samples:{reason:keyof typeof counts,position:number}[]=[]
  const products:{order_no:string,product_type:FlowProductType}[]=[]
  const positions:number[]=[]
  // Validate the entire source before submitting even the first page.
  rows.forEach((row,i)=>{
    const type=flowProductType(row.product_type)
    if (!type) return
    if (type==='unknown') throw new Error('Unknown Flow product type')
    const order_no=key(row.product_no)
    if (!order_no || copies.get(order_no)!==1) {
      const reason=!order_no?'skipped_source_key':'skipped_source_duplicate'
      if (++counts[reason]<=3) samples.push({reason,position:i+1})
      return
    }
    products.push({order_no,product_type:type.product_type})
    positions.push(i+1)
  })
  for (let offset=0;offset<products.length;offset+=size) {
    const page=products.slice(offset,offset+size)
    const result=await api<RepairReport>('apply-batch',{
      action:'repair-fulfillment-mode',apply,expected_watermark,products:page,
    })
    let total=0
    for (const reason of repairReasons) {
      const n=result.counts[reason]
      if (!Number.isSafeInteger(n) || n<0) throw new Error('Invalid repair count')
      total+=n
      counts[reason]+=n
    }
    if (total!==page.length) throw new Error('Incomplete repair report')
    for (const {reason,index} of result.samples) {
      if (!repairReasons.includes(reason) || !reason.startsWith('skipped_') ||
        !Number.isInteger(index) || !page[index]) throw new Error('Invalid repair sample')
      if (samples.filter(s=>s.reason===reason).length<3)
        samples.push({reason,position:positions[offset+index]})
    }
  }
  return {dry_run:!apply,counts,samples}
}
