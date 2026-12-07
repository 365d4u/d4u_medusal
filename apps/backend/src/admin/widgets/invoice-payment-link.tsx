import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { useEffect,useState } from "react"
const InvoicePaymentLink=({data}:any)=>{
  const [invoice,setInvoice]=useState<any>()
  useEffect(()=>{if(data?.metadata?.is_invoice)fetch('/admin/invoices?search='+encodeURIComponent(data.id),{credentials:'include'}).then(r=>r.json()).then(d=>setInvoice(d.invoices?.[0])).catch(()=>{})},[data?.id])
  if(!data?.metadata?.is_invoice)return null
  return <div style={{background:'white',padding:24,borderRadius:12,border:'1px solid #e5e7eb'}}><h2>账单付款页面</h2>{invoice?<><p>#{invoice.display_id} · {invoice.status==='paid'?'已付款':'待付款'}</p><a href={invoice.payment_url} target="_blank" rel="noreferrer">查看付款页面 ↗</a><button style={{marginLeft:18}} onClick={()=>navigator.clipboard.writeText(invoice.payment_url)}>复制付款链接</button></>:<p>正在加载付款链接…</p>}</div>
}
export const config=defineWidgetConfig({zone:"order.details.side.after"})
export default InvoicePaymentLink
