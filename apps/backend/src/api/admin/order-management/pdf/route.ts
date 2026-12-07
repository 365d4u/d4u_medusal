import type {MedusaRequest,MedusaResponse} from '@medusajs/framework/http'
import {adminOrderDetail} from '../../../../lib/admin-order-report'
import {orderPdf} from '../../../../lib/order-pdf'
import {bad} from '../../../../lib/store-management'
export async function GET(req:MedusaRequest,res:MedusaResponse){
 const ids=String(req.query.ids||req.query.id||'').split(',').filter(Boolean)
 if(!ids.length||ids.length>20||ids.some(id=>!/^([a-zA-Z0-9_-]+|legacy:\d+)$/.test(id)))throw bad('Choose between 1 and 20 orders.')
 const details=await Promise.all(ids.map(id=>adminOrderDetail(req.scope,id))),pdf=await orderPdf(details)
 res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Type','application/pdf');res.setHeader('Content-Disposition',`attachment; filename="365d4u-invoices.pdf"`);res.send(pdf)
}
