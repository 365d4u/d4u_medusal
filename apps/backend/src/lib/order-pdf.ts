import fs from 'node:fs'
import path from 'node:path'
import { formatVariantTitleDisplay } from '../shared/contracts'
const PDFDocument=require('pdfkit')
export async function orderPdf(details:any[]){
 const font=[process.env.INVOICE_PDF_FONT,path.join(process.cwd(),'assets/fonts/NotoSansCJKsc-Regular.otf'),path.join(process.cwd(),'../../assets/fonts/NotoSansCJKsc-Regular.otf')].find(p=>p&&fs.existsSync(p))
 if(!font)throw Error('Invoice PDF font is not configured')
 const doc=new PDFDocument({autoFirstPage:false,size:'A4',margin:44,bufferPages:true,info:{Title:'365D4U Invoices',Author:'365D4U'}}),chunks:Buffer[]=[]
 const result=new Promise<Buffer>((resolve,reject)=>{doc.on('data',(c:Buffer)=>chunks.push(c));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject)})
 doc.registerFont('body',font)
 const money=(n:any,c:string)=>`${String(c||'USD').toUpperCase()} ${Number(n||0).toFixed(2)}`
 const date=(v:any)=>v?new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'}).format(new Date(v)):'-'
 const address=(a:any={})=>[[a.first_name,a.last_name].filter(Boolean).join(' '),a.company,a.address_1,a.address_2,[a.city,a.province||a.state,a.postal_code||a.postcode].filter(Boolean).join(', '),a.country_code||a.country,a.phone].filter(Boolean).join('\n')||'Not provided'
 for(const detail of details){
  const o=detail.order,invoice=detail.invoice,currency=o.currency_code
  doc.addPage();doc.font('body').fillColor('#142235').fontSize(26).text('365D4U',44,40);doc.fontSize(19).text('INVOICE',340,45,{width:210,align:'right'})
  doc.fontSize(10).fillColor('#475569').text(`#${o.display_id}`,340,78,{width:210,align:'right'}).text(`Created: ${date(o.created_at)}`,44,88).text(`Status: ${invoice?.status||o.status}`,44,105)
  doc.fontSize(9).text('All times: Beijing (UTC+8)',340,105,{width:210,align:'right'})
  doc.moveTo(44,131).lineTo(550,131).strokeColor('#cbd5e1').stroke()
  let y=150;doc.fontSize(12).fillColor('#142235').text('Billing',44,y).text('Shipping',310,y);y+=23
  doc.fontSize(10).fillColor('#334155');const billing=address(o.billing_address||{})+(o.email?'\n'+o.email:''),shipping=address(o.shipping_address||{}),h=Math.max(doc.heightOfString(billing,{width:238}),doc.heightOfString(shipping,{width:238}))
  doc.text(billing,44,y,{width:238});doc.text(shipping,310,y,{width:238});y+=h+28
  function tableHead(){doc.fillColor('#f1f5f9').rect(44,y,506,28).fill();doc.fillColor('#142235').fontSize(10).text('Item',52,y+8,{width:280}).text('Qty',345,y+8,{width:40,align:'right'}).text('Unit price',389,y+8,{width:72,align:'right'}).text('Total',465,y+8,{width:77,align:'right'});y+=36}
  if(y>650){doc.addPage();y=44}tableHead()
  for(const item of o.items||[]){
    const title=formatVariantTitleDisplay(String(item.title||item.name||''))
    const rowHeight=Math.max(34,doc.fontSize(10).heightOfString(title,{width:280})+16)
    if(y+rowHeight>750){doc.addPage();y=44;tableHead()}
    const total=detail.bill_payment ? item.total : Number(item.quantity)*Number(item.unit_price)
    const lineMoney=(amount:unknown)=>detail.bill_payment && amount==null ? '-' : money(amount,currency)
    doc.fillColor('#334155').text(title,52,y,{width:280})
      .text(String(item.quantity),345,y,{width:40,align:'right'})
      .text(lineMoney(item.unit_price),389,y,{width:72,align:'right'})
      .text(lineMoney(total),465,y,{width:77,align:'right'})
    y+=rowHeight
    doc.moveTo(44,y-8).lineTo(550,y-8).strokeColor('#e2e8f0').stroke()
  }
  if(y>660){doc.addPage();y=44}doc.fillColor('#142235').fontSize(14).text('Order total',310,y+12,{width:130}).text(money(o.total,currency),440,y+12,{width:110,align:'right'});y+=48
  if(detail.refunded_amount){doc.fontSize(10).text('Refunded: '+money(detail.refunded_amount,currency),310,y);y+=24}
  const notes=invoice?.customer_note||detail.note
  doc.x=44;doc.y=y;doc.fontSize(10)
  if(notes){doc.text('Note',{width:506});doc.fillColor('#475569').text(String(notes),{width:506});doc.moveDown()}
  if(detail.bill_payment){
    const p=detail.bill_payment
    doc.fillColor('#475569').text([`Payment: ${p.gateway||'-'}`,`Transaction: ${p.transaction_id||'-'}`,
      ...(p.paypal_order_id ? [`PayPal order: ${p.paypal_order_id}`] : []),
      `Paid: ${date(p.paid_at)}`,`Recipient: ${p.recipient||'-'}`,`Payer: ${p.payer||'-'}`].join('\n'),{width:506})
  }
  for(const p of detail.payments||[]){if(!p.transaction_id)continue;doc.fillColor('#475569').text(`Payment: ${p.provider_id||''}\nTransaction: ${p.transaction_id}\nPaid: ${date(p.captured_at)}`,{width:506});doc.moveDown()}
  if(o.metadata?.delivery_no)doc.text('Delivery number: '+o.metadata.delivery_no,{width:506})
 }
 const pages=doc.bufferedPageRange();for(let i=0;i<pages.count;i++){doc.switchToPage(i);doc.fontSize(8).fillColor('#64748b').text(`365D4U | Page ${i+1} of ${pages.count}`,44,775,{width:506,align:'center',lineBreak:false})}doc.end();return result
}
